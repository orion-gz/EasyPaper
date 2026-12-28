from fastapi import APIRouter, Request, Response, HTTPException, status, Depends
from fastapi.responses import StreamingResponse
import asyncio
import json
import os
import sys
import httpx
from pydantic import BaseModel
from services.auth import (
    verify_password,
    hash_password,
    create_session_token,
    get_current_user,
    get_login_lockout_remaining,
    record_failed_login,
    reset_login_attempts,
    require_admin_user,
)
from config import (
    get_app_username,
    get_app_password_hash,
    update_credentials_in_env,
    get_ollama_host,
    is_ollama_host_local,
    update_system_settings,
    get_trans_provider,
    get_trans_model,
    get_chat_provider,
    get_chat_model,
    get_default_ai_provider,
    get_default_ai_model,
    get_analysis_provider,
    get_analysis_model,
    get_library_provider,
    get_library_model,
    get_paper2code_provider,
    get_paper2code_model,
    get_whiteboard_provider,
    get_whiteboard_model,
    get_figure_provider,
    get_figure_model,
    get_openai_api_key,
    get_gemini_api_key,
    get_claude_api_key,
    get_github_token,
    get_openalex_mailto,
    get_pdf_parser_engine,
    DEFAULT_PROMPT_TEMPLATE, get_translation_prompt_editor, save_prompt_editor,
    get_translation_prompt_template,
    update_translation_prompt_template,
    get_agy_path,
    get_claude_code_path,
    get_codex_path,
    find_ollama_binary,
    get_project_root,
    get_skip_login,
    set_skip_login,
)
from services.inference_servers import ServerSettings
from services.llm_client import check_ollama_health
import venv_manager


async def _stream_subprocess_lines(proc):
    """서브프로세스의 stdout을 한 줄씩 비동기로 yield합니다 (설치 스크립트 진행 로그 스트리밍용).

    클라이언트가 SSE 연결을 중간에 끊으면(설치 진행 중 브라우저 탭을 닫는 등)
    FastAPI/Starlette가 이 async generator를 GeneratorExit로 강제 종료하는데,
    그 시점에 설치 서브프로세스가 아직 살아있으면 아무도 기다려주지 않는
    좀비/유령 프로세스로 남는다. finally에서 아직 살아있으면 항상 죽이고
    회수해, 취소된 설치가 반복될 때마다 프로세스가 계속 쌓이지 않게 한다.
    """
    try:
        while True:
            line = await proc.stdout.readline()
            if not line:
                break
            text = line.decode("utf-8", errors="replace").rstrip()
            if text:
                yield text
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                await proc.wait()
            except Exception:
                pass

router = APIRouter()

class LoginRequest(BaseModel):
    username: str
    password: str
    remember: bool = False

class ChangeCredentialsRequest(BaseModel):
    current_password: str
    new_username: str
    new_password: str

@router.post("/auth/login")
async def login(request: Request, response: Response, data: LoginRequest):
    from services.auth import SESSION_TTL_DEFAULT_SECONDS, SESSION_TTL_REMEMBER_SECONDS
    from services.db import get_user

    lockout_remaining = get_login_lockout_remaining(request)
    if lockout_remaining > 0:
        retry_after = int(lockout_remaining) + 1
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"로그인 시도가 너무 많습니다. {retry_after}초 후 다시 시도해주세요.",
            headers={"Retry-After": str(retry_after)},
        )

    user = get_user(data.username)

    if not user or not verify_password(user["password_hash"], data.password, allow_legacy=data.username == get_app_username()):
        record_failed_login(request)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="아이디 또는 비밀번호가 올바르지 않습니다."
        )

    from services.lab import require_access
    require_access(data.username)
    reset_login_attempts(request)

    # "로그인 상태 유지"를 체크하면 훨씬 긴 만료 기간의 세션 쿠키를 발급해,
    # 다음에 앱을 열 때 자동으로 로그인된 상태로 시작하게 한다(비밀번호를
    # 별도로 저장하지 않고, 기존의 안전한 HttpOnly 쿠키 메커니즘만 그대로 씀).
    ttl_seconds = SESSION_TTL_REMEMBER_SECONDS if data.remember else SESSION_TTL_DEFAULT_SECONDS
    token = create_session_token(data.username, ttl_seconds=ttl_seconds)

    # 보안 강화를 위해 HttpOnly, SameSite=Lax 적용 쿠키로 토큰 주입
    response.set_cookie(
        key="session_token",
        value=token,
        httponly=True,
        max_age=ttl_seconds,
        expires=ttl_seconds,
        samesite="lax",
        secure=False,  # 로컬 개발 환경 및 내부망 접속 대응용 (HTTPS 운영 시 True 변경 권장)
        path="/"
    )
    return {"message": "로그인 성공", "username": data.username}

@router.post("/auth/logout")
async def logout(response: Response):
    response.delete_cookie(
        key="session_token",
        path="/"
    )
    return {"message": "로그아웃 성공"}

@router.get("/auth/check")
async def check_auth(username: str = Depends(get_current_user)):
    import hmac
    from services import auth as auth_service
    from services.lab import account
    profile = account(username) or {}
    is_admin = hmac.compare_digest(
        username.encode("utf-8"),
        auth_service.get_app_username().encode("utf-8"),
    )
    return {
        "status": "authenticated",
        "username": username,
        "account_id": profile.get("id"),
        "must_change_password": bool(profile.get("must_change_password")) or auth_service.default_admin_password_in_use(username),
        "is_admin": is_admin,
        "system_update_supported": is_git_system_update_supported(),
        "boot_id": SERVER_BOOT_ID,
    }

@router.post("/auth/change-credentials")
async def change_credentials(
    response: Response, 
    data: ChangeCredentialsRequest, 
    current_user: str = Depends(get_current_user)
):
    from services.db import get_user, update_user_credentials
    user = get_user(current_user)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="사용자를 찾을 수 없습니다."
        )
        
    current_password_hash = user["password_hash"]
    
    # 현재 비밀번호 검증
    if not verify_password(current_password_hash, data.current_password, allow_legacy=current_user == get_app_username()):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="현재 비밀번호가 일치하지 않습니다."
        )
        
    new_username = data.new_username.strip()
    new_password = data.new_password.strip()
    
    if not new_username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="새 아이디를 입력해주세요."
        )
        
    if not new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="새 비밀번호를 입력해주세요."
        )

    # 새 비밀번호가 현재 비밀번호와 동일한지 확인
    if verify_password(current_password_hash, new_password, allow_legacy=False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="새 비밀번호는 현재 비밀번호와 다르게 설정해야 합니다."
        )

        
    from services import lab
    from services.db import get_db
    from contextlib import closing
    profile = lab.account(current_user)
    if profile and (lab.settings()['enabled'] or profile['role'] == 'member') and new_username != current_user:
        raise HTTPException(400, 'Lab account usernames cannot be renamed.')
    # 새로운 해시 생성 및 DB + .env 업데이트
    new_hash = hash_password(new_password)
    if not update_user_credentials(current_user, new_username, new_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="이미 존재하는 아이디입니다."
        )
    if current_user == get_app_username():
        update_credentials_in_env(new_username, new_hash)
    if profile:
        with closing(get_db()) as conn, conn:
            conn.execute('UPDATE lab_accounts SET username=?, must_change_password=0, session_version=session_version+1 WHERE username=?', (new_username, current_user))

    # DB 소유권과 함께 현재 프로세스의 열린 문서 세션도 새 계정명으로 이동한다.
    if new_username != current_user:
        from routers.upload import sessions
        for session in sessions.values():
            if session.get("username") == current_user:
                session["username"] = new_username
    
    # 세션 갱신
    new_token = create_session_token(new_username)
    response.set_cookie(
        key="session_token",
        value=new_token,
        httponly=True,
        max_age=7 * 24 * 3600,
        expires=7 * 24 * 3600,
        samesite="lax",
        secure=False,
        path="/"
    )
    
    return {"message": "아이디 및 비밀번호가 성공적으로 변경되었습니다.", "username": new_username}


class SkipLoginRequest(BaseModel):
    enabled: bool


@router.get("/settings/skip-login")
async def get_skip_login_endpoint(current_user: str = Depends(require_admin_user)):
    """로그인 화면을 건너뛰는 설정이 켜져 있는지 반환합니다."""
    return {"enabled": get_skip_login()}


@router.post("/settings/skip-login")
async def set_skip_login_endpoint(data: SkipLoginRequest, current_user: str = Depends(require_admin_user)):
    """로그인 화면을 건너뛰고 항상 관리자로 자동 인증할지 여부를 저장합니다.

    이 서버에 네트워크로 접근 가능한 모든 사람이 인증 없이 전체 기능을 쓸
    수 있게 되므로, 반드시 이미 로그인된 상태(current_user 의존성)에서만
    바꿀 수 있게 한다.
    """
    from services.lab import settings
    if data.enabled and settings()['enabled']:
        raise HTTPException(409, 'Login is required in Lab Mode.')
    set_skip_login(data.enabled)
    return {"enabled": data.enabled}


