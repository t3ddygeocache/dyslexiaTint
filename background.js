importScripts('shared/settings.js');

const VIEWER_URL = chrome.runtime.getURL('viewer/viewer.html');
const PDF_RULE_ID = 1;
let appliedIntercept = null;

const viewerUrlFor = (u) => `${VIEWER_URL}?file=${encodeURIComponent(u)}`;
const stripHash = (u) => u.split('#')[0];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ===== Stage 1: shortcut + badge ===== */
function updateBadge(s) {
  chrome.action.setBadgeBackgroundColor({ color: '#6b5300' });
  chrome.action.setBadgeText({ text: s.enabled ? '' : 'off' });
}

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'toggle-tint') return;
  const cur = await YT.load();
  await YT.update({ enabled: !cur.enabled });
  YT.flush();
});

/* ===== Stage 2: PDF interception ===== */

// 1) Primary: DNR redirect for http(s) main-frame navigations whose path ends in .pdf.
//    regexSubstitution can't percent-encode, so the viewer reads everything after
//    "?file=" verbatim (it also accepts an encoded value).
async function applyInterceptRule(enabled) {
  if (appliedIntercept === enabled) return;
  const rule = {
    id: PDF_RULE_ID,
    priority: 1,
    action: { type: 'redirect', redirect: { regexSubstitution: VIEWER_URL + '?file=\\1' } },
    condition: {
      regexFilter: '^(https?://[^?#]*\\.pdf(?:\\?.*)?)$',
      isUrlFilterCaseSensitive: false,
      resourceTypes: ['main_frame']
    }
  };
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [PDF_RULE_ID],
    addRules: enabled ? [rule] : []
  });
  appliedIntercept = enabled;
}

// 2) Per-tab, per-URL bypass ("open in native viewer"). Session DNR "allow" rule beats the
//    redirect (priority 2); storage.session lets the other interceptors honour it too.
async function isBypassed(tabId, url) {
  const { bypass = {} } = await chrome.storage.session.get('bypass');
  return (bypass[tabId] || []).some((b) => b.url === stripHash(url));
}
async function openNative(tabId, url) {
  const clean = stripHash(url);
  const ruleId = 1000 + Math.floor(Math.random() * 1e9);
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      addRules: [{
        id: ruleId, priority: 2, action: { type: 'allow' },
        condition: { regexFilter: '^' + escapeRegex(clean) + '$', tabIds: [tabId], resourceTypes: ['main_frame'] }
      }]
    });
  } catch (e) { console.warn('Yellow Tint: bypass rule failed (URL too long?)', e); }
  const { bypass = {} } = await chrome.storage.session.get('bypass');
  (bypass[tabId] = bypass[tabId] || []).push({ url: clean, ruleId });
  await chrome.storage.session.set({ bypass });
  await chrome.tabs.update(tabId, { url: clean });
}
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { bypass = {} } = await chrome.storage.session.get('bypass');
  if (!bypass[tabId]) return;
  const ids = bypass[tabId].map((b) => b.ruleId);
  delete bypass[tabId];
  await chrome.storage.session.set({ bypass });
  chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'openNative' && sender.tab && typeof msg.url === 'string') {
    openNative(sender.tab.id, msg.url).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true; // async response
  }
});

// 3) Fallback A: PDFs with no .pdf extension. Content-Type is only visible once headers
//    arrive, so this observes (non-blocking) and then redirects the tab.
chrome.webRequest.onHeadersReceived.addListener(
  (d) => { interceptByHeaders(d).catch(() => {}); },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['responseHeaders']
);
async function interceptByHeaders(d) {
  if (d.method !== 'GET' || d.tabId < 0 || d.statusCode < 200 || d.statusCode >= 300) return;
  const header = (name) => ((d.responseHeaders || []).find((h) => h.name.toLowerCase() === name) || {}).value || '';
  if (!/^application\/(x-)?pdf\b/i.test(header('content-type').trim())) return;
  if (/^\s*attachment/i.test(header('content-disposition'))) return; // real download
  const s = await YT.load();
  if (!s.pdfIntercept) return;
  if (await isBypassed(d.tabId, d.url)) return;
  await chrome.tabs.update(d.tabId, { url: viewerUrlFor(d.url) });
}

// 4) Fallback B: local file:// PDFs (DNR doesn't cover them). Needs "Allow access to file URLs".
chrome.webNavigation.onBeforeNavigate.addListener(
  async (d) => {
    if (d.frameId !== 0) return;
    const s = await YT.load();
    if (!s.pdfIntercept || (await isBypassed(d.tabId, d.url))) return;
    chrome.tabs.update(d.tabId, { url: viewerUrlFor(d.url) });
  },
  { url: [{ schemes: ['file'], urlMatches: '(?i)\\.pdf(?:[?#].*)?$' }] }
);

/* ===== lifecycle ===== */
async function init() {
  const s = await YT.load();
  await applyInterceptRule(s.pdfIntercept);
  updateBadge(s);
}
chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);

chrome.storage.onChanged.addListener((ch, area) => {
  const c = area === 'sync' ? ch.settings : area === 'local' ? ch.liveSettings : null;
  if (!c || !c.newValue) return;
  const s = YT.normalize(c.newValue);
  applyInterceptRule(s.pdfIntercept).catch((e) => console.warn('Yellow Tint: DNR update failed', e));
  updateBadge(s);
});
