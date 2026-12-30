"""REST router for the persistent user-scoped Artifacts vault."""
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from services.a2ui_protocol import SANDBOX_COMPONENT_TYPE, _is_sandbox_code_safe
from services.artifacts import (
    _iter_surface_components,
    create_artifact,
    delete_artifact,
    get_artifact,
    list_artifacts,
    set_artifact_pin_order,
    update_artifact,
)
from services.auth import get_current_user
from services.ownership import require_owned_documents

router = APIRouter()


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=404,
        detail={"code": "artifact_not_found", "fallback": "Artifact not found."},
    )


class ArtifactCreate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=160)
    caption: Optional[str] = Field(default=None, max_length=400)
    source_kind: str = Field(default="manual", max_length=64)
    source_conversation_id: Optional[str] = Field(default=None, max_length=128)
    source_message_id: Optional[int] = None
    doc_ids: List[str] = Field(default_factory=list, max_length=100)
    document_mode: Literal["research", "general"] = "research"
    payload: Dict[str, Any]


class ArtifactUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=160)
    caption: Optional[str] = Field(default=None, max_length=400)
    pinned: Optional[bool] = None


class ArtifactPinOrder(BaseModel):
    artifact_ids: List[str] = Field(default_factory=list, max_length=500)


@router.get("/artifacts")
def list_artifacts_endpoint(
    document_mode: Optional[str] = None,
    doc_id: Optional[str] = None,
    source_kind: Optional[str] = None,
    artifact_kind: Optional[str] = None,
    pinned: bool = False,
    q: Optional[str] = None,
    include_payload: bool = False,
    current_user: str = Depends(get_current_user),
):
    return list_artifacts(
        current_user,
        document_mode=document_mode,
        doc_id=doc_id,
        source_kind=source_kind,
        artifact_kind=artifact_kind,
        pinned_only=pinned,
        query=q,
        include_payload=include_payload,
    )


@router.put("/artifacts/pin-order")
def pin_order_endpoint(data: ArtifactPinOrder, current_user: str = Depends(get_current_user)):
    set_artifact_pin_order(current_user, data.artifact_ids)
    return {"status": "ok"}


@router.get("/artifacts/{artifact_id}")
def get_artifact_endpoint(artifact_id: str, current_user: str = Depends(get_current_user)):
    artifact = get_artifact(artifact_id, current_user)
    if not artifact:
        raise _not_found()
    return {"artifact": artifact}


def _assert_sandbox_components_safe(payload: Dict[str, Any]) -> None:
    """Reject unsafe or empty SandboxVisual payloads instead of letting fallbackText downgrade them."""
    for comp in _iter_surface_components(payload):
        if str(comp.get("type") or "").strip() != SANDBOX_COMPONENT_TYPE:
            continue
        html = str(comp.get("html") or "")
        css = str(comp.get("css") or "")
        js = str(comp.get("js") or "")
        if not html.strip() or not _is_sandbox_code_safe(html, css, js):
            raise HTTPException(status_code=400, detail="Unsafe or invalid SandboxVisual payload.")


@router.post("/artifacts", status_code=201)
def create_artifact_endpoint(data: ArtifactCreate, current_user: str = Depends(get_current_user)):
    cleaned_doc_ids = sorted({str(doc_id).strip() for doc_id in data.doc_ids if str(doc_id).strip()})
    if cleaned_doc_ids:
        docs = require_owned_documents(cleaned_doc_ids, current_user)
        if any(doc.get("is_deleted") for doc in docs):
            raise HTTPException(status_code=404, detail="문서를 찾을 수 없습니다.")
    _assert_sandbox_components_safe(data.payload)
    try:
        artifact = create_artifact(
            current_user,
            payload=data.payload,
            title=data.title,
            caption=data.caption,
            source_kind=data.source_kind,
            source_conversation_id=data.source_conversation_id,
            source_message_id=data.source_message_id,
            doc_ids=cleaned_doc_ids,
            document_mode=data.document_mode,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"artifact": artifact}


@router.patch("/artifacts/{artifact_id}")
def update_artifact_endpoint(
    artifact_id: str,
    data: ArtifactUpdate,
    current_user: str = Depends(get_current_user),
):
    try:
        artifact = update_artifact(
            artifact_id,
            current_user,
            title=data.title,
            caption=data.caption,
            pinned=data.pinned,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not artifact:
        raise _not_found()
    return {"artifact": artifact}


@router.delete("/artifacts/{artifact_id}")
def delete_artifact_endpoint(artifact_id: str, current_user: str = Depends(get_current_user)):
    if not delete_artifact(artifact_id, current_user):
        raise _not_found()
    return {"status": "deleted"}