class SystemSettingsRequest(BaseModel):
    """A field that is not sent keeps its stored value, so two open windows do not undo each other."""
    ollama_host: str | None = None
    trans_provider: str | None = None
    trans_model: str | None = None
    chat_provider: str | None = None
    chat_model: str | None = None
    default_ai_provider: str | None = None
    default_ai_model: str | None = None
    analysis_provider: str | None = None
    analysis_model: str | None = None
    library_provider: str | None = None
    library_model: str | None = None
    paper2code_provider: str | None = None
    paper2code_model: str | None = None
    whiteboard_provider: str | None = None
    whiteboard_model: str | None = None
    figure_provider: str | None = None
    figure_model: str | None = None
    openai_api_key: str = ""
    gemini_api_key: str = ""
    claude_api_key: str = ""
    github_token: str = ""
    delete_openai_api_key: bool = False
    delete_gemini_api_key: bool = False
    delete_claude_api_key: bool = False
    delete_github_token: bool = False
    openalex_mailto: str | None = None
    translation_prompt_template: str | None = None
    translation_prompt_editor: str | None = None
    pdf_parser_engine: str | None = None


# A feature without its own model follows another one (see the getters in config).
_FOLLOWED_MODEL_GROUP = {
    "trans": None, "chat": None, "default_ai": "trans", "analysis": "chat", "library": "analysis",
    "paper2code": "analysis", "whiteboard": "chat", "figure": "analysis",
}


def _stored_model_settings() -> dict[str, str]:
    """Stored provider and model per feature. A follower gets the value it follows now, so changing
    the followed feature alone does not move it."""
    import config as cfg
    stored: dict[str, str] = {}
    for group, followed in _FOLLOWED_MODEL_GROUP.items():
        for part in ("provider", "model"):
            stored[f"{group}_{part}"] = (
                getattr(cfg, f"{group}_{part}".upper()) or stored.get(f"{followed}_{part}", ""))
    return stored


def _masked_key_status(value: str) -> dict:
    value = value or ""
    return {"configured": bool(value), "masked": ("••••" + value[-4:]) if value else ""}


@router.get("/settings/system")
async def get_system_settings(current_user: str = Depends(get_current_user)):
    from services import lab
    from services.a2ui_protocol import is_local_sandbox_warning_provider
    if lab.settings()['enabled']:
        try:
            selected = lab.selection()
        except RuntimeError:
            selected = lab.configuration()
            selected['provider'] = selected['engine']
        raw_engine = selected['provider']
        provider = 'openai' if raw_engine == 'vllm' else raw_engine
        return {
            'ollama_host': '', 'available_models': selected['models'],
            **{f'{name}_provider': provider for name in ('trans', 'chat', 'default_ai', 'analysis', 'library', 'whiteboard', 'paper2code', 'figure')},
            **{f'{name}_model': selected['model'] for name in ('trans', 'chat', 'default_ai', 'analysis', 'library', 'whiteboard', 'paper2code', 'figure')},
            'chat_engine': raw_engine,
            'sandbox_visual_local_warning': is_local_sandbox_warning_provider(provider, engine=raw_engine),
            'api_keys': {}, 'openalex_mailto': '',
            'translation_prompt_template': get_translation_prompt_template(),
            'translation_prompt_editor': get_translation_prompt_editor(),
            'default_prompt_template': DEFAULT_PROMPT_TEMPLATE,
            'pdf_parser_engine': get_pdf_parser_engine(), 'read_only': True,
        }
    health = await check_ollama_health()
    available_models = health.get("available_models", [])
    selected_server = lab.selection()
    chat_provider = get_chat_provider()
    chat_engine = (selected_server['provider'] if selected_server and selected_server.get('provider') else chat_provider)

    return {
        "ollama_host": get_ollama_host(),
        "assigned_translation_model": bool(selected_server),
        "available_models": available_models,
        "trans_provider": get_trans_provider(),
        "trans_model": get_trans_model(),
        "chat_provider": chat_provider,
        "chat_engine": chat_engine,
        "sandbox_visual_local_warning": is_local_sandbox_warning_provider(chat_provider, engine=chat_engine),
        "chat_model": get_chat_model(),
        "default_ai_provider": get_default_ai_provider(),
        "default_ai_model": get_default_ai_model(),
        "analysis_provider": get_analysis_provider(),
        "analysis_model": get_analysis_model(),
        "library_provider": get_library_provider(),
        "library_model": get_library_model(),
        "paper2code_provider": get_paper2code_provider(),
        "paper2code_model": get_paper2code_model(),
        "whiteboard_provider": get_whiteboard_provider(),
        "whiteboard_model": get_whiteboard_model(),
        "figure_provider": get_figure_provider(),
        "figure_model": get_figure_model(),
        "api_keys": {
            "openai": _masked_key_status(get_openai_api_key()),
            "gemini": _masked_key_status(get_gemini_api_key()),
            "claude": _masked_key_status(get_claude_api_key()),
            "github": _masked_key_status(get_github_token()),
        },
        "openalex_mailto": get_openalex_mailto(),
        "translation_prompt_template": get_translation_prompt_template(),
        "translation_prompt_editor": get_translation_prompt_editor(),
        "default_prompt_template": DEFAULT_PROMPT_TEMPLATE,
        "pdf_parser_engine": get_pdf_parser_engine()
    }

@router.post("/settings/system")
async def save_system_settings(data: SystemSettingsRequest, current_user: str = Depends(require_admin_user)):
    models = {
        name: value.strip().lower() if name.endswith("_provider") else value.strip()
        for name, value in data.model_dump(exclude_none=True).items()
        if name.endswith(("_provider", "_model"))
    }
    valid_providers = ["ollama", "openai", "gemini", "claude", "antigravity", "claude_code", "codex"]
    if any(
        value not in valid_providers and (value or name in {"trans_provider", "chat_provider"})
        for name, value in models.items() if name.endswith("_provider")
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="올바르지 않은 AI 제공업체입니다."
        )

    engine_sent = data.pdf_parser_engine is not None
    pdf_parser_engine = (data.pdf_parser_engine.strip().lower() or "pymupdf") if engine_sent else get_pdf_parser_engine()
    valid_parsers = ["pymupdf", "pdfplumber", "marker", "mineru"]
    if engine_sent and pdf_parser_engine not in valid_parsers:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="올바르지 않은 PDF 파서 엔진입니다."
        )

    # marker(transformers>=5.12.1 필요)와 mineru(transformers<5.0.0 필요)는
    # 런타임에서 실제로 서로 충돌해 같은 venv에 공존할 수 없다고 확인됐다
    # (marker는 5 미만에서, mineru는 5 이상에서 각각 다른 이유로 즉시
    # 크래시함) - 그래서 mineru만 전용 venv(.venv-mineru)에서 돈다. 엔진을
    # 바꿀 때 필요한 venv가 지금 떠 있는 것과 다르면, 저장 직후 서버를
    # 재시작해서(시스템 업데이트 때와 동일한 인프라 재사용) 올바른 venv로
    # 다시 올라오게 한다.
    if pdf_parser_engine in {"marker", "mineru"} and pdf_parser_engine != get_pdf_parser_engine():
        from services.reparse import validate_parser_runtime
        import asyncio
        try:
            await asyncio.to_thread(validate_parser_runtime, pdf_parser_engine)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"{pdf_parser_engine} 실행 검증 실패: {exc}") from exc

    restart_needed = engine_sent and venv_manager.restart_required_for_engine(pdf_parser_engine)

    openai_api_key = "" if data.delete_openai_api_key else (data.openai_api_key.strip() or get_openai_api_key())
    gemini_api_key = "" if data.delete_gemini_api_key else (data.gemini_api_key.strip() or get_gemini_api_key())
    claude_api_key = "" if data.delete_claude_api_key else (data.claude_api_key.strip() or get_claude_api_key())
    github_token = "" if data.delete_github_token else (data.github_token.strip() or get_github_token())

    if not models.get("trans_model", "").isprintable():
        raise HTTPException(400, "Invalid translation model name.")
    # Read the stored values here, after the last await, so a save from another window is not lost.
    import config as cfg
    update_system_settings(
        **{**_stored_model_settings(), **models},
        # get_ollama_host() may name an assigned inference server, which is not a stored setting.
        ollama_host=cfg.OLLAMA_HOST if data.ollama_host is None else data.ollama_host.strip(),
        openai_api_key=openai_api_key,
        gemini_api_key=gemini_api_key,
        claude_api_key=claude_api_key,
        github_token=github_token,
        openalex_mailto=get_openalex_mailto() if data.openalex_mailto is None else data.openalex_mailto.strip(),
        pdf_parser_engine=pdf_parser_engine,
    )

    # 고급 설정: 번역 프롬프트 템플릿 저장
    if data.translation_prompt_template is not None:
        if data.translation_prompt_editor is None:
            update_translation_prompt_template(data.translation_prompt_template)
        else:
            save_prompt_editor(data.translation_prompt_template or DEFAULT_PROMPT_TEMPLATE, data.translation_prompt_editor)

    if restart_needed:
        if venv_manager.is_packaged_desktop():
            return {
                "message": f"'{pdf_parser_engine}' 엔진 적용을 위해 앱을 재시작합니다. 진행 중인 번역이 중단될 수 있습니다.",
                "restarting": True,
                "restart_mode": "desktop_app",
            }

        import asyncio
        asyncio.create_task(_restart_server_process(get_project_root()))
        return {
            "message": f"'{pdf_parser_engine}' 엔진 적용을 위해 서버가 잠시 후 재시작됩니다. 진행 중인 번역이 중단될 수 있습니다.",
            "restarting": True,
            "restart_mode": "server",
        }

    return {"message": "시스템 설정이 성공적으로 변경되었습니다.", "restarting": False}


