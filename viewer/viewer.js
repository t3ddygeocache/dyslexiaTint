'use strict';
const $ = (id) => document.getElementById(id);

let pdfjsLib, pdfViewer, eventBus, linkService, findController;
let pdfDoc = null, loadingTask = null;
let sourceUrl = null;     // original URL (null for a file chosen via the picker)
let docKey = null;        // key for remembered position
let pendingRestore = null;
let lastOpen = null;      // closure to retry the last open
let lastLocation = null;

// ---------- boot ----------
main().catch((e) => showMessage({ title: 'Unexpected error', body: 'The viewer hit an unexpected problem.', detail: String(e && e.stack || e) }));

async function main() {
  bindStaticUi();
  try {
    await loadLibraries();
  } catch (e) {
    return showMessage({
      title: 'PDF.js files are missing',
      body: 'viewer/lib/ is empty. Run "node tools/fetch-pdfjs.js" once in the extension folder, then reload the extension.',
      detail: String(e)
    });
  }
  bindViewerUi();
  const file = getFileParam();
  if (!file) {
    return showMessage({
      title: 'No PDF selected',
      body: 'Open a PDF link in Chrome, or choose a file from your computer.',
      actions: [{ label: 'Choose a PDF file…', run: () => $('filePicker').click() }]
    });
  }
  openUrl(file);
}

// The redirect rule passes the URL verbatim after "?file=" (it can't percent-encode), so
// take the whole remainder of the query string. Encoded values (from webNavigation) are decoded.
function getFileParam() {
  const q = location.search;
  if (!q.startsWith('?file=')) return null;
  let v = q.slice(6);
  if (/^(https?|file|blob)%3A/i.test(v)) { try { v = decodeURIComponent(v); } catch (_) {} }
  return v || null;
}

async function loadLibraries() {
  pdfjsLib = await import('./lib/pdf.min.mjs');
  globalThis.pdfjsLib = pdfjsLib; // pdf_viewer.mjs reads it from globalThis
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;
  const { EventBus, PDFViewer, PDFLinkService, PDFFindController } = await import('./lib/pdf_viewer.mjs');
  eventBus = new EventBus();
  linkService = new PDFLinkService({ eventBus });
  findController = new PDFFindController({ linkService, eventBus });
  pdfViewer = new PDFViewer({
    container: $('viewerContainer'),
    viewer: $('viewer'),
    eventBus, linkService, findController,
    imageResourcesPath: new URL('./lib/images/', import.meta.url).href
  });
  linkService.setViewer(pdfViewer);
}

// ---------- opening documents ----------
function fileAccessAllowed() {
  return new Promise((res) => {
    try { chrome.extension.isAllowedFileSchemeAccess((ok) => res(!!ok)); } catch (_) { res(false); }
  });
}

async function openUrl(url) {
  sourceUrl = url;
  docKey = stripHash(url);
  lastOpen = () => openUrl(url);
  hideMessage();
  document.title = filenameOf(url) + ' – PDF';

  if (/^file:/i.test(url)) {
    if (!(await fileAccessAllowed())) return showFileAccessMessage();
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return openSource({ data: new Uint8Array(await r.arrayBuffer()) });
    } catch (e) { return showLoadError(e); }
  }
  if (/^https?:/i.test(url)) {
    // Extension pages with host permissions are not subject to CORS, so PDF.js can
    // stream and range-request the file directly.
    return openSource({ url, withCredentials: true });
  }
  showMessage({ title: 'Unsupported address', body: 'The viewer can open http(s):// and file:// PDFs.', detail: url,
    actions: [{ label: 'Choose a PDF file…', run: () => $('filePicker').click() }] });
}

async function openPickedFile(file) {
  sourceUrl = null;
  docKey = `picked:${file.name}:${file.size}`;
  document.title = file.name + ' – PDF';
  lastOpen = () => openPickedFile(file); // re-read each time: PDF.js detaches the buffer
  hideMessage();
  try { return await openSource({ data: new Uint8Array(await file.arrayBuffer()) }); }
  catch (e) { showLoadError(e); }
}

