# First live screenshot panel · 2026-12-09

**9 of 12 sites downloaded one PNG; 3 declined to capture.** All 12 returned to their starting root scroll coordinates. MDN and Scrollama are repeatable compatibility gaps on finite pages. The endless feed stopped safely rather than delivering a misleading “full” image.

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
| Finite quote feed | Grew from **10 to 100 quotes** during Save. The 15,971-pixel PNG includes the final George R.R. Martin quote and footer, also reached by scrolling a separate tab to the end. Interior quote-by-quote ordering not verified. |
| Endless paragraphs | Grew from **2 to 50 blocks** during Save. Size-limit message after 27 s, zero downloads, starting scroll restored. Boundary result, not a successful full-feed capture. |
| Delayed insertion | Zero boxes just before Save, one at completion. PNG shows one intact red box and both controls. A second capture begun **after** insertion produced a byte-identical PNG. |

Local evidence: `artifacts/live-sites/2026-12-09T05-37-41-777Z/` (complete panel, viewport references, actual downloads and independent reference comparisons); `artifacts/live-sites/2026-12-09T05-40-39-481Z/` (delayed-start retries). `mise run test:browser` also passed. Its deterministic fixtures did not predict the two live finite-page refusals; keep those cases in the panel.

QA tooling preflight (WSL): `gstack: ok 1.109.2.0 for=qa (pins: skipped (no project))`. The extension captures themselves ran in native Windows Chromium with the repository's pinned Node version.
