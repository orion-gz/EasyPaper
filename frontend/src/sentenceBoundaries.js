// LaTeX spans. Prices such as "$5 ... $10" are not math: no space follows the opening $ or
// precedes the closing one, and no digit follows the closing $. (Same rule as MATH_SPAN in Python)
const MATH_SPAN = /\$\$[\s\S]*?\$\$|(?<!\\)\$(?=\S)[^$]*?(?<=\S)\$(?!\d)/g;

// Numbers and labels that belong to a title: "1.", "2.1.", "A.1.", "IV.", "Fig. 3.", "표 2." (Same as _LABEL_RE in Python)
const LABEL = /^(?:\*\*)?(?:(?:[A-Z]\.?)?\d+(?:\. ?\d+)*|(?:[A-Za-z]+\.?|\p{L}{1,4}) ?(?:[A-Z]\.?)?\d{1,3}(?:\.\d+)*|(?:[A-Za-z]+\.? )?(?:[A-Z]|[IVX]+))$/u;

// Words that open a new sentence even after what looks like an abbreviation: "... in Appendix B. We show"
// (Same as _STARTER_RE in Python)
const STARTER = /^(?:\*\*)?(?:The|We|In|For|This|These|It|As|When|While|Then|If|To|All|They|By|From|Moreover|Finally|However|Our|Here|Since|Note|Thus|Hence|There|Each|Both|That)(?![\p{L}\p{N}_])/u;

