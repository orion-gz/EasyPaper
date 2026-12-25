# Related work and reading value

EasyPaper rates every reference of a research paper in one AI call and shows the
same result in the sidebar, on the citations in the text, in the citation preview
and in the research graph.

## What the reader sees

- **Related work tab** (left sidebar, next to the outline and thumbnails): the ten
  most related references with their relevance, how the paper uses them, why they
  are cited, their key concepts and the pages where they are cited. A page button
  scrolls to the citation. A paper you already own opens from its title; for others
  **Find paper** looks up an online link.
- **Highlighted citations**: the same ten are framed wherever they are cited. This
  also works while citation previews are turned off.
- **Citation preview**: shows the relevance of the cited reference. For the ten it
  also shows the reason and the concepts. For any other reference **Explain why it
  is cited** adds them on request.

**Settings > Generation & Automation > Automatically rank related work** ranks a
paper once when it opens. It is off by default; a button in the tab and in the
preview starts the ranking by hand. A paper in a background tab waits until it is
shown. A stored result is always shown without a new AI call.

## In the research graph

- **Links between your papers**: when the citing paper has a ranking, its citation
  links show how the cited paper is used, why it is cited, its concepts and the
  relevance. Without a ranking a link keeps the earlier rule-based description.
- **Line width**: a stronger link between two papers is drawn wider, from 1 to 5
  pixels. The strength is the relevance of a citation, or the score of a link by
  domain, method, shared references or suggestion. Click a link to see its strength,
  or a paper to see those of all its links. Citations without a ranking and links you
  made yourself have no strength and keep a fixed width.
- **Show related work**: select one paper and press the button to see those of its ten
  most related references that are not in your library. They are dashed, temporary
  nodes: they are not saved, do not count in the statistics and disappear when
  another paper is selected. From a node you can look up the paper and import it. If
  the paper has no ranking, the button offers to start one; the graph never starts
  one by itself.

A library paper is matched to a reference by DOI, then arXiv ID, then title (70% of
the words; all of them for a title of up to four words). Each library paper takes its
surest reference, so "Attention Is All You Need" is not linked through "Data Movement
is All You Need".

Ranking or re-analysing a paper also removes its citation links that no reference
supports any more. The graph uses the output language saved with each paper, like the
viewer, and the language setting for papers without one.

## What the numbers mean

Relevance (0–100%) estimates how much a reference helps to understand this paper. It
is neither a text similarity nor a rating of the cited paper. The model sees only
this paper: the bibliography, the sentences around the citations and short section
excerpts. It does not see the cited papers.

| Relation | The paper … |
| --- | --- |
| `uses` | uses the method, model, data or tool |
| `extends` | builds on it or improves it |
| `baseline` | compares its results with it |
| `contrasts` | argues against it or points out its limits |
| `background` | cites it for context or support |

A cited reference needs at least one quote from the paper as evidence. The server
checks the evidence, the keys and the relations, asks the model once to correct an
invalid answer and stores only valid results. Citations shared by several references
are marked as such, so a reason can say that the individual contribution is unclear.

## Tokens

One call rates the whole bibliography. Citation count and position choose 25
references that are sent with more sentences; the others are sent with fewer, so a
paper cited once can still reach the top ten. The reference part of the input is
limited to 40,000 bytes (about 10,000 tokens of English text). Over the limit, the
weakest references lose their quotes first.

Measured with `claude-sonnet-5-5` and Korean output:

| Paper | References | Citation style | Input characters | Output characters | Time |
| --- | --- | --- | --- | --- | --- |
| Attention Is All You Need | 40 | `[12]` | 32,500 | 3,700 | 10–13 s |
| Mamba | 116 | (Gu, Goel, and Ré 2022) | 42,600 | 4,700 | 20 s |
| AlphaFold | 84 | superscript | 42,300 | 3,300 | 18 s |

A small local model on a CPU can take longer than the read timeout: `llama3.1:8b` did
not answer within six minutes on a busy machine.

## Finding the citations

`reference_parser.py` reads the bibliography in several ways and keeps the reading
that the body cites most. It supports numbers in brackets, superscripts such as "3" or "(3)", names with
years, numbered lists that the body cites by name and year, lists in several parts
and lists without a heading, which are searched by their shape up to the end of the
document. `citation_matching.py` finds the citations in the extracted text and
`frontend/src/citationMarkers.js` finds them on the rendered page; both are tested
against `backend/tests/fixtures/citation_cases.json`, so a new form belongs there.

Keys are the printed number, or surname and year (`vaswani2017`). When two papers
share both, the second author joins the key (`gu+goel2022`). A reference that still
cannot be told apart keeps its place in the list without citation locations.

Known limits: superscripts glued to a name that ends in a digit, scanned pages
without text, and printed errors in the citations stay unlinked.

## API and storage

- `GET /api/library/{doc_id}/reference-ranking?target_lang=ko` returns the stored
  ranking or `{"status": "not_analyzed"}`. It never calls the model.
- `POST` to the same path with `{"target_lang": "ko", "force": false}` ranks the
  paper. Requests for the same paper share one call. `force` ranks again and keeps
  the previous result if it fails.
- `GET` and `POST /api/library/{doc_id}/references/{ref_key}/analysis` return one
  reference; `POST` explains it if the ranking did not.
- A ranking has `top` (keys in order) and `items` by key: `score`, `rank`,
  `relation`, `reason`, `concepts`, `pages`, `entry_page` and `library_doc_id`.
- Errors: 404 without a PDF or reference, 409 when the paper changed meanwhile, 422
  for an unsupported language, 502 for a failed or invalid answer, 504 on timeout.
  A document limited to local processing is not sent to an external provider.

Results are stored in `page_insights` as `reference_ranking`, per content revision
and output language. Changing the model keeps them; **Rank again** replaces them.

## Live check

The automated tests mock the model. To judge real answers, run the configured
provider on a local PDF. Nothing is imported or stored:

```sh
python backend/scripts/evaluate_reference_analysis.py --pdf paper.pdf --title "Title" --output /tmp/ranking.json
```

Compare the reasons with the paper. For the
[Attention Is All You Need v7 PDF](https://arxiv.org/pdf/1706.03762v7) the script also
checks that the optimizer the paper adopts [20] outranks a background example [22].
