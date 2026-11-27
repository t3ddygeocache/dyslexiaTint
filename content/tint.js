(() => {
  'use strict';
  if (window.__yellowTintContentScript || !window.YT) return;
  window.__yellowTintContentScript = true;

  /* Sub-frames: the top frame's overlay already multiplies everything beneath it,
     including (cross-origin) iframes, so a second overlay inside each iframe would
     tint twice. Sub-frames therefore only draw an overlay while *they* are fullscreen
     (top-layer content escapes the parent's overlay). Set to 'always' to experiment. */
  const SUBFRAME_MODE = 'fullscreen-only';

  const TAG = 'yt-yellow-tint-overlay';
  const isTop = window.top === window;
  const isExtensionPage = location.protocol === 'chrome-extension:'; // the PDF viewer
  const NO_CHILDREN = new Set(['VIDEO', 'IMG', 'IFRAME', 'EMBED', 'OBJECT', 'CANVAS', 'INPUT', 'AUDIO']);

  let settings = null;
  let host = null;   // custom element in the page
  let layer = null;  // coloured div inside the closed shadow root
  let active = false;
  let observedRoot = null;

  // ---------- overlay element ----------
  function create() {
    host = document.createElement(TAG);
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    /* !important in a :host rule beats the page's !important rules (inner context wins
       for important declarations), so `* { display:none !important }` can't kill it. */
    style.textContent = `
      :host {
        all: initial !important;
        display: block !important;
        position: fixed !important;
        inset: 0 !important;
        margin: 0 !important; padding: 0 !important; border: 0 !important;
        z-index: 2147483647 !important;
        pointer-events: none !important;
        mix-blend-mode: multiply !important;
        opacity: 1 !important; visibility: visible !important;
        transform: none !important; filter: none !important;
      }
      .layer { position: absolute; inset: 0; pointer-events: none; transition: background-color .15s linear; }
      @media (prefers-reduced-motion: reduce) { .layer { transition: none; } }
      @media print { :host { display: none !important; } }
    `;
    layer = document.createElement('div');
    layer.className = 'layer';
    shadow.append(style, layer);
  }

  function canHost(el) { return el && !NO_CHILDREN.has(el.tagName); }

  function attach() {
    const fs = document.fullscreenElement;
    // Fullscreen content lives in the top layer, above everything in the normal tree,
    // so move the overlay inside the fullscreen element while it is active.
    const parent = fs && canHost(fs) ? fs : document.documentElement;
    if (parent && host.parentNode !== parent) parent.appendChild(host);
  }

  function detach() {
    active = false;
    stopMediaTracking();
    if (host && host.isConnected) host.remove();
  }

  function siteHostname() {
    if (isTop || isExtensionPage) return location.hostname;
    try {
      const o = location.ancestorOrigins;
      if (o && o.length) return new URL(o[o.length - 1]).hostname;
    } catch (_) {}
    return location.hostname;
  }

  function wanted() {
    if (!settings || !settings.enabled) return false;
    if (!isExtensionPage && YT.isSiteDisabled(settings, siteHostname())) return false;
    if (settings.intensity === 0 && settings.brightness === 100) return false; // no-op
    if (!isTop && SUBFRAME_MODE === 'fullscreen-only' && !document.fullscreenElement) return false;
    return true;
  }

  function apply() {
    if (!wanted()) { detach(); return; }
    if (!document.documentElement) return; // retried on DOMContentLoaded
    if (!host) create();
    layer.style.backgroundColor = YT.tintColor(settings);
    active = true;
    attach();
    observe();
    if (!settings.tintMedia && !isExtensionPage) startMediaTracking(); else stopMediaTracking();
  }

  // ---------- keep the overlay alive (SPAs, innerHTML wipes, document swaps) ----------
  let burstStart = 0, burstCount = 0;
  const rootObserver = new MutationObserver(() => {
    if (!active || !host) return;
    if (host.isConnected) {
      if (observedRoot !== document.documentElement) observe();
      return;
    }
    const now = Date.now();
    if (now - burstStart > 1000) { burstStart = now; burstCount = 0; }
    if (++burstCount > 30) return; // page is fighting us; back off until the next second
    attach();
    observe();
  });
  function observe() {
    rootObserver.disconnect();
    rootObserver.observe(document, { childList: true });
    observedRoot = document.documentElement;
    if (observedRoot) rootObserver.observe(observedRoot, { childList: true });
  }

  // ---------- "text and backgrounds only": punch holes where media is ----------
  // Best effort: a clip-path with rectangular holes over visible <img>/<video>/<canvas>.
  let tracking = false, holeFrame = 0, holeInterval = 0, lastHole = 0, lastPath = '', mediaObserver = null;

  function startMediaTracking() {
    if (tracking) { scheduleHoles(); return; }
    tracking = true;
    addEventListener('scroll', scheduleHoles, { capture: true, passive: true });
    addEventListener('resize', scheduleHoles, { passive: true });
    addEventListener('load', scheduleHoles, true);
    mediaObserver = new MutationObserver(scheduleHoles);
    mediaObserver.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'style', 'class', 'hidden']
    });
    holeInterval = setInterval(scheduleHoles, 1000);
    scheduleHoles();
  }
  function stopMediaTracking() {
    if (!tracking) return;
    tracking = false;
    removeEventListener('scroll', scheduleHoles, true);
    removeEventListener('resize', scheduleHoles);
    removeEventListener('load', scheduleHoles, true);
    if (mediaObserver) mediaObserver.disconnect();
    clearInterval(holeInterval);
    cancelAnimationFrame(holeFrame); holeFrame = 0;
    lastPath = '';
    if (layer) layer.style.clipPath = '';
  }
  function scheduleHoles() {
    if (holeFrame) return;
    holeFrame = requestAnimationFrame(() => {
      holeFrame = 0;
      if (performance.now() - lastHole < 80) { scheduleHoles(); return; } // throttle
      lastHole = performance.now();
      updateHoles();
    });
  }
  function updateHoles() {
    if (!tracking || !layer) return;
    const de = document.documentElement;
    const vw = de.clientWidth, vh = de.clientHeight;
    const els = document.querySelectorAll('img, video, canvas');
    const found = [];
    for (let i = 0; i < els.length && i < 2000 && found.length < 250; i++) {
      const r = els[i].getBoundingClientRect();
      if (r.width * r.height < 1600) continue; // leave icons/bullets tinted
      const x1 = Math.max(0, Math.round(r.left)), y1 = Math.max(0, Math.round(r.top));
      const x2 = Math.min(vw, Math.round(r.right)), y2 = Math.min(vh, Math.round(r.bottom));
      if (x2 - x1 < 8 || y2 - y1 < 8) continue;
      found.push([x1, y1, x2, y2]);
    }
    // Drop rects fully inside a bigger one (evenodd would otherwise re-fill them).
    found.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]));
    const kept = [];
    for (const r of found) {
      if (!kept.some((k) => r[0] >= k[0] && r[1] >= k[1] && r[2] <= k[2] && r[3] <= k[3])) kept.push(r);
    }
    let d = '';
    if (kept.length) {
      d = `M0 0H${vw}V${vh}H0Z` + kept.map((r) => `M${r[0]} ${r[1]}H${r[2]}V${r[3]}H${r[0]}Z`).join('');
    }
    if (d === lastPath) return;
    lastPath = d;
    layer.style.clipPath = d ? `path(evenodd, "${d}")` : '';
  }

  // ---------- wiring ----------
  YT.subscribe((s) => { settings = s; apply(); });
  document.addEventListener('fullscreenchange', apply);
  document.addEventListener('DOMContentLoaded', apply);
  addEventListener('pageshow', apply); // bfcache restores
})();
