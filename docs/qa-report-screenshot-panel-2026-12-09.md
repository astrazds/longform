# First live screenshot panel · 2026-12-09

**First-run rubric tally: 0 full passes, 1 observed boundary (endless), 2 finite-page compatibility failures (MDN and Scrollama), 9 unverified.** The nine delivered images are not nine passes: each still needs some manual acceptance or repeat coverage. The initial runner observed one download for each of those nine and none for the three refusals, but stopped counting before teardown. All 12 returned to their starting root scroll coordinates.

Windows, Chromium 151.0.7922.34, Longform 1.3.5 at `b64fa92`, 1280 × 800, DPR 1. The [rubric](screenshot-rubric.md) describes the fresh-profile procedure. This is a desktop baseline, **not release sign-off**: not every seam, post-capture interaction, Cancel path or display density was reviewed.

| Case | Evidence from the first complete panel |
|---|---|
| IANA | 1280 × 910. Pixel-for-pixel match with an independent full-page browser reference. |
| W3C article | 1280 × 4881. All 6,247,680 pixels matched an independent reference, including every stitch and the bottom edge. |
| Hacker News | 1280 × 1217. Ranked list, “More” and footer visible. A separately loaded edition differed at 782 pixels; no exact-match claim. |
| Book catalog | 1280 × 2549. Five rows of four covers and final pagination visible. Not a pixel-identical reference match. |
| MDN documentation | No file. “This page kept changing” after 14.8 s; same outcome on a fresh load with three extra seconds before Save. |
| Bootstrap carousel | 1280 × 3061. One coherent slide, three featurettes and footer visible; no repeated navbar. |
| Leaflet tutorial | 1280 × 6816. Visible embedded maps rendered with tiles; article reached the final section and footer. |
| DataTables | 1280 × 2075. Visible rows 1–5, code example and outer footer captured; not the entire virtual dataset. |
| Scrollama | No file. “This page kept changing” after 3.1 s. Same result after a three-second wait before Save. |
| Finite quote feed | Counted **10 quotes before the click and 100 at completion**. The 15,971-pixel PNG includes the final George R.R. Martin quote and footer, also reached by scrolling a separate tab to the end. The independent reference PNG was 16,002 px tall (31 px taller); another reference measured 15,980 px. These different renders do not establish whether content is missing. Full coverage and interior quote ordering are unverified. |
| Endless paragraphs | Grew from **2 to 50 blocks** during Save. Size-limit message after 27 s, zero downloads, starting scroll restored. Boundary result, not a successful full-feed capture. |
| Delayed insertion | The PNG shows one intact red box and both controls; a capture begun after insertion was byte-identical. The original count preceded Playwright's click auto-wait. That run did **not** establish whether the box appeared during capture. |

Local evidence: `artifacts/live-sites/2026-12-09T05-37-41-777Z/` (complete panel, viewport references, actual downloads and independent reference comparisons); `artifacts/live-sites/2026-12-09T05-40-39-481Z/` (delayed-start retries). `mise run test:browser` also passed. Its deterministic fixtures did not predict the two live finite-page refusals; keep those cases in the panel.

QA tooling preflight (WSL): `gstack: ok 1.109.2.0 for=qa (pins: skipped (no project))`. The extension captures themselves ran in native Windows Chromium with the repository's pinned Node version.

## Verification after runner fixes

The first instrumented panel (`artifacts/live-sites/2026-12-09T06-04-34-118Z/`) again produced nine downloads and three refusals. The red box arrived **637 ms after Save, during validation**. Despite producing a PNG, this attempt was correctly marked `not-exercised` and the panel returned nonzero.

A cold insertion rerun (`2026-12-09T06-07-53-966Z`) observed the box **455 ms after the actual Save click**, inside “Capturing section 0 of 1…”. Its downloaded PNG shows one complete red box and both controls. A deliberately early insertion (`2026-12-09T06-08-01-091Z`, delay 1250 ms) arrived **260 ms before Save** and was correctly marked `not-exercised`. These are separate attempts, not replacements for the misses.

The follow-up runner (`6cd4f82`) was also checked against three controlled cases in sandboxed Chromium. The extension worker loaded without `--no-sandbox`. With the target renderer paused, the scroll probe timed out while the file still saved and decoded. Canceling a real download produced `failed` with browser reason `canceled`. Stalling inspection **after** saving a valid PNG produced `driver-error` with `delivery: completed`; the file remained available. These checks verify the runner’s verdicts, not additional website passes.
