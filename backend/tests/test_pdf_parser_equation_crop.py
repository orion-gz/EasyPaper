"""extract_pdf_images()가 만드는 "Equation N" 항목의 크롭 영역 회귀 테스트.

_find_page_equations()의 진화 과정에서 실제로 관찰된 네 가지 오탐지를 각각
막는다:
1. 문단 여백까지 통째로 캡처되어 실제 수식보다 훨씬 넓어지는 문제(가장 먼저
   고친 버그).
2. 반대로, 한 시각적 줄이 PyMuPDF에 의해 여러 line 객체로 쪼개져 번호가 붙은
   조각만 잡히고 수식 앞부분이 잘리는 문제(위 수정이 야기한 회귀).
3. (22)/(23)처럼 촘촘히 쌓인 서로 다른 수식이 하나로 합쳐지는 문제.
4. 분수/피스와이즈(case)처럼 여러 행에 걸친 수식에서 번호 자신의 작은
   bbox만 잡혀 숫자만 확대되어 잘리는 문제.
5. 2단 레이아웃에서 번호처럼 보이는 오탐지(예: "(MI)")가 좌/우 컬럼을
   가리지 않고 양쪽 문단을 통째로 삼키는 문제.
6. 유난히 위/아래로 큰 bbox를 가진 줄(억양 부호 등)이 자기 수식뿐 아니라
   바로 아래/위 다른 수식의 번호와도 겹쳐, 두 수식 모두에 중복으로
   흡수되는 문제(실제 관찰 - (22)의 본문 줄이 (23)에도 잘못 흡수됨).
7. Figure/Table 캡션처럼 페이지 폭 대부분을 차지하는 줄이 "문단 줄 폭
   추정치"를 부풀려, 정상 크기의 문단 줄까지 "수식만큼 좁다"고 잘못
   판단해 흡수해버리는 문제.
8. 억양 부호·합/적분 기호 렌더링 등으로 세로로 유난히 큰 bbox를 가진
   줄이 흡수되면서 growing rect가 급격히 커지고, 그 순간 위/아래 문단
   줄과도 겹침 비율 임계값을 넘겨 연쇄적으로 흡수되는 도미노 문제
   (실제 논문 PDF 전수 조사로 재발견, 3차 수정 이후에도 남아있었음).
9. 수식 직전/직후의 짧은 도입·설명 문장이 폭이 좁아 기존 폭 비율
   가드를 통과해 gap 조건만으로 거의 항상 흡수되는 문제(위와 같은
   조사로 재발견).
10. 수식이 페이지 하단 가까이 있으면, 그 아래 페이지 쪽수(running
    footer)가 좁고 gap도 작아 2단계 흡수 조건을 통과해 함께 캡처되는
    문제(실사용 스크린샷으로 재발견).
11. 언더스코어가 빠진 채 추출된 첨자 변수명("rcode", "rformat" 등)이
    길이 3자 이상의 순수 알파벳 단어 조건을 우연히 만족해 수식 본문
    줄 자체가 산문으로 오판되고, 정작 번호("(9)")만 따로 떨어져 나가
    번호 하나만 확대된 아주 작은 오버레이가 되던 문제(실제 The
    Flexibility Trap 논문에서 재현).
"""

import fitz
import pytest

from services.pdf_parser import extract_pdf_images


def _pt(entry, page_width=595, page_height=842):
    x0 = entry["left"] / 100 * page_width
    x1 = x0 + entry["width"] / 100 * page_width
    y0 = entry["top"] / 100 * page_height
    y1 = y0 + entry["height"] / 100 * page_height
    return x0, y0, x1, y1


def test_equation_crop_does_not_widen_to_paragraph_margin(tmp_path):
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)

    # 문단 본문 줄들 - 왼쪽 여백(x=50)에서 시작하고, 수식 위/아래 40pt 이내에 위치
    page.insert_text((50, 200), "This paragraph line sits above the equation and starts at the left margin.", fontsize=9)
    page.insert_text((50, 260), "This paragraph line sits below the equation and also starts at the left margin.", fontsize=9)

    # 수식은 문단 여백보다 훨씬 안쪽(x=220)에서 시작 - 들여쓰기/중앙 정렬된 수식 흉내
    page.insert_text((220, 230), "x = y + z    (3)", fontsize=11)

    path = tmp_path / "equation.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    eq_entries = [r for r in result if r.get("label") == "Equation 3"]
    assert len(eq_entries) == 1
    entry = eq_entries[0]

    page_width = 595
    paragraph_left_pct = (50 / page_width) * 100
    # 수식 자신의 시작 위치(x=220 부근)보다 왼쪽으로는 확장되지 않아야 한다 -
    # 특히 문단 왼쪽 여백(50pt)까지 통째로 캡처되면 안 된다.
    assert entry["left"] > paragraph_left_pct + 10


