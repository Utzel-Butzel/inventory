const safe=window.PaperlessOpenIntegration.escapeHtml;
import { roomQr } from './room-render.js';
const labels={de:{unavailable:'NICHT VERFÜGBAR',free:'FREI',busy:'BELEGT',until:'bis',scan:'Scannen & buchen',sample:'BEISPIELDATEN',more:'weitere Räume',people:'Personen',updated:'Stand'},en:{unavailable:'UNAVAILABLE',free:'AVAILABLE',busy:'OCCUPIED',until:'until',scan:'Scan to book',sample:'DEMO DATA',more:'more rooms',people:'people',updated:'As of'}};
export function renderCollection(target,data,settings,language) {
  const l=labels[language]||labels.en,o=data.options;
  const fmt=new Intl.DateTimeFormat(language==='de'?'de-DE':'en-GB',{timeZone:o.timeZone,hour:'2-digit',minute:'2-digit',hour12:o.timeFormat==='12'});
  const time=d=>safe(fmt.format(new Date(d)));
  target.className=`room-collection collection-${o.layout} collection-${o.theme}`;
  target.dataset.total=String(data.rooms.length);target.dataset.moreLabel=l.more;
  target.innerHTML=`<header class="collection-header">${o.logo?`<img alt="" src="${safe(o.logo)}">`:''}<div><small>${safe(data.sample?l.sample:'Open Inventory')}</small><h1>${safe(settings.title||data.name)}</h1></div></header><section class="collection-content"><div class="collection-rooms">${data.rooms.map(({room,current,upcoming})=>`<article class="collection-room ${current?'is-busy':''}"><div class="collection-room-head"><h2>${safe(room.name)}</h2><strong>${safe(room.resourceStatus&&room.resourceStatus!=='available'?l.unavailable:current?l.busy:l.free)}</strong></div><small>${safe([room.location,room.capacity?`${room.capacity} ${l.people}`:'',room.features].filter(Boolean).join(' · '))}</small><p>${room.resourceStatus&&room.resourceStatus!=='available'?safe(l.unavailable):current?`${safe(current.title)} · ${safe(l.until)} ${time(current.endsAt)}`:upcoming[0]?`${safe(l.free)} ${safe(l.until)} ${time(upcoming[0].startsAt)}`:safe(l.free)}</p>${current?.organizer?`<small>${safe(current.organizer)}</small>`:''}${current?.attendeeCount?`<small>${current.attendeeCount} ${safe(l.people)}</small>`:''}${o.showCalendar&&upcoming[0]?`<small>${time(upcoming[0].startsAt)} · ${safe(upcoming[0].title)}</small>`:''}</article>`).join('')}</div>${data.qrMatrix?`<aside class="collection-qr">${roomQr(data.qrMatrix)}<strong>${safe(l.scan)}</strong></aside>`:''}</section><footer class="collection-footer"><span class="collection-more"></span><span>${safe(l.updated)} ${time(data.generatedAt)}</span></footer>`;
}
export function fitCollection(target) {
  const area=target.querySelector('.collection-rooms');if(!area)return;
  const cards=[...area.children];cards.forEach(card=>card.hidden=false);
  const bottom=area.getBoundingClientRect().bottom;let visible=cards.length;
  for(const card of cards){if(card.getBoundingClientRect().bottom>bottom+1){card.hidden=true;visible--;}}
  const hidden=Number(target.dataset.total)-visible;
  target.querySelector('.collection-more').textContent=hidden?`+${hidden} ${target.dataset.moreLabel}`:'';
}