async function openSource(src) {
  const previousTask = loadingTask;
  const base = new URL('./lib/', import.meta.url).href;
  let passwordCancelled = false;
  setProgress(0, true);
  const task = pdfjsLib.getDocument({
    ...src,
    cMapUrl: base + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    isEvalSupported: false // CSP forbids eval
  });
  loadingTask = task;
  task.onProgress = ({ loaded, total }) => { if (total) setProgress((loaded / total) * 100, true); };
  task.onPassword = async (update, reason) => {
    const pw = await askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    if (pw === null) {
      passwordCancelled = true;
      task.destroy();
      showMessage({ title: 'Password required', body: 'This PDF is encrypted and can only be opened with its password.',
        actions: [{ label: 'Enter password', run: () => lastOpen && lastOpen() }, ...nativeAndPick()] });
    } else update(pw);
  };

  let doc;
  try { doc = await task.promise; }
  catch (e) { setProgress(0, false); if (!passwordCancelled) showLoadError(e); return; }
  setProgress(0, false);

  pendingRestore = await loadPosition(docKey);
  pdfDoc = doc;
  pdfViewer.setDocument(doc);
  linkService.setDocument(doc, null);
  $('pageCount').textContent = doc.numPages;
  $('pageNum').max = doc.numPages;
  if (previousTask && previousTask !== task) previousTask.destroy();

  doc.getMetadata().then(({ info }) => {
    if (info && info.Title) document.title = info.Title + ' – PDF';
  }).catch(() => {});
  detectScanned(doc);
}

async function detectScanned(doc) {
  try {
    for (let i = 1; i <= Math.min(3, doc.numPages); i++) {
      const tc = await (await doc.getPage(i)).getTextContent();
      if (tc.items.some((it) => it.str && it.str.trim())) return;
    }
    notice('This PDF seems to be a scanned image: it has no text layer, so selecting and searching text won\'t work.');
  } catch (_) {}
}

// ---------- errors and messages ----------
function nativeAndPick() {
  const a = [];
  if (sourceUrl) a.push({ label: "Open in Chrome's native viewer", run: openNative });
  a.push({ label: 'Choose a PDF file…', run: () => $('filePicker').click() });
  return a;
}

function showLoadError(e) {
  const name = e && e.name;
  let title = "Couldn't load this PDF", body;
  if (name === 'MissingPDFException') body = 'The server says this file does not exist (404). The link may be old.';
  else if (name === 'InvalidPDFException') body = 'This does not look like a valid PDF, or the file is damaged.';
  else if (name === 'UnexpectedResponseException') body = `The server refused the request (HTTP ${e.status || '?'}). It may need you to be signed in, or block downloads from extensions.`;
  else body = 'The file could not be downloaded. Possible causes: you are offline, the server blocks this request, or the file requires a session that this page does not have.';
  showMessage({ title, body, detail: e && e.message,
    actions: [{ label: 'Retry', run: () => lastOpen && lastOpen() }, ...nativeAndPick()] });
}

function showFileAccessMessage() {
  showMessage({
    title: 'Allow access to file URLs',
    body: 'Chrome blocks extensions from reading local files unless you allow it:',
    steps: [
      'Open chrome://extensions and find "Yellow Tint".',
      'Click Details.',
      'Turn on "Allow access to file URLs".',
      'Come back to this tab and click Retry.'
    ],
    detail: sourceUrl,
    actions: [
      { label: 'Retry', run: () => lastOpen && lastOpen() },
      { label: 'Choose a PDF file…', run: () => $('filePicker').click() },
      { label: "Open in Chrome's native viewer", run: openNative }
    ]
  });
}

function showMessage({ title, body, steps, detail, actions = [] }) {
  $('msgTitle').textContent = title;
  $('msgBody').textContent = body || '';
  const ol = $('msgSteps'); ol.textContent = ''; ol.hidden = !steps;
  (steps || []).forEach((s) => { const li = document.createElement('li'); li.textContent = s; ol.append(li); });
  $('msgDetail').textContent = detail || ''; $('msgDetail').hidden = !detail;
  const box = $('msgActions'); box.textContent = '';
  actions.forEach((a) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = a.label;
    b.addEventListener('click', a.run); box.append(b);
  });
  $('message').hidden = false;
  const first = box.querySelector('button'); if (first) first.focus();
}
function hideMessage() { $('message').hidden = true; }

function notice(text) { $('noticeText').textContent = text; $('notice').hidden = false; }
function setProgress(v, show) { const p = $('loading'); p.hidden = !show; p.value = v; }