def test_equation_split_across_lines_captures_full_row(tmp_path):
    """"u_n = ... (   -2b ... + I_n)   (22)"처럼 한 시각적 줄이 여러 개의
    insert_text 호출(=PyMuPDF line 객체)로 나뉘어 있어도, 번호가 붙은 조각만
    잡히지 않고 같은 행 전체가 캡처돼야 한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((150, 200), "u_n = u_(n-1) + dt (", fontsize=11)
    page.insert_text((350, 200), "-2b u_n_tilde - w0^2 v_(n-1) + I_n)", fontsize=11)
    page.insert_text((520, 200), "(22)", fontsize=11)
    path = tmp_path / "split_row.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 22"]
    assert len(entries) == 1
    x0, _, x1, _ = _pt(entries[0])
    # 맨 앞 조각("u_n = ...")의 시작 위치(150pt) 근처까지 왼쪽 경계가
    # 확장돼야 한다 - 번호("(22)", x=520)만 잡히면 안 된다.
    assert x0 < 160
    assert x1 > 530


def test_stacked_equations_do_not_merge_into_each_other(tmp_path):
    """연속으로 촘촘히 쌓인 별개의 두 수식 (22)/(23)은 서로 합쳐지지 않고
    각자 자기 행만 캡처해야 한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((150, 200), "u_n = u_(n-1) + dt (", fontsize=11)
    page.insert_text((350, 200), "-2b u_n_tilde - w0^2 v_(n-1) + I_n)", fontsize=11)
    page.insert_text((520, 200), "(22)", fontsize=11)
    page.insert_text((250, 222), "v_n = v_(n-1) + dt u_n", fontsize=11)
    page.insert_text((520, 222), "(23)", fontsize=11)
    path = tmp_path / "stacked.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    eq22 = [r for r in result if r.get("label") == "Equation 22"][0]
    eq23 = [r for r in result if r.get("label") == "Equation 23"][0]
    _, _, _, eq22_y1 = _pt(eq22)
    _, eq23_y0, _, _ = _pt(eq23)
    # (22)의 크롭이 (23)의 행 전체를 집어삼킬 만큼 아래로 번지면 안 된다.
    # 각 항목에 독립적으로 붙는 4pt 패딩(_emit) 때문에 경계에서 약간(최대
    # ~8pt) 겹치는 것은 정상이므로, 실제 병합(수십 pt 이상 침범)만 잡도록
    # 넉넉한 허용치를 둔다.
    assert eq22_y1 <= eq23_y0 + 10
    eq23_x0, _, _, _ = _pt(eq23)
    assert eq23_x0 < 260


