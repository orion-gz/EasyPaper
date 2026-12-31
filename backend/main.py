import sys

# Frozen multiprocessing children re-enter this executable with spawn/resource
# tracker arguments. Dispatch them before parser flags, config or HTTP startup.
if __name__ == "__main__":
    import multiprocessing
    multiprocessing.freeze_support()

if len(sys.argv) > 1 and sys.argv[1] == "--easypaper-check-parser-stdlib":
    import runpy
    runpy.run_module("parser_stdlib_check", run_name="__main__", alter_sys=True)
    raise SystemExit(0)

# A packaged executable cannot interpret a .py filename as a Python command.
# Dispatch the worker before importing or starting the HTTP server.
if len(sys.argv) > 1 and sys.argv[1] == "--easypaper-parser-worker":
    from parser_worker import main as parser_worker_main
    raise SystemExit(parser_worker_main(sys.argv[2:]))

# PyInstaller sidecar는 일반 Python 인터프리터가 아니어서 ``-m pip``를
# 실행할 수 없다. 설치용으로 자신을 다시 띄운 경우 서버 import 전에 분기한다.
if len(sys.argv) > 1 and sys.argv[1] == "--easypaper-install-pdf-parser":
    from venv_manager import run_packaged_parser_installer
    raise SystemExit(run_packaged_parser_installer())

# 선택 파서의 격리 환경을 FastAPI 등 다른 패키지보다 먼저 활성화한다.
from config import get_pdf_parser_engine
from venv_manager import relaunch_into_required_venv
relaunch_into_required_venv(get_pdf_parser_engine())

from fastapi import FastAPI, Request, Depends, HTTPException
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import os
from contextlib import asynccontextmanager
import asyncio
from contextlib import suppress
import logging

from logging_config import setup_logging
setup_logging()
logger = logging.getLogger(__name__)

from config import CORS_ORIGINS, UPLOAD_DIR, APP_HOST, APP_PORT

from routers import upload, translate, chat, web_import, data_transfer
from routers import bibliography as bibliography_router
from routers import zotero as zotero_router
from routers import library as library_router
from routers import jobs as jobs_router
from routers import auth as auth_router
from routers import agy as agy_router
from routers import easy_english as easy_english_router
from routers import insight as insight_router
from routers import primer as primer_router
from routers import languages as languages_router
from routers import workspace as workspace_router
from routers import tasks as tasks_router
from routers import chapters as chapters_router
from routers import whiteboards as whiteboards_router
from routers import paper2code as paper2code_router
from routers import conversations as conversations_router
from routers import artifacts as artifacts_router
from routers import memory as memory_router
from routers import skills as skills_router
from routers import writing as writing_router
from routers import background_jobs as background_jobs_router
from services.auth import get_current_user

