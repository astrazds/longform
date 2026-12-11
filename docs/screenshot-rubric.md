# Cross-site screenshot acceptance

Test the PNG that **Longform Save** downloads, not a browser-native full-page screenshot. The question is whether the image contains the right content **once, in order, to the last expected pixel**, and whether the tab is usable afterward. A download alone answers none of those questions.

[First baseline and observed limitations (2026-12-09)](qa-report-screenshot-panel-2026-12-09.md).

## Run the panel

From the repository root, with the [project tools installed](../CONTRIBUTING.md):

```sh
mise run install
mise run browser:install
mise run test:live
# Focused rerun, with the same settings:
mise exec -- node scripts/live-sites.mjs append endless insertion
# Give a finite page three extra seconds, or let the red box finish inserting:
mise exec -- node scripts/live-sites.mjs --settled docs sticky insertion
```

This opt-in network test runs sequentially, signed out, in a fresh Chromium profile per site at 1280 × 800 CSS pixels, DPR 1. Chromium’s sandbox is required; if it cannot launch, the case records a setup error rather than retrying without the sandbox. The runner opens the unpacked extension via the browser action, presses Save, and records the actual download. Each run gets its own ignored `artifacts/live-sites/<timestamp>/`: `report.json`, viewport references (`*-before.png`, `*-after.png`) and the unscaled first PNG when copying it succeeds. The JSON distinguishes observed download events (`downloads`), the browser’s delivery result (`delivery`), the retained file (`savedFile`), and decoded dimensions (`png`). `review-png` and `review-refusal` **both require a verdict**. Nonzero exit means at least one case needs investigation; zero does not certify image quality.

For a manual run, use the same URLs, browser zoom 100%, and a clean profile. Start slightly below the top if the page scrolls; **don't scroll through it to preload it**. Keep the target tab active until capture ends. Use a separate reference tab afterward to identify and compare landmarks. If a site serves a consent wall, challenge, missing demo or error page, record *blocked* rather than grading the wall. Don't bypass it.

## The 12 cases