def test_piecewise_equation_captures_all_case_lines(tmp_path):
    """분수/피스와이즈(case)처럼 수식이 여러 행에 걸쳐 있고 번호가 그 사이에
    자기 행으로 떠 있는 경우, 번호 자신의 작은 bbox만 잡혀 숫자만 확대되어
    잘리면 안 되고 위/아래 case 행이 모두 포함돼야 한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((220, 150), "A e^(-t/tau)   cond_1,  A > 0", fontsize=10)
    page.insert_text((520, 158), "(1)", fontsize=11)
    page.insert_text((220, 168), "B e^(-t/tau)   cond_2,  B < 0", fontsize=10)
    path = tmp_path / "piecewise.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 1"]
    assert len(entries) == 1
    _, y0, _, y1 = _pt(entries[0])
    # 두 case 행(139~171pt 부근)이 모두 포함될 만큼 세로로 넓어야 한다 -
    # 번호 자신의 작은 bbox(약 15pt)만 잡히면 안 된다.
    assert y1 - y0 > 30


def test_equation_number_does_not_bridge_columns(tmp_path):
    """2단 레이아웃에서 오른쪽 컬럼의 수식이 좌/우 컬럼을 가로질러 왼쪽
    문단까지 삼키면 안 되고, 로마 숫자처럼 생긴 괄호 약어(예: "(MI)")는
    수식으로 잡히면 안 된다.

    insert_textbox()로 각 컬럼을 한 문단(하나의 PyMuPDF 블록에 여러 줄이
    자동 줄바꿈되어 들어감)으로 만든다 - insert_text()를 줄마다 따로
    호출하면 줄마다 별도 블록이 생겨 실제 PDF의 문단 블록 구조(여러 줄이
    한 블록으로 묶임)와 달라지고, "(MI)"로 끝나는 줄이 속한 문단의 나머지
    줄들이 2단 감지에 기여하지 못해 테스트가 실제 동작을 반영하지 못한다."""
    doc = fitz.open()
    page = doc.new_page(width=612, height=792)
    left_text = (
        "Subsequently the simple classifier module based on fully connected "
        "layers is followed to predict the categories for EEG signals here we "
        "also devise a visualization strategy to project the class activation "
        "mapping onto the brain topography finally we have conducted many experiments "
        "on three public datasets and compared the results with those of several other "
        "methods that were trained on the same recordings under the same conditions."
    )
    # "(MI)"로 끝나는 줄바꿈이 자연스럽게 생기도록 자동 줄바꿈에 맡긴다.
    right_text = (
        "these methods extract features and perform classification for "
        "different tasks for example common spatial pattern csp is used "
        "to enhance spatial features for motor imagery tasks called (MI) "
        "the filter bank is further embedded for frequency rhythms here."
    )
    page.insert_textbox(fitz.Rect(50, 90, 300, 200), left_text, fontsize=9)
    page.insert_textbox(fitz.Rect(320, 90, 570, 160), right_text, fontsize=9)
    page.insert_text((400, 163), "y = a x + b", fontsize=9)
    page.insert_text((555, 163), "(3)", fontsize=9)
    # 왼쪽 컬럼에도 같은 높이에 다른 수식이 있다.
    page.insert_text((120, 230), "u = v + w", fontsize=9)
    page.insert_text((400, 230), "r = s t", fontsize=9)
    page.insert_text((555, 230), "(4)", fontsize=9)
    path = tmp_path / "two_column.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    assert not [r for r in result if r.get("label") == "Equation MI"]
    for label in ("Equation 3", "Equation 4"):
        entries = [r for r in result if r.get("label") == label]
        assert len(entries) == 1
        x0, _, x1, _ = _pt(entries[0], page_width=612, page_height=792)
        # 왼쪽 컬럼(약 50~300pt)까지 번져서는 안 된다 - 오른쪽 컬럼(약 320pt~) 안에만 있어야 한다.
        assert x0 > 300


def test_tall_shared_line_is_not_double_claimed_by_two_equations(tmp_path):
    """억양 부호 등으로 인해 유난히 위/아래로 큰 bbox를 가진 줄은, 자기
    수식뿐 아니라 바로 아래 다른 수식의 번호와도 겹칠 수 있다. 이런 줄은
    "자기 자신의 원래 후보 줄"과 겹침이 더 강한 쪽에만 귀속돼야 하고, 두
    수식 모두에 중복으로 흡수되면 안 된다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((150, 200), "x = y (", fontsize=11)
    # 큰 폰트로 그린 조각 - PyMuPDF가 "x = y (" 옆줄과 합쳐 유난히 키가 큰
    # line을 만든다(억양 부호가 있는 실제 글리프의 bbox 오버슈트를 흉내).
    page.insert_text((200, 205), "TALLBIT", fontsize=26)
    page.insert_text((520, 200), "(1)", fontsize=11)
    # 바로 아래, 촘촘히 쌓인 별개의 수식
    page.insert_text((250, 218), "p = q", fontsize=11)
    page.insert_text((520, 218), "(2)", fontsize=11)
    path = tmp_path / "tall_shared_line.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    eq1 = [r for r in result if r.get("label") == "Equation 1"][0]
    eq2 = [r for r in result if r.get("label") == "Equation 2"][0]
    eq1_x0, _, _, _ = _pt(eq1)
    eq2_x0, _, _, _ = _pt(eq2)
    # 키 큰 조각("x = y (TALLBIT", x=150 부근)은 Equation 1에만 속해야 한다.
    # Equation 2는 자기 자신의 본문("p = q", x=250 부근)에서만 시작해야
    # 하고, 위로 번져서 Equation 1의 내용까지 포함하면 안 된다.
    assert eq1_x0 < 160
    assert eq2_x0 > 240


