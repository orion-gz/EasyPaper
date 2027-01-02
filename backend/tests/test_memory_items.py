"""What the AI chats can look up: which places there are, what an item says, and what nobody may see."""
import json
import re

import pytest

from services import conversations, memory_items, whiteboards
from services import db as database
from services.memory_items import KINDS, OTHER_CHATS, Item, Shelf, clean, search


def paper(doc_id, title, *, user="testuser", brief=None, kind="adaptive_briefing_v3"):
    database.db_save_document(doc_id, user, f"{doc_id}.pdf", "/x", 9, {"title": title})
    if brief:
        database.db_save_page_insight(doc_id, 0, kind, json.dumps(brief), suffix="en")


def chat(user, kind, target, *messages, docs=()):
    """A conversation. A message that starts with "Q " is a question, one with "A " an answer."""
    conversation = conversations.create_conversation(user, kind, target, messages[0][2:])
    doc_id, scope = conversations.message_key(conversation)
    save = database.db_save_paper2code_chat if kind == "paper2code" else database.db_save_chat_message
    for message in messages:
        save(doc_id, {"Q": "user", "A": "assistant"}[message[0]], message[2:], conversation_id=scope)
    conversations.add_conversation_docs(conversation["id"], docs)
    return conversation["id"]


BOARD = {
    "frames": {"r1": {"id": "r1", "title": "Costs"}},
    "groups": {"g1": {"id": "g1", "docId": "attn", "title": "Attention"}},
    "items": {
        "s1": {"id": "s1", "type": "sticky", "text": "Which one is cheaper?"},
        "n1": {"id": "n1", "type": "markdown", "title": "Plan", "content": "Measure both"},
        "f1": {"id": "f1", "type": "snippet", "label": "Fig. 2", "caption": "SECRET curve", "pageNum": 4, "sourceDocId": "lora"},
        "t1": {"id": "t1", "type": "matrix", "title": "Speed", "columns": ["", "ms"], "rows": [["linear", "3"]]},
        "p1": {"id": "p1", "type": "page", "docId": "attn", "groupId": "g1", "pageNum": 1},
    },
    "connectors": {
        "c1": {"label": "answers", "from": {"targetType": "item", "targetId": "n1"}, "to": {"targetType": "item", "targetId": "s1"}},
        "c2": {"label": "shows", "from": {"targetType": "item", "targetId": "f1"}, "to": {"targetType": "group", "targetId": "g1"}},
    },
}


@pytest.fixture()
def stored(isolated_dirs):
    """One of everything, oldest first. Every text that comes from the paper "LoRA" contains SECRET.
    "Unread", "Blank" and one graph chat hold nothing that could be looked up."""
    db = isolated_dirs["db"]
    paper("lora", "LoRA", brief={"headline": "SECRET headline", "sections": [{"title": "Idea", "content": "Low-rank updates"}]})
    database.db_save_page_insight("lora", 0, "chapter_summary_v1", json.dumps({
        "chapter": {"title": "SECRET Method"}, "headline": "Two small matrices", "summary": "They replace one update.",
        "key_points": ["The rank is 16"], "terms": [{"term": "rank", "definition": "size of the update"}, "adapter"],
        "limitations": []}), suffix="en")
    concept, = db.db_replace_paper2code_concepts("lora", [{
        "title": "Contrastive loss", "summary": "SECRET pulls pairs together", "original_code": "tau = 1"}])
    db.db_update_paper2code_concept_code("lora", concept["id"], "temperature = 0.07")
    db.db_put_memos("lora", {"page_3": [
        {"id": "m1", "content": "SECRET check this", "sentenceText": "The rank is 16.", "createdAt": "2026-11-05T01:02:03Z"}]})
    chat("testuser", "document", "lora", "Q Which rank is used?", "A SECRET 16", "Q Why so low?", "A SECRET memory")
    paper("attn", "Attention", brief={"hook": "Attention is enough", "feynman": "Every word looks at every word."}, kind="primer_v2")
    board = whiteboards.create_whiteboard("testuser", "Variants", state=BOARD)["id"]
    chat("testuser", "whiteboard", board, "Q Which variant is cheaper?", "A The linear one.")
    paper("new", "Newest", brief={"headline": "Fresh result"})
    chat("testuser", "compare", "attn,lora", "Q How do they differ?", "A SECRET in the update")
    chat("testuser", "graph", "graph", "Q What builds on it?", "A SECRET QLoRA", docs=["lora"])
    chat("testuser", "library", "research", "Q What should I read next?", "A Start with the survey.")
    paper("unread", "Unread")
    db.db_put_memos("unread", {"page_1": []})
    chat("testuser", "document", "unread", "Q Is anybody there?")
    chat("testuser", "graph", "graph", "Q Is anybody there?")
    whiteboards.create_whiteboard("testuser", "Blank")
    paper("theirs", "Theirs", user="otheruser", brief={"headline": "Theirs"})
    chat("otheruser", "document", "theirs", "Q Theirs?", "A Theirs.")
    chat("otheruser", "library", "research", "Q Theirs?", "A Theirs.")
    return db


