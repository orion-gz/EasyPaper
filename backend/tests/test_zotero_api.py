"""API and scheduler tests for Track 2 Task 7: Zotero Web/Local API Router
and Background Periodic Scheduler (`backend/routers/zotero.py`, `backend/services/zotero_sync.py`).
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import pytest

from services import lab, zotero_sync
from services.ssh_connections import secrets
from services.zotero_client import ZoteroAPIError, ZoteroRateLimitError
from services.zotero_local import ZoteroLocalError


@pytest.fixture(autouse=True)
def _isolate_secret_store(tmp_path, monkeypatch):
    """Keep SecretStore files and memory completely isolated per test."""
    import config

    cfg_dir = tmp_path / "easypaper-config"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(config, "_get_config_dir", lambda: str(cfg_dir))
    monkeypatch.delenv("EASYPAPER_DESKTOP", raising=False)
    monkeypatch.delenv("EASYPAPER_CONNECTION_KEY", raising=False)
    secrets.memory.clear()
    yield
    secrets.memory.clear()


def _set_current_user(app, username: str) -> None:
    from services.auth import get_current_user

    app.dependency_overrides[get_current_user] = lambda: username


def test_connection_lifecycle_never_leaks_api_key_and_isolates_lab_users(
    test_client, isolated_dirs, monkeypatch
):
    from main import app

    db = isolated_dirs["db"]
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)

    # 1. Initial unconfigured status
    res0 = test_client.get("/api/zotero/connection")
    assert res0.status_code == 200, res0.text
    assert res0.headers.get("cache-control") == "no-store"
    body0 = res0.json()
    assert body0["configured"] is False
    assert body0["has_api_key"] is False
    assert body0["delegated_to_remote"] is False
    assert isinstance(body0["credential_storage"], dict)
    assert "available" in body0["credential_storage"]
    assert isinstance(body0["local_api_available"], bool)
    assert body0["allow_group_folder_push"] is False
    assert body0["sync_auto_tags"] is False
    assert body0["push_ai_tags"] is False
    assert body0["auto_sync_interval_min"] == 15
    assert body0["remote_delete_policy"] == "trash"
    assert body0["local_delete_policy"] == "unlink_only"
    assert "api_key" not in body0

    # 2. Validation rejections on PUT /api/zotero/connection
    for bad_interval in (-1, 1, 4, 1441):
        bad = test_client.put(
            "/api/zotero/connection",
            json={"user_id": "12345", "auto_sync_interval_min": bad_interval},
        )
        assert bad.status_code == 400, f"interval={bad_interval}: {bad.text}"
        assert bad.json()["code"] == "zotero_invalid_config"

    bad_remote_pol = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "12345", "remote_delete_policy": "hard_delete"},
    )
    assert bad_remote_pol.status_code == 400
    assert bad_remote_pol.json()["code"] == "zotero_invalid_config"

    bad_local_pol = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "12345", "local_delete_policy": "delete_forever"},
    )
    assert bad_local_pol.status_code == 400
    assert bad_local_pol.json()["code"] == "zotero_invalid_config"

    bad_uid = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "not-digits"},
    )
    assert bad_uid.status_code == 400
    assert bad_uid.json()["code"] == "zotero_invalid_config"

    bad_group = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "12345", "group_ids": ["../escape"]},
    )
    assert bad_group.status_code == 400
    assert bad_group.json()["code"] == "zotero_invalid_config"

    # 3. PUT creates connection & stores API key exclusively in SecretStore
    secret_key = "zotero-top-secret-key-987654321"
    put_res = test_client.put(
        "/api/zotero/connection",
        json={
            "user_id": "12345",
            "api_key": secret_key,
            "save_credentials": False,
            "enabled": True,
            "auto_sync_interval_min": 30,
            "group_ids": ["999", "999", "888"],
            "allow_group_folder_push": False,
            "sync_auto_tags": True,
            "push_ai_tags": False,
            "remote_delete_policy": "unlink_only",
            "local_delete_policy": "mirror_trash",
        },
    )
    assert put_res.status_code == 200, put_res.text
    assert secret_key not in put_res.text
    put_body = put_res.json()
    assert put_body["configured"] is True
    assert put_body["has_api_key"] is True
    assert put_body["user_id"] == "12345"
    assert put_body["group_ids"] == ["999", "888"]
    assert put_body["auto_sync_interval_min"] == 30
    assert put_body["sync_auto_tags"] is True
    assert put_body["remote_delete_policy"] == "unlink_only"
    assert put_body["local_delete_policy"] == "mirror_trash"
    assert "api_key" not in put_body

    # SecretStore holds the key; SQLite does not
    assert secrets.get("zotero:testuser") == {"api_key": secret_key}
    with db.get_db() as conn:
        raw_rows = conn.execute("SELECT * FROM zotero_connections").fetchall()
        assert len(raw_rows) == 1
        assert secret_key not in str(dict(raw_rows[0]))

    # Boundary intervals 0, 5, 1440 all accepted; partial update with blank api_key preserves SecretStore key
    for ok_interval in (0, 5, 1440):
        upd = test_client.put(
            "/api/zotero/connection",
            json={"auto_sync_interval_min": ok_interval, "api_key": ""},
        )
        assert upd.status_code == 200, upd.text
        assert upd.json()["auto_sync_interval_min"] == ok_interval
        assert upd.json()["has_api_key"] is True
        assert secret_key not in upd.text
    assert secrets.get("zotero:testuser") == {"api_key": secret_key}

    # GET returns has_api_key=True and never leaks key text
    get_res = test_client.get("/api/zotero/connection")
    assert get_res.status_code == 200
    assert secret_key not in get_res.text
    assert get_res.json()["has_api_key"] is True

    # Seed a link and an open conflict owned by testuser
    db.db_upsert_zotero_link("testuser", "item", "doc-1", "user:12345", "ZKEY01", last_synced_version=3)
    conflict = db.db_create_zotero_conflict(
        "testuser",
        "item",
        "doc-1",
        "user:12345",
        "ZKEY01",
        "field_edit",
        base={"bibliography": {"title": "Base"}},
        local={"bibliography": {"title": "Local"}},
        remote={"bibliography": {"title": "Remote"}},
    )
    assert test_client.get("/api/zotero/connection").json()["open_conflicts_count"] == 1

    # 4. Lab Mode cross-user isolation: another user cannot see connection, sync, or see/resolve conflicts
    _set_current_user(app, "otheruser")
    other_conn = test_client.get("/api/zotero/connection")
    assert other_conn.status_code == 200
    assert other_conn.json()["configured"] is False
    assert other_conn.json()["has_api_key"] is False
    assert other_conn.json()["user_id"] == ""
    assert other_conn.json()["open_conflicts_count"] == 0
    assert secret_key not in other_conn.text

    other_conflicts = test_client.get("/api/zotero/conflicts")
    assert other_conflicts.status_code == 200
    assert other_conflicts.json()["conflicts"] == []
    assert other_conflicts.json()["count"] == 0

    other_resolve = test_client.post(
        f"/api/zotero/conflicts/{conflict['id']}/resolve",
        json={"resolution": "keep_remote"},
    )
    assert other_resolve.status_code == 404
    assert other_resolve.json()["code"] == "zotero_conflict_not_found"

    other_sync = test_client.post("/api/zotero/sync", json={"dry_run": False, "force": False})
    assert other_sync.status_code == 404
    assert other_sync.json()["code"] == "zotero_not_configured"

    # 5. DELETE connection removes SecretStore key and DB row (and links/conflicts when unlink=true)
    _set_current_user(app, "testuser")
    del_keep_links = test_client.delete("/api/zotero/connection?unlink=false")
    assert del_keep_links.status_code == 200
    assert del_keep_links.json() == {"deleted": True, "unlinked": False}
    assert secrets.get("zotero:testuser") == {}
    assert db.db_get_zotero_connection("testuser") is None
    assert len(db.db_list_zotero_links("testuser")) == 1

    # Re-create and delete with unlink=true
    test_client.put("/api/zotero/connection", json={"user_id": "12345", "api_key": secret_key})
    del_unlink = test_client.delete("/api/zotero/connection?unlink=true")
    assert del_unlink.status_code == 200
    assert del_unlink.json() == {"deleted": True, "unlinked": True}
    assert secrets.get("zotero:testuser") == {}
    assert db.db_get_zotero_connection("testuser") is None
    assert db.db_list_zotero_links("testuser") == []
    assert db.db_list_zotero_conflicts("testuser") == []


def test_local_endpoints_return_403_when_lab_or_remote_enabled(
    test_client, isolated_dirs, monkeypatch
):
    import config
    from main import app
    from routers import zotero as zotero_router

    # A. Lab Mode enabled -> 403 zotero_local_unavailable_remote on all /local/* endpoints
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": True})
    monkeypatch.setattr(config, "APP_HOST", "127.0.0.1")
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)

    assert test_client.get("/api/zotero/connection").json()["local_api_available"] is False
    for method, path, kwargs in (
        ("get", "/api/zotero/local/status", {}),
        ("get", "/api/zotero/local/collections", {}),
        ("post", "/api/zotero/local/import", {"json": {"fetch_pdfs": True}}),
    ):
        resp = getattr(test_client, method)(path, **kwargs)
        assert resp.status_code == 403, f"Lab mode {path}: {resp.text}"
        assert resp.json()["code"] == "zotero_local_unavailable_remote"

    # B. Remote desktop enabled -> 403 zotero_local_unavailable_remote
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(
        app.state,
        "desktop_connections",
        SimpleNamespace(config={"enabled": True}),
        raising=False,
    )
    assert test_client.get("/api/zotero/connection").json()["local_api_available"] is False
    for method, path, kwargs in (
        ("get", "/api/zotero/local/status", {}),
        ("get", "/api/zotero/local/collections", {}),
        ("post", "/api/zotero/local/import", {"json": {"fetch_pdfs": False}}),
    ):
        resp = getattr(test_client, method)(path, **kwargs)
        assert resp.status_code == 403, f"Remote desktop {path}: {resp.text}"
        assert resp.json()["code"] == "zotero_local_unavailable_remote"

    # C. Proxy forwarding headers on loopback -> 403 zotero_local_unavailable_remote
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)
    monkeypatch.setattr(config, "APP_HOST", "127.0.0.1")
    proxied = test_client.get(
        "/api/zotero/local/status",
        headers={"X-Forwarded-For": "203.0.113.10"},
    )
    assert proxied.status_code == 403
    assert proxied.json()["code"] == "zotero_local_unavailable_remote"

    # D. Non-loopback APP_HOST without EASYPAPER_DESKTOP -> 403
    monkeypatch.setattr(config, "APP_HOST", "0.0.0.0")
    non_loopback = test_client.get("/api/zotero/local/status")
    assert non_loopback.status_code == 403
    assert non_loopback.json()["code"] == "zotero_local_unavailable_remote"

    # E. Strict local loopback instance succeeds and rejects user-supplied host/url/port
    monkeypatch.setattr(config, "APP_HOST", "127.0.0.1")
    assert test_client.get("/api/zotero/connection").json()["local_api_available"] is True

    class FakeLocalClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def check_status(self):
            return {"available": True, "zotero_version": "7.0.11"}

        async def list_collections(self):
            return [
                {
                    "key": "COL1",
                    "data": {"key": "COL1", "name": "NLP", "parentCollection": False},
                    "meta": {"numItems": 5},
                }
            ]

    async def fake_local_import(username, *, collection_keys=None, fetch_pdfs=True, app=None):
        assert username == "testuser"
        assert collection_keys == ["COL1"]
        assert fetch_pdfs is True
        return {"imported": 2, "merged": 1, "pending_pdfs": 0, "collections_synced": 1, "errors": []}

    monkeypatch.setattr(zotero_router, "ZoteroLocalClient", FakeLocalClient)
    monkeypatch.setattr(zotero_router, "import_from_zotero_local", fake_local_import)

    st = test_client.get("/api/zotero/local/status")
    assert st.status_code == 200
    assert st.json() == {"available": True, "zotero_version": "7.0.11"}

    cols = test_client.get("/api/zotero/local/collections")
    assert cols.status_code == 200
    assert cols.json()["collections"] == [
        {"key": "COL1", "name": "NLP", "parent_collection": None, "num_items": 5}
    ]

    imp = test_client.post(
        "/api/zotero/local/import",
        json={"collection_keys": ["COL1"], "fetch_pdfs": True},
    )
    assert imp.status_code == 200
    assert imp.json()["imported"] == 2

    # User-supplied host/url/port is strictly forbidden (SSRF isolation)
    ssrf_attempt = test_client.post(
        "/api/zotero/local/import",
        json={"host": "169.254.169.254", "port": 80, "fetch_pdfs": True},
    )
    assert ssrf_attempt.status_code == 422


async def test_remote_desktop_returns_409_on_sync_and_skips_scheduler_tick(
    test_client, isolated_dirs, monkeypatch
):
    from main import app

    db = isolated_dirs["db"]
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    db.db_upsert_zotero_connection("testuser", user_id="12345", enabled=True, auto_sync_interval_min=15)
    secrets.put("zotero:testuser", {"api_key": "valid-key-123"}, persist=False)
    conflict = db.db_create_zotero_conflict(
        "testuser",
        "item",
        "doc-1",
        "user:12345",
        "ZKEY1",
        "field_edit",
        base={},
        local={},
        remote={},
    )

    monkeypatch.setattr(
        app.state,
        "desktop_connections",
        SimpleNamespace(config={"enabled": True}),
        raising=False,
    )

    # GET /api/zotero/connection exposes delegated_to_remote=True
    conn_res = test_client.get("/api/zotero/connection")
    assert conn_res.status_code == 200
    assert conn_res.json()["delegated_to_remote"] is True
    assert conn_res.json()["local_api_available"] is False

    # All mutation/sync/conflict-resolution routes return 409 zotero_delegated_to_remote
    for method, path, kwargs in (
        ("post", "/api/zotero/sync", {"json": {"dry_run": False, "force": False}}),
        ("put", "/api/zotero/connection", {"json": {"enabled": False}}),
        ("delete", "/api/zotero/connection", {}),
        ("post", "/api/zotero/test", {"json": {"api_key": "abc"}}),
        ("get", "/api/zotero/groups", {}),
        ("post", f"/api/zotero/conflicts/{conflict['id']}/resolve", {"json": {"resolution": "keep_remote"}}),
    ):
        resp = getattr(test_client, method)(path, **kwargs)
        assert resp.status_code == 409, f"{method.upper()} {path}: {resp.text}"
        assert resp.json()["code"] == "zotero_delegated_to_remote"

    # Background scheduler tick skips all users when remote desktop client is enabled
    called: list[str] = []

    async def fake_sync(username: str, **kwargs):
        called.append(username)
        return {}

    monkeypatch.setattr(zotero_sync, "sync_user_library", fake_sync)
    synced = await zotero_sync.run_zotero_scheduler_tick(app)
    assert synced == 0
    assert called == []

    # Offline-* username also reports delegated_to_remote=True and returns 409 on sync
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)
    _set_current_user(app, "offline-deadbeef")
    off_conn = test_client.get("/api/zotero/connection")
    assert off_conn.status_code == 200
    assert off_conn.json()["delegated_to_remote"] is True
    off_sync = test_client.post("/api/zotero/sync", json={})
    assert off_sync.status_code == 409
    assert off_sync.json()["code"] == "zotero_delegated_to_remote"


async def test_scheduler_tick_respects_interval_and_backoff(isolated_dirs, monkeypatch):
    db = isolated_dirs["db"]
    now = datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)
    local_app = SimpleNamespace(state=SimpleNamespace(desktop_connections=None))

    # Due: never synced
    db.db_upsert_zotero_connection(
        "alice_due_never", user_id="101", enabled=True, auto_sync_interval_min=15, last_synced_at=None
    )
    # Due: last synced 20m ago with 15m interval and expired backoff
    db.db_upsert_zotero_connection(
        "bob_due_elapsed",
        user_id="102",
        enabled=True,
        auto_sync_interval_min=15,
        last_synced_at=(now - timedelta(minutes=20)).isoformat(),
        backoff_until=(now - timedelta(minutes=1)).isoformat(),
    )
    # Due: raises error, should NOT block later users
    db.db_upsert_zotero_connection(
        "carol_failing", user_id="103", enabled=True, auto_sync_interval_min=15, last_synced_at=None
    )
    # Due: after failing user, must still run
    db.db_upsert_zotero_connection(
        "dave_due_after_fail", user_id="104", enabled=True, auto_sync_interval_min=15, last_synced_at=None
    )
    # Skipped: within auto_sync_interval_min (5m ago < 15m)
    db.db_upsert_zotero_connection(
        "eve_recent",
        user_id="105",
        enabled=True,
        auto_sync_interval_min=15,
        last_synced_at=(now - timedelta(minutes=5)).isoformat(),
    )
    # Skipped: active backoff_until
    db.db_upsert_zotero_connection(
        "frank_backoff",
        user_id="106",
        enabled=True,
        auto_sync_interval_min=15,
        last_synced_at=(now - timedelta(hours=2)).isoformat(),
        backoff_until=(now + timedelta(minutes=10)).isoformat(),
    )
    # Skipped: manual-only (auto_sync_interval_min=0)
    db.db_upsert_zotero_connection(
        "grace_manual", user_id="107", enabled=True, auto_sync_interval_min=0, last_synced_at=None
    )
    # Skipped: disabled
    db.db_upsert_zotero_connection(
        "heidi_disabled", user_id="108", enabled=False, auto_sync_interval_min=15, last_synced_at=None
    )
    # Skipped: offline-* username
    db.db_upsert_zotero_connection(
        "offline-abcdef12", user_id="109", enabled=True, auto_sync_interval_min=15, last_synced_at=None
    )

    attempted: list[str] = []

    async def fake_sync(username: str, *, app: Any = None, **kwargs):
        assert app is local_app
        attempted.append(username)
        if username == "carol_failing":
            raise RuntimeError("transient network failure")
        return {"pulled": 0, "pushed": 0}

    monkeypatch.setattr(zotero_sync, "sync_user_library", fake_sync)

    synced_count = await zotero_sync.run_zotero_scheduler_tick(local_app, now=now)
    assert attempted == [
        "alice_due_never",
        "bob_due_elapsed",
        "carol_failing",
        "dave_due_after_fail",
    ]
    assert synced_count == 3

    # Verify scheduler loop cancels cleanly without orphan errors
    task = asyncio.create_task(zotero_sync.zotero_scheduler_loop(local_app, interval_seconds=60.0))
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


def test_verify_key_groups_sync_conflicts_and_error_codes(
    test_client, isolated_dirs, monkeypatch
):
    from main import app
    from routers import zotero as zotero_router

    db = isolated_dirs["db"]
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)

    created_keys: list[str] = []
    client_behavior: dict[str, Any] = {"verify_error": None, "groups_error": None}

    class FakeWebClient:
        def __init__(self, api_key: str):
            created_keys.append(api_key)
            self._api_key = api_key

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def verify_key(self):
            if client_behavior["verify_error"] is not None:
                raise client_behavior["verify_error"]
            return {"userID": 54321, "username": "researcher_z", "access": {"user": {"library": True}}}

        async def list_groups(self, user_id: str):
            if client_behavior["groups_error"] is not None:
                raise client_behavior["groups_error"]
            assert user_id == "54321"
            return [
                {
                    "id": 777,
                    "data": {"id": 777, "name": "Vision Lab", "type": "Private"},
                    "meta": {"numItems": 18},
                }
            ]

    monkeypatch.setattr(zotero_router, "ZoteroWebClient", FakeWebClient)

    # 1. POST /api/zotero/test with inline key returns user_id, username, groups (and never leaks key)
    raw_key = "inline-test-key-secret"
    test_res = test_client.post("/api/zotero/test", json={"api_key": raw_key})
    assert test_res.status_code == 200, test_res.text
    assert raw_key not in test_res.text
    assert test_res.json() == {
        "ok": True,
        "user_id": "54321",
        "username": "researcher_z",
        "access": {"user": {"library": True}},
        "groups": [{"id": "777", "name": "Vision Lab", "type": "Private", "num_items": 18}],
    }

    # 2. Invalid key returns 400 (NOT 401 so frontend session isn't logged out) with zotero_auth_failed
    client_behavior["verify_error"] = ZoteroAPIError(
        "Zotero authentication failed (HTTP 403)", status_code=403, code="zotero_auth_failed"
    )
    bad_key_res = test_client.post("/api/zotero/test", json={"api_key": "wrong-key"})
    assert bad_key_res.status_code == 400
    assert bad_key_res.json()["code"] == "zotero_auth_failed"

    # 3. Rate-limited key returns 429 zotero_rate_limited with Retry-After
    client_behavior["verify_error"] = ZoteroRateLimitError(backoff_seconds=45)
    rl_res = test_client.post("/api/zotero/test", json={"api_key": "rate-limited-key"})
    assert rl_res.status_code == 429
    assert rl_res.json()["code"] == "zotero_rate_limited"
    assert rl_res.headers.get("retry-after") == "45"

    # 4. GET /api/zotero/groups uses stored key from SecretStore
    client_behavior["verify_error"] = None
    test_client.put("/api/zotero/connection", json={"user_id": "54321", "api_key": "stored-key-777"})
    grp_res = test_client.get("/api/zotero/groups")
    assert grp_res.status_code == 200, grp_res.text
    assert "stored-key-777" not in grp_res.text
    assert grp_res.json() == {
        "user_id": "54321",
        "groups": [{"id": "777", "name": "Vision Lab", "type": "Private", "num_items": 18}],
    }

    # 5. POST /api/zotero/sync forwards dry_run/force to sync_user_library
    sync_calls: list[dict[str, Any]] = []

    async def fake_sync_lib(
        username: str,
        *,
        app: Any = None,
        request: Any = None,
        dry_run: bool = False,
        force: bool = False,
    ):
        assert request is not None
        sync_calls.append({"username": username, "dry_run": dry_run, "force": force})
        return {
            "pulled": 3,
            "pushed": 1,
            "merged": 0,
            "pending_pdfs": 1,
            "conflicts_opened": 0,
            "excluded_local_only": 2,
            "errors": [],
        }

    monkeypatch.setattr(zotero_router, "sync_user_library", fake_sync_lib)
    sync_res = test_client.post("/api/zotero/sync", json={"dry_run": True, "force": True})
    assert sync_res.status_code == 200, sync_res.text
    assert sync_calls == [{"username": "testuser", "dry_run": True, "force": True}]
    assert sync_res.json()["excluded_local_only"] == 2

    # 6. GET /api/zotero/conflicts & POST /api/zotero/conflicts/{id}/resolve
    conflict = db.db_create_zotero_conflict(
        "testuser",
        "item",
        "doc-abc",
        "user:54321",
        "ZKEY9",
        "field_edit",
        base={"bibliography": {"title": "Old"}},
        local={"bibliography": {"title": "Local"}},
        remote={"bibliography": {"title": "Remote"}},
    )
    list_res = test_client.get("/api/zotero/conflicts")
    assert list_res.status_code == 200
    assert list_res.json()["count"] == 1
    assert list_res.json()["conflicts"][0]["id"] == conflict["id"]

    async def fake_resolve(username: str, conflict_id: str, resolution: str, *, app: Any = None):
        assert username == "testuser"
        assert conflict_id == conflict["id"]
        assert resolution == "keep_remote"
        return db.db_resolve_zotero_conflict(conflict_id, resolution, username=username)

    monkeypatch.setattr(zotero_router, "resolve_zotero_conflict", fake_resolve)
    res_resolve = test_client.post(
        f"/api/zotero/conflicts/{conflict['id']}/resolve",
        json={"resolution": "keep_remote"},
    )
    assert res_resolve.status_code == 200, res_resolve.text
    assert res_resolve.json()["status"] == "resolved"
    assert res_resolve.json()["resolution"] == "keep_remote"

    # Open conflicts list is now empty
    assert test_client.get("/api/zotero/conflicts").json()["count"] == 0
    assert test_client.get("/api/zotero/conflicts?status=resolved").json()["count"] == 1


async def test_secret_persistence_recovery_user_id_reset_and_lock_skip(
    test_client, isolated_dirs, monkeypatch
):
    from cryptography.fernet import Fernet
    from main import app
    from routers import zotero as zotero_router

    db = isolated_dirs["db"]
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)

    # 1. Attempting save_credentials=True without EASYPAPER_CONNECTION_KEY fails with 409 and leaves DB untouched
    no_key_res = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "111", "api_key": "secret-persist-1", "save_credentials": True},
    )
    assert no_key_res.status_code == 409, no_key_res.text
    assert no_key_res.json()["code"] == "zotero_credential_storage_unavailable"
    assert db.db_get_zotero_connection("testuser") is None

    # 2. With valid Fernet key, save_credentials=True writes encrypted file (never plaintext)
    fernet_key = Fernet.generate_key().decode()
    monkeypatch.setenv("EASYPAPER_CONNECTION_KEY", fernet_key)
    saved = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "111", "api_key": "secret-persist-1", "save_credentials": True},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["credential_storage"] == {"available": True}
    assert saved.json()["has_api_key"] is True
    secret_path = secrets.path("zotero:testuser")
    assert secret_path.exists()
    assert b"secret-persist-1" not in secret_path.read_bytes()

    # 3. Simulate restart + rotated/removed EASYPAPER_CONNECTION_KEY:
    # GET /api/zotero/connection still succeeds (200, has_api_key=False) instead of crashing
    secrets.memory.clear()
    monkeypatch.delenv("EASYPAPER_CONNECTION_KEY", raising=False)
    after_key_loss = test_client.get("/api/zotero/connection")
    assert after_key_loss.status_code == 200, after_key_loss.text
    assert after_key_loss.json()["has_api_key"] is False
    assert after_key_loss.json()["credential_storage"]["available"] is False

    # Turning off save_credentials cleans up the unreadable persisted file cleanly
    disable_persist = test_client.put(
        "/api/zotero/connection",
        json={"save_credentials": False},
    )
    assert disable_persist.status_code == 200, disable_persist.text
    assert not secret_path.exists()

    # 4. Changing user_id resets sync watermarks
    db.db_upsert_zotero_connection(
        "testuser",
        last_library_version=42,
        group_versions={"999": 12},
        last_status="ok",
    )
    switched = test_client.put("/api/zotero/connection", json={"user_id": "222"})
    assert switched.status_code == 200, switched.text
    assert switched.json()["user_id"] == "222"
    assert switched.json()["last_library_version"] == 0
    assert switched.json()["group_versions"] == {}

    # 5. Local error codes map to 503 (disabled/unreachable) and 502 (redirect)
    import config

    monkeypatch.setattr(config, "APP_HOST", "127.0.0.1")

    class FailingLocalClient:
        error: ZoteroLocalError = ZoteroLocalError("disabled", status_code=403, code="zotero_local_api_disabled")

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def list_collections(self):
            raise self.error

    monkeypatch.setattr(zotero_router, "ZoteroLocalClient", FailingLocalClient)
    disabled_res = test_client.get("/api/zotero/local/collections")
    assert disabled_res.status_code == 503
    assert disabled_res.json()["code"] == "zotero_local_api_disabled"

    FailingLocalClient.error = ZoteroLocalError("redirect", status_code=302, code="zotero_local_redirect_rejected")
    redir_res = test_client.get("/api/zotero/local/collections")
    assert redir_res.status_code == 502
    assert redir_res.json()["code"] == "zotero_local_redirect_rejected"

    # 6. Scheduler tick skips a user whose sync lock is currently held
    db.db_upsert_zotero_connection("locked_user", user_id="301", enabled=True, auto_sync_interval_min=15)
    called_locked: list[str] = []

    async def fake_sync(username: str, **kwargs):
        called_locked.append(username)
        return {}

    monkeypatch.setattr(zotero_sync, "sync_user_library", fake_sync)
    lock = zotero_sync._get_user_sync_lock("locked_user")
    await lock.acquire()
    try:
        tick_count = await zotero_sync.run_zotero_scheduler_tick(
            SimpleNamespace(state=SimpleNamespace(desktop_connections=None))
        )
    finally:
        lock.release()
    assert tick_count == 0
    assert called_locked == []


async def test_put_and_delete_connection_serialize_with_in_flight_sync(
    isolated_dirs, monkeypatch
):
    import httpx
    from main import app
    from services.auth import get_current_user

    db = isolated_dirs["db"]
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)
    app.dependency_overrides[get_current_user] = lambda: "testuser"

    class BlockingWebClient:
        def __init__(self, version: int):
            self.last_backoff_seconds = 0
            self.version = version
            self.started = asyncio.Event()
            self.allow_finish = asyncio.Event()

        async def fetch_collections(self, library_prefix: str, *, since: int = 0):
            self.started.set()
            await self.allow_finish.wait()
            return [], self.version, False

        async def fetch_items(self, library_prefix: str, *, since: int = 0, item_type=None):
            return [], self.version, False

        async def fetch_deleted(self, library_prefix: str, *, since: int = 0):
            return {"collections": [], "items": [], "searches": [], "tags": [], "settings": []}, self.version

    try:
        db.db_upsert_zotero_connection(
            "testuser",
            user_id="111",
            enabled=True,
            prefer_local_api=False,
            last_library_version=1,
        )
        secrets.put("zotero:testuser", {"api_key": "race-key-1"}, persist=False)

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as ac:
            # Scenario A: PUT changing user_id waits for in-flight sync so old watermark (99) cannot overwrite reset (0)
            client_a = BlockingWebClient(version=99)
            sync_task_a = asyncio.create_task(
                zotero_sync.sync_user_library("testuser", app=app, web_client=client_a)
            )
            await asyncio.wait_for(client_a.started.wait(), timeout=2.0)

            put_task = asyncio.create_task(
                ac.put("/api/zotero/connection", json={"user_id": "222"})
            )
            await asyncio.sleep(0.05)
            assert not put_task.done(), "PUT /api/zotero/connection must wait for in-flight sync lock"

            client_a.allow_finish.set()
            sync_summary_a, put_res = await asyncio.gather(sync_task_a, put_task)
            assert sync_summary_a["errors"] == []
            assert put_res.status_code == 200, put_res.text
            assert put_res.json()["user_id"] == "222"
            assert put_res.json()["last_library_version"] == 0
            conn_after_put = db.db_get_zotero_connection("testuser")
            assert conn_after_put is not None
            assert conn_after_put["user_id"] == "222"
            assert conn_after_put["last_library_version"] == 0

            # Scenario B: DELETE?unlink=true waits for in-flight sync (no deleted-row crash or leftover links)
            db.db_upsert_zotero_link("testuser", "item", "doc-race", "user:222", "ZKEYRACE", last_synced_version=1)
            client_b = BlockingWebClient(version=55)
            sync_task_b = asyncio.create_task(
                zotero_sync.sync_user_library("testuser", app=app, web_client=client_b)
            )
            await asyncio.wait_for(client_b.started.wait(), timeout=2.0)

            del_task = asyncio.create_task(ac.delete("/api/zotero/connection?unlink=true"))
            await asyncio.sleep(0.05)
            assert not del_task.done(), "DELETE /api/zotero/connection must wait for in-flight sync lock"

            client_b.allow_finish.set()
            sync_summary_b, del_res = await asyncio.gather(sync_task_b, del_task)
            assert sync_summary_b["errors"] == []
            assert del_res.status_code == 200, del_res.text
            assert del_res.json() == {"deleted": True, "unlinked": True}
            assert db.db_get_zotero_connection("testuser") is None
            assert db.db_list_zotero_links("testuser") == []
            assert secrets.get("zotero:testuser") == {}
    finally:
        app.dependency_overrides.pop(get_current_user, None)


async def test_scheduler_two_tick_persists_cooldown_on_api_and_unexpected_errors(
    isolated_dirs, monkeypatch
):
    db = isolated_dirs["db"]
    local_app = SimpleNamespace(state=SimpleNamespace(desktop_connections=None))
    clock = {"now": datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)}
    monkeypatch.setattr(zotero_sync, "_now_utc", lambda: clock["now"])

    # Part 1: Real ZoteroAPIError (403 zotero_auth_failed, no Backoff header)
    db.db_upsert_zotero_connection(
        "alice_err",
        user_id="501",
        enabled=True,
        auto_sync_interval_min=60,
        prefer_local_api=False,
    )
    secrets.put("zotero:alice_err", {"api_key": "revoked-key-501"}, persist=False)

    api_state = {"calls": 0, "should_fail": True}

    class FailingRealClient:
        def __init__(self, api_key: str):
            self.last_backoff_seconds = 0

        async def aclose(self):
            return None

        async def fetch_collections(self, library_prefix: str, *, since: int = 0):
            api_state["calls"] += 1
            if api_state["should_fail"]:
                raise ZoteroAPIError(
                    "Zotero authentication failed (HTTP 403)",
                    status_code=403,
                    code="zotero_auth_failed",
                )
            return [], 7, False

        async def fetch_items(self, library_prefix: str, *, since: int = 0, item_type=None):
            return [], 7, False

        async def fetch_deleted(self, library_prefix: str, *, since: int = 0):
            return {"collections": [], "items": [], "searches": [], "tags": [], "settings": []}, 7

    monkeypatch.setattr(zotero_sync, "ZoteroWebClient", FailingRealClient)

    # Tick 1 at t0: fails with ZoteroAPIError -> synced_count is 0 and backoff_until cooldown is persisted
    count1 = await zotero_sync.run_zotero_scheduler_tick(local_app, now=clock["now"])
    assert count1 == 0
    assert api_state["calls"] == 1
    conn1 = db.db_get_zotero_connection("alice_err")
    assert conn1 is not None
    assert conn1["last_status"] == "error"
    assert conn1["backoff_until"] is not None
    backoff_dt = datetime.fromisoformat(conn1["backoff_until"])
    assert backoff_dt >= clock["now"] + timedelta(minutes=60)

    # Tick 2 at t0 + 60s: immediately following tick skips alice_err (no hammering!)
    clock["now"] = clock["now"] + timedelta(seconds=60)
    count2 = await zotero_sync.run_zotero_scheduler_tick(local_app, now=clock["now"])
    assert count2 == 0
    assert api_state["calls"] == 1

    # Manual force=True sync STILL bypasses failure cooldown immediately
    forced_summary = await zotero_sync.sync_user_library("alice_err", app=local_app, force=True)
    assert api_state["calls"] == 2
    assert forced_summary["errors"][0]["code"] == "zotero_auth_failed"

    # Once cooldown expires and upstream recovers, scheduled tick retries and succeeds
    api_state["should_fail"] = False
    clock["now"] = clock["now"] + timedelta(minutes=61)
    count3 = await zotero_sync.run_zotero_scheduler_tick(local_app, now=clock["now"])
    assert count3 == 1
    assert api_state["calls"] == 3
    conn3 = db.db_get_zotero_connection("alice_err")
    assert conn3["last_status"] == "ok"
    assert conn3["backoff_until"] is None

    # Part 2: Unexpected unhandled Exception in sync_user_library also sets cooldown and skips next tick
    db.db_upsert_zotero_connection(
        "bob_crash",
        user_id="502",
        enabled=True,
        auto_sync_interval_min=30,
        prefer_local_api=False,
    )
    bob_calls = {"count": 0}
    real_sync = zotero_sync.sync_user_library

    async def crashing_sync(username: str, **kwargs):
        if username == "bob_crash":
            bob_calls["count"] += 1
            raise RuntimeError("unexpected sqlite/network crash")
        return await real_sync(username, **kwargs)

    monkeypatch.setattr(zotero_sync, "sync_user_library", crashing_sync)

    bob_t0 = clock["now"] + timedelta(minutes=1)
    clock["now"] = bob_t0
    b_count1 = await zotero_sync.run_zotero_scheduler_tick(local_app, now=bob_t0)
    assert b_count1 == 0
    assert bob_calls["count"] == 1
    bob_conn = db.db_get_zotero_connection("bob_crash")
    assert bob_conn["last_status"] == "error"
    assert bob_conn["backoff_until"] is not None
    assert datetime.fromisoformat(bob_conn["backoff_until"]) >= bob_t0 + timedelta(minutes=30)

    # Next tick 60s later skips bob_crash
    clock["now"] = bob_t0 + timedelta(seconds=60)
    b_count2 = await zotero_sync.run_zotero_scheduler_tick(local_app, now=clock["now"])
    assert b_count2 == 0
    assert bob_calls["count"] == 1


def test_list_zotero_groups_personal_only_403_returns_empty_and_401_fails(
    test_client, isolated_dirs, monkeypatch
):
    """Important #5: GET /api/zotero/groups must return empty list on HTTP 403
    for personal-only API keys (matching POST /api/zotero/test) while failing on 401."""
    from main import app
    from routers import zotero as zotero_router

    db = isolated_dirs["db"]
    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)
    db.db_upsert_zotero_connection("testuser", user_id="12345", enabled=True)
    secrets.put("zotero:testuser", {"api_key": "personal-only-key"}, persist=False)

    status_box = {"status": 403}

    class FakeGroupsClient:
        def __init__(self, api_key: str):
            self.api_key = api_key

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def list_groups(self, user_id: str):
            raise ZoteroAPIError(
                f"Zotero authentication failed (HTTP {status_box['status']})",
                status_code=status_box["status"],
                code="zotero_auth_failed",
            )

    monkeypatch.setattr(zotero_router, "ZoteroWebClient", FakeGroupsClient)

    res_403 = test_client.get("/api/zotero/groups")
    assert res_403.status_code == 200, res_403.text
    assert res_403.json() == {"user_id": "12345", "groups": []}

    status_box["status"] = 401
    res_401 = test_client.get("/api/zotero/groups")
    assert res_401.status_code == 400, res_401.text
    assert res_401.json()["code"] == "zotero_auth_failed"


def test_partial_put_api_key_without_save_credentials_preserves_persisted_secret(
    test_client, isolated_dirs, monkeypatch
):
    """Important #6: Rotating api_key via partial PUT /api/zotero/connection with
    save_credentials omitted must keep persisting the secret when secure storage is available,
    while explicit save_credentials=False still switches to RAM-only and removes the file."""
    from cryptography.fernet import Fernet
    from main import app

    monkeypatch.setattr(lab, "settings", lambda: {"enabled": False})
    monkeypatch.setattr(app.state, "desktop_connections", None, raising=False)

    fernet_key = Fernet.generate_key().decode()
    monkeypatch.setenv("EASYPAPER_CONNECTION_KEY", fernet_key)

    # 1. Initial persisted save
    first = test_client.put(
        "/api/zotero/connection",
        json={"user_id": "222", "api_key": "initial-persisted-key", "save_credentials": True},
    )
    assert first.status_code == 200, first.text
    secret_path = secrets.path("zotero:testuser")
    assert secret_path.is_file()

    # 2. Partial PUT rotating api_key with save_credentials OMITTED -> persists new key
    rotated = test_client.put(
        "/api/zotero/connection",
        json={"api_key": "rotated-persisted-key"},
    )
    assert rotated.status_code == 200, rotated.text
    assert secret_path.is_file()
    secrets.memory.clear()
    assert secrets.get("zotero:testuser").get("api_key") == "rotated-persisted-key"

    # 3. Explicit save_credentials=False removes persisted file and keeps RAM-only
    ram_only = test_client.put(
        "/api/zotero/connection",
        json={"api_key": "ram-only-secret-key", "save_credentials": False},
    )
    assert ram_only.status_code == 200, ram_only.text
    assert not secret_path.exists()
    assert secrets.get("zotero:testuser").get("api_key") == "ram-only-secret-key"
