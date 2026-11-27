/* Shared helpers. Classic script so it works as a content script, an extension-page
   script, and via importScripts() in the service worker. */
(function (root) {
  'use strict';
  if (root.YT) return;

  const DEFAULTS = Object.freeze({
    enabled: true,
    hue: 50,            // degrees; 50 = yellow
    intensity: 25,      // 0..80  (% strength of the tint)
    brightness: 100,    // 40..100 (% – lower dims the screen)
    tintMedia: true,    // false = try to leave images/video/canvas untinted
    disabledSites: [],
    pdfIntercept: true, // open PDFs in the Yellow Tint viewer
    _t: 0               // last-write timestamp, used to order live vs. synced updates
  });
  const LIMITS = Object.freeze({ hue: [10, 70], intensity: [0, 80], brightness: [40, 100] });
  const SYNC_INTERVAL_MS = 600; // chrome.storage.sync allows ~120 writes/min

  function clampInt(v, [lo, hi], fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
  }

  function normalizeHost(h) {
    return String(h || '').trim().toLowerCase().replace(/^www\./, '');
  }

  function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const sites = Array.isArray(r.disabledSites) ? r.disabledSites.map(normalizeHost).filter(Boolean) : [];
    return {
      enabled: r.enabled === undefined ? DEFAULTS.enabled : !!r.enabled,
      hue: clampInt(r.hue, LIMITS.hue, DEFAULTS.hue),
      intensity: clampInt(r.intensity, LIMITS.intensity, DEFAULTS.intensity),
      brightness: clampInt(r.brightness, LIMITS.brightness, DEFAULTS.brightness),
      tintMedia: r.tintMedia === undefined ? DEFAULTS.tintMedia : !!r.tintMedia,
      disabledSites: [...new Set(sites)],
      pdfIntercept: r.pdfIntercept === undefined ? DEFAULTS.pdfIntercept : !!r.pdfIntercept,
      _t: Number(r._t) || 0
    };
  }

  // CSS Color 4 hsl() -> rgb() conversion. h in degrees, s and l in 0..1.
  function hslToRgb(h, s, l) {
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)].map((x) => Math.round(x * 255));
  }

  /* With mix-blend-mode: multiply, "a hue at opacity a, then dimmed by k" collapses to one
     opaque multiplier colour:  out = k * (1 - a + a * c).  One element, exact result, and
     the popup preview uses the same function so it can't drift from the page. */
  function tintColor(s) {
    const [r, g, b] = hslToRgb(s.hue, 1, 0.5);
    const a = s.intensity / 100;
    const k = s.brightness / 100;
    const f = (c) => Math.round(255 * k * (1 - a + (a * c) / 255));
    return `rgb(${f(r)}, ${f(g)}, ${f(b)})`;
  }

  function isSiteDisabled(s, hostname) {
    const h = normalizeHost(hostname);
    return !!h && s.disabledSites.some((d) => h === d || h.endsWith('.' + d));
  }

  async function load() {
    const [sync, local] = await Promise.all([
      chrome.storage.sync.get('settings'),
      chrome.storage.local.get('liveSettings')
    ]);
    const a = normalize(sync.settings);
    const b = local.liveSettings ? normalize(local.liveSettings) : null;
    return b && b._t > a._t ? b : a;
  }

  /* Writes go to storage.local immediately (instant, no quota worries, drives live
     updates) and to storage.sync on a throttle (persistence across devices). */
  let working = null;
  let timer = null;
  async function update(patch) {
    if (!timer || !working) working = await load();
    working = normalize({ ...working, ...patch, _t: Date.now() });
    chrome.storage.local.set({ liveSettings: working });
    if (!timer) timer = setTimeout(flush, SYNC_INTERVAL_MS);
    return working;
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (working) {
      chrome.storage.sync.set({ settings: working }).catch((e) => console.warn('Yellow Tint: sync write failed', e));
    }
  }

  /* cb(settings) now and on every change. Out-of-order events are dropped via _t. */
  function subscribe(cb) {
    let latest = null;
    const accept = (raw) => {
      const n = normalize(raw);
      if (latest && n._t < latest._t) return;
      latest = n;
      cb(n);
    };
    load().then(accept).catch(() => {});
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'sync' && ch.settings && ch.settings.newValue) accept(ch.settings.newValue);
      if (area === 'local' && ch.liveSettings && ch.liveSettings.newValue) accept(ch.liveSettings.newValue);
    });
  }

  root.YT = { DEFAULTS, LIMITS, normalize, normalizeHost, tintColor, isSiteDisabled, load, update, flush, subscribe };
})(typeof self !== 'undefined' ? self : window);