def test_equation_does_not_cascade_via_tall_glyph_line(tmp_path):
    """억양 부호·합/적분 기호 렌더링 등으로 세로로 유난히 큰 bbox를 가진
    줄 하나가 1단계에서 먼저 흡수되면, growing rect의 세로 범위가 급격히
    커지면서 그 순간 위/아래 문단 줄과도 새로 겹침 비율 임계값을 넘겨
    다음 반복에서 또 흡수되는 도미노가 실제 논문 PDF(Kingma & Welling
    VAE 논문)에서 재현되었다 - 섹션 제목+문단 두 개가 통째로 캡처됨.
    여기서는 위/아래 문단 줄과 세로로 겹치는 큰 폰트 기호("BIGSYM")를
    수식 옆에 배치해 같은 조건을 재현한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((50, 200), "This paragraph line sits above the equation naturally.", fontsize=9)
    page.insert_text((220, 225), "x = y", fontsize=11)
    page.insert_text((260, 220), "BIGSYM", fontsize=24)
    page.insert_text((400, 225), "(1)", fontsize=11)
    page.insert_text((50, 270), "This paragraph line sits below the equation naturally.", fontsize=9)
    path = tmp_path / "tall_glyph_domino.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 1"]
    assert len(entries) == 1
    x0, _, _, _ = _pt(entries[0])
    # 문단 왼쪽 여백(x=50)까지 흡수되면 안 된다 - 흡수 전이라면 수식 자신의
    # 시작 위치(x=220 부근)에서 크게 벗어나지 않아야 한다.
    assert x0 > 150, f"위쪽 문단 줄이 도미노로 흡수되어 좌측 경계가 넓어짐: {entries[0]}"


def test_equation_does_not_absorb_short_lead_in_sentence(tmp_path):
    """수식 바로 위의 짧은 도입 문장("The process can be expressed as")은
    폭이 좁아 기존 폭 비율 가드(_EQ_ABSORB_MAX_WIDTH_RATIO)만으로는
    걸러지지 않고 gap 조건까지 통과해 거의 항상 흡수되는 문제가 실제
    논문 PDF(EEG Conformer 논문 등) 다수에서 재현되었다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    # 정상적인 컬럼 폭 추정치를 위한 참조 문단 줄 (수식과는 멀리 떨어짐)
    page.insert_text((49, 100), "This is body paragraph line filling most of the column width here now please.", fontsize=10)
    page.insert_text((49, 200), "The process can be expressed as", fontsize=10)
    page.insert_text((90, 220), "f(x) = a x + b", fontsize=11)
    page.insert_text((300, 220), "(1)", fontsize=11)
    path = tmp_path / "lead_in_sentence.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 1"]
    assert len(entries) == 1
    x0, y0, _, _ = _pt(entries[0])
    # 도입 문장의 좌측 여백(x=49)이나 그 줄 자체(y=189~203)까지 확장되면
    # 안 된다 - 수식 자신의 시작 위치(x=90, y=208) 근처에 머물러야 한다.
    assert x0 > 70, f"도입 문장의 좌측 여백까지 확장됨: {entries[0]}"
    assert y0 > 195, f"도입 문장 줄까지 흡수됨: {entries[0]}"