// Shared by PDF selection and bounded text alignment. Offsets are UTF-16.
export function splitIntoSentences(fullText) {
  const sentenceRanges = [];

  // 먼저 문단 단위(\n\n)로 1차 분할 수행
  const paraRegex = /\n{2,}/g;
  let lastParaIndex = 0;
  let match;
  const paras = [];

  while ((match = paraRegex.exec(fullText)) !== null) {
    paras.push({
      text: fullText.substring(lastParaIndex, match.index),
      start: lastParaIndex,
      end: match.index
    });
    lastParaIndex = paraRegex.lastIndex;
  }
  paras.push({
    text: fullText.substring(lastParaIndex),
    start: lastParaIndex,
    end: fullText.length
  });

  const abbreviations = new Set([
    'al', 'fig', 'figs', 'eq', 'eqs', 'ref', 'refs', 'tab', 'tabs',
    'eg', 'ie', 'vol', 'no', 'vs', 'dr', 'prof', 'approx', 'etc', 'cf',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
    'sec', 'sect', 'app', 'chap', 'ch', 'pp', 'p', 'est', 'ave', 'st', 'dept'
  ]);

  for (const para of paras) {
    const paraText = para.text;
    const paraStart = para.start;
    if (!paraText.trim()) continue;

    // 문단 내부에서 구두점을 기준으로 2차 문장 분할
    // PDF 텍스트는 수식의 말줄임표를 ". . ."로 띄어 쓰므로 하나의 구두점으로 묶는다.
    const candRegex = /((?:\.(?:\s?\.){2,}[。．！？.!?।॥؟۔]*|[。．！？.!?।॥؟۔]+)(?:[」』”’）】》〉"')\]]|\*\*(?=\s|$))*)(\s*)/g;
    // 수식 안의 마침표(\left., "0 . \tag{3}")는 문장 끝이 아니므로 같은 길이로 가리고 찾는다.
    const masked = paraText.replace(MATH_SPAN, m => '\0'.repeat(m.length));
    let lastSentenceIndex = 0;
    let sMatch;

    while ((sMatch = candRegex.exec(masked)) !== null) {
      const puncIndex = sMatch.index;
      const punc = sMatch[1];
      const whitespace = sMatch[2];
      const nextIndex = puncIndex + punc.length + whitespace.length;

      if (nextIndex >= paraText.length) {
        // 문단 끝 부분
        const sentenceText = paraText.substring(lastSentenceIndex, puncIndex + punc.length);
        if (sentenceText.trim()) {
          sentenceRanges.push({
            text: sentenceText,
            start: paraStart + lastSentenceIndex,
            end: paraStart + puncIndex + punc.length
          });
        }
        lastSentenceIndex = nextIndex;
        continue;
      }

      // 굵은 글씨 표시는 문장 경계를 바꾸지 않는다: "... by default. **Results.** We ..."
      const rest = paraText.slice(nextIndex);
      const nextChar = rest[/^\*\*\p{L}/u.test(rest) ? 2 : 0];
      // 전각 글자("Ｆｉｇ．１", "９４．２％")도 반각과 같은 규칙으로 읽는다.
      const leftText = masked.substring(lastSentenceIndex, puncIndex).normalize('NFKC').trim();
      const following = nextChar.normalize('NFKC');

      if (/[.．]/.test(punc)) {
        if (LABEL.test(leftText) || leftText.endsWith('(')) continue;

        if (/\b(?:e\.g|i\.e)$/i.test(leftText)) continue;

        // 약어, 머리글자("J. Smith"), 점으로 이은 약어("w.r.t. the")
        const words = leftText.split(/[\s,()\[\]{}.]+/);
        const lastWord = words.length > 0 ? words[words.length - 1].toLowerCase().replace(/[^a-z]/g, '') : '';
        if (!STARTER.test(rest)) {
          if (abbreviations.has(lastWord) && !(['etc', 'al'].includes(lastWord) && /^\p{Lu}/u.test(following))) continue;
          if (['figure', 'table'].includes(lastWord) && /^\d/.test(following)) continue;
          if (/(?<!\p{L})(?:[A-Z]|[A-Za-z](?:\. ?[A-Za-z])+)$/u.test(leftText) && /^[\p{Lu}\p{Ll}]/u.test(following)) continue;
        }

        // 소수점 패턴 (\d.\d)과 부록 번호 ("Table A.1")
        if (!whitespace && /(?:\d|(?<![A-Za-z\d])[A-Z])$/.test(leftText) && /^\d/.test(following)) continue;

        // 수식/등식 중간의 점이나 연산자 앞에서는 문장을 끊지 않음 (예: "x = 0.38 + y", "a. = b")
        if (/^[=<>+\u2212\u22c5*/\u00d7\u00f7^_]/.test(following)) continue;
      }

      // Preserve internal dotted abbreviations and domains.
      if (!whitespace && /^[a-z]/.test(following) && /[A-Za-z]$/.test(leftText)) continue;

      const sentenceText = paraText.substring(lastSentenceIndex, puncIndex + punc.length);

      // 말줄임표(점 3개)는 새 문장의 첫 글자가 뒤따를 때만 문장 끝이다
      // (예: "{0, . . . , L}", "p(x0 . . . xL)", "1, 2, ... n"). 괄호가 열려 있으면 수식 내부로 본다.
      if (/^\.(?:\s?\.){2}[^。！？.!?।॥؟۔]*$/.test(punc)) {
        const opened = (sentenceText.match(/[([{]/g) || []).length;
        const closed = (sentenceText.match(/[)\]}]/g) || []).length;
        // 굵은 글자(**X**G)도 수식의 변수로 본다.
        if (opened > closed || !/^[\p{Lu}\p{Lt}\p{Lo}"“'‘「『《]/u.test(rest[0])) continue;
      }

      if (sentenceText.trim()) {
        sentenceRanges.push({
          text: sentenceText,
          start: paraStart + lastSentenceIndex,
          end: paraStart + puncIndex + punc.length
        });
      }
      lastSentenceIndex = nextIndex;
    }

    if (lastSentenceIndex < paraText.length) {
      const remaining = paraText.substring(lastSentenceIndex);
      if (remaining.trim()) {
        sentenceRanges.push({
          text: remaining,
          start: paraStart + lastSentenceIndex,
          end: paraStart + paraText.length
        });
      }
    }
  }

  return sentenceRanges;
}
