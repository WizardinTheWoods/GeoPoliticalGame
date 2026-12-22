// Turns the Vite build (dist/) into one self-contained HTML file: CSS and JS inlined, and the
// sim worker already inlined as a blob by Vite. Usage: node scripts/inline.mjs [--fragment] <out>
// --fragment omits <!doctype>/<html>/<head>/<body> for hosts that supply their own skeleton.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const fragment = args.includes('--fragment');
const out = args.find((a) => !a.startsWith('--')) ?? 'dist-single/index.html';
const dist = 'dist';
let html = readFileSync(join(dist, 'index.html'), 'utf8');

const read = (href) => readFileSync(join(dist, href.replace(/^\.\//, '')), 'utf8');

html = html.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_m, href) => `<style>\n${read(href)}\n</style>`);
html = html.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_m, src) => {
  const js = read(src);
  if (/import\(\s*["'`]\.\//.test(js)) throw new Error(`${src} lazy-loads a separate chunk; a single file can't include it`);
  if (/<\/script/i.test(js)) throw new Error(`${src} contains "</script" and cannot be inlined safely`);
  return '';
}).replace('</body>', () => {
  const src = readFileSync(join(dist, 'index.html'), 'utf8').match(/<script type="module"[^>]*src="([^"]+)"/)[1];
  return `<script type="module">\n${read(src)}\n</script>\n</body>`;
});

if (/(src|href)="\.\/assets\//.test(html)) throw new Error('Unresolved asset reference left in HTML');

if (fragment) {
  const title = html.match(/<title>.*?<\/title>/s)[0];
  const styles = [...html.matchAll(/<style>[\s\S]*?<\/style>/g)].map((m) => m[0]).join('\n');
  const body = html.match(/<body>([\s\S]*)<\/body>/)[1];
  html = `${title}\n${styles}\n${body}`;
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`wrote ${out} (${(html.length / 1024).toFixed(1)} KB)`);