def test_equation_does_not_absorb_page_footer_number(tmp_path):
    """수식이 페이지 하단 여백(running footer 영역) 가까이 있으면, 그
    아래 고립된 페이지 쪽수가 폭이 좁고 gap도 작아 2단계 흡수 조건을
    통과해 함께 캡처되는 문제가 실사용 스크린샷(원 논문의 Equation 3,
    Equation 7)에서 재현되었다. 페이지 상/하단 65pt 이내 = 헤더/푸터
    영역이라는 기존 관례(표 구분선 탐지에 이미 쓰임)를 재사용해 막는다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    # 정상적인 컬럼 폭 추정치를 위한 참조 문단 줄 (수식과는 멀리 떨어짐) -
    # 없으면 페이지에 남는 줄이 쪽수 하나뿐이라 폭 비율 추정치가 그
    # 쪽수 자신의 폭으로 수렴해버려(자기 참조), 흡수 여부와 무관하게
    # 항상 배제되는 것처럼 보이는 착시가 생긴다.
    page.insert_text((49, 100), "This is body paragraph line filling most of the column width here now please.", fontsize=10)
    # 수식을 페이지 하단 65pt 여백(842-65=777) 안쪽에 배치해 실제 사례와
    # 같은 조건(수식과 쪽수 사이 간격이 좁음)을 재현한다.
    page.insert_text((220, 800), "f(x) = a x + b", fontsize=11)
    page.insert_text((450, 800), "(1)", fontsize=11)
    page.insert_text((295, 818), "5", fontsize=10)
    path = tmp_path / "page_footer.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 1"]
    assert len(entries) == 1
    x0, _, _, y1 = _pt(entries[0])
    # 수식 본문("f(x) = a x + b", x=220 부근)은 여전히 온전히 포함돼야
    # 하고(페이지 여백 배제가 같은 행 재구성까지 막으면 안 됨), 쪽수
    # 줄(y=807~821)까지 아래로 번지면 안 된다.
    assert x0 < 230, f"수식 본문 조각이 잘못 배제됨: {entries[0]}"
    assert y1 < 815, f"페이지 쪽수가 함께 캡처됨: {entries[0]}"


def test_wide_caption_line_does_not_inflate_paragraph_width_estimate(tmp_path):
    """Figure/Table 캡션처럼 페이지 폭 대부분을 차지하는 줄이 있으면,
    "정상 크기 문단 줄" 판단 기준(문단 줄 폭 추정치)이 그 캡션 폭까지
    부풀려져서 진짜 온전한 문단 줄까지 수식에 흡수돼버리는 회귀가 있었다."""
    doc = fitz.open()
    page = doc.new_page(width=612, height=792)
    # 페이지 폭 대부분을 차지하는 캡션 줄(약 500pt, 페이지 폭의 82%)
    page.insert_text((55, 300), "Figure 1. A very long caption that spans almost the entire page width here.", fontsize=9)
    # 문단 줄 - 페이지 폭의 약 55%(수식과 무관한 온전한 문장)
    page.insert_text((55, 340), "This paragraph line describes the context around the equation below fully.", fontsize=9)
    page.insert_text((55, 400), "This paragraph line comes right after the equation and continues the text.", fontsize=9)
    page.insert_text((220, 370), "a = b + c", fontsize=11)
    page.insert_text((520, 370), "(1)", fontsize=11)
    path = tmp_path / "wide_caption.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 1"]
    assert len(entries) == 1
    _, y0, _, y1 = _pt(entries[0], page_width=612, page_height=792)
    # 위/아래 문단 줄(각각 y~300-450 부근)까지 통째로 흡수되면 안 된다 -
    # 수식 자신의 좁은 높이(수십 pt 이내)만 캡처해야 한다.
    assert y1 - y0 < 60


def test_equation_body_with_subscript_like_variable_names_is_absorbed(tmp_path):
    """수식 본문에 언더스코어 없이 추출된 첨자 변수명("rcode", "rformat" 등,
    실제로는 LaTeX에서 r_code/r_format처럼 첨자로 렌더링됨)이 섞여 있으면,
    산문 판별 휴리스틱(길이 3자 이상의 순수 알파벳 단어 비율)이 우연히
    "산문처럼 보임"으로 오판할 수 있다. 그러면 번호("(1)")와 같은 행에
    있는데도 흡수되지 않아, 번호 자신의 아주 작은 bbox만 오버레이가 되고
    실제 수식 본문("r = rcode + rformat.")은 통째로 빠지던 문제가 있었다.
    "=" 같은 수식 연산자가 있으면 산문 판별보다 우선해 흡수 대상으로
    인정해야 한다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((200, 400), "r = rcode + rformat.", fontsize=10)
    page.insert_text((520, 400), "(1)", fontsize=10)
    path = tmp_path / "subscript_vars.pdf"
    doc.save(str(path))
    doc.close()

    result = extract_pdf_images(str(path))
    entries = [r for r in result if r.get("label") == "Equation 1"]
    assert len(entries) == 1
    x0, _, x1, _ = _pt(entries[0])
    # 수식 본문("r = rcode...", x=200 부근)까지 왼쪽 경계가 확장돼야 한다 -
    # 번호("(1)", x=520)만 잡히면 안 된다.
    assert x0 < 210, f"수식 본문이 산문으로 오판되어 흡수되지 않음: {entries[0]}"
    assert x1 > 530


