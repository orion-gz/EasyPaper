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
]) {
  test(`sentence boundaries preserve offsets: ${text}`, () => {
    const ranges = Array.from(split(text))
    assert.deepEqual(ranges.map(r => r.text.trim()), expected)
    for (const r of ranges) assert.equal(text.slice(r.start, r.end), r.text)
  })
}
