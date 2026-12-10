export function roomQr(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 21 || matrix.length > 57 || matrix.some(row => !Array.isArray(row) || row.length !== matrix.length || row.some(v => typeof v !== 'boolean'))) throw new Error('Invalid QR code');
  const size = matrix.length + 8;
  const path = matrix.flatMap((row, y) => row.flatMap((value, x) => value ? [`M${x + 4} ${y + 4}h1v1h-1z`] : [])).join('');
  return `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="QR" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="white"/><path d="${path}" fill="black"/></svg>`;
}
