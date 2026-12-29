"""The user's own translation terms: settings API, prompt use and backups."""

import json

from services.primer import build_glossary


def _put(client, terms, lang="ko"):
    return client.put("/api/settings/glossary", json={"target_language": lang, "terms": terms})


def _doc(dirs, doc_id="d1", user="testuser"):
    dirs["db"].db_save_document(doc_id, user, "p.pdf", "/x.pdf", 1, {})


def test_terms_are_kept_per_language_and_per_user(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    saved = _put(test_client, [{"source": " self \n attention ", "target": "셀프 어텐션"},
                               {"source": "token", "target": "낱말"}, {"source": "Token", "target": "토큰"}]).json()["terms"]
    assert saved == [{"source": "self attention", "target": "셀프 어텐션"}, {"source": "Token", "target": "토큰"}]
    _put(test_client, [{"source": "token", "target": "トークン"}], "ja")
    get = lambda lang: test_client.get("/api/settings/glossary", params={"target_language": lang}).json()["terms"]
    assert get("ko") == saved and get("ja")[0]["target"] == "トークン" and get("en") == []
    assert db.db_get_glossary("someone") == {}
    # Saving the language settings leaves the terms alone, and saving terms leaves the languages alone.
    db.db_upsert_language_settings("testuser", "ko", "auto", "ja")
    assert get("ko") == saved
    _put(test_client, [], "ko")
    assert get("ko") == [] and db.db_get_language_settings("testuser")["target_language"] == "ja"


def test_bad_terms_are_refused(test_client):
    assert _put(test_client, [{"source": "a", "target": "  "}]).status_code == 422
    assert _put(test_client, [{"source": "x" * 121, "target": "y"}]).status_code == 422
    assert _put(test_client, [{"source": "a", "target": "b"}] * 501).status_code == 422
    assert _put(test_client, [], "xx").status_code == 400


def test_user_terms_on_the_page_lead_and_replace_briefing_terms(test_client, isolated_dirs, monkeypatch):
    import services.primer as primer
    _doc(isolated_dirs)
    _doc(isolated_dirs, "other", "someone")
    monkeypatch.setattr(primer, "_cached_briefing", lambda *_a, **_k: {"glossary": [
        {"source": "Attention", "target": "주의"}, {"source": "encoder", "target": "인코더"}]})
    _put(test_client, [{"source": "attention", "target": "어텐션"}, {"source": "feed forward", "target": "피드포워드"},
                       {"source": "decoder", "target": "디코더"}])
    page = "Attention, encoders and a feed\nforward layer."
    assert build_glossary("d1", page, "ko") == "attention → 어텐션\nfeed forward → 피드포워드\nencoder → 인코더"
    assert build_glossary("d1", page, "한국어").startswith("attention → 어텐션")  # legacy language value
    assert build_glossary("other", page, "ko") == "Attention → 주의\nencoder → 인코더"
    assert build_glossary("d1", page, "ja") == "Attention → 주의\nencoder → 인코더"


def test_saving_keeps_terms_that_arrived_after_the_page_loaded_them(test_client, isolated_dirs):
    db = isolated_dirs["db"]
    term = lambda source, target: {"source": source, "target": target}
    loaded = _put(test_client, [term("token", "토큰"), term("loss", "손실"), term("bias", "편향")]).json()["terms"]
    # A sync adds one term, changes one and removes one while the old list is still on screen.
    db.db_set_glossary("testuser", "ko", [term("token", "낱말"), term("loss", "손실"), term("head", "헤드")])
    edited = [term("token", "토큰"), term("loss", "로스"), term("bias", "편향"), term("mask", "마스크")]
    body = {"target_language": "ko", "terms": edited, "base": loaded}
    saved = test_client.put("/api/settings/glossary", json=body).json()["terms"]
    assert saved == [term("token", "낱말"), term("loss", "로스"), term("mask", "마스크"), term("head", "헤드")]
    assert db.db_get_glossary("testuser")["ko"] == saved


def test_a_glossary_without_language_settings_leaves_the_language_open(isolated_dirs):
    db = isolated_dirs["db"]
    db.db_set_glossary("fresh", "ja", [{"source": "token", "target": "トークン"}])
    assert db.db_get_language_settings("fresh")["target_language"] is None
    assert db.db_upsert_language_settings("fresh", "ko", "auto", None)["target_language"] == "ko"
    assert db.db_get_glossary("fresh")["ja"]


def test_an_old_backup_does_not_erase_the_glossary(test_client, isolated_dirs, tmp_path):
    import zipfile
    from services import data_transfer
    db = isolated_dirs["db"]
    db.db_upsert_language_settings("testuser", "ko", "auto", "ko")
    _put(test_client, [{"source": "token", "target": "토큰"}])
    new, old = tmp_path / "new.zip", tmp_path / "old.zip"
    data_transfer.export_archive("testuser", {}, new)
    with zipfile.ZipFile(new) as src, zipfile.ZipFile(old, "w") as dst:
        for name in src.namelist():
            body = src.read(name)
            if name == "manifest.json":
                manifest = json.loads(body)
                for row in manifest["tables"]["user_language_settings"]:
                    assert json.loads(row.pop("glossary"))["ko"][0]["target"] == "토큰"
                body = json.dumps(manifest).encode()
            dst.writestr(name, body)
    _put(test_client, [{"source": "token", "target": "새 토큰"}])
    data_transfer.import_archive("testuser", old)
    assert db.db_get_glossary("testuser")["ko"][0]["target"] == "새 토큰"
    data_transfer.import_archive("testuser", new)
    assert db.db_get_glossary("testuser")["ko"][0]["target"] == "토큰"