def ref(title):
    """The id a title has in the list."""
    return next(place.ref for place in Shelf("testuser").places if place.title == title)


def test_places_name_what_exists_and_who_wrote_it(stored):
    places = Shelf("testuser").places
    assert [(p.title, [KINDS[k] for k in p.kinds]) for p in places] == [
        ("Variants", ["whiteboard", "questions"]), ("Attention", ["Brief", "questions"]),
        ("LoRA", ["Brief", "summary", "Paper2Code code", "memos", "questions"]), ("Newest", ["Brief"]),
        (OTHER_CHATS, ["questions"])]
    assert places[-1].ref == "c0" and all(re.fullmatch(r"[pb][0-9a-f]{3,}", p.ref) for p in places[:-1])


def test_the_list_promises_exactly_what_can_be_found(stored):
    shelf = Shelf("testuser")
    assert {(p.ref, kind) for p in shelf.places for kind in p.kinds} == {(r, i.kind) for i in shelf.items() for r in i.refs}


@pytest.mark.parametrize("hide", ["trash", "local_only", "excluded", "deleted", "local_only and deleted"])
def test_a_hidden_paper_is_nowhere(stored, hide):
    before = {p.title: p.ref for p in Shelf("testuser").places}
    if hide == "trash":
        stored.db_soft_delete_document("lora")
    if "local_only" in hide:
        stored.db_update_processing_policy("lora", "local_only")
    if "deleted" in hide:
        stored.db_delete_document("lora")
    after = Shelf("testuser", excluded=["lora"] if hide == "excluded" else ())
    everything = repr(after.places) + repr(after.items())
    assert "Attention is enough" in everything
    assert not any(word in everything for word in ("LoRA", "SECRET", "Theirs"))
    assert all(before[p.title] == p.ref for p in after.places)
    # Which papers a page, graph or board chat was about is not fully recorded, so a local-only paper hides them
    # all. They stay hidden when it is deleted, a chat from after that is not.
    assert ("c0" in [p.ref for p in after.places]) is ("local_only" not in hide)
    chat("testuser", "library", "research", "Q What is new?", "A A fresh start.")
    assert ("A fresh start." in repr(Shelf("testuser").items())) is (hide != "local_only")


def test_a_board_is_found_as_long_as_its_papers_may_be_known(stored):
    stored.db_soft_delete_document("lora")
    board, = (i for i in Shelf("testuser").items() if i.kind == "whiteboard")
    assert "Which one is cheaper?" in board.text and "shows" not in board.text
    stored.db_restore_document("lora")
    stored.db_update_processing_policy("lora", "local_only")
    assert "Variants" not in [p.title for p in Shelf("testuser").places]
    stored.db_delete_document("lora")  # nothing tells any more what it allowed
    assert "Variants" not in [p.title for p in Shelf("testuser").places]


def test_a_board_that_cannot_be_read_hides_nothing_else(stored):
    before = Shelf("testuser").places
    whiteboards.create_whiteboard("testuser", "Broken", state={"items": {"t1": {"id": "t1", "type": "matrix", "rows": [None]}}})
    assert Shelf("testuser").places == before


