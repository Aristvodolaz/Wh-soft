# Creative direction review

Status: IMPLEMENTED (three directions) · Direction C **approved by the owner** as the working direction (2026-12-16).

Visual board: [../../../design-system/brand/concepts/creative-directions.html](../../../design-system/brand/concepts/creative-directions.html) (opens in any browser; no network needed).

## The three directions

| | A · Precision and Control | B · Approachable Intelligence | C · Adaptive Operations |
| --- | --- | --- | --- |
| Concept | Structured modules, measured, enterprise | Warm, guiding, plain language | Modular and growing; one system at any scale |
| Mark | 2×2 modules, one outlined | Rounded shelf frame with a status dot | Staircase of modules growing from one accent module |
| Palette | slate + teal | warm paper + ink + green/amber | blue primary + burnt-orange accent |
| Type | IBM Plex | Manrope + Exo 2 (landing) | DM Sans + IBM Plex Mono |
| Strength | Enterprise credibility | Friendly for MICRO | Matches the tagline; no migration cost |
| Risk | Cold for owners | Weak WMS signal; contrast work in dark | Staircase may read as a bar chart; needs clear-space rules |

## Scorecard (1 weak to 5 strong; design-director judgement, untested)

| Criterion | A | B | C |
| --- | --- | --- | --- |
| Brand relevance | 3 | 4 | 5 |
| Distinctiveness | 3 | 2 | 4 |
| Small-business accessibility | 3 | 5 | 4 |
| Enterprise credibility | 5 | 3 | 4 |
| Scalability (MICRO to WMS) | 3 | 3 | 5 |
| Cross-platform compatibility | 4 | 4 | 4 |
| Accessibility | 4 | 4 | 4 |
| Implementation cost (higher = cheaper) | 4 | 3 | 4 |
| Long-term consistency | 4 | 3 | 4 |
| **Total** | **33** | **31** | **38** |

## Provisional selection: Direction C

**Justification.** C is the only direction whose mark carries the company's own concept ("from a single shelf to a distribution center") without illustration. It scales to a 16 px favicon. It keeps the blue primary already used in the web and Android code, so the change to production code is limited to the landing page and the accent colour. It gives the MICRO and WMS profiles one visual system.

**What is borrowed from the other directions.** From A: a strict numeric and table-first treatment for WMS screens. From B: plain-language status labels for MICRO. Neither changes the selection.

**Reversibility.** Everything is token-driven. Changing the primary or accent is a token edit, regenerated into Web and Android outputs (verified in [TEST_RESULTS.md](../TEST_RESULTS.md) AT-DS-01). The mark is a single SVG file set. The reversal cost is therefore low.

**Approved.** The owner approved C as the working direction on 2026-12-16. Changing it later is still possible through tokens and SVG files.

## Preserved alternatives

A and B remain in the board file for future review. If the owner selects another direction, change the logo SVGs, the accent/primary tokens and the landing components. The product components remain the same.