function askPassword(wrong) {
  return new Promise((resolve) => {
    const dlg = $('pwDialog');
    $('pwError').hidden = !wrong;
    $('pwInput').value = '';
    dlg.returnValue = '';
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? $('pwInput').value : null), { once: true });
    dlg.showModal();
    $('pwInput').focus();
  });
}

async function openNative() {
  if (!sourceUrl) return;
  await chrome.runtime.sendMessage({ type: 'openNative', url: sourceUrl });
}

// ---------- remembered position ----------
const stripHash = (u) => u.split('#')[0];
function filenameOf(u) {
  try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || 'document.pdf'; } catch (_) { return 'document.pdf'; }
}
async function loadPosition(key) {
  const { pdfPositions = {} } = await chrome.storage.local.get('pdfPositions');
  return pdfPositions[key] || null;
}
let saveTimer = 0;
function schedulePositionSave() { clearTimeout(saveTimer); saveTimer = setTimeout(savePosition, 400); }
async function savePosition() {
  if (!docKey || !lastLocation || !pdfDoc) return;
  const { pdfPositions = {} } = await chrome.storage.local.get('pdfPositions');
  pdfPositions[docKey] = {
    page: lastLocation.pageNumber, left: lastLocation.left, top: lastLocation.top,
    scaleValue: pdfViewer.currentScaleValue, t: Date.now()
  };
  const keys = Object.keys(pdfPositions);
  if (keys.length > 200) { // keep the 200 most recent
    keys.sort((a, b) => pdfPositions[a].t - pdfPositions[b].t).slice(0, keys.length - 200).forEach((k) => delete pdfPositions[k]);
  }
  await chrome.storage.local.set({ pdfPositions });
}

// ---------- UI ----------
function bindStaticUi() {
  $('filePicker').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) openPickedFile(f); e.target.value = ''; });
  $('noticeClose').addEventListener('click', () => { $('notice').hidden = true; });
  $('native').addEventListener('click', openNative);
  $('native').hidden = false;
}

function bindViewerUi() {
  const container = $('viewerContainer');
  $('prevPage').addEventListener('click', () => { if (pdfDoc && pdfViewer.currentPageNumber > 1) pdfViewer.currentPageNumber--; });
  $('nextPage').addEventListener('click', () => { if (pdfDoc && pdfViewer.currentPageNumber < pdfDoc.numPages) pdfViewer.currentPageNumber++; });
  $('pageNum').addEventListener('change', (e) => {
    if (!pdfDoc) return;
    const n = Math.min(pdfDoc.numPages, Math.max(1, parseInt(e.target.value, 10) || 1));
    pdfViewer.currentPageNumber = n; e.target.value = n;
  });
  $('zoomIn').addEventListener('click', () => pdfDoc && pdfViewer.increaseScale());
  $('zoomOut').addEventListener('click', () => pdfDoc && pdfViewer.decreaseScale());
  $('fitWidth').addEventListener('click', () => { if (pdfDoc) pdfViewer.currentScaleValue = 'page-width'; });
  $('zoomSelect').addEventListener('change', (e) => { if (pdfDoc) pdfViewer.currentScaleValue = e.target.value; });
  $('download').addEventListener('click', download);
  $('print').addEventListener('click', printDocument);
  $('findToggle').addEventListener('click', () => ($('findbar').hidden ? openFind() : closeFind()));

  // find bar
  $('findInput').addEventListener('input', () => doFind(''));
  $('findInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doFind('again', e.shiftKey); }
    if (e.key === 'Escape') closeFind();
  });
  $('findNext').addEventListener('click', () => doFind('again', false));
  $('findPrev').addEventListener('click', () => doFind('again', true));
  $('findCase').addEventListener('change', () => doFind('casesensitivitychange'));
  $('findClose').addEventListener('click', closeFind);
  const onFindState = (e) => {
    const m = e.matchesCount;
    $('findStatus').textContent = e.state === 1 ? 'Not found' : m && m.total ? `${m.current} of ${m.total}` : e.state === 3 ? 'Searching…' : '';
  };
  eventBus.on('updatefindmatchescount', onFindState);
  eventBus.on('updatefindcontrolstate', onFindState);

  // viewer events
  eventBus.on('pagesinit', () => {
    const saved = pendingRestore; pendingRestore = null;
    pdfViewer.currentScaleValue = (saved && saved.scaleValue) || 'page-width';
    if (saved && (saved.page > 1 || saved.top)) {
      pdfViewer.scrollPageIntoView({ pageNumber: saved.page, destArray: [null, { name: 'XYZ' }, saved.left ?? 0, saved.top ?? 0, null] });
    }
    syncZoomUi();
  });
  eventBus.on('pagechanging', (e) => { $('pageNum').value = e.pageNumber; });
  eventBus.on('scalechanging', syncZoomUi);
  eventBus.on('updateviewarea', (e) => { lastLocation = e.location; schedulePositionSave(); });

  addEventListener('resize', () => {
    const v = pdfViewer.currentScaleValue; // re-fit preset zooms when the window changes
    if (['auto', 'page-fit', 'page-width', 'page-actual'].includes(v)) pdfViewer.currentScaleValue = v;
  });
  addEventListener('pagehide', savePosition);

  container.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || !pdfDoc) return;
    e.preventDefault();
    e.deltaY < 0 ? pdfViewer.increaseScale() : pdfViewer.decreaseScale();
  }, { passive: false });

  addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); }
    else if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); printDocument(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); download(); }
    else if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); pdfDoc && pdfViewer.increaseScale(); }
    else if (mod && e.key === '-') { e.preventDefault(); pdfDoc && pdfViewer.decreaseScale(); }
    else if (mod && e.key === '0') { e.preventDefault(); if (pdfDoc) pdfViewer.currentScaleValue = 'page-width'; }
    else if (e.key === 'F3' || (mod && e.key.toLowerCase() === 'g')) { e.preventDefault(); doFind('again', e.shiftKey); }
    else if (e.key === 'Escape' && !$('findbar').hidden) closeFind();
  });
}

