import { listTemplates } from '../lib/templates.js';
import { fetchInventory } from './data.js';
import { fetchBookings,fetchBookingDisplays } from '../lib/bookings.js';

export default async function handler({ query, request }) {
  if (request?.method !== 'POST') throw new Error('Use a JSON POST request.');
  if (query.list === 'templates') return {items: await listTemplates(query)};
  if(query.view === 'room-display') return {items:await fetchBookingDisplays(query)};
  if (query.view === 'room-booking') {
    const data = await fetchBookings(query);
    return { items: data.rooms.map(({ resourceId, name, location }) => ({ id: resourceId, name, sku: location })) };
  }
  const items = await fetchInventory(query);
  return { items: items.map(({ resourceId, name, sku }) => ({ id: resourceId, name, sku })) };
}
