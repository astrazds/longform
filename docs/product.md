# Product

## Purpose

Longform captures a scrollable web page as one PNG. People can save the image
or copy it into a design review, QA report, or other app that accepts images.
The extension processes captures locally and requires no account.

## Current flows

The [landing page](../index.html) explains the result and the current manual
Chrome installation. It has one download action, three setup steps, a brief
use instruction, one limits disclosure, and privacy and source links.

The toolbar icon or the Alt+Shift+L shortcut opens the [popup](../popup.html).
It shows **Full-page screenshot**, **Save**, and
**Copy**. There is no separate capture step, source selector, settings panel,
or image editor.

The popup is quiet when ready and Copy is available. During capture, both
buttons are disabled and one status message reports progress. Success is
**Download started.** or **Copied.** When the PNG holds only the visible screen
of a page that scrolls inside a panel, the message adds that fact.
Errors give a short recovery instruction. Unsupported pages disable both
actions; unsupported clipboard writes leave Save available.

## Capture boundaries

Longform works on regular `http://` and `https://` pages in Chrome and other
Chromium-based browsers. Browser settings, extension pages, and other
restricted pages cannot be captured.

The extension scrolls the document and combines viewport screenshots. When
the document cannot scroll and one panel scrolls the content, the extension
scrolls that panel instead. Fixed and sticky elements, root scrollbars and the
panel's scrollbar are temporarily hidden during capture, except that top bars
and in-flow sticky elements appear once in the first screen of the PNG. The
original scroll positions and temporary inline styles are restored when capture
finishes or fails.

The engine rejects captures that exceed its canvas limits or fail its scroll
coverage check. This does not guarantee pixel-perfect output for every
dynamic page. Browser fixtures cover specific layouts; visual inspection is
still needed after capture changes.

Both destinations receive a validated PNG through bounded, acknowledged chunks
in the extension popup. Save uses an extension-origin download link; page
listeners cannot fetch the screenshot URL or cancel that link. Copy depends on
browser PNG clipboard support. **Download started.** confirms the browser
handoff, not that a file reached disk.

Capture supports ordinary documents with a finite root scroll surface and
horizontal overflow. It does not traverse virtualized lists, infinite feeds or
iframe interiors. Fixed/sticky elements are shown only once,
where they sit at the top of the page: bars in the top half of the screen and
sticky elements that are not anchored to the bottom. Every other pinned element
stays deliberately absent. If showing them makes the page unstable, the retry
captures without them. CSS animations and transitions pause temporarily, while
page JavaScript, video and canvas updates can continue. There is no atomic
snapshot guarantee for a changing application.

A page whose document cannot scroll vertically is treated as an app shell.
Longform looks for elements with `overflow-y` of `auto` or `scroll`, at least
50px of vertical overflow, and at least half the viewport in each direction.
When there is exactly one such panel, the panel is fully on screen, no
transform scales, turns or flips it, and neither the panel nor the document
scrolls sideways, Longform stitches the panel. The PNG is one viewport wide and
as tall as the viewport plus the panel's scroll range. The first screen appears
as it is. Later panel content continues below it, the part of the frame under
the panel moves to the end, and the columns beside the panel stay blank in
between. Fixed elements beside the panel appear once, with the first screen.
An absolutely positioned box that lies over the panel and does not scroll with
it is treated like a fixed element. It appears once when it sits in the top
half of the first screen, and it is hidden otherwise.

When the page has several such panels, when the panel cannot be stitched or
scrolls in reverse, or when the panel capture changes layout, loses coverage, exceeds a size limit or
waits on a resource that fails, Longform captures the visible screen instead.
That PNG is exactly one viewport, at the scroll position the page had. Pinned
elements are shown, unless showing them makes the page unstable. Success
then reads "Download started. This page scrolls inside
a panel, so only the visible screen was captured." or the Copy equivalent.

Panels inside shadow trees or iframes are not detected, and other nested
scrollers are not traversed. A background that does not scroll with the panel
repeats down the PNG.

Capture has a 120-second active-work deadline, 10-second external-operation
limits, and one complete retry for page changes. A panel capture that falls
back to the visible screen may retry that screen once more. Missing interior or edge
coverage, unstable content and stalled resources fail with a recovery action.
Switching tabs or user scrolling can interrupt the session; Longform does not
switch the tab back or suppress the user's input.

## Cancellation and recovery

Cancel stays available during preparation, capture, restoration, encoding and
transfer. It ends at delivery commit, just before Save hands off or Copy resolves
its image promise. A download or clipboard write already handed off cannot be
undone. If the popup disconnects at commit, the outcome is reported as unknown
and delivery is never silently repeated.

Closing the popup keeps capture running while the document remains active and
within its deadline. Reopening shows progress or **Capture ready. Choose Save or
Copy.** A fresh click delivers the retained PNG without recapturing. One completed
PNG stays in isolated document memory for two minutes, including time spent
disconnected or transferring. Acknowledged delivery releases it; expiry requires
a new capture. This recovery does not survive a browser crash, navigation, or
tab closure. See [architecture](architecture.md).

## Privacy boundary

The extension has no backend, telemetry, remote code, or persistent access to
all websites. Capture starts only after the user chooses an action. The
requested permissions are `activeTab` and `scripting`.
The [privacy policy](../PRIVACY.md) defines the data and permission boundary.

## UI priorities

Keep the task and the next action clear. Show feedback when it changes what
the user should do. Avoid repeated claims, page metadata already visible in
the browser, and additional steps between capture and its destination.

Preserve keyboard access, visible focus, readable light and dark themes, and
44px action targets. The [design guide](design.md) records the current layout
and styling choices.
