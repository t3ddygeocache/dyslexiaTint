(async () => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let state = await YT.load();
  let siteHost = null;

  const hueName = (h) => (h < 22 ? 'orange-red' : h < 36 ? 'orange' : h < 45 ? 'amber' : h < 58 ? 'yellow' : 'lime-yellow');

  async function getSiteHost() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const u = new URL(tab.url);
      return /^https?:$/.test(u.protocol) ? YT.normalizeHost(u.hostname) : null;
    } catch (_) { return null; }
  }

  function render(s) {
    state = s;
    $('enabled').checked = s.enabled;
    $('enabledLabel').textContent = s.enabled ? 'On' : 'Off';
    for (const k of ['hue', 'intensity', 'brightness']) $(k).value = s[k];
    const hueText = `${s.hue}° (${hueName(s.hue)})`;
    $('hueOut').textContent = hueText;
    $('hue').setAttribute('aria-valuetext', hueText);
    $('intensityOut').textContent = `${s.intensity}%`;
    $('brightnessOut').textContent = `${s.brightness}%`;
    $('tintMedia').checked = s.tintMedia;
    $('pdfIntercept').checked = s.pdfIntercept;

    // live preview (same colour maths as the page overlay)
    $('wash').style.backgroundColor = YT.tintColor(s);
    $('tintedSample').classList.toggle('media-clean', !s.tintMedia);
    $('tintedSample').dataset.off = String(!s.enabled);

    // per-site
    const siteBox = $('siteOff');
    siteBox.disabled = !siteHost;
    $('siteLabel').textContent = siteHost ? `Disable on ${siteHost}` : 'Disable on this site (not available here)';
    siteBox.checked = !!siteHost && YT.isSiteDisabled(s, siteHost);
    const list = $('siteList');
    list.textContent = '';
    for (const d of s.disabledSites) {
      const li = document.createElement('li');
      const span = document.createElement('span'); span.textContent = d;
      const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Remove';
      btn.setAttribute('aria-label', `Remove ${d} from disabled sites`);
      btn.addEventListener('click', () => commit({ disabledSites: state.disabledSites.filter((x) => x !== d) }, true));
      li.append(span, btn); list.append(li);
    }
    $('siteEmpty').hidden = s.disabledSites.length > 0;
    $('siteCount').textContent = s.disabledSites.length ? `(${s.disabledSites.length})` : '';
  }

  async function commit(patch, flushNow) {
    render(await YT.update(patch));
    if (flushNow) YT.flush();
  }

  for (const k of ['hue', 'intensity', 'brightness']) {
    $(k).addEventListener('input', (e) => commit({ [k]: Number(e.target.value) }));
    $(k).addEventListener('change', () => YT.flush());
  }
  $('enabled').addEventListener('change', (e) => commit({ enabled: e.target.checked }, true));
  $('tintMedia').addEventListener('change', (e) => commit({ tintMedia: e.target.checked }, true));
  $('pdfIntercept').addEventListener('change', (e) => commit({ pdfIntercept: e.target.checked }, true));
  $('resetHue').addEventListener('click', () => commit({ hue: YT.DEFAULTS.hue }, true));
  $('siteOff').addEventListener('change', (e) => {
    if (!siteHost) return;
    let list = state.disabledSites.slice();
    if (e.target.checked) list.push(siteHost);
    else list = list.filter((d) => !(siteHost === d || siteHost.endsWith('.' + d)));
    commit({ disabledSites: list }, true);
  });
  $('openViewer').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html') });
    window.close();
  });
  $('shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  addEventListener('pagehide', () => YT.flush());

  siteHost = await getSiteHost();
  render(state);
  try {
    const cmds = await chrome.commands.getAll();
    $('shortcutKey').textContent = (cmds.find((c) => c.name === 'toggle-tint') || {}).shortcut || 'not set';
  } catch (_) { $('shortcutKey').textContent = 'n/a'; }

  // Reflect external changes (shortcut, other devices) but never fight an active drag.
  YT.subscribe((s) => { if (document.activeElement?.type !== 'range') render(s); });
})();