def _is_package_installed(module_name: str) -> bool:
    import importlib.util
    try:
        return importlib.util.find_spec(module_name) is not None
    except Exception:
        return False


def _is_package_installed_in_venv(venv_dir: str, module_name: str) -> bool:
    """marker/mineru는 이 프로세스가 지금 떠 있는 venv가 아니라 각자 정해진
    전용 venv에 설치되므로(venv_manager 참고), importlib으로는 확인할 수
    없다. 그 venv의 site-packages에 실제 패키지 디렉터리가 있는지 직접
    본다."""
    import glob

    if not venv_manager.is_venv_available(venv_dir):
        return False
    if sys.platform == "win32":
        site_packages_dirs = [os.path.join(venv_dir, "Lib", "site-packages")]
    else:
        site_packages_dirs = glob.glob(os.path.join(venv_dir, "lib", "python3.*", "site-packages"))
    return any(os.path.isdir(os.path.join(sp, module_name)) for sp in site_packages_dirs)


def _is_pdf_parser_installed(engine: str) -> bool:
    if venv_manager.is_packaged_desktop():
        return venv_manager.is_parser_installed(engine)
    if engine == "pdfplumber":
        return _is_package_installed("pdfplumber")
    venv_dir = (
        venv_manager.MINERU_VENV if engine == "mineru"
        else venv_manager.DEFAULT_VENV
    )
    return _is_package_installed_in_venv(venv_dir, engine)


@router.get("/settings/pdf-parsers")
async def get_pdf_parsers_info(current_user: str = Depends(require_admin_user)):
    current_engine = get_pdf_parser_engine()
    parsers = [
        {
            "id": "pymupdf",
            "name": "PyMuPDF (fitz)",
            "description": "기본 파서 - 초고속, 경량 (텍스트 중심 논문 추천)",
            "pros": "초고속 (몇 ms), 별도 설치 필요 없음",
            "cons": "2단 복잡 구조, 수식 텍스트 엉킴 발생 가능",
            "size_info": "기본 설치됨 (0 MB)",
            "installed": True,
            "install_package": None
        },
        {
            "id": "pdfplumber",
            "name": "pdfplumber",
            "description": "표(Table) 정밀 분석 및 위치 레이아웃 보존 파서",
            "pros": "표 구조 및 그래픽 좌표 추적 우수",
            "cons": "PyMuPDF보다 약간 느림",
            "size_info": "약 15 MB",
            "installed": _is_pdf_parser_installed("pdfplumber"),
            "install_package": "pdfplumber"
        },
        {
            "id": "marker",
            "name": "Marker (AI Markdown)",
            "description": "AI 딥러닝 논문 파서 (표, 2단 레이아웃 지원, 수식 LaTeX 변환은 OCR 필요)",
            "pros": "표와 2단 레이아웃 정밀 분석, 정교한 오버레이 크롭",
            "cons": "PyTorch/Vision 포함 (대용량), 처리 속도 느림",
            "size_info": "약 2.5 GB (PyTorch & Vision 모델 포함)",
            "installed": _is_pdf_parser_installed("marker"),
            "ocr_missing_tool": venv_manager.marker_ocr_missing_tool(),
            "install_package": "marker-pdf"
        },
        {
            "id": "mineru",
            "name": "MinerU",
            "description": "대규모 학술 서적 및 논문 레이아웃 분석 AI 파서",
            "pros": "정밀한 레이아웃/표/수식 세그멘테이션",
            "cons": "대용량 패키지, 높은 CPU/GPU 및 메모리 소모. marker와 의존성이 충돌해 격리된 환경에 별도 설치되며, 이 엔진으로 전환/이탈 시 서버 또는 데스크탑 앱이 재시작됩니다.",
            "size_info": "약 3.0 GB (전용 가상환경, Layout/Formula/OCR 모델 포함)",
            "installed": _is_pdf_parser_installed("mineru"),
            "install_package": "mineru[pipeline]"
        }
    ]
    return {
        "current_engine": current_engine,
        "parsers": parsers
    }


@router.get("/settings/install-pdf-parser")
async def install_pdf_parser_stream(
    parser_id: str,
    current_user: str = Depends(require_admin_user),
):
    import asyncio

    package = venv_manager.PARSER_PACKAGES.get(parser_id)
    if not package:
        raise HTTPException(status_code=400, detail="지원되지 않는 파서 엔진입니다.")
    pkg_name = package[0]

    # PyInstaller sidecar는 Python 인터프리터가 아니므로 -m venv/-m pip를
    # 실행할 수 없고, 앱 번들 내부 경로는 macOS/Windows에서 읽기 전용이다.
    # 데스크탑에서는 번들 pip 전용 모드로 sidecar를 다시 실행해 사용자 앱
    # 데이터 폴더에 엔진별 패키지를 설치한다. 일반 서버는 기존 venv를 쓴다.
    packaged_desktop = venv_manager.is_packaged_desktop()
    target_venv = (
        venv_manager.MINERU_VENV if parser_id == "mineru"
        else venv_manager.DEFAULT_VENV
    )

    async def event_stream():
        if packaged_desktop:
            install_dir = venv_manager.parser_packages_dir(parser_id)
            yield f"data: {json.dumps({'status': 'progress', 'line': f'사용자 앱 데이터 폴더에 {pkg_name} 설치를 시작합니다: {install_dir}'})}\n\n"
            cmd = venv_manager.parser_install_command(parser_id)
        else:
            if not venv_manager.is_venv_available(target_venv):
                yield f"data: {json.dumps({'status': 'progress', 'line': f'전용 가상환경을 새로 만듭니다: {target_venv}'})}\n\n"
                proc = await asyncio.create_subprocess_exec(
                    sys.executable, "-m", "venv", target_venv,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    stdin=asyncio.subprocess.DEVNULL,
                )
                async for text in _stream_subprocess_lines(proc):
                    yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
                await proc.wait()
                if proc.returncode != 0:
                    yield f"data: {json.dumps({'status': 'error', 'message': '가상환경 생성 실패'})}\n\n"
                    return

                requirements_path = os.path.join(
                    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                    "requirements.txt",
                )
                yield f"data: {json.dumps({'status': 'progress', 'line': '기본 의존성(requirements.txt) 설치 중...'})}\n\n"
                proc = await asyncio.create_subprocess_exec(
                    venv_manager.venv_python(target_venv), "-u", "-m", "pip",
                    "install", "-r", requirements_path,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    stdin=asyncio.subprocess.DEVNULL,
                )
                async for text in _stream_subprocess_lines(proc):
                    yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
                await proc.wait()
                if proc.returncode != 0:
                    yield f"data: {json.dumps({'status': 'error', 'message': '기본 의존성 설치 실패'})}\n\n"
                    return

            python_bin = venv_manager.venv_python(target_venv)
            yield f"data: {json.dumps({'status': 'progress', 'line': f'가상환경({python_bin})에 {pkg_name} 설치를 시작합니다...'})}\n\n"
            cmd = [python_bin, "-u", "-m", "pip", "install", pkg_name]

        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                stdin=asyncio.subprocess.DEVNULL,
            )
            async for text in _stream_subprocess_lines(proc):
                yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
            await proc.wait()
            if proc.returncode == 0 and (
                not packaged_desktop or venv_manager.is_parser_installed(parser_id)
            ):
                yield f"data: {json.dumps({'status': 'progress', 'line': '샘플 PDF로 모델 로딩과 파싱을 검증합니다. 최초 실행은 모델 다운로드로 오래 걸릴 수 있습니다.'})}\n\n"
                from services.reparse import validate_parser_runtime
                await asyncio.to_thread(validate_parser_runtime, parser_id)
                yield f"data: {json.dumps({'status': 'success', 'message': f'{pkg_name} 설치가 정상적으로 완료되었습니다.'})}\n\n"
            elif proc.returncode == 0:
                yield f"data: {json.dumps({'status': 'error', 'message': '설치 프로세스는 완료됐지만 패키지 검증에 실패했습니다.'})}\n\n"
            else:
                yield f"data: {json.dumps({'status': 'error', 'message': f'설치가 오류 코드 {proc.returncode}로 종료되었습니다.'})}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'status': 'error', 'message': f'설치 실행 중 오류가 발생했습니다: {str(e)}'})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )

