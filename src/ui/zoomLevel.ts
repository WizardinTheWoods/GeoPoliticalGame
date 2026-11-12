/** Parse a typed zoom level. Accepts only whole numbers 1..100; anything else is an error message. */
export function parseZoomLevel(text: string): { ok: true; level: number } | { ok: false; error: string } {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return { ok: false, error: 'Zoom must be a whole number from 1 to 100.' };
  const level = Number(t);
  if (level < 1 || level > 100) return { ok: false, error: 'Zoom must be a whole number from 1 to 100.' };
  return { ok: true, level };
}
