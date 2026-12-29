from tests.test_memory_items import stored  # noqa: F401  (fixture)


def test_counts_are_the_users_own(test_client, stored):
    assert test_client.get("/api/memory").json() == {
        "counts": {"brief": 3, "summary": 1, "code": 1, "whiteboard": 1, "memo": 1, "question": 6}}
    stored.db_soft_delete_document("lora")
    assert test_client.get("/api/memory").json()["counts"]["code"] == 0
