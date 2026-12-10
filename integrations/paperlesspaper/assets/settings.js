import { fetchPaperData, paperSourceDocument, renderPaperScreen } from './paper-screen.js';
import { starterDesign, stockStarterDesign } from './screen-document.js';
const { setupSettingsPage, getSettings, postSettingsUpdate, applyColorTheme, loadLanguageJson } = window.PaperlessOpenIntegration;
const defaults = { designMode:'standard', templateId:'', screenHtml:'', screenCss:'', baseUrl: '', apiKey: '', resourceId: '', view: 'stock', search: '', maxItems: 12, title: '', timeZone: 'Europe/Berlin', sampleData: false };
const form = document.querySelector('#settings');
const status = document.querySelector('#status');
const button = document.querySelector('#connect');
let savedPaper=false;
let settings = { ...defaults }, labels = {}, items = [], language = 'de', revision = 0, controller;
const input = (key) => document.getElementById(key);
const connectionKey = (s) => JSON.stringify([s.baseUrl, s.apiKey, s.sampleData, s.view]);

function populateItems() {
  const select = input('resourceId');
  select.replaceChildren(new Option(settings.view === 'room-display' ? labels.chooseDisplay : settings.view === 'room-booking' ? labels.chooseRoom : labels.all || 'Alle Artikel', ''));
  for (const item of items) select.add(new Option(`${item.name}${item.sku ? ` · ${item.sku}` : ''}`, item.id));
  if (settings.resourceId && !items.some((item) => item.id === settings.resourceId)) {
    select.add(new Option(`${labels.selected || 'Ausgewählter Artikel'}: ${settings.resourceId}`, settings.resourceId));
  }
  select.value = settings.resourceId;
}

