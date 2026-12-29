"""Server-enforced document processing privacy policy."""
from __future__ import annotations

import ipaddress
from typing import Iterable
from urllib.parse import urlparse

from fastapi import HTTPException

VALID_PROCESSING_POLICIES = {"inherit", "local_only"}

_TRANSFER_ITEMS = {
    "translate": ["document_text", "page_image"],
    "easy_english": ["document_text"],
    "chat": ["document_text", "chat_history", "page_image"],
    "graph_chat": ["document_text", "chat_history", "notes"],
    "whiteboard": ["document_text", "notes"],
    "insight": ["document_text"],
    "primer": ["document_text", "document_metadata", "page_image"],
    "recommendation": ["document_metadata", "notes", "chat_history"],
    "classification": ["document_text", "document_metadata"],
    "reparse": ["document_file"],
    "paper2code": ["document_text", "document_metadata", "code_snippets"],
    "figure_explanation": ["document_text", "page_image"],
    "reference_ranking": ["document_text"],
}


def normalize_processing_policy(value: str) -> str:
    policy = (value or "inherit").strip().lower()
    if policy not in VALID_PROCESSING_POLICIES:
        raise ValueError("processing_policy must be 'inherit' or 'local_only'")
    return policy


def has_local_only(documents: Iterable[dict]) -> bool:
    """Bibliographic lookups (OpenAlex) send titles and reference text off the
    machine, so anything derived from a local-only document must skip them."""
    return any(
        normalize_processing_policy(doc.get("processing_policy", "inherit")) == "local_only"
        for doc in documents
    )


def ensure_external_lookup_allowed(document: dict) -> None:
    if has_local_only([document]):
        raise HTTPException(status_code=409, detail={
            "code": "external_processing_blocked",
            "params": {"provider": "openalex", "operation": "reference_lookup"},
            "fallback": "This document allows local processing only, so external bibliography lookups are off.",
        })


def is_loopback_ollama_host(host: str) -> bool:
    """Only an explicit loopback hostname/address counts as local processing."""
    try:
        parsed = urlparse((host or "").strip())
        hostname = (parsed.hostname or "").rstrip(".").lower()
    except ValueError:
        return False
    if hostname == "localhost":
        return True
    try:
        return ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        return False


def provider_is_local(provider: str, ollama_host: str | None = None) -> bool:
    if (provider or "").strip().lower() != "ollama":
        return False
    if ollama_host is None:
        from config import get_ollama_host
        ollama_host = get_ollama_host()
    return is_loopback_ollama_host(ollama_host)


def provider_for_operation(operation: str) -> str:
    from config import (
        get_analysis_provider, get_chat_provider, get_figure_provider, get_library_provider,
        get_paper2code_provider, get_trans_provider, get_whiteboard_provider,
    )
    if operation in {"translate", "easy_english"}:
        return get_trans_provider()
    # Every AI panel conversation (paper, compare, page, graph, board) answers with the chat model,
    # and so does the ranking of a paper's references.
    if operation in {"chat", "graph_chat", "reference_ranking"}:
        return get_chat_provider()
    if operation == "whiteboard":
        return get_whiteboard_provider()
    if operation == "figure_explanation":
        return get_figure_provider()
    if operation == "paper2code":
        return get_paper2code_provider()
    if operation in {"insight", "primer"}:
        return get_analysis_provider()
    if operation == "recommendation":
        return get_library_provider()
    return get_analysis_provider()


def processing_disclosure(provider: str, operation: str) -> dict:
    if operation in {"translate", "easy_english"}:
        from services.lab_context import translation_server, selected_server
        with translation_server():
            server = selected_server.get()
            local = provider_is_local(provider) and not (server and server.get("transport") == "ssh")
    else:
        local = provider_is_local(provider)
    return {
        "provider": provider,
        "local_processing": local,
        "badge": "local_processing" if local else "external_transfer",
        "transfer_items": [] if local else list(_TRANSFER_ITEMS.get(operation, ["document_text"])),
    }


def ensure_processing_allowed(document: dict, operation: str, provider: str | None = None) -> dict:
    """Raise before work/rate accounting starts when policy or classification blocks it."""
    if operation in {"translate", "easy_english", "insight", "primer"} and document.get("classification_status", "confirmed") != "confirmed":
        raise HTTPException(status_code=409, detail={
            "code": "classification_confirmation_required",
            "params": {"status": document.get("classification_status", "pending")},
            "fallback": "Confirm the document classification before starting AI processing.",
        })
    from services.document_workers import ensure_document_available
    if document.get("id"):
        ensure_document_available(document["id"])
    policy = normalize_processing_policy(document.get("processing_policy", "inherit"))
    selected_provider = (provider or provider_for_operation(operation)).strip().lower()
    disclosure = processing_disclosure(selected_provider, operation)
    if policy == "local_only" and not disclosure["local_processing"]:
        raise HTTPException(status_code=409, detail={
            "code": "external_processing_blocked",
            "params": {"provider": selected_provider, "operation": operation},
            "fallback": "This document allows local processing only. Select a loopback Ollama provider.",
        })
    return {"processing_policy": policy, **disclosure}


def ensure_documents_processing_allowed(
    documents: Iterable[dict], operation: str, provider: str | None = None,
) -> list[dict]:
    return [ensure_processing_allowed(doc, operation, provider) for doc in documents]


def workspace_disclosure() -> dict:
    """What the current user's provider settings send off the machine.

    It is the same for every document but costs dozens of settings queries, so a
    list of documents reads it once and passes it to document_processing_status()."""
    operations = ("translate", "chat", "insight", "recommendation", "figure_explanation")
    providers = {name: provider_for_operation(name) for name in operations}
    disclosures = {
        name: processing_disclosure(provider, name) for name, provider in providers.items()
    }
    external_operations = [name for name, value in disclosures.items() if not value["local_processing"]]
    transfer_items = list(dict.fromkeys(
        item for name in external_operations for item in disclosures[name]["transfer_items"]
    ))
    return {
        "provider": providers["chat"],
        "providers": providers,
        "local_processing": not external_operations,
        "badge": "external_transfer" if external_operations else "local_processing",
        "external_operations": external_operations,
        "transfer_items": transfer_items,
    }


def document_processing_status(
    document: dict, operation: str | None = None, disclosure: dict | None = None,
) -> dict:
    policy = normalize_processing_policy(document.get("processing_policy", "inherit"))
    if operation is not None:
        disclosure = processing_disclosure(provider_for_operation(operation), operation)
    else:
        disclosure = dict(disclosure or workspace_disclosure())  # a copy: a local-only document changes it below
    if policy == "local_only":
        disclosure["badge"] = "local_only"
        disclosure["blocked_external_operations"] = disclosure.get("external_operations", [])
        disclosure["transfer_items"] = []
    return {"processing_policy": policy, **disclosure}
