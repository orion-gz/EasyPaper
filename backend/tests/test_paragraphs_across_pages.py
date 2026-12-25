"""MinerU puts a paragraph that runs over a page end into one block; the printed lines tell where the page ends."""
import pytest

from services.pdf_parser import _find_cross_page_split


def _split(text, last_lines, first_lines):
    return _find_cross_page_split(text, "Running Head\n" + last_lines + "\n12\n", "Running Head\n" + first_lines + "\nThe next paragraph.\n13\n")


@pytest.mark.parametrize("current, following, last_lines, first_lines", [
    # Japanese has no spaces: the page ends in the middle of what looks like one word.
    ("自動付与結果に加えFタームを付", "与する根拠となる記載箇所を提示できれば，付与者が判断できる．",
     "自動付与結果に加え\nFタームを付", "与する根拠となる記載箇所を提示\nできれば，付与者が判断できる．"),
    # Less than a line is left for the next page.
    ("この手法は文書の構造を解析することにより，順序を正しく推定することができ", "る．",
     "この手法は文書の構造を解析することにより，\n順序を正しく推定することができ", "る．"),
    # A bracket opens on the page of the words it holds.
    ("提案手法では文書の構造を解析して得られる", "「読む順序」を利用して本文を並べ替える．",
     "提案手法では文書の構造を\n解析して得られる", "「読む順序」を利用して本文を\n並べ替える．"),
])
def test_a_paragraph_without_spaces_is_cut_at_the_letter(current, following, last_lines, first_lines):
    assert _split(current + following, last_lines, first_lines) == (current, following)


@pytest.mark.parametrize("current, following, last_lines, first_lines", [
    ("We measured the response of the system under several conditions and compared it with other", "models.",
     "We measured the response of the system under several\nconditions and compared it with other", "models."),
    # "the number of" stands on both pages; only one of them begins a line there.
    ("The model has two filters, which we set to match the number of", "temporal filters along with the number of channels.",
     "The model has two filters, which we set\nto match the number of", "temporal filters along with the number of channels."),
    # A formula is never cut: it goes with the page its first letter stands on.
    ("The parameters are found by an iterative procedure that minimizes", "$x_1$ and the distance to the target.",
     "The parameters are found by an iterative\nprocedure that minimizes", "x1 and the distance to the target."),
])
def test_a_paragraph_with_spaces_is_cut_between_the_printed_lines(current, following, last_lines, first_lines):
    assert _split(current + " " + following, last_lines, first_lines) == (current, following)


def test_a_word_divided_by_the_page_end_stands_on_both_pages():
    assert _split("The approach won the competition (code and documentation at http://example.org), which uses filters.",
                  "The approach won the competition (code and documenta-", "tion at http://example.org), which uses filters.") == (
        "The approach won the competition (code and documenta-", "tion at http://example.org), which uses filters.")


def test_a_paragraph_that_ends_on_its_page_stays_whole():
    text = "The results of all the models are shown below and compared with the others in Table 1."
    lines = "The results of all the models are shown\nbelow and compared with the others in Table\n1."
    assert _split(text, lines, "1.\nbelow and compared with nothing") is None


def test_a_misread_word_is_not_taken_for_the_page_end():
    text = "The scores of the second model are diferent from the previous results of the first one."
    lines = "The scores of the second model are different from the\nprevious results of the first one."
    assert _split(text, lines, "from the previous experiments we know the scores.") is None