@pytest.mark.parametrize("state", ["kept", "trashed", "restored", "deleted", "excluded"])
def test_an_answer_that_used_a_paper_is_found_only_with_that_paper(stored, state):
    def answer(conversation_id):
        with stored.get_db() as conn:
            return conn.execute("SELECT MIN(id) FROM chats WHERE conversation_id = ? AND role = 'assistant'", (conversation_id,)).fetchone()[0]

    library = chat("testuser", "library", "research", "Q Which one is low-rank?", "A CITED here.", "Q Which is older?", "A The other.")
    stored.db_save_chat_evidence(answer(library), "", [{"doc_id": "lora", "evidence_id": "ev1", "page_num": 3}], {})
    document = chat("testuser", "document", "attn", "Q Does my code fit?", "A LOOKED UP there.", "Q How many heads?", "A Eight.")
    stored.db_save_chat_verification(answer(document), {"memory": [{"id": "lora", "kind": "paper", "title": "LoRA", "found": ["code"]}]})
    if state in ("trashed", "restored"):
        stored.db_soft_delete_document("lora")
    if state == "restored":
        stored.db_restore_document("lora")
    if state == "deleted":
        stored.db_delete_document("lora")
    everything = repr(Shelf("testuser", excluded=["lora"] if state == "excluded" else ()).items())
    assert [text in everything for text in ("CITED", "LOOKED UP")] == [state in ("kept", "restored")] * 2
    assert "Eight." in everything
    # The evidence goes with the deleted paper, so nothing tells any more which of the library answers used it.
    assert ("The other." in everything) is (state != "deleted")


def test_an_answer_that_used_a_board_is_found_only_with_that_board(stored):
    board, = (p.id for p in Shelf("testuser").places if p.title == "Variants")
    chat("testuser", "document", "attn", "Q Same as on my board?", "A LOOKED UP there.")
    with stored.get_db() as conn:
        stored.db_save_chat_verification(conn.execute("SELECT MAX(id) FROM chats").fetchone()[0],
                                         {"memory": [{"id": board, "kind": "board"}, {"id": "", "kind": "other"}]})
    assert "LOOKED UP" in repr(Shelf("testuser").items())
    whiteboards.delete_whiteboard(board, "testuser")
    assert "LOOKED UP" not in repr(Shelf("testuser").items())


def test_items_read_the_current_text(stored):
    items = Shelf("testuser").items()
    code, = (i for i in items if i.kind == "code")
    assert "temperature = 0.07" in code.text and "tau = 1" not in code.text
    assert [i.kind for i in items if i.refs == code.refs][:3] == ["brief", "question", "question"]
    assert [i.text for i in items if i.refs == ("c0",)] == ["Q: What should I read next?\nA: Start with the survey."]


def test_what_each_kind_says(stored):
    items = Shelf("testuser").items()
    said = {i.kind: i for i in items if i.kind in ("summary", "code", "memo", "whiteboard")}
    assert said["summary"].text == ("SECRET Method\nTwo small matrices\nThey replace one update.\n- The rank is 16\n"
                                    "- rank: size of the update\n- adapter")
    assert said["code"].text == "Contrastive loss\nSECRET pulls pairs together\ntemperature = 0.07"
    assert (said["memo"].text, said["memo"].date) == ("p.3: SECRET check this — The rank is 16.", "2026-11-05")
    # The same lines as serializeBoardForAi in whiteboardModel.js gives for this board.
    assert said["whiteboard"].text.splitlines() == [
        "Frame: Costs", "Paper: Attention", "Sticky: Which one is cheaper?", "Note: Plan — Measure both",
        "Figure: Fig. 2 — SECRET curve (p.4)", "Table: Speed |  | ms", "linear | 3",
        "Link: Plan → Which one is cheaper?: answers", "Link: Fig. 2 → Attention: shows"]
    comparison, = (i for i in items if len(i.refs) == 2)
    assert comparison.title == "Attention · LoRA" and comparison.refs == (ref("Attention"), ref("LoRA"))
    briefs = [i for i in items if i.kind == "brief"]
    assert items[:3] == briefs and "Every word looks at every word." in "".join(i.text for i in briefs)
    questions = items[3:3 + sum(i.kind == "question" for i in items)]
    assert [i.kind for i in questions] == ["question"] * 6 and questions[0].refs == ("c0",) and "Which rank" in questions[-1].text


def test_a_newer_brief_and_the_current_revision_win(stored):
    database.db_save_page_insight("attn", 0, "adaptive_briefing_v3", json.dumps({"headline": "New Brief"}), suffix="ko")
    database.db_save_page_insight("attn", 0, "adaptive_briefing_v3", json.dumps({"headline": "Old parse"}), suffix="ko", content_revision=7)
    assert [i.text for i in Shelf("testuser").items() if i.kind == "brief" and i.title == "Attention"] == ["New Brief"]


def test_a_question_without_an_answer_is_no_item(stored):
    chat("testuser", "paper2code", "new", "Q First?", "Q Second?", "A Second answer.")
    assert [i.text for i in Shelf("testuser").items() if i.title == "Newest" and i.kind == "question"] == [
        "Q: Second?\nA: Second answer."]


