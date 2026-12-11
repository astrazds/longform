<p align="center">
  <img src="icons/icon128.png" width="112" height="112" alt="Longform page-frame icon">
</p>

<h1 align="center">Longform</h1>

<p align="center">Capture the whole page. Save a PNG or copy it to your clipboard.</p>

<p align="center">
  <a href="https://github.com/astrazds/longform/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/astrazds/longform/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-blue.svg"></a>
</p>

Longform is a free extension for Chrome and other Chromium-based browsers.
It scrolls the current web page and combines the captured viewports into one
PNG. Captures stay on your device.

- The PNG holds the whole page, not only the part on screen.
- A top bar or sticky header appears once, at the top. Bottom bars and chat
  widgets are left out, so nothing repeats down the image.
- On an app page that scrolls inside one panel, Longform captures the whole
  panel.
- Open Longform from the toolbar or with Alt+Shift+L.

<p align="center">
  <img src="docs/screenshots/popup.png" width="300" alt="Longform popup with a Full-page screenshot heading and Save and Copy buttons">
</p>

## Install

Longform currently uses a manual installation. There is no published Chrome
Web Store release.

1. [Download Longform](https://github.com/astrazds/longform/archive/refs/heads/main.zip)
   and unzip it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted `longform-main` folder.

The extension loads directly from that folder. You do not need Node.js or a
build step to use it. Keep the folder in place while the extension is installed.

For the same setup instructions, see the
[landing page](https://astrazds.github.io/longform/).

## Use

Open a regular web page and click Longform in Chrome's extensions menu, or
press Alt+Shift+L. Pin Longform if you want its icon to stay in the toolbar.
Change the shortcut at `chrome://extensions/shortcuts`.

- Choose **Save** to download a timestamped PNG.
- Choose **Copy** to put the PNG on your clipboard, then paste it into an app
  that accepts images.

The popup reports progress and offers Cancel until delivery commits. Both
actions stay disabled while capture is running. The page returns to its original
scroll position after cleanup. **Download started.** means the browser accepted
the download handoff; **Copied.** means the clipboard write succeeded. If
Longform captured only the visible screen of a page that scrolls inside a
panel, the same message says so.

If you close the popup, reopen it to see progress. A finished capture stays in
document memory for two minutes: choose Save or Copy to deliver it without
recapturing. After expiry, navigation, tab closure or a browser crash, start a new
capture. There is no saved screenshot history. If delivery is reported as
unknown, it may already have completed; Longform never silently repeats it.

## Limits

- Longform captures regular `http://` and `https://` pages. Browser settings,
  extension pages, and other restricted pages cannot be captured.
- Capture follows a finite root document, including horizontal overflow. It
  does not traverse virtualized lists, infinite feeds or iframe interiors.
- On an app page that does not scroll as a whole, Longform captures the one
  panel that scrolls the content. The frame around the panel appears once: the
  parts above and beside the panel at the top of the PNG, and the part under
  the panel at the end. A box that floats over the panel is treated like a
  fixed element. If the page has several such panels, or Longform cannot
  capture the panel completely, it saves the visible screen and the popup says
  so. Other nested scrollers are not traversed.
- Fixed and sticky elements are temporarily hidden during capture so they do
  not repeat down the PNG. Top bars and in-flow sticky elements appear once,
  where they sit when the page is at the top; other pinned elements, such as
  bottom bars and chat widgets, stay hidden. If showing them makes the page
  unstable, the retry captures without them. All are restored afterward.
- Very large pages can exceed the image-size limits. Longform reports a
  failure if the page is too large or it detects incomplete scroll coverage.
- Capture allows one retry for a changed page, and one more after a panel
  capture falls back to the visible screen, with 120 seconds of active work
  and a 10-second limit per external operation. Scrolling, switching tabs or a
  stalled resource can interrupt capture. CSS animations pause temporarily;
  video, canvas and page scripts can keep changing.
- Copy requires browser support for PNG clipboard writes. Large images can
  also exceed image or clipboard limits. Use **Save** when Copy
  is unavailable.

## Privacy

Longform has no backend, analytics, advertising, telemetry, or remote code.
It does not send captures, page content, browsing history, or clipboard data
to the developer. You control where you share a saved or copied image.

The extension requests `activeTab` and `scripting`.
It does not request persistent access to all websites. Read the
[privacy policy](PRIVACY.md) for the permission and data details.

## Development

Clone the repository for development. [CONTRIBUTING.md](CONTRIBUTING.md)
contains setup, verification, and package commands. `mise.toml` owns the tool
versions and common tasks.

Further documentation:

- [Architecture](docs/architecture.md) describes module ownership, capture
  delivery, and lifecycle contracts.
- [Product](docs/product.md) describes the current user flows and boundaries.
- [Screenshot testing rubric](docs/screenshot-rubric.md) runs Longform against 12 public sites and explains how to grade the downloaded PNGs.
- [Design](docs/design.md) describes the popup, landing page, and visual rules.
- [Chrome Web Store listing](CHROMEWEBSTORE.md) contains submission copy,
  permission justifications, and manual verification instructions.
- [Security policy](SECURITY.md) explains private vulnerability reporting.

Longform is licensed under [GPL-3.0-only](LICENSE).
