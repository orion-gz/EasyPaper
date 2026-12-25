import test from 'node:test'
import assert from 'node:assert/strict'
import { splitIntoSentences as split } from '../src/sentenceBoundaries.js'

for (const [text, expected] of [
  ["First sentence. lowercase follows.", ["First sentence.", "lowercase follows."]],
  ["Done. (Next sentence.) Last.", ["Done.", "(Next sentence.)", "Last."]],
  ["He said \"Done.\" Next.", ["He said \"Done.\"", "Next."]],
  ["첫 문장입니다.다음 문장입니다.", ["첫 문장입니다.", "다음 문장입니다."]],
  ["Done.Next sentence.", ["Done.", "Next sentence."]],
  ["Count is 3. 2024 was next.", ["Count is 3.", "2024 was next."]],
  ["Use e.g. apples and pears. Next.", ["Use e.g. apples and pears.", "Next."]],
  ["See Fig. 2 and Eq. 3. Next.", ["See Fig. 2 and Eq. 3.", "Next."]],
  ["Use apples etc. Next.", ["Use apples etc.", "Next."]],
  ["See example.com for version 3.14. Next.", ["See example.com for version 3.14.", "Next."]],
  ["1. Introduction\nFirst sentence. Second.", ["1. Introduction\nFirst sentence.", "Second."]],

  ['最初です。次です。最後です。', ['最初です。', '次です。', '最後です。']],
  ['本当！？はい。', ['本当！？', 'はい。']],
  ['「最初です。」次です。', ['「最初です。」', '次です。']],
  ['第一句。第二句！第三句？', ['第一句。', '第二句！', '第三句？']],
  ['最初です。\n 次です。', ['最初です。', '次です。']],
  ['Version 3.0 is ready. Next sentence.', ['Version 3.0 is ready.', 'Next sentence.']],
  ['Dr. Smith works here. Next sentence.', ['Dr. Smith works here.', 'Next sentence.']],
  ['The threshold is p = 0.38 in our test. Next sentence.', ['The threshold is p = 0.38 in our test.', 'Next sentence.']],
  ['यह पहला वाक्य है। यह दूसरा वाक्य है। तीसरा॥', ['यह पहला वाक्य है।', 'यह दूसरा वाक्य है।', 'तीसरा॥']],
  ['এটি প্রথম বাক্য। এটি দ্বিতীয়।', ['এটি প্রথম বাক্য।', 'এটি দ্বিতীয়।']],
  ['هل هذا صحيح؟ نعم.', ['هل هذا صحيح؟', 'نعم.']],
  ['یہ پہلا جملہ ہے۔ دوسرا جملہ۔', ['یہ پہلا جملہ ہے۔', 'دوسرا جملہ۔']],
  ['第一句。第二句！', ['第一句。', '第二句！']],
  // An ellipsis inside a formula is not a sentence end, spaced or not.
  ['Layers l ∈ {0, . . . , L − 1}. In this case, it moves.', ['Layers l ∈ {0, . . . , L − 1}.', 'In this case, it moves.']],
  ['Layers l ∈ {0,...,L − 1}. In this case, it moves.', ['Layers l ∈ {0,...,L − 1}.', 'In this case, it moves.']],
  ['We infer p(¯x0,t . . . x¯L−1,t|x¯L). This is hard.', ['We infer p(¯x0,t . . . x¯L−1,t|x¯L).', 'This is hard.']],
  ['We infer p(x0 . . . ¯xL) now. This is hard.', ['We infer p(x0 . . . ¯xL) now.', 'This is hard.']],
  ['The set (W1 . . . WL) is fixed. Next.', ['The set (W1 . . . WL) is fixed.', 'Next.']],
  ['For n = 1, 2, . . . we repeat. Next.', ['For n = 1, 2, . . . we repeat.', 'Next.']],
  ['Wait... Then it stopped.', ['Wait...', 'Then it stopped.']],
  ['Wait . . . Then it stopped.', ['Wait . . .', 'Then it stopped.']],
  ['For n = 1, 2, . . . . Then stop.', ['For n = 1, 2, . . . .', 'Then stop.']],
  ['(He waited...) Then it stopped.', ['(He waited...)', 'Then it stopped.']],
  ['글쎄... 그렇다.', ['글쎄...', '그렇다.']],
  ['Really...? Yes.', ['Really...?', 'Yes.']],
  ['Intro . . . . . . 12 Methods . . . . . . 15', ['Intro . . . . . .', '12 Methods . . . . . .', '15']],
  // A full stop inside LaTeX is part of the formula.
  ['$$\n\\left. \\frac { a } { b } \\right| = 0 . \\tag{3}\n$$', ['$$\n\\left. \\frac { a } { b } \\right| = 0 . \\tag{3}\n$$']],
  ['The $x _ { t } \\mathrm { i . e . , } y$ term is small. Next.', ['The $x _ { t } \\mathrm { i . e . , } y$ term is small.', 'Next.']],
  ['It moves at time $t$. The next step follows.', ['It moves at time $t$.', 'The next step follows.']],
  ['It costs $5. We paid $10. Done.', ['It costs $5.', 'We paid $10.', 'Done.']],
  // The number of a section belongs to its title, in bold type and in an appendix too.
  ['**1. Introduction**', ['**1. Introduction**']],
  ['**4.1. Datasets** We use three. All are public.', ['**4.1. Datasets** We use three.', 'All are public.']],
  ['A.1. Data preparation', ['A.1. Data preparation']],
  ['**B.2. Other algorithms**', ['**B.2. Other algorithms**']],
  ['The results in Table A.1 show it. Done.', ['The results in Table A.1 show it.', 'Done.']],
  // Many Japanese papers end their sentences with a wide full stop.
  ['本稿では手法を提案する．次に，精度を示す．', ['本稿では手法を提案する．', '次に，精度を示す．']],
  ['精度は９４．２％である．次の文．', ['精度は９４．２％である．', '次の文．']],
  ['１．はじめに', ['１．はじめに']],
  ['２．１．実験設定', ['２．１．実験設定']],
  // Bold marks do not change where a sentence ends.
  ["It is the default. **Other methods.** As shown, it works. Next.", ["It is the default.", "**Other methods.**", "As shown, it works.", "Next."]],
  ["It is reported. **Stage 1** is first.", ["It is reported.", "**Stage 1** is first."]],
  ["**One ends. Two ends.** Three.", ["**One ends.", "Two ends.**", "Three."]],
  ["Blood Med. **30**, 3601 (2024).", ["Blood Med. **30**, 3601 (2024)."]],
  ["The rows **X**1 ... **X**G follow. Next.", ["The rows **X**1 ... **X**G follow.", "Next."]],
  // The label of a caption or a part belongs to its title.
  ["Figure 2. Results of the test. Next.", ["Figure 2. Results of the test.", "Next."]],
  ["**Fig. 3.** The number of operations. Next.", ["**Fig. 3.** The number of operations.", "Next."]],
  ["TABLE II. The settings. Next.", ["TABLE II. The settings.", "Next."]],
  ["**IV. EXPERIMENTS**", ["**IV. EXPERIMENTS**"]],
  ["B. The model", ["B. The model"]],
  ["Fig. S3. Other runs", ["Fig. S3. Other runs"]],
  ["그림 3. 실험 결과. 다음 문장.", ["그림 3. 실험 결과.", "다음 문장."]],
  ["図３．提案手法．次の文．", ["図３．提案手法．", "次の文．"]],
  ["网络的总层数为 3．下一句．", ["网络的总层数为 3．", "下一句．"]],
  ["Ｆｉｇ．１ Ｔｈｅ ｈｉｓｔｏｒｙ", ["Ｆｉｇ．１ Ｔｈｅ ｈｉｓｔｏｒｙ"]],
  ["As Figure. 6 shows, it is small. Next.", ["As Figure. 6 shows, it is small.", "Next."]],
  ["See the figure. Next.", ["See the figure.", "Next."]],
  ["Received 2021. Accepted now.", ["Received 2021.", "Accepted now."]],
  ["2021. 11. 23", ["2021. 11. 23"]],
  // Names and dotted abbreviations go on, a variable ends its sentence.
  ["The gradient w.r.t. the input of i.i.d. samples. Next.", ["The gradient w.r.t. the input of i.i.d. samples.", "Next."]],
  ["By J. Smith, K. et al. and L. van der Maaten. Next.", ["By J. Smith, K. et al. and L. van der Maaten.", "Next."]],
  ["By J. d. R. Mill and N. d. Freitas. Next.", ["By J. d. R. Mill and N. d. Freitas.", "Next."]],
  ["It holds for each i. Larger values follow.", ["It holds for each i.", "Larger values follow."]],
  ["More is in Appendix B. We show it here.", ["More is in Appendix B.", "We show it here."]],
  ["The samples are i.i.d. The rest follows.", ["The samples are i.i.d.", "The rest follows."]],
  ["The map g(.) is fixed. Next.", ["The map g(.) is fixed.", "Next."]],
  ["Open example.org/forum?id=3 first. Next.", ["Open example.org/forum?id=3 first.", "Next."]],
]) {
  test(`sentence boundaries preserve offsets: ${text}`, () => {
    const ranges = Array.from(split(text))
    assert.deepEqual(ranges.map(r => r.text.trim()), expected)
    for (const r of ranges) assert.equal(text.slice(r.start, r.end), r.text)
  })
}