@router.post("/settings/uninstall-pdf-parser")
async def uninstall_pdf_parser(
    request: Request,
    current_user: str = Depends(require_admin_user),
):
    import subprocess
    import config as cfg

    body = await request.json()
    parser_id = body.get("parser_id", "")
    package = venv_manager.PARSER_PACKAGES.get(parser_id)
    if not package:
        raise HTTPException(status_code=400, detail="지원되지 않는 파서 엔진입니다.")
    # pip install에는 extras가 필요하지만 uninstall은 배포 패키지 이름만
    # 받아야 한다 (예: mineru[pipeline] 설치, mineru 삭제).
    pkg_name = package[0].split("[", 1)[0]

    if venv_manager.is_packaged_desktop():
        try:
            venv_manager.uninstall_packaged_parser(parser_id)
        except FileNotFoundError:
            raise HTTPException(status_code=400, detail="설치되어 있지 않습니다.")
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"삭제 실패: {exc}")
    else:
        target_venv = (
            venv_manager.MINERU_VENV if parser_id == "mineru"
            else venv_manager.DEFAULT_VENV
        )
        if not venv_manager.is_venv_available(target_venv):
            raise HTTPException(status_code=400, detail="설치되어 있지 않습니다.")

        python_bin = venv_manager.venv_python(target_venv)
        result = subprocess.run(
            [python_bin, "-m", "pip", "uninstall", "-y", pkg_name],
            capture_output=True,
            text=True,
        )
        if result.returncode != 0:
            detail = result.stderr.strip() or result.stdout.strip()
            raise HTTPException(status_code=500, detail=f"삭제 실패: {detail}")

    # 삭제한 파서가 현재 엔진이면 pymupdf로 복귀
    from config import update_system_settings
    if cfg.PDF_PARSER_ENGINE == parser_id:
        update_system_settings(
            ollama_host=cfg.OLLAMA_HOST,
            trans_provider=cfg.TRANS_PROVIDER,
            trans_model=cfg.TRANS_MODEL,
            chat_provider=cfg.CHAT_PROVIDER,
            chat_model=cfg.CHAT_MODEL,
            default_ai_provider=cfg.DEFAULT_AI_PROVIDER,
            default_ai_model=cfg.DEFAULT_AI_MODEL,
            analysis_provider=cfg.ANALYSIS_PROVIDER,
            analysis_model=cfg.ANALYSIS_MODEL,
            library_provider=cfg.LIBRARY_PROVIDER,
            library_model=cfg.LIBRARY_MODEL,
            paper2code_provider=cfg.PAPER2CODE_PROVIDER,
            paper2code_model=cfg.PAPER2CODE_MODEL,
            whiteboard_provider=cfg.WHITEBOARD_PROVIDER,
            whiteboard_model=cfg.WHITEBOARD_MODEL,
            figure_provider=cfg.FIGURE_PROVIDER,
            figure_model=cfg.FIGURE_MODEL,
            openai_api_key=cfg.OPENAI_API_KEY,
            gemini_api_key=cfg.GEMINI_API_KEY,
            claude_api_key=cfg.CLAUDE_API_KEY,
            github_token=cfg.GITHUB_TOKEN,
            openalex_mailto=cfg.OPENALEX_MAILTO,
            pdf_parser_engine="pymupdf",
        )

    return {"status": "success", "message": f"{pkg_name} 패키지가 삭제되었습니다."}


@router.post("/settings/clear-pages-cache")
async def clear_pages_cache(current_user: str = Depends(require_admin_user)):
    """Clear extraction caches and adopt the selected engine with revision invalidation."""
    from services.reparse import reset_document_parser_cache
    from services.db import get_db
    from routers.upload import sessions
    from services.pdf_diagnostics import parser_identity
    engine, version = parser_identity()
    with get_db() as conn:
        doc_ids = [row["id"] for row in conn.execute("SELECT id FROM documents")]
    count = size = 0
    for doc_id in doc_ids:
        cleared, freed = await reset_document_parser_cache(doc_id, engine, version, sessions)
        count += cleared
        size += freed
    # Also remove orphaned extraction caches, which have no document row.
    from services.cache import clear_all_pages_cache, clear_all_images_cache
    for cleared, freed in (clear_all_pages_cache(), clear_all_images_cache()):
        count += cleared
        size += freed
    sessions.clear()
    return {"cleared_files": count, "freed_bytes": size}



@router.get("/settings/ollama-status")
async def ollama_status(current_user: str = Depends(require_admin_user)):
    """Ollama CLI가 이 서버에 설치되어 있는지, 설정된 호스트가 로컬인지 확인합니다."""
    installed = bool(find_ollama_binary())
    return {
        "installed": installed,
        "running": installed and (await check_ollama_health()).get("status") == "ok",
        "is_local": is_ollama_host_local(),
    }


@router.post("/settings/install-ollama")
async def install_ollama_stream(current_user: str = Depends(require_admin_user)):
    """이 서버의 운영체제에 맞는 방법으로 Ollama를 설치하고 진행 상황을 스트리밍합니다.
    Linux는 공식 설치 스크립트, macOS는 Homebrew(있는 경우), Windows는 공식 설치
    프로그램을 내려받아 무인 설치합니다. 원격 호스트를 가리키고 있거나 이미 설치된
    경우에는 실행하지 않습니다."""
    import asyncio
    import os
    import platform
    import shutil
    import tempfile

    system = platform.system()  # 'Linux' | 'Darwin' | 'Windows'

    async def event_stream():
        if not is_ollama_host_local():
            yield f"data: {json.dumps({'status': 'error', 'message': 'Ollama 호스트가 이 서버(localhost)가 아니어서 여기서 설치할 수 없습니다.'})}\n\n"
            return
        if find_ollama_binary():
            yield f"data: {json.dumps({'status': 'error', 'message': 'Ollama가 이미 설치되어 있습니다.'})}\n\n"
            return

        try:
            if system == "Linux":
                proc = await asyncio.create_subprocess_shell(
                    "curl -fsSL https://ollama.com/install.sh | sh",
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    # sudo가 비밀번호를 요구하면 무한 대기하지 않고 즉시 실패하도록 stdin을 막는다
                    stdin=asyncio.subprocess.DEVNULL,
                )
                async for text in _stream_subprocess_lines(proc):
                    yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
                await proc.wait()
                if proc.returncode == 0 and find_ollama_binary():
                    yield f"data: {json.dumps({'status': 'success'})}\n\n"
                else:
                    yield f"data: {json.dumps({'status': 'error', 'message': f'설치 스크립트가 오류 코드 {proc.returncode}로 종료되었습니다. sudo 권한이 필요할 수 있습니다.'})}\n\n"

            elif system == "Darwin":
                if not shutil.which("brew"):
                    yield f"data: {json.dumps({'status': 'error', 'message': 'Homebrew가 설치되어 있지 않아 이 서버에서 자동 설치할 수 없습니다. https://ollama.com/download/mac 에서 직접 다운로드해 설치해주세요.'})}\n\n"
                    return
                yield f"data: {json.dumps({'status': 'progress', 'line': 'Homebrew로 Ollama를 설치합니다 (brew install ollama)...'})}\n\n"
                proc = await asyncio.create_subprocess_shell(
                    "brew install ollama",
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    stdin=asyncio.subprocess.DEVNULL,
                )
                async for text in _stream_subprocess_lines(proc):
                    yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
                await proc.wait()
                if proc.returncode == 0 and find_ollama_binary():
                    yield f"data: {json.dumps({'status': 'success'})}\n\n"
                else:
                    yield f"data: {json.dumps({'status': 'error', 'message': f'brew install이 오류 코드 {proc.returncode}로 종료되었습니다.'})}\n\n"

            elif system == "Windows":
                yield f"data: {json.dumps({'status': 'progress', 'line': 'Ollama 설치 프로그램을 다운로드합니다...'})}\n\n"
                installer_path = os.path.join(tempfile.gettempdir(), "OllamaSetup.exe")
                try:
                    async with httpx.AsyncClient(timeout=180.0, follow_redirects=True) as client:
                        async with client.stream("GET", "https://ollama.com/download/OllamaSetup.exe") as resp:
                            resp.raise_for_status()
                            with open(installer_path, "wb") as f:
                                async for chunk in resp.aiter_bytes():
                                    f.write(chunk)
                except Exception as e:
                    yield f"data: {json.dumps({'status': 'error', 'message': f'설치 프로그램 다운로드 실패: {e}. https://ollama.com/download/windows 에서 직접 다운로드해주세요.'})}\n\n"
                    return

                yield f"data: {json.dumps({'status': 'progress', 'line': '다운로드 완료. 자동으로 설치를 진행합니다...'})}\n\n"
                proc = await asyncio.create_subprocess_exec(
                    installer_path, "/VERYSILENT", "/NORESTART",
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    stdin=asyncio.subprocess.DEVNULL,
                )
                async for text in _stream_subprocess_lines(proc):
                    yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
                await proc.wait()
                if proc.returncode == 0 and find_ollama_binary():
                    yield f"data: {json.dumps({'status': 'success'})}\n\n"
                else:
                    yield f"data: {json.dumps({'status': 'error', 'message': f'설치 프로그램이 종료 코드 {proc.returncode}로 끝났습니다. https://ollama.com/download/windows 에서 직접 설치해주세요.'})}\n\n"
            else:
                yield f"data: {json.dumps({'status': 'error', 'message': f'지원하지 않는 운영체제({system})입니다. https://ollama.com/download 에서 직접 설치해주세요.'})}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'status': 'error', 'message': str(e)})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        }
    )


