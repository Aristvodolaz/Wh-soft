# INVENTUM creative direction evaluation matrix

Status: PROVISIONAL. Direction C is the provisional selection, pending owner approval. Scores are design-agent judgement (1 = weak, 5 = strong), untested with users. Higher is better in every column; for "implementation complexity" 5 means least work.

Previews: [A](direction-a-precision-control.html) · [B](direction-b-approachable-intelligence.html) · [C](direction-c-adaptive-operations.html) · [overview board](creative-directions.html)

| Criterion | A · Precision and Control | B · Approachable Intelligence | C · Adaptive Operations |
| --- | --- | --- | --- |
| Distinctiveness | 3 | 3 | 4 |
| Accessibility | 4 | 3 | 5 |
| Small-business usability | 3 | 5 | 4 |
| Enterprise credibility | 5 | 3 | 4 |
| Cross-platform consistency | 3 | 3 | 5 |
| Implementation complexity (5 = least work) | 2 | 2 | 4 |
| **Total (of 30)** | **20** | **19** | **26** |

## Reasons

- **Distinctiveness.** A: 2x2 grid marks are common. B: shelf-frame-with-dot resembles generic app icons. C: staircase growing from one accent module carries the tagline; risk is a bar-chart reading.
- **Accessibility.** C uses only token colours; the token set has 33 light and 33 dark contrast pairs that pass (recorded in BRAND_BOOK_NOTES.md). A adds teal and B relies on warm paper with soft contrast; neither is in the verified pair list. Computed pair checks are on each preview page.
- **Small-business usability.** B is the most plain-spoken and card-based. C is calm and clear; A is table-first and dense.
- **Enterprise credibility.** A is strongest for warehouse buyers. C is dense where needed (WMS density tokens already exist).
- **Cross-platform consistency.** C matches the colours already used by Web and Android. A needs a new primary ramp; B needs a new type family and palette treatment.
- **Implementation complexity.** C needs no palette migration. A and B need token, component and Android changes.

## Provisional selection: Direction C

Selected because it is the only direction that expresses "from a single shelf to a distribution center" in the mark, and the only one with zero palette migration cost. Directions A and B contribute: A's strict tabular treatment for WMS screens, B's plain-language status wording for MICRO.

This is a recommendation, not an approval. The repository history records Direction C as the working direction (commit 61f2d554); final owner approval and trademark clearance are still required.

## Reversibility

Colour is token-driven and the mark is a small SVG set, so switching direction later means changing tokens and replacing the files in `design-system/brand/logo/`.