def test_the_open_conversation_is_left_out(stored):
    opened = chat("testuser", "document", "lora", "Q Open one?", "A SECRET open")
    items = Shelf("testuser", conversation_id=opened).items()
    texts = [i.text for i in items if i.kind == "question" and i.title == "LoRA"]
    assert not any("Open one?" in text for text in texts) and any("Which rank is used?" in text for text in texts)


def test_ids_grow_only_when_two_start_alike(monkeypatch):
    monkeypatch.setattr(memory_items, "_digest", {"x": "3fa1c0", "y": "3fa2c0", "z": "9bc1c0"}.get)
    assert memory_items._refs("p", ["x", "y", "z"]) == {"x": "p3fa1", "y": "p3fa2", "z": "p9bc"}


def title_of(raw):
    paper("titled", raw, brief={"headline": "Anything"})
    return next(place for place in Shelf("testuser").places if place.id == "titled").title


def test_stored_text_is_cleaned(isolated_dirs):
    assert clean("a[E:ev_1]b<<<NOTE: x>>>c<a2ui>{}</a2ui>d[END UNTRUSTED context]e<<<f") == "abcdef"
    assert clean("<<[E:x]<NOTE: y>>>") == "NOTE: y"      # taking the citation out leaves a marker behind
    assert clean("Shown here [p.4] and [pp.4-6].") == "Shown here (p.4) and (pp.4-6)."  # else a link to this paper's page 4
    assert title_of("Deep\nLearning | Site <<<NOTE: x>>>") == "Deep Learning / Site"
    assert len(title_of("Long " * 40)) == 70


# ── Search ───────────────────────────────────────────────

def item(text, *refs, kind="question"):
    return Item(refs or ("p3fa",), "Paper", kind, "2026-12-20", text)


def test_words_and_question_both_count():
    both = item("loss 온도")
    # "loss" is only in the search words, "온도" only in the question.
    assert search([item("loss loss loss"), item("온도 온도 온도"), both], "loss", "온도는 왜 낮아?")[0] == both


def test_a_rare_word_weighs_more_than_a_common_one():
    rare = item("adapter")
    assert search([*(item(f"loss {n}") for n in range(5)), rare], "loss adapter", "")[0] == rare


def test_a_kind_is_found_by_its_name():
    code, board = item("def loss(): ...", kind="code"), item("three variants", "b07e", kind="whiteboard")
    items = [item("Which loss is used?"), code, board]
    assert search(items, "Paper2Code", "") == [code]
    assert search(items, "whiteboard", "") == [board]


def test_only_named_places_are_searched():
    named, elsewhere = item("loss, once in a longer text", "p3fa", "b07e"), item("loss loss loss", "p9bc")
    assert search([elsewhere, named], "loss", "") == [elsewhere, named]
    assert search([elsewhere, named], "loss", "", refs=["b07e", "p000"]) == [named]


def test_a_named_place_without_a_match_gives_its_brief_and_latest_questions():
    items = [item("other", "p9bc", kind="brief"), item("one", kind="brief"), item("newest"), item("older"), item("code", kind="code")]
    assert search(items, "zebra", "zebra", refs=["p3fa"]) == items[1:]
    assert search(items, "zebra", "zebra") == []


def test_limits():
    long = [item(f"loss {n} " + "x" * 3_000) for n in range(8)]
    assert [len(i.text.strip("…")) for i in search(long, "loss", "")] == [2_000] * 3
    assert len(search([item("loss")] * 10, "loss", "")) == 6
    rest = search([*long[:2], item("loss " + "y" * 1_600), item("loss " + "z" * 900)], "loss", "", refs=["p3fa"])
    assert sum(len(i.text.strip("…")) for i in rest) == 6_000      # the last one gets what is left


def test_a_long_text_is_cut_around_the_words():
    text = "x " * 2_500 + "needle" + " y" * 2_000
    cut = search([item(text)], "needle", "")[0].text
    assert "needle" in cut and cut.startswith("…") and cut.endswith("…") and cut.strip("…") in text
    assert search([item("needle " + text)], "zebra", "", refs=["p3fa"])[0].text.startswith("needle x")
    at_the_end = search([item("x" * 2_990 + " needle")], "needle", "")[0].text
    assert at_the_end.endswith("needle") and len(at_the_end) == 2_001