def _make_native_cli_install_endpoint(
    unix_install_url: str,
    windows_install_url: str,
    path_getter,
    already_installed_message: str,
    windows_installer_filename: str = None,
    path_aliases: tuple = (),
    exit_error_message: str = "설치가 오류 코드 {returncode}로 종료되었습니다.",
):
    """공식 Unix/Windows 네이티브 설치 스크립트용 SSE endpoint factory.

    예전에는 `npm install -g <package>`를 썼는데, macOS 공식 Node.js
    설치본은 npm 전역 prefix(/usr/local/lib/node_modules)가 root 소유라
    sudo 없이 실행하면 EACCES(permission denied)로 실패했다(실제로
    재현됨). 두 CLI 모두 Node.js가 전혀 필요 없는 공식 네이티브 바이너리
    설치 스크립트를 제공하므로(Antigravity와 동일한 배포 방식), npm을
    아예 거치지 않는 이 방식으로 바꿔 문제를 원천적으로 피한다. 각
    설치 스크립트가 자체적으로 셸 rc 파일(.zprofile/.bashrc 등)이나
    Windows 사용자 PATH에 설치 위치를 등록한다.
    """
    async def stream(current_user: str = Depends(require_admin_user)):
        import asyncio
        import os
        import platform
        import shutil

        system = platform.system()  # 'Linux' | 'Darwin' | 'Windows'

        async def event_stream():
            def is_installed():
                cli_path = path_getter()
                return (
                    os.path.exists(cli_path)
                    or shutil.which(cli_path)
                    or any(shutil.which(alias) for alias in path_aliases)
                )

            if is_installed():
                yield f"data: {json.dumps({'status': 'error', 'message': already_installed_message})}\n\n"
                return

            installer_path = None
            try:
                if system == "Windows" and windows_installer_filename:
                    # Antigravity install.cmd는 셸 문자열로 조립하지 않는다. 파일로
                    # 직접 받은 뒤 안전한 argv로 실행해야 &, |, 따옴표가 스크립트
                    # 인자로 새는 과거 Windows escaping 문제가 재발하지 않는다.
                    import tempfile
                    from config import windows_safe_exec_args

                    yield f"data: {json.dumps({'status': 'progress', 'line': 'Antigravity 설치 스크립트를 다운로드합니다...'})}\n\n"
                    installer_path = os.path.join(tempfile.gettempdir(), windows_installer_filename)
                    try:
                        async with httpx.AsyncClient(timeout=60.0, follow_redirects=True) as client:
                            async with client.stream("GET", windows_install_url) as resp:
                                resp.raise_for_status()
                                with open(installer_path, "wb") as installer_file:
                                    async for chunk in resp.aiter_bytes():
                                        installer_file.write(chunk)
                    except Exception as e:
                        yield f"data: {json.dumps({'status': 'error', 'message': f'설치 스크립트 다운로드 실패: {e}'})}\n\n"
                        return

                    yield f"data: {json.dumps({'status': 'progress', 'line': '다운로드 완료. 설치를 진행합니다...'})}\n\n"
                    proc = await asyncio.create_subprocess_exec(
                        *windows_safe_exec_args([installer_path]),
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.STDOUT,
                        stdin=asyncio.subprocess.DEVNULL,
                    )
                elif system == "Windows":
                    # PowerShell 명령을 별도 argv 원소로 넘겨 create_subprocess_exec로
                    # 실행한다 - 셸 문자열 하나로 조립해 create_subprocess_shell에
                    # 넘기면 Windows에서 cmd /c "..."로 한 번 더 감싸이면서 명령 안의
                    # 큰따옴표와 중첩되어 명령 경계가 깨지는 문제(Antigravity Windows
                    # 설치에서 이미 겪은 것과 같은 부류)를 새로 만들 위험이 있다.
                    proc = await asyncio.create_subprocess_exec(
                        "powershell", "-NoProfile", "-ExecutionPolicy", "ByPass", "-Command",
                        f"irm {windows_install_url} | iex",
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.STDOUT,
                        stdin=asyncio.subprocess.DEVNULL,
                    )
                else:
                    proc = await asyncio.create_subprocess_shell(
                        f"curl -fsSL {unix_install_url} | bash",
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.STDOUT,
                        stdin=asyncio.subprocess.DEVNULL,
                    )
                async for text in _stream_subprocess_lines(proc):
                    yield f"data: {json.dumps({'status': 'progress', 'line': text})}\n\n"
                await proc.wait()

                if proc.returncode == 0 and is_installed():
                    yield f"data: {json.dumps({'status': 'success'})}\n\n"
                else:
                    message = exit_error_message.format(returncode=proc.returncode)
                    yield f"data: {json.dumps({'status': 'error', 'message': message})}\n\n"
            except Exception as e:
                yield f"data: {json.dumps({'status': 'error', 'message': str(e)})}\n\n"
            finally:
                if installer_path:
                    try:
                        os.remove(installer_path)
                    except OSError:
                        pass

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
                "Connection": "keep-alive",
            }
        )

    return stream


router.add_api_route(
    "/settings/install-claude-code",
    _make_native_cli_install_endpoint(
        "https://claude.ai/install.sh",
        "https://claude.ai/install.ps1",
        get_claude_code_path,
        "Claude Code CLI가 이미 설치되어 있습니다.",
    ),
    methods=["POST"],
)

router.add_api_route(
    "/settings/install-codex",
    _make_native_cli_install_endpoint(
        "https://chatgpt.com/codex/install.sh",
        "https://chatgpt.com/codex/install.ps1",
        get_codex_path,
        "Codex CLI가 이미 설치되어 있습니다.",
    ),
    methods=["POST"],
)


router.add_api_route(
    "/settings/install-antigravity",
    _make_native_cli_install_endpoint(
        "https://antigravity.google/cli/install.sh",
        "https://antigravity.google/cli/install.cmd",
        get_agy_path,
        "Antigravity CLI가 이미 설치되어 있습니다.",
        windows_installer_filename="antigravity_install.cmd",
        path_aliases=("agy",),
        exit_error_message="설치 스크립트가 오류 코드 {returncode}로 종료되었습니다.",
    ),
    methods=["POST"],
)


@router.get("/settings/pull-model")
async def pull_model_stream(model_name: str, current_user: str = Depends(require_admin_user)):
    """Ollama 서버에 새로운 모델 다운로드를 요청하고 진행 상황을 스트리밍합니다."""
    model_name = model_name.strip()
    if not model_name:
        raise HTTPException(status_code=400, detail="모델명을 입력해주세요.")
        
    async def event_stream():
        payload = {"name": model_name, "stream": True}
        try:
            # Ollama API에 스트리밍 요청 발송
            async with httpx.AsyncClient(timeout=httpx.Timeout(600.0, connect=10.0)) as client:
                async with client.stream(
                    "POST",
                    f"{get_ollama_host()}/api/pull",
                    json=payload
                ) as response:
                    if response.status_code != 200:
                        yield f"data: {json.dumps({'status': 'error', 'message': 'Ollama 서버 응답 에러'})}\n\n"
                        return
                        
                    async for line in response.aiter_lines():
                        if not line.strip():
                            continue
                        yield f"data: {line.strip()}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'status': 'error', 'message': str(e)})}\n\n"
            
    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        }
    )


class DeleteModelRequest(BaseModel):
    model_name: str


@router.delete("/settings/delete-model")
async def delete_model(data: DeleteModelRequest, current_user: str = Depends(require_admin_user)):
    """Ollama 서버에서 설치된 모델을 삭제합니다."""
    model_name = data.model_name.strip()
    if not model_name:
        raise HTTPException(status_code=400, detail="모델명을 입력해주세요.")
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.request(
                "DELETE",
                f"{get_ollama_host()}/api/delete",
                json={"name": model_name}
            )
            if resp.status_code != 200:
                detail = resp.text
                try:
                    err_json = resp.json()
                    if "error" in err_json:
                        detail = err_json["error"]
                except Exception:
                    pass
                raise HTTPException(status_code=resp.status_code, detail=f"Ollama 모델 삭제 실패: {detail}")
            return {"status": "success", "message": f"모델 '{model_name}'이(가) 삭제되었습니다."}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Ollama 모델 삭제 중 오류 발생: {str(e)}")



import uuid as _uuid

SERVER_BOOT_ID = _uuid.uuid4().hex
_system_update_in_progress = False
_last_system_update_result: dict | None = None


def is_git_system_update_supported() -> bool:
    """현재 실행 환경이 웹 Git 기반 자동 업데이트(/settings/update)를 지원하는지 반환한다.

    Docker 이미지(git/.git 미포함), PyInstaller 번들, 읽기 전용 Lab 러너 배포에서는
    git pull + npm build 방식 업데이트가 불가능하므로 프론트에서 섹션을 숨길 수 있게 한다.
    """
    import shutil
    if getattr(sys, "frozen", False):
        return False
    if os.getenv("EASYPAPER_LAB_RUNNER_SOCKET"):
        return False
    if not os.path.exists(os.path.join(get_project_root(), ".git")):
        return False
    return shutil.which("git") is not None


def _build_git_subprocess_env(project_dir: str) -> dict:
    """HTTPS 자격증명 만료 시 무한 프롬프트 대기를 막고, 소유자 불일치 저장소에서도
    안전하게 동작하도록 Git 전용 환경변수를 구성한다."""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        existing_count = int(env.get("GIT_CONFIG_COUNT", "0"))
    except ValueError:
        existing_count = 0
    env[f"GIT_CONFIG_KEY_{existing_count}"] = "safe.directory"
    env[f"GIT_CONFIG_VALUE_{existing_count}"] = project_dir
    env["GIT_CONFIG_COUNT"] = str(existing_count + 1)
    return env


def _is_running_under_systemd() -> bool:
    """이 프로세스가 systemd 유닛으로 실행 중인지 확인합니다.

    systemd는 v232부터 자신이 띄운 모든 프로세스에 유닛 실행마다 고유한
    INVOCATION_ID 환경변수를 심어준다 - 이 프로젝트의 easypaper.service도
    ExecStart로 직접 python main.py를 실행하므로 이 값이 신뢰할 수 있는
    판별 근거가 된다.
    """
    import os
    return bool(os.environ.get("INVOCATION_ID"))


