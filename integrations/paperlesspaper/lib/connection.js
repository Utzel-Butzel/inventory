import { baseUrl } from './http.js';

export function inventoryApiUrl(value) {
  try {
    const root = baseUrl(value);
    return /\/api\/v1$/.test(root) ? root : `${root}/api/v1`;
  } catch {
    throw new Error('Enter an Open Inventory HTTP(S) URL without credentials, query or fragment.');
  }
}
