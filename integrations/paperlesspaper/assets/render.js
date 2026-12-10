import { fetchPaperData, renderPaperScreen } from './paper-screen.js';
import { renderCollection,fitCollection } from './collection-render.js';
import { renderRoom, fitRoom } from './room-render.js';

const pp = window.PaperlessOpenIntegration;
const defaults = { designMode:'standard',templateId:'',screenHtml:'',screenCss:'',color: 'blue-light', title: '', sampleData: false, timeZone: 'Europe/Berlin', baseUrl: '', apiKey: '', resourceId: '', view: 'stock', search: '', maxItems: 12 };
const target = document.querySelector('#app');
let revision = 0, controller;
const fit = () => target.classList.contains('custom-screen') ? undefined : target.classList.contains('room-collection') ? fitCollection(target) : target.classList.contains('room-board') ? fitRoom(target) : pp.fitDashboard(target);

async function render(payload) {
  const current = ++revision;
  controller?.abort();
  const active = new AbortController(); controller = active;
  pp.markLoading();
  // Never retain a previous free status while fetching a new schedule.
  target.replaceChildren();
  let messages = {};
  try {
    const loaded = await pp.loadLanguageJson(payload, { supported: ['de', 'en'] });
    if (current !== revision) return;
    messages = loaded.messages;
    document.documentElement.lang = loaded.language;
    const settings = pp.mergeSettings(defaults, pp.getSettings(payload), pp.getQuerySettings());
    pp.applyColorTheme(settings.color || 'blue-light');
    const timer = setTimeout(() => active.abort(), 45000);
    let data;
    try {
      data = await fetchPaperData(settings, loaded.language, active.signal);
    } finally { clearTimeout(timer); }
    if (current !== revision) return;
    target.className = '';
    const custom = await renderPaperScreen(target, data, settings, loaded.language, active.signal);
    if (current !== revision) return;
    if (!custom) {
      if (settings.view === 'room-display' && data.kind === 'room-collection') renderCollection(target,data,settings,loaded.language);
      else if (settings.view === 'room-booking' || settings.view === 'room-display') {
        if (data.kind !== 'room-booking') throw new Error('Invalid room response');
        renderRoom(target, data, settings, loaded.language);
      } else pp.renderDashboard(target, data, settings, messages);
    }
    await document.fonts?.ready;
    await Promise.all([...target.querySelectorAll("img")].map(img=>img.decode().catch(()=>{})));
    if (current !== revision) return;
    fit(); pp.markReady();
  } catch {
    if (current !== revision) return;
    target.className = 'pp-dashboard';
    const heading = document.createElement('h1'); heading.textContent = messages.error || 'Could not load data';
    const detail = document.createElement('p'); detail.textContent = messages.setup || 'Check the integration settings and connection.';
    target.replaceChildren(heading, detail);
    pp.markError(new Error(heading.textContent));
  }
}
window.addEventListener('resize', fit);
window.__paperlessRenderDone = (async () => {
  const payload = await pp.waitForPayload({ timeoutMs: 500, onUpdate: render });
  await render(payload);
})();
