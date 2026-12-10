import { getJson, bool, text } from './http.js';
import { inventoryApiUrl } from './connection.js';
import { makeQrMatrix } from './qr-code.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = value => String(value ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 240);
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function parseBookingSchedule(payload) {
  if (!payload || !Array.isArray(payload.rooms) || payload.rooms.length > 500 || !Array.isArray(payload.bookings) || payload.bookings.length > 5000 || !validDate(payload.generatedAt) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(payload.organizationSlug)) throw new Error('Invalid booking schedule.');
  const ids = new Set();
  const rooms = payload.rooms.map(room => {
    if (!room || !uuid.test(room.resourceId) || typeof room.name !== 'string' || room.enabled !== true || ids.has(room.resourceId)) throw new Error('Invalid bookable room.');
    if(room.resourceStatus!==undefined&&typeof room.resourceStatus!=='string')throw new Error('Invalid resource status.');
    ids.add(room.resourceId);
    return { resourceId: room.resourceId, resourceStatus: typeof room.resourceStatus==='string'?room.resourceStatus:'available', name: clean(room.name), location: clean(room.location), capacity: Number.isInteger(room.capacity) ? room.capacity : null, features: clean(room.features) };
  });
  const bookingIds = new Set();
  const bookings = payload.bookings.map(booking => {
    if (!booking || !uuid.test(booking.id) || bookingIds.has(booking.id) || !ids.has(booking.resourceId) || booking.status !== 'confirmed' || typeof booking.title !== 'string' || !validDate(booking.startsAt) || !validDate(booking.endsAt) || Date.parse(booking.endsAt) <= Date.parse(booking.startsAt)) throw new Error('Invalid room booking.');
    bookingIds.add(booking.id);
    return { id: booking.id, resourceId: booking.resourceId, title: clean(booking.title), startsAt: booking.startsAt, endsAt: booking.endsAt, checkedIn: Boolean(booking.checkedInAt), organizer:clean(booking.organizer),attendeeCount:Number.isInteger(booking.attendeeCount)?booking.attendeeCount:0 };
  });
  if (!payload.range || !validDate(payload.range.from) || !validDate(payload.range.to) || Date.parse(payload.range.from) > Date.parse(payload.generatedAt) || Date.parse(payload.range.to) <= Date.parse(payload.generatedAt)) throw new Error('Incomplete booking schedule.');
  return { rooms, bookings, generatedAt: payload.generatedAt, organizationSlug: payload.organizationSlug, range: payload.range };
}

function demoSchedule() {
  const now = Date.now();
  const date = minutes => new Date(now + minutes * 60000).toISOString();
  return { rooms: [
    { resourceId: '00000000-0000-4000-8000-000000000001', name: 'Studio 01', location: 'Erdgeschoss · Ground floor', enabled: true },
    { resourceId: '00000000-0000-4000-8000-000000000002', name: 'Meetingraum 02', location: '1. Etage · First floor', enabled: true },
  ], bookings: [
    { id: '10000000-0000-4000-8000-000000000001', resourceId: '00000000-0000-4000-8000-000000000001', title: 'Design Review', startsAt: date(-15), endsAt: date(30), status: 'confirmed', checkedInAt: date(-10) },
    { id: '10000000-0000-4000-8000-000000000002', resourceId: '00000000-0000-4000-8000-000000000001', title: 'Projektplanung · Project planning', startsAt: date(60), endsAt: date(105), status: 'confirmed' },
    { id: '10000000-0000-4000-8000-000000000003', resourceId: '00000000-0000-4000-8000-000000000002', title: 'Team Sync', startsAt: date(45), endsAt: date(75), status: 'confirmed' },
  ], generatedAt: date(0), range: { from: date(0), to: date(1440) }, organizationSlug: 'demo' };
}

export async function fetchBookings(q = {}, fetchJson = getJson) {
  if (bool(q.sampleData)) return parseBookingSchedule(demoSchedule());
  const url = inventoryApiUrl(q.baseUrl), key = text(q.apiKey);
  if (!key || key.length > 4096 || /[\r\n]/.test(key)) throw new Error('Enter a valid Open Inventory API key.');
  try {
    return parseBookingSchedule(await fetchJson(`${url}/bookings`, { headers: { Authorization: `Bearer ${key}` }, maxBytes: 2 * 1024 * 1024 }));
  } catch { throw new Error('Could not load room bookings. Check the instance URL, read scope and assignments.read permission.'); }
}