let templates = [], templateRequest = 0;
let previewRevision=0;
const samples = new Map();
async function previewSource() {
  const current=++previewRevision;
  const frame=input('sourcePreview'), error=input('sourceError');
  if (settings.designMode !== 'html' || settings.view === 'room-display') return;
  const key=JSON.stringify([settings.view,language]);
  if(!samples.has(key)) {
    samples.set(key,fetch(new URL('../api/data',import.meta.url),{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({view:settings.view,language,sampleData:true,resourceId:settings.view==='room-booking'?'00000000-0000-4000-8000-000000000001':''}),
    }).then(response=>{if(!response.ok)throw new Error('Preview unavailable');return response.json();}).catch(e=>{samples.delete(key);throw e;}));
  }
  try {
    const data=await samples.get(key);
    if(current!==previewRevision)return;
    frame.srcdoc=paperSourceDocument(data,{...settings,screenHtml:input('screenHtml').value,screenCss:input('screenCss').value},language);
    error.textContent='';
  } catch(e){ if(current===previewRevision){frame.srcdoc='';error.textContent=e.message;} }
}
for (const key of ['screenHtml','screenCss']) input(key).addEventListener('input',previewSource);
let artworkPreview, artworkKey;
function clearArtworkPreview() {
  artworkPreview?.abort();
  artworkPreview = undefined;
  input('visualPreview').replaceChildren();
  input('visualPreview').hidden = true;
  input('visualPreviewStatus').textContent = '';
}
input('previewTemplate').addEventListener('click', async () => {
  clearArtworkPreview();
  const active = new AbortController();
  artworkPreview = active;
  const host = input('visualPreview'), message = input('visualPreviewStatus');
  const snapshot = { ...settings, language };
  message.textContent = labels.loading;
  try {
    const data = await fetchPaperData(snapshot, snapshot.language,
      AbortSignal.any([active.signal, AbortSignal.timeout(30000)]));
    if (active.signal.aborted) return;
    host.hidden = false;
    await renderPaperScreen(host, data, snapshot, snapshot.language, active.signal, true);
    if (!active.signal.aborted) message.textContent = '';
  } catch {
    if (!active.signal.aborted) {
      clearArtworkPreview();
      message.textContent = labels.previewFailed;
    }
  }
});
function showDesign() {
  const key = JSON.stringify([settings, language]);
  if (key !== artworkKey) clearArtworkPreview();
  artworkKey = key;
  input('previewTemplate').disabled = !settings.templateId ||
    (settings.view === 'room-booking' && !settings.resourceId);
  input('screenSettings').hidden = settings.view === 'room-display';
  input('visualSettings').hidden = settings.designMode !== 'visual';
  input('sourceSettings').hidden = settings.designMode !== 'html';
  void previewSource();
  const template = input('templateId');
  template.replaceChildren(new Option(labels.template || 'Template', ''));
  templates.forEach(t => template.add(new Option(t.name, t.id)));
  if (settings.templateId && !templates.some(t => t.id === settings.templateId))
    template.add(new Option(settings.templateId, settings.templateId));
  template.value = settings.templateId;
  const link = input('editTemplate');
  link.hidden = true;
  try {
    const base = new URL(settings.baseUrl);
    if (['http:', 'https:'].includes(base.protocol) && !base.username && !base.password && !base.search && !base.hash) {
      base.pathname = base.pathname.replace(/(?:\/api\/v1)?\/?$/, '') + '/labels/editor/' + encodeURIComponent(settings.templateId || 'new');
      base.searchParams.set('screen', settings.view === 'room-booking' ? 'room' : 'stock');
      link.href = base.href; link.hidden = !!settings.sampleData;
    }
  } catch { /* The instance URL has not been entered yet. */ }
}
input('loadTemplates').addEventListener('click', async () => {
  const current = ++templateRequest;
  try {
    const response = await fetch(new URL('../api/options', import.meta.url), {method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({list:'templates', baseUrl:settings.baseUrl,apiKey:settings.apiKey,sampleData:settings.sampleData}),signal:AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error();
    const {items} = await response.json();
    if (current === templateRequest) { templates=items; showDesign(); status.textContent=''; }
  } catch { if (current===templateRequest) status.textContent=labels.templatesFailed; }
});
function showSettings() {
  input('pushConnect').disabled=!savedPaper || settings.view!=='room-display';
  for (const node of document.querySelectorAll('[data-label]')) node.textContent = labels[node.dataset.label] || node.dataset.label;
  for (const key of Object.keys(defaults)) {
    if (key === 'sampleData') input(key).checked = settings[key] === true || settings[key] === 'true';
    else if (key !== 'resourceId') input(key).value = settings[key];
  }
  populateItems();
  showDesign();
}

form.addEventListener('submit', (event) => event.preventDefault());
form.addEventListener('change', (event) => {
  const key = event.target.id;
  if (!(key in defaults)) return;
  if (!event.target.reportValidity()) return;
  const value = key === 'sampleData' ? event.target.checked : key === 'maxItems' ? Number(event.target.value) : event.target.value.trim();
  if (key === 'timeZone') {
    try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); }
    catch { status.textContent = labels.invalidTimeZone; return; }
  }
  const patch = { [key]: value };
  if (['baseUrl','apiKey','sampleData'].includes(key)) { templates=[]; templateRequest++; patch.templateId=''; }
  if (key === 'designMode' && value === 'html' && !settings.screenHtml) {
    const preset=settings.view==='room-booking' ? starterDesign : stockStarterDesign;
    patch.screenHtml=preset.html; patch.screenCss=preset.css;
    input('screenHtml').value=patch.screenHtml; input('screenCss').value=patch.screenCss;
  }
  if (['baseUrl', 'apiKey', 'sampleData'].includes(key) || (key === 'view' && (value.startsWith('room-') || settings.view.startsWith('room-')))) {
    controller?.abort(); revision++;
    items = []; patch.resourceId = ''; button.disabled = false;
  }
  settings = { ...settings, ...patch };
  populateItems();
  showDesign();
  postSettingsUpdate(patch);
  status.textContent = labels.changed;
});

