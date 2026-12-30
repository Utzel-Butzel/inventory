import "server-only";

import path from "node:path";

// Uploads and cached variants are created at runtime on a writable volume.
export function localStorageRoot() {
  const directory = process.env.STORAGE_LOCAL_PATH ?? "data/uploads";
  return path.resolve(/* turbopackIgnore: true */ directory);
}
