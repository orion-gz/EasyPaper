# Research Graph → Whiteboard (short design)

## Intent
From a selected paper node in the Research Graph, create a whiteboard built from
that paper and its connected papers. Graph relations become connectors on the board.
Content is either written by AI right away, or left as a skeleton that the user can
fill later with an "AI fill" button that works on the board as it is.

## Approaches
1. Two separate builders (AI build, skeleton build) with no shared fill step.
   Fill-later would need a third path. Rejected: duplicated logic.
2. **Picked:** one pipeline. Skeleton = the existing deterministic Research Graph
   layout with no LLM call. "AI fill" = one in-place pass over the current board.
   The existing seed-scoped AI auto-build stays as the "AI write now" option because it
   already clusters zones with the LLM and streams progressively.
3. Always skeleton → automatic fill even for "AI write now". Rejected for now: the fill
   pass cannot re-cluster zones, so it produces a weaker layout than the existing
   single-pass AI build.

## Decisions
- Graph paper detail panel gets a "Whiteboard" action. It routes to
  `#whiteboard?seed=<docId>`, which opens the existing auto-build modal with the
  seed scope pre-selected and target = new board.
- Modal gets a "Write mode" choice: AI writes now / skeleton only.
- Backend `ai-auto-build` accepts `skeleton: true`: no LLM call, no chat rate limit,
  emits deterministic zones + papers + connectors only.
- Whiteboard topbar gets "AI fill" when the board has papers. It sends the board's
  papers (max 10) and its paper-to-paper connectors (`board_links`) to the same
  endpoint with `scope: "board"`. AI may overwrite everything (connector labels and
  explanations, per-paper notes) and add new items (matrix, synthesis).
- Fill never moves existing items. Zones and `add_paper` from the LLM are ignored.
  Notes are written into an existing note for that paper (`sourceDocId`) or placed
  beside the paper group. Matrix and synthesis go below the current content.

## Non-goals
- Re-laying out a user-edited board during fill.
- Boards with more than 10 papers: fill uses the first 10.