button.addEventListener('click', async () => {
  if (!form.reportValidity()) return;
  const current = ++revision;
  controller?.abort(); controller = new AbortController();
  const active = controller;
  const timer = setTimeout(() => active.abort(), 20000);
  button.disabled = true; status.textContent = labels.loading;
  try {
    const response = await fetch(new URL('../api/options', import.meta.url), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: settings.baseUrl, apiKey: settings.apiKey, sampleData: settings.sampleData, view: settings.view, language }),
      signal: active.signal,
    });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.items)) throw new Error('Connection failed');
    if (current !== revision) return;
    items = data.items; populateItems();
    status.textContent = (settings.view.startsWith('room-') ? labels.roomsConnected : labels.connected).replace('{count}', String(items.length));
  } catch {
    if (current === revision) status.textContent = labels.failed;
  } finally {
    clearTimeout(timer);
    if (current === revision) button.disabled = false;
  }
});

let payloadRevision = 0;
async function applySettingsPayload(payload, event) {
    // The toolkit also forwards grant messages to onPayload; those are not settings updates.
    if (event?.data?.source === 'paperlesspaper-app' && event.data.type === 'CONNECTION_GRANT') return;
    const current = ++payloadRevision;
    const loaded = await loadLanguageJson(payload, { supported: ['de', 'en'] });
    if (current !== payloadRevision) return;
    language = loaded.language; labels = loaded.messages.settings;
    const next = { ...defaults, ...getSettings(payload) };
    if (connectionKey(next) !== connectionKey(settings)) {
      controller?.abort(); revision++; items = []; templateRequest++; templates=[]; button.disabled = false;
    }
    savedPaper=Boolean(payload?.paper?.id);
    settings = next;
    document.documentElement.lang = language;
    applyColorTheme(settings.color || 'blue-light');
    showSettings();
}
if (window.parent === window) {
  // Standalone preview has no parent consuming host resize/update messages.
  void applySettingsPayload({});
  window.addEventListener('message',event=>{
    if (event.source===window && event.data?.type==='INIT') void applySettingsPayload(event.data.data,event);
  });
} else {
  setupSettingsPage({onPayload:applySettingsPayload});
}

const trustedPushHosts=new Set(['https://app.paperlesspaper.de','https://paperlesspaper.de','https://www.paperlesspaper.de']);
let pendingPush=null;
input('pushConnect').addEventListener('click',()=>{
 const pairCode=input('pushPairCode').value.trim();const note=input('pushStatus');
 let origin;try{origin=new URL(document.referrer).origin;}catch{note.textContent=labels.pushFailed;return;}
 if(!trustedPushHosts.has(origin)||!/^[a-f0-9]{64}$/.test(pairCode)||settings.view!=='room-display'){note.textContent=labels.pushFailed;return;}
 const requestId=crypto.randomUUID();pendingPush={requestId,origin,pairCode};
 window.parent.postMessage({source:'paperlesspaper-plugin',type:'REQUEST_CONNECTION',payload:{requestId}},origin);note.textContent=labels.loading;
 setTimeout(()=>{if(pendingPush?.requestId===requestId){pendingPush=null;note.textContent=labels.pushFailed;}},30000);
});
window.addEventListener('message',async event=>{
 const pending=pendingPush;if(!pending||event.source!==window.parent||event.origin!==pending.origin||event.data?.source!=='paperlesspaper-app'||event.data?.type!=='CONNECTION_GRANT'||event.data?.payload?.requestId!==pending.requestId)return;
 pendingPush=null;
 try{if(typeof event.data.payload.grant!=='string')throw new Error('No grant');const response=await fetch(new URL('../api/push-connect',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pairCode:pending.pairCode,grant:event.data.payload.grant}),signal:AbortSignal.timeout(20000)});if(!response.ok)throw new Error('Pairing failed');const connected=await response.json();if(typeof connected.displayId==='string'){settings.resourceId=connected.displayId;showSettings();postSettingsUpdate(settings);}input('pushPairCode').value='';input('pushStatus').textContent=labels.pushConnected;}catch{input('pushStatus').textContent=labels.pushFailed;}
});
