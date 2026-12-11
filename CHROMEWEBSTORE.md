# Chrome Web Store Listing: Longform

> Last Updated: 2026-12-11

This file is the single source for everything the Chrome Web Store Developer
Dashboard asks for. Longform currently uses the
[manual source installation](README.md#install). No version has been submitted
to the store. A package built with `mise run package:release` is local output,
not a published store release.

## Store Listing

**Extension Name** [REQUIRED]

Longform

The name matches `name` in `manifest.json`.

**Short Description** [REQUIRED]

Capture a full web page as a review-ready PNG, then save it or copy it to the clipboard

The store reads this text from `description` in `manifest.json`. It is 87 of
132 characters. Change it there.

**Detailed Description** [REQUIRED]

The store shows this field as plain text and does not render Markdown. Paste
the block as it is.

```text
Longform captures a full scrollable web page as one PNG that you can save or copy.

Use the image in a design review, page audit, QA report, or another app that accepts images. No account is required.

FEATURES
- Captures the whole scrollable page, not only the part on screen.
- Joins the captured sections into one PNG.
- On an app page that scrolls inside one panel, captures the whole panel and shows the frame around it once.
- Shows a page's top bar and sticky sidebars once, where they sit at the top of the page.
- Hides bottom bars, chat widgets, and scrollbars so that they do not repeat down the image.
- Opens from the toolbar or with the Alt+Shift+L keyboard shortcut.
- Saves a timestamped PNG to your downloads.
- Copies the PNG to the clipboard when the browser supports it.
- Gives short recovery instructions for unsupported pages, clipboard failures, and pages that are too large or cannot be captured completely.

HOW TO USE
1. Open a regular web page.
2. Click the Longform toolbar icon, or press Alt+Shift+L.
3. Choose "Save" or "Copy".
4. Keep the popup open until it says "Download started." or "Copied."

PRIVACY
Longform does not collect, transmit, sell, or remotely store page content, URLs, screenshots, browsing history, analytics events, or clipboard contents. Captures are created locally in your browser and go only where you choose to save, copy, paste, or upload them.

PERMISSIONS
Longform works on a page only after you click its toolbar icon or press its shortcut. It has no access to your sites in advance. It writes to your clipboard only when you choose Copy, and it never reads your clipboard.

LIMITS
- Browser pages such as chrome:// and edge:// pages, extension pages, and similar restricted pages cannot be captured.
- Very large pages can exceed the browser's image size limits.
- An app page with several scrolling panels, or with a panel that changes while Longform scrolls it, is saved as the visible screen only. The popup says so.
- Copy depends on browser support for PNG clipboard writes and on the image size. Use Save if Copy is unavailable.

SUPPORT
Report a problem or suggest an improvement at https://github.com/astrazds/longform/issues
```

**Category** [REQUIRED]

Productivity

**Single Purpose** [REQUIRED]

Capture the current web page as one full-page PNG, then save it locally or copy it to the clipboard.

**Primary Language** [REQUIRED]

English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ✅ Ready | `webstore/assets/screenshot-1-popup-1280x800.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ✅ Ready | `webstore/assets/screenshot-2-capturing-1280x800.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ✅ Ready | `webstore/assets/screenshot-3-result-1280x800.png` |
| Screenshot 4 | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 5 | 1280×800 or 640×400 | ⬜ Not created | |
| Small Promo Tile [RECOMMENDED] | 440×280 | 🟡 Needs update | `webstore/assets/promo-small-440x280.png` |
| Marquee Promo Tile | 1400×560 | 🟡 Needs update | `webstore/assets/promo-marquee-1400x560.png` |

### Screenshot Notes

The three screenshots come from the current build. Each one is a 1280×800 RGB
PNG with no alpha channel, square corners, and no padding. The subject page is
`webstore/demo/article.html`, an original article written for these images.

1. `screenshot-1-popup-1280x800.png` shows the toolbar popup at rest over the
   top of the article, with **Save** and **Copy**.
2. `screenshot-2-capturing-1280x800.png` shows the article during a capture.
   The popup shows a "Capturing section N of M…" status, the progress bar, and
   **Cancel**. The page and popup pixels come from the same moment.
3. `screenshot-3-result-1280x800.png` shows the article on screen next to the
   whole PNG that **Save** downloaded in the same run, with the pixel size of
   each.

The popup pixels come from the real popup of the unpacked extension. The script
draws a rounded frame and shadow around them at the top right, where Chrome
opens the popup.

To regenerate the screenshots after a popup or demo page change, run
`mise run store:screenshots`. The task runs `scripts/store-screenshots.mjs`,
which uses Chromium from `CHROMIUM_EXECUTABLE` or Playwright's download. It
exits with an error if the popup does not open, the capture shows no section
status, **Save** delivers no PNG, or an output is not a 1280×800 RGB PNG.

The two promo tiles are still historical drafts. They show an earlier popup
with different button labels. Replace them before a submission.

The current UI references are [the popup](docs/screenshots/popup.png),
[the desktop landing page](docs/screenshots/landing-desktop.png), and
[the mobile landing page in dark mode](docs/screenshots/landing-mobile-dark.png).
They document the app and are not store-submission assets. Do not submit the
mobile image. It shows the website, not the extension.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `activeTab` | permissions | Lets Longform access the current tab only after the user interacts with the extension, so it can capture the page the user selected. |
| `scripting` | permissions | Lets Longform inject the capture script into the current page to measure, scroll, capture, and stitch the page. |

Longform requests no host permissions. Neither permission shows an install
warning. Copy needs no permission, because the popup starts the clipboard write
inside the user's click. The keyboard shortcut needs no permission either.

**Remote code**: No. Longform does not load or execute remote code.

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

Longform does not collect user data. Page content is processed locally only to
create the user-requested PNG artifact. The extension does not transmit page
content, URLs, captures, browsing history, analytics, or clipboard data to the
developer or any third party.

No data type in the dashboard's disclosure form applies. Leave every box
unchecked.

This answer was checked against the code on 2026-12-11. The extension has no
host permissions, uses no storage API, and sends nothing to a server of its
own. It makes two kinds of request. It decodes each screenshot from a local
`data:` URL. It also requests the background images that the page already
displays, to learn when they have loaded.

### Data Use Certification

- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]