def _equations(tmp_path, *texts, prose="The results in this section were measured on the same machine as all of the others before.", font="helv"):
    """본문 두 줄(오른쪽 끝이 단의 끝)과 주어진 (x, y, 텍스트)로 만든 쪽의 번호 수식."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    right = 50 + fitz.get_text_length(prose, fontsize=11)
    page.insert_text((50, 100), prose, fontsize=11)
    page.insert_text((50, 700), prose, fontsize=11)
    for x, y, text in texts:
        x = right - fitz.get_text_length(text, fontname=font, fontsize=11) if x is None else x
        page.insert_text((x, y), text, fontname=font, fontsize=11)
    path = tmp_path / "labels.pdf"
    doc.save(str(path))
    doc.close()
    return [r for r in extract_pdf_images(str(path)) if (r.get("label") or "").startswith("Equation")]


def _equation_labels(*args, **options):
    return sorted(r["label"] for r in _equations(*args, **options))


def test_parenthesised_numbers_that_are_not_equation_numbers(tmp_path):
    """표 칸, 본문 끝, 함수 인자·위첨자는 수식 번호가 아니다."""
    assert _equation_labels(
        tmp_path,
        (60, 200, "Few-Shot (8)"), (200, 200, "14.0"), (260, 200, "67.9"),  # 표의 행 이름
        (60, 220, "12.3 (350)"), (200, 220, "(350)"),  # 표본 수를 적은 칸
        (None, 300, "this can be trained with very limited data and (3)"),  # 단 끝에서 끝난 본문
        (60, 400, "p = f(1)"),  # 함수 인자
        (60, 420, "Trainable params (M)"),
        (60, 440, "where K = 4 was used for all of the runs and"), (400, 440, "(5)"),  # 수식이 섞인 본문
    ) == []


def test_numbered_equations_are_kept(tmp_path):
    assert _equation_labels(
        tmp_path,
        (200, 200, "y = a x + b"), (None, 200, "(1)"),  # 단 끝에 맞춘 번호
        (200, 300, "u = v + w (2)"),  # 한 줄로 합쳐진 번호
        (200, 400, "p < q"), (400, 400, "(3)"),  # 단 끝이 아닌 탭 위치의 번호
        (200, 500, "maximum"), (None, 500, "(4)"),  # 연산자 없는 수식
    ) == ["Equation 1", "Equation 2", "Equation 3", "Equation 4"]


@pytest.mark.parametrize("number, label", [
    ("(1.4)", "1.4"), ("(2-1)", "2-1"), ("(A.3)", "A.3"), ("(B2)", "B2"), ("(II.3)", "II.3"), ("(3a)", "3a"), ("( 5 )", "5"),
])
def test_the_number_can_have_a_chapter_or_a_letter(tmp_path, number, label):
    assert _equation_labels(tmp_path, (200, 200, "y = a x + b"), (None, 200, number)) == [f"Equation {label}"]


@pytest.mark.parametrize("number, label", [("（３）", "3"), ("（３．２）", "3.2")])
def test_the_number_can_be_in_full_width_letters(tmp_path, number, label):
    assert _equation_labels(tmp_path, (200, 200, "ｙ＝ａｘ＋ｂ"), (None, 200, number), font="china-s") == [f"Equation {label}"]


def test_the_values_of_a_table_are_not_chapter_numbers(tmp_path):
    """오차나 t 값을 괄호에 적은 표가 단의 폭을 다 쓰면 마지막 열이 수식 번호 자리에 온다."""
    assert _equation_labels(
        tmp_path,
        (60, 200, "Math > 3.32"), (300, 200, "0.18"), (None, 200, "(0.02)"),
        (60, 220, "Reading > 3.32"), (300, 220, "0.41**"), (None, 220, "(2.15)"),
        (300, 240, "(1.15)"), (None, 240, "(1.21)"),  # 값 아래에 적은 오차
    ) == []


def test_an_index_inside_a_formula_is_not_its_number(tmp_path):
    """TeX의 위첨자 "h⁽²⁾"는 수식 조각의 끝에 오기도 한다. 아래첨자 뒤에 수식이 이어진다."""
    assert _equation_labels(
        tmp_path, (120, 200, "y = a + b (2)"), (165, 207, "k"), (183, 200, "+ d = 1"), (None, 200, "(20.27)"),
    ) == ["Equation 20.27"]


def test_the_last_piece_of_a_formula_can_lack_an_operator(tmp_path):
    assert _equation_labels(
        tmp_path,
        (120, 200, "I = H + "), (None, 200, "P[s]P[r|s] log2 P[r|s] . (4.7)"),
        (120, 220, "I = H + "), (None, 220, "which holds for (8)"),  # 문장의 끝
        (60, 240, "ResNet"), (None, 240, "B x (9)"),  # 표의 칸
    ) == ["Equation 4.7"]


def test_a_formula_can_touch_its_number_at_the_end_of_the_column(tmp_path):
    assert _equation_labels(tmp_path, (None, 200, "L = q(h) + log p(v, h) - t L(10.23)"), (None, 300, "p = q(h) + f(1)")) == ["Equation 10.23"]


def test_a_long_formula_above_its_number_is_taken_in(tmp_path):
    """줄을 꽉 채운 수식은 번호가 다음 줄에 찍힌다. 마지막 조각은 넓고 등호가 없다."""
    [equation] = _equations(
        tmp_path, (90, 200, "y = a b"), (150, 200, "+ (dd X X dd) + Tr(dd X X dd X X dd X X dd X X dd X X dd)"), (None, 216, "(3)"))
    x0, y0, x1, y1 = _pt(equation)
    assert x0 < 92 and y0 < 192


def test_the_page_number_below_a_formula_is_no_part_of_it(tmp_path):
    """아래 여백이 넓은 책은 쪽수가 _EQ_PAGE_MARGIN_EXCLUDE보다 안쪽에 있다."""
    text = (50, 680, "The last line of a paragraph on this page.")
    [equation] = _equations(tmp_path, text, (200, 740, "y = a x + b"), (None, 740, "(5.54)"), (261, 757, "129"))
    assert _pt(equation)[3] < 750
    # 분모는 수식의 일부다.
    [equation] = _equations(tmp_path, text, (200, 740, "y = a x +"), (252, 732, "b"), (252, 747, "2"), (None, 740, "(5.54)"))
    assert _pt(equation)[3] > 749


def test_page_without_text_lines_needs_a_formula_beside_the_number(tmp_path):
    """낱말마다 줄이 따로인 PDF에는 단의 끝을 알려 줄 본문 줄이 없다."""
    words = [(72, 100, "Desideratum"), (160, 100, "(I)"), (200, 100, "Degrees"), (270, 100, "of"), (310, 100, "Plausibility")]
    assert _equation_labels(tmp_path, *words, (200, 200, "y = a x + b"), (480, 200, "(1)"), prose="") == ["Equation 1"]


KOREAN = "제안한 방법은 기존 방법보다 적은 자료를 이용하여 영상을 학습하고 분류한다. "


@pytest.mark.parametrize("script,prose,font", [
    (False, "The energy that every operation of the whole network takes is estimated from the values given above.", "helv"),
    (True, "The energy that every operation of the whole network takes is estimated from the values given above.", "helv"),
    (False, KOREAN, "korea"),
])  # 첨자 "x_i^e"는 본문 한 행을 두 줄로 나눈다.
def test_full_width_text_around_a_number_means_one_column(tmp_path, script, prose, font):
    """나란히 놓인 두 캡션 때문에 2단으로 잘못 본 쪽에서 번호만 잡히면 안 된다."""
    doc = fitz.open()
    page = doc.new_page(width=612, height=792)
    caption = "Trade-offs between the energy use and the accuracy of all models that were trained for this comparison. " * 3
    page.insert_textbox(fitz.Rect(108, 400, 296, 520), caption, fontsize=9)
    page.insert_textbox(fitz.Rect(318, 400, 504, 520), caption, fontsize=9)
    right = 108 + fitz.get_text_length(prose, font, 9)
    first, second = prose[:48], prose[48:]
    middle = 108 + fitz.get_text_length(first, fontsize=9)
    for y in (180, 260, 340):
        page.insert_text((108, y), first if script else prose, fontsize=9, fontname=font)
        if script:
            page.insert_text((middle - 3, y - 3), "e", fontsize=5)
            page.insert_text((middle - 3, y + 2), "i", fontsize=5)
            page.insert_text((middle, y), second, fontsize=9)
    for y, x, body, number in ((220, 240, "- P(b) = 4.6 x F(b)", "(23)"), (300, 120, "- Q(b) = 0.9 x S(b)", "(24)")):
        page.insert_text((x, y), "1", fontsize=9)  # 숫자뿐인 조각도 본문 안에서는 수식이다.
        page.insert_text((x + 20, y), body, fontsize=9)
        page.insert_text((right - fitz.get_text_length(number, fontsize=9), y), number, fontsize=9)
        for line in range(-2, 3):  # 여백의 줄 번호
            page.insert_text((73, y + line * 12), str(270 + line), fontsize=9)
    path = tmp_path / "captions.pdf"
    doc.save(str(path))
    doc.close()

    boxes = {r["label"]: _pt(r, page_width=612, page_height=792) for r in extract_pdf_images(str(path)) if (r.get("label") or "").startswith("Equation")}
    assert sorted(boxes) == ["Equation 23", "Equation 24"]
    for number, left in (("23", 240), ("24", 120)):  # 가운데 놓인 수식과 왼쪽에 붙은 수식
        x0, y0, x1, y1 = boxes[f"Equation {number}"]
        assert left - 5 < x0 <= left and x1 > right - 2
        assert y1 - y0 < 25


def test_korean_text_in_the_other_column_is_no_part_of_a_formula(tmp_path):
    """영문 낱말만 세면 한글 쪽의 본문 줄은 영문 캡션뿐이라, 캡션이 단을 가로지르는 쪽을 1단으로 보았다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((180, 100), "Figure 1. The shape of all test functions with two peaks", fontsize=9)
    for y in range(130, 700, 16):
        page.insert_text((310, y), KOREAN[:23], fontsize=10, fontname="korea")
        if abs(y - 300) > 20:
            page.insert_text((50, y), KOREAN[:23], fontsize=10, fontname="korea")
    page.insert_text((60, 300), "f(x) = 1 - x + y", fontsize=10)
    page.insert_text((255, 300), "(8)", fontsize=10)
    path = tmp_path / "columns.pdf"
    doc.save(str(path))
    doc.close()
    [equation] = [r for r in extract_pdf_images(str(path)) if (r.get("label") or "").startswith("Equation")]
    x0, y0, x1, y1 = _pt(equation)
    assert 50 < x0 < 60 and 268 < x1 < 280 and y1 - y0 < 25


