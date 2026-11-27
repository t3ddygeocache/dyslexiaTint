# This was created using Claude Sonnet 5.5, just sharing publicly in case anyone else would find it useful. 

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
