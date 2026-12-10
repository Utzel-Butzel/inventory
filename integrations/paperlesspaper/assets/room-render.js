import { roomQr } from './room-qr.js';
export { roomQr };
const labels = {
  de: { unavailable:'NICHT VERFÜGBAR', free: 'FREI', busy: 'BELEGT', until: 'Bis', freeUntil: 'Frei bis', freeRange: 'Keine Buchung bis', next: 'ALS NÄCHSTES', scan: 'Scannen & buchen', login: 'Anmeldung erforderlich', updated: 'Stand', sample: 'BEISPIELDATEN', checked: 'Eingecheckt', more: 'weitere Buchungen', empty: 'Keine weiteren Buchungen in den nächsten 24 Stunden.' },
  en: { unavailable:'UNAVAILABLE', free: 'AVAILABLE', busy: 'OCCUPIED', until: 'Until', freeUntil: 'Free until', freeRange: 'No booking until', next: 'UP NEXT', scan: 'Scan to book', login: 'Sign-in required', updated: 'As of', sample: 'DEMO DATA', checked: 'Checked in', more: 'more bookings', empty: 'No more bookings in the next 24 hours.' },
};
const safe = window.PaperlessOpenIntegration.escapeHtml;
export function renderRoom(target, data, settings, language) {
  const l = labels[language] || labels.en;
  const unavailable=data.room.resourceStatus&&data.room.resourceStatus!=='available';
  const fmt = new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', { timeZone: data.options?.timeZone || settings.timeZone || 'Europe/Berlin', hour12: data.options?.timeFormat === '12', hour: '2-digit', minute: '2-digit' });
  const full = new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', { timeZone: settings.timeZone || 'Europe/Berlin', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const stamp = new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', { timeZone: settings.timeZone || 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });
  const time = date => safe(fmt.format(new Date(date)));
  target.className = `room-board ${unavailable ? "room-unavailable" : ""} ${data.current ? 'room-busy' : 'room-free'} ${data.options?.theme === 'dark' ? 'room-dark' : ''}`;
  target.dataset.moreLabel = l.more;
  target.dataset.total = String(data.total);
  const until = unavailable ? '' : data.current ? `${l.until} ${time(data.current.endsAt)}` : `${data.upcoming[0] ? l.freeUntil : l.freeRange} ${safe(full.format(new Date(data.upcoming[0]?.startsAt || data.range.to)))}`;
  target.innerHTML = `<header class="room-header">${data.options?.logo ? `<img class="room-logo" alt="" src="${safe(data.options.logo)}">` : ''}<div class="room-eyebrow">${safe(data.sample ? l.sample : 'Open Inventory')} · ${safe([data.room.location,data.room.capacity,data.room.features].filter(Boolean).join(' · '))}</div><h1>${safe(settings.title || data.room.name)}</h1></header>
    <section class="room-hero"><div class="room-status"><strong>${safe(unavailable ? l.unavailable : data.current ? l.busy : l.free)}</strong><p>${until}</p>${data.current ? `<h2>${safe(data.current.title)}</h2>${data.current.organizer ? `<small>${safe(data.current.organizer)}</small>` : ''}${data.current.attendeeCount ? `<small>${data.current.attendeeCount}</small>` : ''}${data.current.checkedIn ? `<small>${safe(l.checked)}</small>` : ''}` : ''}</div>${data.qrMatrix ? `<div class="room-qr">${roomQr(data.qrMatrix)}<strong>${safe(l.scan)}</strong><small>${data.publicBooking ? '' : safe(l.login)}</small></div>` : ''}</section>
    <section class="room-agenda"><h2>${safe(l.next)}</h2><div class="room-rows">${data.upcoming.length ? data.upcoming.map(b => `<article class="room-row"><time>${safe(full.format(new Date(b.startsAt)))} – ${time(b.endsAt)}</time><h3>${safe(b.title)}</h3></article>`).join('') : `<p class="room-empty">${safe(l.empty)}</p>`}</div></section>
    <footer class="room-footer"><span class="room-more"></span><span>${safe(l.updated)} ${safe(stamp.format(new Date(data.generatedAt)))}</span></footer>`;
}
export function fitRoom(target) {
  const rows = [...target.querySelectorAll('.room-row')];
  rows.forEach(row => { row.hidden = false; });
  const content = target.querySelector('.room-rows');
  let visible = rows.length;
  while (visible && rows[visible - 1].getBoundingClientRect().bottom > content.getBoundingClientRect().bottom + 1) rows[--visible].hidden = true;
  const hidden = Number(target.dataset.total) - visible;
  target.querySelector('.room-more').textContent = hidden > 0 ? `+${hidden} ${target.dataset.moreLabel}` : '';
}