export async function loadBookingData(q = {}, fetchJson = getJson) {
  const data = await fetchBookings(q, fetchJson);
  const room = data.rooms.find(r => r.resourceId === q.resourceId);
  if (!room) throw new Error('Select a bookable room in the settings.');
  const now = Date.parse(data.generatedAt);
  if (Math.abs(Date.now() - now) > 5 * 60000) throw new Error('The booking schedule is stale.');
  const bookings = data.bookings.filter(b => b.resourceId === room.resourceId && Date.parse(b.endsAt) > now).map(b=>({...b,organizer:''})).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const current = bookings.find(b => Date.parse(b.startsAt) <= now) ?? null;
  const upcoming = bookings.filter(b => Date.parse(b.startsAt) > now);
  const root = bool(q.sampleData) ? 'https://inventory.example.com' : inventoryApiUrl(q.baseUrl).replace(/\/api\/v1$/, '');
  const bookingUrl = `${root}/${data.organizationSlug}/bookings?room=${room.resourceId}`;
  return { kind: 'room-booking', room, current, upcoming: upcoming.slice(0, 8), total: upcoming.length,
    generatedAt: data.generatedAt, range: data.range, bookingUrl, qrMatrix: makeQrMatrix(bookingUrl), sample: bool(q.sampleData) };
}

export async function fetchBookingDisplays(q = {}, fetchJson = getJson) {
  if (bool(q.sampleData)) return [{ id:'demo-display-grid', name:'Meetingräume / Meeting rooms' },{ id:'demo-display-list',name:'Raumliste / Room list' }];
  const key=text(q.apiKey); if(!key || key.length>4096 || /[\r\n]/.test(key))throw new Error('Enter a valid Open Inventory API key.');
  const payload=await fetchJson(`${inventoryApiUrl(q.baseUrl)}/bookings/displays?summary=true`,{headers:{Authorization:`Bearer ${key}`},maxBytes:2*1024*1024});
  if(!Array.isArray(payload?.displays)||payload.displays.length>500)throw new Error('Invalid display list.');
  return payload.displays.map(d=>{if(!uuid.test(d.id)||typeof d.name!=='string')throw new Error('Invalid display.');return {id:d.id,name:clean(d.name)};});
}
export async function loadBookingDisplay(q = {}, fetchJson = getJson) {
  let payload;
  if(bool(q.sampleData)) payload={...demoSchedule(),name:'Meetingräume / Meeting rooms',options:{layout:q.resourceId==='demo-display-list'?'list':'grid',theme:'light',timeZone:q.timeZone||'Europe/Berlin',timeFormat:'24',showQr:true,showCalendar:true,showTitles:true,showOrganizer:true,logo:''},guestUrl:'https://inventory.example.com/booking/demo',publicBooking:true};
  else {
    if(!uuid.test(q.resourceId))throw new Error('Select a display in the settings.');
    const key=text(q.apiKey);if(!key||key.length>4096||/[\r\n]/.test(key))throw new Error('Enter a valid Open Inventory API key.');
    payload=await fetchJson(`${inventoryApiUrl(q.baseUrl)}/bookings/displays/${q.resourceId}/schedule`,{headers:{Authorization:`Bearer ${key}`},maxBytes:2*1024*1024});
  }
  const data=parseBookingSchedule({...payload,organizationSlug:'display'}),options=payload.options;
  if(!options || typeof payload.publicBooking !== 'boolean' || !['showQr','showCalendar','showTitles','showOrganizer'].every(k=>typeof options[k]==='boolean') || !['single','grid','list'].includes(options.layout)||!['light','dark'].includes(options.theme)||!['12','24'].includes(options.timeFormat)||data.rooms.length>20||!data.rooms.length)throw new Error('Invalid display configuration.');
  new Intl.DateTimeFormat('en',{timeZone:options.timeZone});
  if(Math.abs(Date.now()-Date.parse(data.generatedAt))>5*60000)throw new Error('The booking schedule is stale.');
  let bookingUrl=null;
  if(options.showQr&&payload.publicBooking&&payload.guestUrl){const url=new URL(payload.guestUrl);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||(!bool(q.sampleData)&&url.origin!==new URL(inventoryApiUrl(q.baseUrl)).origin))throw new Error('Invalid booking URL.');bookingUrl=url.toString();}
  const logo=typeof options.logo==='string'&&options.logo.length<=280000&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(options.logo)?options.logo:'';
  const rooms=data.rooms.map(room=>{const bookings=data.bookings.filter(b=>b.resourceId===room.resourceId&&Date.parse(b.endsAt)>Date.parse(data.generatedAt)).sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt));return {room,current:bookings.find(b=>Date.parse(b.startsAt)<=Date.parse(data.generatedAt))??null,upcoming:options.showCalendar?bookings.filter(b=>Date.parse(b.startsAt)>Date.parse(data.generatedAt)).slice(0,5):[]};});
  const common={generatedAt:data.generatedAt,range:data.range,bookingUrl,qrMatrix:bookingUrl?makeQrMatrix(bookingUrl):null,sample:bool(q.sampleData),options:{...options,logo},publicBooking:payload.publicBooking,name:clean(payload.name)};
  return options.layout==='single'?{...common,kind:'room-booking',...rooms[0],total:rooms[0].upcoming.length}:{...common,kind:'room-collection',rooms};
}