@pytest.mark.parametrize("rows", [
    [(120, 254, "y = a x + b")],
    [(150, 254, "y = a x + f"), (120, 270, "where f is the activation function.")],  # 번호는 설명 줄에 있다.
])
def test_the_last_korean_line_above_a_formula_is_no_part_of_it(tmp_path, rows):
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    line = KOREAN[:27]
    for y, text in ((194, line), (214, line), (234, "로 한다."), (300, line)):
        page.insert_text((50, y), text, fontsize=11, fontname="korea")
    right = 50 + fitz.get_text_length(line, "korea", 11)
    for x, y, text in rows + [(right - 14, rows[-1][1], "(5)")]:
        page.insert_text((x, y), text, fontsize=11)
    path = tmp_path / "last_line.pdf"
    doc.save(str(path))
    doc.close()
    [equation] = [r for r in extract_pdf_images(str(path)) if (r.get("label") or "").startswith("Equation")]
    x0, y0, x1, y1 = _pt(equation)
    assert 110 < x0 < 120 and y0 > 236


def test_korean_words_in_a_formula(tmp_path):
    """첨자의 낱말과 경우를 나누는 짧은 말은 문장이 아니다."""
    rows = (200, 200, "Lsum = Lab분류 + Lcd검출 + Lef회귀 (3)"), (200, 300, "y ="), (240, 292, "1 (x > 0)"), (240, 310, "0 (그 외)"), (None, 300, "(4)")
    first, second = sorted(_equations(tmp_path, *rows, font="korea"), key=lambda r: r["label"])
    assert (first["label"], second["label"]) == ("Equation 3", "Equation 4")
    assert _pt(second)[1] < 285 and _pt(second)[3] > 310


def test_blanks_around_the_number_in_a_korean_paper(tmp_path):
    """한글 문서는 번호의 자리를 빈칸으로 맞추기도 한다. 빈칸까지 재면 번호가 단의 끝을 넘는다."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    line = KOREAN[:27]
    right = 50 + fitz.get_text_length(line, "korea", 11)
    for y in (200, 300):
        page.insert_text((50, y), line, fontsize=11, fontname="korea")
    for x, text in ((120, "y"), (130, "="), (145, "x"), (right - fitz.get_text_length("      (10)", fontsize=11), "      (10)  ")):
        page.insert_text((x, 250), text, fontsize=11)
    path = tmp_path / "blanks.pdf"
    doc.save(str(path))
    doc.close()
    [equation] = [r for r in extract_pdf_images(str(path)) if (r.get("label") or "").startswith("Equation")]
    assert _pt(equation)[2] < right + 6


def test_number_printed_twice_does_not_break_extraction(tmp_path):
    """같은 자리에 두 번 찍힌 번호 때문에 그 쪽의 그림·표 추출까지 실패했다."""
    twice = (None, 200, "(1)")
    assert _equation_labels(tmp_path, (200, 200, "y = a x + b"), twice, twice) == ["Equation 1"]
