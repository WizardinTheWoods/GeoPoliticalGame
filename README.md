# GeoPoliticalGame

A single-player, browser-based military territory-expansion game: the living geography of a
world sim combined with the border-pushing of an .io territory game. You play a General with
paramount-leader powers. See [`docs/DESIGN.md`](docs/DESIGN.md) for the full design.

## Status: M0, first slice
- Hex map generation: ocean (salt), lakes and rivers (fresh), grassland and forest, desert,
  foothills, mountains, and copper/iron/gold deposits.
- **Canals**: dig them next to fresh water to irrigate dry land.
- Fertility overlay, a resource bar (wood, gold, copper, iron, food), hover inspection.
- Sprite sheet: three human man/woman pairs (white, black and Asian palettes), plus elf,
  dwarf, orc, tiles, boats and resource icons.
- Climate and 13 biomes (temperature × moisture), landforms, rivers, lakes.
- Movers with health and cargo capacity: traders (40 CU), river barges (120), cogs (300).
- Fixed 10 ms sim tick with pause and speed controls.
- Canvas 2D renderer that works **without a GPU**.

## Play
- **Hosted (after one-time setup):** https://wizardinthewoods.github.io/GeoPoliticalGame/
  This updates automatically on every push to `main` (see `.github/workflows/pages.yml`).
  To set it up: repo **Settings → Pages → Source: GitHub Actions**, then merge to `main`.
- **Single file:** `npm run build:single` writes `dist-single/index.html`, a 50 KB file that
  runs offline. Double-click it. (Opened from disk, the sim runs on the main thread
  because browsers block workers for `file://` pages. It still plays.)

## Run (development)
```bash
npm install
```
```bash
npm run dev
```
Then open the printed URL. Optional query parameters: `?seed=42&w=256&h=160`.

Controls:
- **Pan:** drag or WASD.
- **Zoom:** mouse wheel (about 30% per notch), **+ / −** (5 levels), or type a level from
  1 to 100 in the Zoom box.
- **Speed:** **Space** pauses; **1 / 2 / 3** for 1×, 2×, 4×.
- **Tools:** **T** opens the creative tools menu (build houses and windmills, roads and bridges,
  chop and plant trees, fields, canals, spawn movers). **Esc** returns to inspect. In inspect
  mode, click a boat, cart or trader to see its cargo.
- **Views:** **F** fertility overlay, **H** hex grid, **G** sprite sheet, **`** dev tools.
- **URL options:** `?seed=42&w=256&h=160&tick=10&fps=32` (sim tick length in ms; frame-rate cap).

Architecture map: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Test
```bash
npm test
```
```bash
npm run typecheck
```