https://astrazds.github.io/longform/privacy.html

The page was live on 2026-12-11. Its source is `privacy.html`, and `PRIVACY.md`
carries the same policy. Change both when the policy changes. Both list the
permissions in `manifest.json`, and `tests/permissions.test.mjs` fails when
either one, or the table above, lists other permissions than the manifest.

## Distribution

**Visibility**: Not decided

**Regions**: Not decided

## Developer Info

**Publisher Name** [REQUIRED]

Not set.

**Contact Email** [REQUIRED]

Not set. The store shows this address publicly, and Google sends policy notices
to it. Use an address that someone reads.

**Support URL / Email** [RECOMMENDED]

https://github.com/astrazds/longform/issues

**Homepage URL** [RECOMMENDED]

https://astrazds.github.io/longform/

## Version History

No version has been submitted to the Chrome Web Store. The rows record
repository versions.

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.4.0 | Not submitted | A long page whose preparation takes more than 30 seconds no longer fails with a capture-interrupted error. The popup uses Save and Copy with one contextual status message. An early clipboard rejection waits for capture cleanup before the actions are enabled again, and clipboard-only errors leave Save available. The landing page presents one download action and three manual install steps. Longform no longer requests the `clipboardWrite` permission, so Chrome shows no permission warning at install. Top bars and sticky headers now appear once at the top of the image instead of leaving a blank band. If showing them makes the page unstable, Longform captures again without them. The Alt+Shift+L keyboard shortcut opens Longform, and you can change it on the browser's extension shortcuts page. On an app page that scrolls inside one panel, such as a documentation viewer, Longform captures the whole panel instead of one screen. When it cannot, it saves the visible screen and the popup says so. | Draft |
| 1.3.5 | Not submitted | Copy writes the PNG from the popup during the click, so the popup must stay open until the copy finishes. | Draft |
| 1.3.4 | Not submitted | Simplified the release verification path. The package contents did not change. | Draft |

## Review Notes

### Test instructions

1. Install the submitted package. For a local test, use the unpacked output
   from `mise run package:release` as described in
   [CONTRIBUTING.md](CONTRIBUTING.md#build-a-package).
2. Open a normal `https://` page with vertical scrolling.
3. Click the Longform toolbar icon.
4. Confirm the popup shows **Full-page screenshot**, **Save**, and **Copy**.
   On a supported page with clipboard support, the status is empty at rest.
5. Click **Save**. Confirm both buttons stay disabled during capture, the PNG
   downloads, and the popup reports **Download started.** Check the image and restored
   page scroll position.
6. Reopen the popup and click **Copy** on a supported browser. Keep the popup
   open until **Copied.**, then paste into an app that accepts PNG images.
7. Open `chrome://extensions` and reopen Longform. Confirm both actions are
   disabled and the status reads **Open a regular web page, then try again.**
8. On a normal `https://` page, press Alt+Shift+L. Confirm the popup opens and
   **Save** downloads the PNG.

No account, credentials, payment, backend, or external service is required.

### Known Issues / Limitations

- The publisher name, contact email, visibility, and regions are not set.
- The promo tiles show an earlier interface.
- The first submission is planned as version 1.4.0. Every later upload needs a
  higher version.
- The package is built from an allowlist in `scripts/extension-files.mjs`, so
  this file, the tests, and the docs never enter the ZIP.

### Rejection History

None.