let customOpt = null;
function syncZoomUi() {
  if (!pdfViewer) return;
  const sel = $('zoomSelect'), v = String(pdfViewer.currentScaleValue);
  let opt = [...sel.options].find((o) => o.value === v && !o.dataset.custom);
  if (!opt) {
    if (!customOpt) { customOpt = document.createElement('option'); customOpt.dataset.custom = '1'; sel.append(customOpt); }
    customOpt.value = v; customOpt.textContent = Math.round(pdfViewer.currentScale * 100) + '%';
    opt = customOpt;
  }
  sel.value = opt.value;
}

// ---------- find ----------
function openFind() {
  $('findbar').hidden = false;
  $('findInput').focus(); $('findInput').select();
  if ($('findInput').value) doFind('');
}
function closeFind() {
  $('findbar').hidden = true;
  eventBus.dispatch('findbarclose', { source: window });
  $('viewerContainer').focus();
}
function doFind(type, previous = false) {
  if (!pdfDoc) return;
  eventBus.dispatch('find', {
    source: window, type, query: $('findInput').value, caseSensitive: $('findCase').checked,
    entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: true
  });
}

// ---------- download / print ----------
async function download() {
  if (!pdfDoc) return;
  const data = await pdfDoc.getData(); // original bytes, so encrypted/signed files are unchanged
  const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
  const a = document.createElement('a');
  let name = sourceUrl ? filenameOf(sourceUrl) : (document.title.replace(/ – PDF$/, '') || 'document');
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* Print by rasterising pages at ~150 dpi into hidden <img>s and calling window.print().
   Simple and dependable, but slow for very large documents (see README). */
let printing = false;
async function printDocument() {
  if (!pdfDoc || printing) return;
  printing = true;
  const box = $('printContainer'), urls = [];
  box.textContent = '';
  try {
    for (let i = 1; i <= pdfDoc.numPages; i++) {
      $('status').textContent = `Preparing page ${i} of ${pdfDoc.numPages} for printing`;
      setProgress((i / pdfDoc.numPages) * 100, true);
      const page = await pdfDoc.getPage(i);
      const vp = page.getViewport({ scale: 150 / 72 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
      const img = new Image(); img.src = URL.createObjectURL(blob);
      urls.push(img.src); box.append(img);
      canvas.width = canvas.height = 0; page.cleanup();
    }
    await Promise.all([...box.children].map((im) => im.decode().catch(() => {})));
    setProgress(0, false);
    window.print();
  } finally {
    urls.forEach((u) => URL.revokeObjectURL(u));
    box.textContent = ''; setProgress(0, false); $('status').textContent = ''; printing = false;
  }
}