@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize storage, then recover library work without blocking startup."""
    from services.db import init_db
    from services.usage_tracker import init_usage_table
    from services import document_tasks, paper2code

    document_tasks.set_shutting_down(False)
    init_db()
    init_usage_table()
    paper2code.recover_stale_projects()
    from services import lab, shared_models
    if lab.settings()['enabled']:
        from services.lab_runtime import ensure_owner
        ensure_owner()
    await shared_models.start()
    from services import onboarding_vllm
    await onboarding_vllm.restore()
    from services.sync_transaction import recover_transactions
    await asyncio.to_thread(recover_transactions)
    if desktop_connections:
        await desktop_connections.start()
    async def recover_library():
        # Recover interrupted tasks first: a later recovery would treat tasks
        # started after boot as interrupted and restart them.
        try:
            await upload.restore_sessions_from_library()
        except Exception:
            logger.exception("Library task recovery failed; the API remains available")
        try:
            from services.library import migrate_cli_sessions_v1
            await asyncio.to_thread(migrate_cli_sessions_v1)
        except Exception:
            logger.exception("CLI session migration failed; the API remains available")

    # Uncached documents can require PDF parsing or OCR model initialization.
    # Keep the API available while restoring them in the background.
    recovery = asyncio.create_task(recover_library())
    from services.zotero_sync import zotero_scheduler_loop
    zotero_scheduler_task = asyncio.create_task(zotero_scheduler_loop(_app))
    try:
        yield
    finally:
        document_tasks.set_shutting_down(True)
        zotero_scheduler_task.cancel()
        with suppress(asyncio.CancelledError):
            await zotero_scheduler_task
        from services.document_preparation import shutdown as stop_document_preparation
        await stop_document_preparation()
        from services import background_jobs
        await background_jobs.shutdown()
        await onboarding_vllm.shutdown()
        await shared_models.stop()
        if desktop_connections:
            await desktop_connections.close()
        from services.ssh_connections import manager
        await manager.close()
        from services.lab_runtime import release_owner
        release_owner()
        recovery.cancel()
        with suppress(asyncio.CancelledError):
            await recovery


app = FastAPI(
    title="EasyPaper API",
    description="PDF 논문 번역 서비스 (Gemma 4 E4B + Ollama)",
    version="1.0.0",
    lifespan=lifespan,

)

# Only the packaged desktop sidecar exposes local connection controls. Remote
# API traffic uses a separate loopback origin, preserving local browser data.
desktop_connections = None
if os.getenv('EASYPAPER_DESKTOP') == '1':
    from config import _get_config_dir
    from services.desktop_connection import install_desktop_connections
    desktop_connections = install_desktop_connections(
        app, os.path.join(_get_config_dir(), 'desktop-connection.json'), APP_PORT,
    )
app.state.desktop_connections = desktop_connections

@app.exception_handler(HTTPException)
async def localized_http_exception_handler(request: Request, exc: HTTPException):
    if isinstance(exc.detail, dict) and {"code", "params", "fallback"} <= exc.detail.keys():
        return JSONResponse(status_code=exc.status_code, content=exc.detail, headers=exc.headers)
    return await http_exception_handler(request, exc)


# CORS 설정. 브라우저에서 접근 가능한 배포에서 임의 웹사이트가 API 응답을
# 읽거나 로그인 생략 모드의 관리자 권한을 사용하는 일을 막는다.
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
from services.sync_gate import SyncGateMiddleware
app.add_middleware(SyncGateMiddleware)
from services.lab_security import LabSecurityMiddleware
app.add_middleware(LabSecurityMiddleware)

# 라우터 등록
app.include_router(data_transfer.router, prefix="/api", tags=["User data"])
from routers import lab as lab_router
app.include_router(lab_router.router, prefix="/api", tags=["Lab"])
app.include_router(auth_router.router, prefix="/api", tags=["Auth"])
app.include_router(upload.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Upload"])
app.include_router(web_import.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Web import"])
app.include_router(translate.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Translate"])
app.include_router(chat.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Chat"])
app.include_router(conversations_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Conversations"])
app.include_router(artifacts_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Artifacts"])
app.include_router(memory_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Memory"])
app.include_router(bibliography_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Bibliography"])
app.include_router(zotero_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Zotero"])
app.include_router(library_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Library"])
app.include_router(jobs_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Jobs"])
app.include_router(tasks_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Tasks"])
app.include_router(chapters_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Chapters"])
app.include_router(agy_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["AGY"])
app.include_router(easy_english_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Easy English"])
app.include_router(insight_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Insight"])
app.include_router(workspace_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Workspace"])
app.include_router(languages_router.router, prefix="/api", tags=["Languages"])
app.include_router(primer_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Primer"])
app.include_router(whiteboards_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Whiteboards"])
app.include_router(paper2code_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Paper2Code"])
app.include_router(skills_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Skills"])
app.include_router(writing_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Writing"])
app.include_router(background_jobs_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Background Jobs"])




@app.get("/api/pdf-file/{session_id}")
async def serve_pdf(session_id: str, username: str = Depends(get_current_user)):
    """PDF 파일을 직접 서빙합니다."""
    session = await asyncio.to_thread(upload.require_session_owner, session_id, username)
    return FileResponse(session["pdf_path"], media_type="application/pdf")


# 프론트엔드 정적 파일 서빙 (빌드된 dist 폴더)
#
# EASYPAPER_FRONTEND_DIST가 있으면 그 경로를 그대로 쓴다. PyInstaller onedir로
# 패키징된 sidecar에서는 main.py의 __file__이 <onedir>/_internal/main.py를
# 가리키게 되는데, PyInstaller가 datas 목적지로 "<onedir> 최상위 밖"(예:
# "../frontend/dist")을 허용하지 않아 dist를 onedir 최상위(main.py가 기존
# 상대경로로 찾는 위치)에 둘 수 없다. 대신 dist를 _internal/frontend/dist에
# 두고 이 env var로 실제 위치를 알려준다. 미설정 시(서버/Docker 배포)에는
# 기존과 동일하게 상대경로로 계산한다.
FRONTEND_CSP = (
    "default-src 'self'; frame-src 'self' https:; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; "
    "img-src 'self' data: blob: http://127.0.0.1:*; style-src 'self' 'unsafe-inline' "
    "https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; "
    "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net; "
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; "
    "worker-src 'self' blob: https://cdnjs.cloudflare.com; object-src 'none'; "
    "base-uri 'self'; frame-ancestors 'self'"
)


def frontend_file_response(path: str):
    """Apply the embedding policy to both SPA fallback and direct HTML URLs."""
    headers = {"Content-Security-Policy": FRONTEND_CSP}
    if path.lower().endswith(".html"):
        headers.update({
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        })
    return FileResponse(path, headers=headers)


FRONTEND_DIST = os.getenv("EASYPAPER_FRONTEND_DIST") or os.path.join(os.path.dirname(__file__), "../frontend/dist")
if os.path.exists(FRONTEND_DIST):
    # check_dir=False: 빌드 중단 등으로 dist 폴더만 있고 dist/assets가 일시적으로 없더라도
    # 백엔드 기동 자체가 RuntimeError로 크래시하지 않고 API(업데이트 복구 등)가 살아있게 한다.
    app.mount("/assets", StaticFiles(directory=os.path.join(FRONTEND_DIST, "assets"), check_dir=False), name="assets")

    @app.get("/", include_in_schema=False)
    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_frontend(full_path: str = ""):
        """SPA 라우팅 — 모든 경로를 index.html로 폴백 (API 경로 제외, 루트 정적 파일은 직접 서빙)"""
        if full_path.startswith("api"):
            from fastapi import HTTPException
            raise HTTPException(status_code=404)

        if full_path:
            # os.path.join + isfile만으로는 "../"가 섞인 경로를 걸러내지 못해
            # dist 밖의 임의 파일을 읽어올 수 있다(Starlette가 대부분의 "../"
            # 케이스를 라우팅 단계에서 이미 정규화해주긴 하지만, 그 동작에만
            # 의존하지 않고 실제 해석된 절대경로가 dist 안에 있는지 명시적으로
            # 검증한다).
            dist_root = os.path.realpath(FRONTEND_DIST)
            file_path = os.path.realpath(os.path.join(FRONTEND_DIST, full_path))
            if file_path.startswith(dist_root + os.sep) and os.path.isfile(file_path):
                return frontend_file_response(file_path)

        index = os.path.join(FRONTEND_DIST, "index.html")
        if not os.path.isfile(index):
            return JSONResponse(
                {"message": "EasyPaper API is running — 프론트엔드 빌드 필요 (npm run build)", "docs": "/docs"},
                status_code=503,
            )
        return frontend_file_response(index)
else:
    @app.get("/")
    async def root():
        return {"message": "EasyPaper API is running — 프론트엔드 빌드 필요 (npm run build)", "docs": "/docs"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=APP_HOST, port=APP_PORT, reload=False)