def _is_in_systemd_service_cgroup() -> bool:
    """현재 프로세스가 실제로 systemd .service 유닛 cgroup 소속인지 확인한다."""
    try:
        with open("/proc/self/cgroup", "r", encoding="utf-8") as f:
            return any(line.strip().endswith(".service") for line in f)
    except OSError:
        return False


async def _restart_server_process(project_dir: str):
    """서버를 재시작합니다. Linux에서 systemd로 실행 중이면 systemctl로, 그 외의
    모든 경우(Windows/macOS, 또는 scripts/sh/start.sh·scripts\\bat\\start.bat로
    터미널에서 직접 실행한 Linux)에는 스스로 새 프로세스를 미리 띄워두고
    자신은 종료하는 방식으로 재시작합니다.

    예전에는 `sudo systemctl restart easypaper`만 무조건 실행했는데, 이는
    Linux + systemd 조합에서만 동작하는 명령이다. Windows에는 systemctl/sudo
    자체가 없고, macOS는 systemd가 없어 커맨드 자체가 즉시 실패한다. 게다가
    이 호출은 "쏘고 잊는"(fire-and-forget) 백그라운드 태스크라 실패해도
    사용자에게는 "업데이트 성공"이라고 응답이 나간 뒤라 아무도 알아채지
    못하고, 실제로는 서버가 예전 코드로 계속 돌아가는 상태로 남았다.
    """
    import asyncio
    import os
    import platform
    import shutil
    import subprocess
    import sys
    from config import get_app_port

    await asyncio.sleep(1.0)

    if platform.system() == "Linux" and _is_running_under_systemd() and shutil.which("systemctl"):
        try:
            proc = await asyncio.create_subprocess_exec(
                "sudo", "-n", "systemctl", "restart", "easypaper",
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            _, stderr = await proc.communicate()
            if proc.returncode == 0:
                return
            err_msg = stderr.decode("utf-8", errors="replace").strip()
            print(
                f"[system_update] sudo systemctl restart 실패(code={proc.returncode}), 대체 재시작 시도: {err_msg}",
                flush=True,
            )
        except Exception as e:
            print(f"[system_update] systemctl restart 실패, 대체 재시작 시도: {e}", flush=True)

        # 실제 systemd .service 유닛(Restart=always/on-failure) 소속인데 sudo만 실패한
        # 경우, 비정상 종료 코드로 프로세스를 종료해 systemd가 유닛 환경변수를 유지한 채
        # 다시 띄우도록 한다.
        if _is_in_systemd_service_cgroup():
            os._exit(1)
            return

    # systemd가 아닌 환경 - 이전 프로세스의 포트가 실제로 닫힐 때까지 대기한 뒤 새
    # 프로세스를 띄운다. Windows DETACHED_PROCESS에서 부모 콘솔 종료 후 표준 핸들
    # 오류([WinError 6])가 발생하지 않도록 DEVNULL로 분리한다.
    backend_dir = os.path.join(project_dir, "backend")
    python_exe = sys.executable
    app_port = int(get_app_port())
    delay_launch_script = (
        "import socket, subprocess, time\n"
        "time.sleep(0.8)\n"
        "for _ in range(40):\n"
        "    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:\n"
        "        s.settimeout(0.2)\n"
        f"        if s.connect_ex(('127.0.0.1', {app_port})) != 0:\n"
        "            break\n"
        "    time.sleep(0.25)\n"
        f"subprocess.Popen([{python_exe!r}, 'main.py'], cwd={backend_dir!r}, "
        "stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)\n"
    )

    popen_kwargs = {
        "cwd": backend_dir,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if platform.system() == "Windows":
        popen_kwargs["creationflags"] = (
            subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        )
    else:
        popen_kwargs["start_new_session"] = True

    try:
        subprocess.Popen([python_exe, "-c", delay_launch_script], **popen_kwargs)
    except Exception as e:
        print(f"[system_update] 자체 재시작 프로세스 실행 실패: {e}", flush=True)
        return

    await asyncio.sleep(0.3)
    # 새 프로세스가 이미 대기 중이므로, 현재 프로세스는 정리 절차 없이 즉시
    # 종료해 리스닝 중인 포트를 최대한 빨리 비워준다.
    os._exit(0)


def _is_git_commit_sha(value: str) -> bool:
    return (
        isinstance(value, str)
        and 7 <= len(value) <= 40
        and all(ch in "0123456789abcdef" for ch in value.lower())
    )


def _read_frontend_build_commit(marker_path: str) -> str | None:
    try:
        with open(marker_path, "r", encoding="utf-8") as f:
            sha = f.read().strip()
        return sha if _is_git_commit_sha(sha) else None
    except OSError:
        return None


def _swap_frontend_dist_atomically(staging_dir: str, dist_dir: str, frontend_dir: str) -> None:
    """스테이징 디렉터리(.dist-staging)에 완성된 빌드 산출물을 기존 dist와 원자적으로 교체한다.
    교체 실패 시 백업해둔 기존 dist를 복원해 서비스 화면이 깨지지 않도록 보장한다."""
    import shutil

    backup_dir = os.path.join(frontend_dir, ".dist-prev")
    shutil.rmtree(backup_dir, ignore_errors=True)
    had_existing_dist = os.path.exists(dist_dir)
    if had_existing_dist:
        os.replace(dist_dir, backup_dir)
    try:
        os.replace(staging_dir, dist_dir)
    except BaseException:
        if had_existing_dist and os.path.exists(backup_dir) and not os.path.exists(dist_dir):
            os.replace(backup_dir, dist_dir)
        raise
    shutil.rmtree(backup_dir, ignore_errors=True)


@router.get("/settings/update-status")
async def get_system_update_status(current_user: str = Depends(require_admin_user)):
    """진행 중인 웹 시스템 업데이트 상태와 마지막 결과, 현재 서버 부팅 ID를 반환합니다."""
    return {
        "in_progress": _system_update_in_progress,
        "last_result": _last_system_update_result,
        "boot_id": SERVER_BOOT_ID,
    }


@router.post("/settings/update")
async def system_update(current_user: str = Depends(require_admin_user)):
    """깃허브 최신 커밋을 풀(pull) 받고, 의존성 및 프론트엔드를 원자적으로 빌드한 뒤 서버를 재기동합니다."""
    import asyncio
    import os
    import shutil
    import subprocess
    import sys
    from config import get_npm_exec_env, windows_safe_exec_args
    from services.update_checker import FRONTEND_BUILD_COMMIT_FILENAME

    global _system_update_in_progress, _last_system_update_result

    if _system_update_in_progress:
        return {
            "ok": False,
            "in_progress": True,
            "boot_id": SERVER_BOOT_ID,
            "message": "이미 시스템 업데이트가 진행 중입니다. 잠시만 기다려주세요.",
        }

    async def _exec_step(args: list[str], *, cwd: str, env: dict | None = None) -> tuple[int, str, str]:
        kwargs = {
            "cwd": cwd,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
        }
        if env is not None:
            kwargs["env"] = env
        proc = await asyncio.create_subprocess_exec(*args, **kwargs)
        stdout, stderr = await proc.communicate()
        return (
            proc.returncode,
            stdout.decode("utf-8", errors="replace"),
            stderr.decode("utf-8", errors="replace"),
        )

    async def _perform_update() -> dict:
        global _system_update_in_progress, _last_system_update_result
        _system_update_in_progress = True
        try:
            project_dir = get_project_root()
            git_env = _build_git_subprocess_env(project_dir)

            try:
                status_rc, status_out, _ = await _exec_step(
                    ["git", "status", "--porcelain", "--untracked-files=no"],
                    cwd=project_dir,
                    env=git_env,
                )
            except FileNotFoundError:
                res = {
                    "ok": False,
                    "boot_id": SERVER_BOOT_ID,
                    "message": (
                        "이 배포 환경에서는 Git을 찾을 수 없어 자동 업데이트를 실행할 수 없습니다. "
                        "Docker 이미지 재배포 또는 배포 스크립트를 이용해 업데이트해주세요."
                    ),
                }
                _last_system_update_result = res
                return res

            dirty_paths = [
                line[3:].strip().replace("\\", "/")
                for line in status_out.splitlines()
                if len(line) > 3
            ]
            # 과거 npm install 실행으로 frontend/package-lock.json만 단독 변경된 경우
            # 다음 릴리스 git pull이 충돌하지 않도록 자동 복원한다.
            if status_rc == 0 and dirty_paths == ["frontend/package-lock.json"]:
                await _exec_step(
                    ["git", "checkout", "--", "frontend/package-lock.json"],
                    cwd=project_dir,
                    env=git_env,
                )
                dirty_paths = []

            was_clean = status_rc == 0 and len(dirty_paths) == 0

            prev_rc, prev_out, _ = await _exec_step(
                ["git", "rev-parse", "HEAD"],
                cwd=project_dir,
                env=git_env,
            )
            prev_head = prev_out.strip() if prev_rc == 0 and _is_git_commit_sha(prev_out.strip()) else None

            # 1. git pull origin main
            pull_rc, pull_output, pull_stderr = await _exec_step(
                ["git", "pull", "origin", "main"],
                cwd=project_dir,
                env=git_env,
            )
            if pull_rc != 0:
                res = {
                    "ok": False,
                    "boot_id": SERVER_BOOT_ID,
                    "message": f"Git pull 실패: {(pull_stderr or pull_output).strip()}",
                }
                _last_system_update_result = res
                return res

            new_rc, new_out, _ = await _exec_step(
                ["git", "rev-parse", "HEAD"],
                cwd=project_dir,
                env=git_env,
            )
            new_head = new_out.strip() if new_rc == 0 and _is_git_commit_sha(new_out.strip()) else None
            head_changed = bool(prev_head and new_head and prev_head != new_head)

            changed_files: set[str] | None = None
            if head_changed:
                diff_rc, diff_out, _ = await _exec_step(
                    ["git", "diff", "--name-only", prev_head, new_head],
                    cwd=project_dir,
                    env=git_env,
                )
                if diff_rc == 0:
                    changed_files = {
                        line.strip().replace("\\", "/")
                        for line in diff_out.splitlines()
                        if line.strip()
                    }

            async def _rollback_git_if_needed():
                if was_clean and head_changed and prev_head:
                    try:
                        await _exec_step(
                            ["git", "reset", "--hard", prev_head],
                            cwd=project_dir,
                            env=git_env,
                        )
                    except Exception as rollback_err:
                        print(f"[system_update] 빌드 실패 후 Git 롤백 실패({prev_head}): {rollback_err}", flush=True)

            # 2. backend/requirements.txt 변경 시 파이썬 의존성 설치
            #    MinerU(.venv-mineru) 활성 상태에서는 서비스 진입점인 기본 .venv도 함께 갱신한다.
            backend_dir = os.path.join(project_dir, "backend")
            requirements_path = os.path.join(backend_dir, "requirements.txt")
            if (
                not getattr(sys, "frozen", False)
                and head_changed
                and os.path.isfile(requirements_path)
                and (changed_files is None or "backend/requirements.txt" in changed_files)
            ):
                from venv_manager import venv_python

                python_targets: list[str] = []
                default_venv_py = venv_python(os.path.join(backend_dir, ".venv"))
                if os.path.isfile(default_venv_py):
                    python_targets.append(default_venv_py)
                if not any(os.path.realpath(p) == os.path.realpath(sys.executable) for p in python_targets):
                    python_targets.append(sys.executable)

                for py_bin in python_targets:
                    pip_rc, pip_out, pip_err = await _exec_step(
                        [py_bin, "-m", "pip", "install", "-r", "requirements.txt"],
                        cwd=backend_dir,
                    )
                    if pip_rc != 0:
                        await _rollback_git_if_needed()
                        res = {
                            "ok": False,
                            "boot_id": SERVER_BOOT_ID,
                            "message": f"백엔드 의존성 설치 실패: {(pip_err or pip_out).strip()}",
                        }
                        _last_system_update_result = res
                        return res

            # 3. 새 커밋이 반영되었거나, 이전 빌드 산출물(dist)이 현재 HEAD와 일치하지 않으면
            #    임시 디렉터리(.dist-staging)에 먼저 빌드한 뒤 성공 시에만 dist와 교체한다.
            frontend_dir = os.path.join(project_dir, "frontend")
            if os.path.exists(frontend_dir):
                dist_dir = os.path.join(frontend_dir, "dist")
                dist_index = os.path.join(dist_dir, "index.html")
                build_marker = os.path.join(dist_dir, FRONTEND_BUILD_COMMIT_FILENAME)
                built_commit = _read_frontend_build_commit(build_marker)

                pull_reported_changes = (
                    "Already up-to-date" not in pull_output
                    and "Already up to date" not in pull_output
                )
                dist_out_of_sync = (
                    not os.path.isfile(dist_index)
                    or (new_head is not None and built_commit != new_head)
                )

                if pull_reported_changes or head_changed or dist_out_of_sync:
                    npm_bin, npm_env = get_npm_exec_env()
                    npm_cmd = npm_bin or "npm"

                    package_json = os.path.join(frontend_dir, "package.json")
                    package_lock = os.path.join(frontend_dir, "package-lock.json")
                    node_modules_dir = os.path.join(frontend_dir, "node_modules")
                    frontend_deps_changed = head_changed and (
                        changed_files is None
                        or bool(changed_files & {"frontend/package.json", "frontend/package-lock.json"})
                    )
                    staging_rel = ".dist-staging"
                    staging_dir = os.path.join(frontend_dir, staging_rel)
                    shutil.rmtree(staging_dir, ignore_errors=True)

                    try:
                        if os.path.isfile(package_json) and (not os.path.isdir(node_modules_dir) or frontend_deps_changed):
                            # package-lock.json이 있으면 npm ci를 사용해 lockfile 로컬 오염을 방지한다.
                            install_subcmd = (
                                ["ci", "--no-audit", "--no-fund"]
                                if os.path.isfile(package_lock)
                                else ["install", "--no-audit", "--no-fund"]
                            )
                            install_rc, install_out, install_err = await _exec_step(
                                windows_safe_exec_args([npm_cmd, *install_subcmd]),
                                cwd=frontend_dir,
                                env=npm_env,
                            )
                            if install_rc != 0:
                                await _rollback_git_if_needed()
                                res = {
                                    "ok": False,
                                    "boot_id": SERVER_BOOT_ID,
                                    "message": f"프론트엔드 패키지 설치 실패: {(install_err or install_out).strip()}",
                                }
                                _last_system_update_result = res
                                return res

                        build_rc, build_out, build_err = await _exec_step(
                            windows_safe_exec_args([npm_cmd, "run", "build", "--", "--outDir", staging_rel]),
                            cwd=frontend_dir,
                            env=npm_env,
                        )
                    except FileNotFoundError:
                        shutil.rmtree(staging_dir, ignore_errors=True)
                        await _rollback_git_if_needed()
                        res = {
                            "ok": False,
                            "boot_id": SERVER_BOOT_ID,
                            "message": (
                                "프론트엔드 빌드에 필요한 npm(Node.js)을 찾을 수 없습니다. "
                                "서버에 Node.js/npm이 설치되어 있는지 확인해주세요."
                            ),
                        }
                        _last_system_update_result = res
                        return res

                    if build_rc != 0:
                        shutil.rmtree(staging_dir, ignore_errors=True)
                        await _rollback_git_if_needed()
                        res = {
                            "ok": False,
                            "boot_id": SERVER_BOOT_ID,
                            "message": f"프론트엔드 빌드 실패: {(build_err or build_out).strip()}",
                        }
                        _last_system_update_result = res
                        return res

                    if os.path.isdir(staging_dir):
                        if new_head:
                            try:
                                with open(os.path.join(staging_dir, FRONTEND_BUILD_COMMIT_FILENAME), "w", encoding="utf-8") as f:
                                    f.write(f"{new_head}\n")
                            except OSError as marker_err:
                                print(f"[system_update] 스테이징 빌드 마커 기록 실패: {marker_err}", flush=True)
                        _swap_frontend_dist_atomically(staging_dir, dist_dir, frontend_dir)
                    elif new_head and os.path.isdir(dist_dir):
                        try:
                            with open(build_marker, "w", encoding="utf-8") as f:
                                f.write(f"{new_head}\n")
                        except OSError as marker_err:
                            print(f"[system_update] 빌드 커밋 마커 기록 실패: {marker_err}", flush=True)

            # 4. 비동기로 1초 후에 서버 재시작 (OS/실행 방식에 맞춰 자동 판단)
            asyncio.create_task(_restart_server_process(project_dir))

            res = {
                "ok": True,
                "boot_id": SERVER_BOOT_ID,
                "message": "업데이트가 성공적으로 적용되었습니다. 서버가 1초 후에 재시작됩니다.",
                "output": pull_output,
            }
            _last_system_update_result = res
            return res

        except Exception as e:
            res = {
                "ok": False,
                "boot_id": SERVER_BOOT_ID,
                "message": f"업데이트 중 알 수 없는 오류 발생: {str(e)}",
            }
            _last_system_update_result = res
            return res
        finally:
            _system_update_in_progress = False

    # 리버스 프록시(Nginx 60초 타임아웃 등)가 중간에 클라이언트 연결을 끊더라도
    # 진행 중인 업데이트·원자적 dist 교체·재기동 태스크가 중간에 취소되지 않도록 보호한다.
    return await asyncio.shield(_perform_update())


class UpdateCheckConfigRequest(BaseModel):
    interval: str


@router.get("/settings/update-check-config")
async def get_update_check_config_endpoint(current_user: str = Depends(require_admin_user)):
    """자동 업데이트 확인 주기 설정과 마지막 확인 시각을 반환합니다."""
    from services.update_checker import get_update_check_config
    return get_update_check_config()


@router.post("/settings/update-check-config")
async def set_update_check_config_endpoint(
    data: UpdateCheckConfigRequest,
    current_user: str = Depends(require_admin_user)
):
    """자동 업데이트 확인 주기를 저장합니다 (daily/weekly/never)."""
    from services.update_checker import set_update_check_interval
    try:
        return set_update_check_interval(data.interval)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


def _resolve_request_locale(request: Request, locale: str | None = None) -> str | None:
    if locale and locale.strip():
        return locale.strip()
    accept_lang = request.headers.get("accept-language", "").strip()
    if not accept_lang:
        return None
    primary = accept_lang.split(",", 1)[0].split(";", 1)[0].strip()
    return primary or None


@router.get("/settings/update-check")
async def check_for_update_endpoint(
    request: Request,
    locale: str | None = None,
    current_user: str = Depends(require_admin_user),
):
    """원격 저장소를 확인해 새 버전이 있는지, 있다면 변경 로그와 개발자 코멘트를 반환합니다."""
    from services.update_checker import check_for_update
    return await check_for_update(locale=_resolve_request_locale(request, locale))


@router.get("/settings/post-update-notice")
async def post_update_notice_endpoint(
    request: Request,
    locale: str | None = None,
    current_user: str = Depends(require_admin_user),
):
    """직전 재시작으로 버전이 바뀌었다면(방금 업데이트 완료) 1회에 한해 안내 정보를 반환합니다."""
    from services.update_checker import get_post_update_notice
    return await get_post_update_notice(locale=_resolve_request_locale(request, locale))


@router.get("/settings/update-developer-comment")
async def get_update_developer_comment_endpoint(
    request: Request,
    locale: str | None = None,
    from_version: str | None = None,
    to_version: str | None = None,
    version: str | None = None,
    current_user: str = Depends(get_current_user),
):
    """업데이트 다이얼로그 하단에 표시할 원격 버전별 개발자 코멘트를 조회합니다.

    Tauri 데스크탑 앱은 CSP로 외부 도메인 직접 요청이 제한되어 있으므로,
    로컬 백엔드를 경유해 GitHub Gist 등의 원격 코멘트를 안전하게 받아옵니다.
    """
    from services.update_checker import fetch_developer_comments, format_developer_comments

    comments = await fetch_developer_comments(
        locale=_resolve_request_locale(request, locale),
        from_version=from_version,
        to_version=to_version or version,
    )
    return {
        "comment": format_developer_comments(comments),
        "comments": comments,
    }


@router.get("/settings/changelog")
async def get_full_changelog(current_user: str = Depends(require_admin_user)):
    """현재 버전과 저장소 커밋에서 자동 생성한 변경 이력을 반환합니다.

    Git 메타데이터가 없는 PyInstaller 배포본에서는 빌드에 포함된
    CHANGELOG.md를 대신 사용한다.
    """
    import os
    import sys
    from services.update_checker import (
        get_current_version,
        get_current_version_date,
        get_repository_changelog_markdown,
    )

    version, version_date, generated_content = await asyncio.gather(
        get_current_version(), get_current_version_date(), get_repository_changelog_markdown(),
    )
    if generated_content:
        return {"version": version, "version_date": version_date, "content": generated_content}

    candidates = [os.path.join(get_project_root(), "CHANGELOG.md")]
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        candidates.append(os.path.join(sys._MEIPASS, "CHANGELOG.md"))
    changelog_path = next((path for path in candidates if os.path.isfile(path)), None)
    if changelog_path is None:
        return {"version": version, "version_date": version_date, "content": ""}
    with open(changelog_path, "r", encoding="utf-8") as f:
        return {"version": version, "version_date": version_date, "content": f.read()}



class PromptPreviewRequest(BaseModel):
    uiLocale: str = "en"
    template: str
    sourceLang: str = "auto"
    targetLang: str = "ko"
    style: str = "academic"
    ignoreMath: bool = False
    ignoreTable: bool = True
    ignoreRefs: bool = False
    documentMode: str = "research"
    documentType: str = "research_paper"


@router.post("/settings/prompt-preview")
async def preview_prompt(data: PromptPreviewRequest, current_user: str = Depends(get_current_user)):
    from services.document_policy import build_translation_policy
    from services.llm_client import build_translation_prompt
    prompt = build_translation_prompt(
        "The model reduced the error rate by 12%.", data.sourceLang, data.targetLang, data.style,
        build_translation_policy(data.documentMode, data.documentType), ignore_math=data.ignoreMath,
        ignore_table=data.ignoreTable, ignore_refs=data.ignoreRefs, doc_title="모델 평가" if data.uiLocale == "ko" else "Model evaluation",
        template=data.template, preview_locale=data.uiLocale,
    )
    return {"prompt": prompt}


@router.get('/settings/vllm')
async def onboarding_vllm_status(user: str = Depends(require_admin_user)):
    from services.onboarding_vllm import snapshot
    return snapshot()


class SetupModel(BaseModel):
    model: str


@router.post('/settings/vllm')
async def onboarding_install_vllm(data: SetupModel, user: str = Depends(require_admin_user)):
    from services.onboarding_vllm import start
    return await start(data.model)


class TranslationSetup(SetupModel):
    provider: str
    server_id: str = ''


@router.put('/settings/translation-model')
async def onboarding_translation_settings(data: TranslationSetup, user: str = Depends(require_admin_user)):
    from config import update_translation_settings
    from services import lab, inference_servers
    if lab.selection():
        raise HTTPException(409, 'Use the model assigned in personal or lab settings.')
    if data.provider not in ('ollama', 'openai', 'claude', 'gemini', 'claude_code', 'codex', 'antigravity'):
        raise HTTPException(400, 'Unknown translation provider.')
    if not data.model.strip() or not data.model.isprintable():
        raise HTTPException(400, 'Invalid translation model.')
    if data.server_id:
        target = inference_servers.get(data.server_id, with_secrets=False)
        provider = 'openai' if target['engine'] == 'vllm' else 'ollama'
        if provider != data.provider or data.model not in target['models']:
            raise HTTPException(400, 'Choose a model available on this server.')
    # Features that used the same model as translation keep doing so. On a first install that is all of them;
    # otherwise they would stay on the default Ollama model, which may not exist here. A model server serves
    # translation only.
    stored = _stored_model_settings()
    def used(group):
        return stored[f'{group}_provider'], stored[f'{group}_model']
    same_model = [] if data.server_id else [
        group for group in _FOLLOWED_MODEL_GROUP if group != 'trans' and used(group) == used('trans')]
    update_translation_settings(data.provider, data.model, data.server_id, same_model)
    return {'saved': True, 'chat_provider': get_chat_provider(), 'chat_model': get_chat_model()}


class TranslationPreview(SetupModel):
    provider: str
    server: ServerSettings | None = None
    target_lang: str = 'ko'


@router.post('/settings/translation-preview')
async def onboarding_preview(data: TranslationPreview, user: str = Depends(require_admin_user)):
    from services.lab_context import selected_server
    from services import lab
    from services.llm_client import _stream_translation
    if data.provider not in ('ollama', 'openai', 'claude', 'gemini', 'claude_code', 'codex', 'antigravity'):
        raise HTTPException(400, 'Unknown translation provider.')
    current = lab.selection()
    if current:
        raise HTTPException(409, 'Use the model assigned in personal or lab settings.')
    if data.server:
        expected = "openai" if data.server.engine == "vllm" else "ollama"
        if expected != data.provider or data.server.transport != "https":
            raise HTTPException(400, "Provider does not match the selected server.")
        selection = dict(data.server.model_dump(exclude={"credentials", "model"}),
                         provider=data.server.engine, model=data.model, api_key=data.server.credentials.api_key)
    else:
        selection = None
    token = selected_server.set(selection)
    try:
        async with asyncio.timeout(150):
            source = '이 문서는 연구 결과를 설명합니다.' if data.target_lang == 'en' else 'This paper presents the results.'
            result = ''.join([part async for part in _stream_translation(source, target_lang=data.target_lang,
                provider_override=data.provider, model_override=data.model)])
        if not result.strip():
            raise RuntimeError('Empty model response.')
        return {'translation': result}
    except (RuntimeError, TimeoutError, httpx.HTTPError) as exc:
        raise HTTPException(502, str(exc)[:500] or 'Translation timed out.') from exc
    finally:
        selected_server.reset(token)




@router.post('/settings/discover-models')
async def onboarding_discover(data: ServerSettings, user: str = Depends(require_admin_user)):
    path = '/models' if data.engine == 'vllm' else '/api/tags'
    headers = {'Authorization': 'Bearer ' + data.credentials.api_key} if data.credentials.api_key else {}
    try:
        async with httpx.AsyncClient(timeout=15, follow_redirects=False, trust_env=False) as client:
            response = await client.get(data.url.rstrip('/') + path, headers=headers)
            response.raise_for_status()
            body = response.json()
            models = [item['id'] for item in body['data']] if data.engine == 'vllm' else [item['name'] for item in body['models']]
            if not all(isinstance(m, str) and m.strip() and m.isprintable() and len(m) <= 200 for m in models):
                raise ValueError('Invalid model identifier.')
            from services.ssh_connections import secrets
            return {'models': models, 'credential_storage': secrets.availability()['available']}
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(502, 'Check the server address and credentials.') from exc


@router.get('/settings/cli-login/{provider}')
async def onboarding_cli_login(provider: str, user: str = Depends(require_admin_user)):
    commands = {'claude_code': (get_claude_code_path(), 'auth', 'status'),
                'codex': (get_codex_path(), 'login', 'status')}
    if provider not in commands:
        raise HTTPException(400, 'Unknown login status command.')
    import shutil
    command, *args = commands[provider]
    executable = shutil.which(command) or shutil.which('claude' if provider == 'claude_code' else 'codex')
    if not executable:
        return {'connected': False}
    process = await asyncio.create_subprocess_exec(executable, *args, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    try:
        return {'connected': await asyncio.wait_for(process.wait(), 10) == 0}
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
