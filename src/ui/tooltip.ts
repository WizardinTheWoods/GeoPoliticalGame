// One floating tooltip, styled in CSS. Any element with a `data-tip` attribute shows it on hover
// (a line break in the text starts a new line; the first line is shown as a heading). The map
// uses showAt/hide directly to name what is under the cursor.

let tip: HTMLDivElement | null = null;

function el(): HTMLDivElement {
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'tip';
    tip.setAttribute('role', 'tooltip');
    tip.className = 'hidden';
    document.body.append(tip);
  }
  return tip;
}

function render(text: string): string {
  const esc = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  const [head, ...rest] = text.split('\n');
  return `<strong>${esc(head)}</strong>${rest.map((l) => `<span>${esc(l)}</span>`).join('')}`;
}

/** Show the tooltip next to a viewport point, kept on screen. */
export function showTipAt(text: string, x: number, y: number) {
  const t = el();
  t.innerHTML = render(text);
  t.classList.remove('hidden');
  const r = t.getBoundingClientRect();
  const px = Math.min(window.innerWidth - r.width - 8, x + 14);
  const py = y + 18 + r.height > window.innerHeight ? y - r.height - 10 : y + 18;
  t.style.left = `${Math.max(8, px)}px`;
  t.style.top = `${Math.max(8, py)}px`;
}

export function hideTip() { el().classList.add('hidden'); }

/** Delegated hover tips for every [data-tip] element. Call once. */
export function installTooltips() {
  document.addEventListener('mouseover', (e) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]');
    if (!target) return;
    const r = target.getBoundingClientRect();
    showTipAt(target.dataset.tip!, r.left, r.bottom - 10);
  });
  document.addEventListener('mouseout', (e) => {
    const target = (e.target as HTMLElement | null)?.closest('[data-tip]');
    if (target && !target.contains(e.relatedTarget as Node)) hideTip();
  });
}