| ID / public page | Why it is here | What decides this case |
|---|---|---|
| `control` · [IANA Example Domains](https://www.iana.org/help/example-domains) | Simple content; no reason to retry | “Example Domains,” body links, and the bottom of the page match. No padded second copy of a short page. |
| `article` · [W3C: Cool URIs](https://www.w3.org/Provider/Style/URI) | Long, mostly static text; seams are easy to miss | Check the title, a paragraph spanning a tile boundary at full zoom, and the final attribution/links. No missing or repeated text line. |
| `news` · [Hacker News](https://news.ycombinator.com/news) | Dense ranked list | From the captured edition: first rank, a middle rank, last rank, then “More.” Ranks appear once and in sequence. Don't compare headlines across different editions. |
| `catalog` · [Books to Scrape](https://books.toscrape.com/) | Multi-column product gallery | Covers, titles and prices align in the first, middle and last rows. Inspect bottom-row images at full size; pagination follows the final row. Don't require page 2. |
| `docs` · [MDN: position](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position) | Documentation with sticky navigation, code and embeds | Heading, syntax/example and final reference sections appear in order. Sticky navigation appears once in the first screen and must not repeat across text; sticky elements anchored to the bottom stay absent. Check a code block across a seam. |
| `carousel` · [Bootstrap Carousel](https://getbootstrap.com/docs/5.3/examples/carousel/) | Moving content above finite static sections | One coherent slide, not slices of two slides. Featurettes stay ordered, the last one and footer are present, and the fixed navbar is not stamped on each tile. |
| `map` · [Leaflet Quick Start](https://leafletjs.com/examples/quick-start/) | Embedded interactive maps/iframes in an article | Compare the visible map rectangles, neighboring text/code and end of tutorial. Require visible tiles if loaded in the reference, not hidden regions of the map. |
| `virtual` · [DataTables Scroller](https://datatables.net/examples/scroller/initialisation/simple.html) | Virtualized rows inside a nested scroller | Compare the first and last **visible** table rows, then the page content below the table. Do not expect all database rows. The table still scrolls independently after capture. |
| `sticky` · [Scrollama Basic](https://russellsamora.github.io/scrollama/basic/) | Scrolling itself changes visible state | Inspect step labels 1–4, in order, without a repeated pinned figure. After capture, scroll back and forward one step: highlighting and the pinned figure must work again. Record instability separately from a complete PNG. |
| `append` · [Quotes to Scrape: scroll](https://quotes.toscrape.com/scroll) | Discrete batches are inserted at the old bottom | Compare quote/author pairs on both sides of an append, not just pixel height. Use a **separate tab** to scroll to a stable end and note the last pair. A successful full-feed claim needs that pair once and no skipped batch. |
| `endless` · [The Internet: Infinite Scroll](https://the-internet.herokuapp.com/infinite_scroll) | Keeps growing as the bottom approaches | Confirm new paragraphs actually arrived (`itemsAtEnd > itemsBeforeClick` or observe manually). There is no final paragraph. Require bounded completion, no silent junk/duplicate tiles and restored scroll. A refusal or a coherent finite slice is **not** a full-feed pass. |
| `insertion` · [Selenium dynamic page](https://www.selenium.dev/selenium/web/dynamic.html) | Delayed insertion **without** requiring a height change | Schedule “Add a box!” and Save. For the cold probe require `trigger: exercised`: the observed box mutation must fall **after the actual click and inside a measured “Capturing section” interval**, not while the button is waiting, the page is preparing, or the PNG is being delivered. The report includes both timestamps and the observed popup phases. A 0 → 1 count is not proof. Rerun a miss; compare with `--settled insertion`, which must show exactly one complete red box and both controls. |

## Score each row

1. **Delivery:** Exactly one decodable PNG for Save; zero for refusal. The runner allows 135 seconds for a terminal message, slightly beyond the [120-second active-work budget](product.md), 10 seconds for a claimed download to appear, and 15 seconds to confirm browser delivery. A browser-reported cancellation or failure, a delivery timeout, a duplicate, and a proven corrupt PNG fail the case. Local copying and inspection each have a separate 15-second budget. A local error leaves a completed delivery intact; if the copy succeeded, `savedFile` identifies the PNG for manual inspection. Events are counted through the after checks, a one-second grace period, inspection and popup closure.
2. **Coverage and seams:** Compare top, middle and bottom landmarks from the table. At 100% zoom check every tile join for blank strips, clipped letters, repeated rows or placeholders that aren't in the reference. On a stable page the dimensions should match the captured root extent × DPR (allow 1 px rounding); investigate differences, accounting for scrollbar removal/reflow. A matching height cannot prove all rows were captured.
3. **Dynamic content:** Record what actually changed *during* Save. Distinguish a finite page that settles from one that grows continuously. Compare loaded images, scroll-triggered elements and row identities, not animation timestamps. If the trigger didn't fire, mark **not exercised** and rerun; don't award coverage.
4. **Restoration:** Compare before/after scroll (within 1 CSS px) and viewport references. Each post-capture diagnostic has a 10-second deadline. A missing measurement is an evidence error, not proof of restoration; other probes, delivery checks and later sites still run. Verify fixed/sticky controls reappear, the scrollbar works and an interactive element still responds. Apply this even after errors. On an unstable case repeat once with Cancel during capture: no PNG and the same cleanup checks.

For insertion retries, `LONGFORM_INSERTION_DELAY_MS` sets the delay between scheduling the demo's one-second timer and requesting Save (default 525 ms). If the mutation landed after the displayed capture interval, **increase** the delay so Save starts later relative to the mutation; if it landed before that interval, decrease it. Keep both attempts. The timestamps establish overlap with the popup's displayed progress, not the exact moment the capture worker acquired pixels.

| Verdict | Rule |
|---|---|
| **Pass: full root** | Supported finite root, correct PNG, all applicable checks pass. Nested/iframe interiors outside the visible box are not part of the root. |
| **Boundary: safe refusal / bounded slice** | Record which, why, elapsed time, and evidence of growth/instability or a measured size limit. A slice needs identifiable first and last loaded items. A generic error, missing stable content or broken restoration is **not** an acceptable boundary. |
| **Fail** | An in-scope, settled page fails Save, or any result hangs, misrepresents coverage, corrupts the PNG, or leaves the page altered. A refusal on a moving page should also be retried after it settles, when possible. |
| **Blocked / not exercised / unreviewed** | Site unavailable or changed, transition missed, driver failed, or evidence not inspected. Keep it in the denominator. Replace a persistently unavailable URL with one exercising the same behavior, not an easier case. |

Record one line per attempt: `site | build + browser | trigger observed | expected → observed | PNG/reference paths | verdict | defect or reason`. Keep first attempts and retries. Report counts for **full**, **boundary**, **fail**, and **unverified** separately out of 12; never turn boundary results into compatibility passes.

Use the live panel before a capture-engine release or after a scrolling/stitching change, not as a network-dependent CI gate. Require no unexplained failures and no unreviewed rows before claiming the panel passed. Repeat the changing/scrolling rows twice from cold profiles and once at a narrow viewport or higher DPR before claiming broader coverage (use the manual procedure).

Pair it with `mise run test:browser`: the automated suite opens the [smooth-scrolling marquee](../tests/fixtures/smooth-marquee.html) and runs [finite-growth, stalled-resource and mutation scenarios](../scripts/reliability-checks.mjs) on controlled pages. [Finite lazy-load](../tests/fixtures/finite-lazy-load.html) and [same-size mutation](../tests/fixtures/unstable-page.html) are separate fixtures for manual investigation, not pages that command opens. A live failure worth fixing should get a deterministic test.
