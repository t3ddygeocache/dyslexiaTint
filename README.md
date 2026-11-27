# Yellow Tint

Adjustable yellow screen tint for web pages **and** PDFs. PDFs open in a bundled PDF.js
viewer (a normal tab) so the tint is applied there too.

## Install (load unpacked)

1. `node tools/generate-icons.js` creates the PNG icons (once).
2. `node tools/fetch-pdfjs.js` copies pinned **PDF.js 4.10.38** into `viewer/lib/` (once; needs Node 16.7+, npm and `tar`).
   After this the extension loads no remote code.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, select this folder.
4. Pin the toolbar icon. Default shortcut: **Alt+Shift+Y** (change at `chrome://extensions/shortcuts`).

### Local PDFs (file://)
`chrome://extensions` → Yellow Tint → **Details** → turn on **Allow access to file URLs**.
Without it the viewer shows step-by-step instructions, and you can still use "Choose a PDF file…"
(works without the permission). Chrome's own handling of a `file://` PDF cannot be intercepted
until the permission is on.

## Permissions (one line each)

| Permission | Why |
|---|---|
| `storage` | Save settings (`sync`), live updates and remembered PDF positions (`local`), bypass state (`session`). |
| `declarativeNetRequest` | Redirect `.pdf` navigations to the viewer; tab-scoped "allow" rule for "open in native viewer". |
| `webNavigation` | Catch `file://` PDF navigations, which DNR can't see. |
| `webRequest` | Read `Content-Type: application/pdf` on extension-less PDFs (observe only, no blocking). |
| host `<all_urls>` | Run the tint everywhere (incl. `file://` once allowed) and let the viewer fetch remote PDFs without CORS limits. |

No `tabs`, `activeTab`, `downloads` or `scripting` permissions are used.

## How it works

- `content/tint.js` adds one `<yt-yellow-tint-overlay>` element (closed shadow root, `position: fixed`,
  max z-index, `pointer-events: none`, `mix-blend-mode: multiply`) to `<html>`.
  Hue, intensity and brightness are folded into one multiplier colour.
- Settings: popup → `storage.local` (instant) + `storage.sync` (throttled). All frames and viewer tabs listen.
- PDF viewer: the same `tint.js` is loaded by `viewer.html`, so the overlay sits above the PDF.js canvases.
  Pixels are never modified, so selection and search keep working.
- Interception: DNR redirect (`.pdf` URLs) → header check fallback (no extension) → `webNavigation` (file://).
  Original URL is passed as `viewer.html?file=<url>`.
- To always use Chrome's viewer: untick **Open PDFs in the Yellow Tint viewer** in the popup, or use
  **Native viewer** in the viewer toolbar for a single PDF.

## Manual test checklist

Reload the extension after each code change, and reload test tabs.

**Tint basics**
- [ ] Popup: toggle, hue, intensity, brightness and "Reset to yellow" update the open tab *without reload*, and also a second open tab.
- [ ] Preview swatch matches the page tint; arrow keys and Tab work on every control; focus rings are visible.
- [ ] Restart Chrome: settings persist. Shortcut toggles the tint; badge shows "off" when disabled.

**Normal site** (e.g. a news article)
- [ ] Text remains crisp; colours are warmed, not washed out; links and buttons still click; text selects.
- [ ] "Disable on this site" removes the tint there only; the Disabled-sites list removes it again.
- [ ] Untick "Tint images and videos": images and video stay untinted (rects may lag slightly on fast scroll).

**Dark-themed site** (e.g. GitHub dark)
- [ ] Tint is subtle: expected, because multiply can't lighten black. Light areas (code blocks, images) are tinted.

**YouTube fullscreen**
- [ ] Press `f`: tint remains over the fullscreen player and returns to normal when you exit. Check the hole mode too.
- [ ] Embedded YouTube iframe fullscreen on a third-party page is also tinted.

**Iframe-heavy page** (e.g. a CodePen result or a page with several embeds)
- [ ] Iframe content is tinted **once** (not darker than the surrounding page).
- [ ] A SPA route change keeps the tint. Running `document.body.innerHTML=''` in DevTools keeps it. Removing `<yt-yellow-tint-overlay>` from the DOM brings it back immediately.

**PDFs**
- [ ] *Long text PDF*: opens in the viewer tab, tinted; page nav, zoom, Fit width, text selection, Ctrl+F (matches highlighted, Enter / Shift+Enter), Download, Print all work.
- [ ] *Scanned image PDF*: renders; notice says there is no text layer.
- [ ] *Password-protected PDF*: password dialog; wrong password re-prompts; Cancel shows a recoverable message.
- [ ] *Large file (100+ pages)*: first page appears before the download finishes; scrolling is smooth; jump to page 100; memory stays reasonable. Print is slow here (expected).
- [ ] *Local file*: with "Allow access to file URLs" **on**, a `file:///…pdf` opens in the viewer. With it **off**, "Choose a PDF file…" works and instructions are shown if you open the viewer with `?file=file:///…`.
- [ ] *Remote file*: a `https://…/x.pdf` link opens in the viewer; a URL with `?a=1&b=2` works; a PDF with no `.pdf` extension (served as `application/pdf`) is caught (brief flash of the native viewer is expected).
- [ ] Failed fetch (offline or 404 URL): clear error, Retry and "Open in Chrome's native viewer" buttons work.
- [ ] Scroll to page 20, zoom, close the tab, reopen the same PDF: position and zoom restored.
- [ ] Moving popup sliders while a viewer tab is open updates that tab live.
- [ ] Untick "Open PDFs in the Yellow Tint viewer": `.pdf` links open natively. Re-tick: back to the viewer. "Native viewer" button reopens a single PDF natively.

## Known limitations

- Extensions can't run on `chrome://` pages, the Chrome Web Store, `chrome-extension://` pages of other extensions, or the New Tab page.
- **Dark pages:** multiply darkens only, so tint on very dark pages is faint.
- **Top layer:** native `<dialog>.showModal()` and popovers draw above the overlay and stay untinted. A bare `<video>` in fullscreen can't contain the overlay, so it isn't tinted.
- **"Text and backgrounds only"** is best effort: rectangular holes over visible `img`/`video`/`canvas` in the top frame only. Media inside iframes, CSS background images, and anything overlapping an image are not handled.
- **Iframes:** only the top frame draws the overlay (to avoid double tinting); sub-frames draw one only while fullscreen.
- Chrome's built-in PDF viewer (when interception is off) may not show the tint on the plugin surface, depending on the Chrome version.
- Interception re-requests the PDF from the viewer. POST-generated or single-use-URL PDFs may not load: use "Native viewer".
- The URL fragment (`#page=3`) of an intercepted `.pdf` link is not carried to the viewer.
- Extension-less `file://` PDFs aren't intercepted. Local PDFs need the file-URL permission.
- Print rasterises pages (150 dpi): slow and memory-hungry for very large documents. Forms and JavaScript in PDFs aren't supported.
- `chrome.storage.sync` caps item size and write rate; settings are small and throttled, but offline devices sync later.
