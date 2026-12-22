# Architecture

This is the map of where everything lives and how it moves. It goes with
[`DESIGN.md`](DESIGN.md), which covers what the game is. **Keep this file true:** any change that
adds a module, a state machine or a message, or moves state, updates this file in the same
commit. Diagrams use Mermaid, which GitHub renders.

---

## 1. The rules (read these if you read nothing else)

1. **One clock.** The sim advances in fixed ticks (`DEFAULT_TICK_MS = 10`; set it with `?tick=`).
   Everything that changes the world happens inside `Simulation.step()`. No entity owns a timer,
   a promise chain or its own loop. 1,000 entities means one loop over 1,000 records per tick,
   not 1,000 independent streams.
2. **Systems over data.** Entities are plain records (`Mover`). Behaviour lives in *systems*,
   which are passes inside `step()` that run in a fixed order. When entities interact, they do it
   through shared indexes (per-hex lookups, queues), never by calling each other.
3. **The sim is pure.** `src/sim/**` never touches the DOM, wall-clock time or `Math.random`.
   Same seed + same tick length + same commands at the same ticks = same game.
4. **The UI asks; the sim decides.** The main thread changes the world only by sending a
   `Command`. AI factions will use the same API.
5. **Generate once, look up forever.** Climate, biome, landform, deposits and forest are computed
   at world generation and stored as typed arrays. Rich world data costs memory, not CPU per tick.
6. **Rules are tables.** Fertility, movement cost, what can be collected, capacities and colours
   are rows in `terrain.ts` / `movers.ts`. New content should mean a new row, not new code.
7. **Draw once, blit often.** The map is rendered into cached chunk bitmaps, redrawn only when a
   hex changes. Frames only copy those bitmaps and draw the moving sprites.
8. **One unit for stuff.** Every resource amount and every cargo capacity is in CU (cargo units).

---

## 2. System overview

```mermaid
flowchart LR
  subgraph Main["Main thread (browser page)"]
    direction TB
    MAIN["main.ts<br/>wiring + input"]
    UI["ui/<br/>topbar · gallery · zoomLevel"]
    CAM["render/camera.ts"]
    REND["render/renderer.ts<br/>chunk cache + overview"]
    ATLAS["render/sprites/<br/>tiles · defs · pixel"]
    VIEW["render/worldView.ts<br/>read-only mirror of hex fields"]
    LINK["simLink.ts<br/>worker or fallback"]
  end
  subgraph Worker["Web Worker (or main thread if workers are blocked)"]
    direction TB
    HOST["sim/host.ts<br/>clock + protocol"]
    SIM["sim/sim.ts<br/>Simulation.step()"]
    WORLD["sim/world.ts<br/>hex fields (typed arrays)"]
    MOV["sim/movers.ts<br/>Mover records + types"]
    PATH["sim/path.ts<br/>A*"]
    GEN["sim/mapgen.ts<br/>runs once"]
  end
  MAIN --> UI & CAM & REND & LINK
  REND --> ATLAS & VIEW
  LINK -- "ToWorker: init · cmd · clock" --> HOST
  HOST -- "FromWorker: world · tick · hexes · rejected" --> LINK
  LINK --> MAIN
  HOST --> SIM
  SIM --> WORLD & MOV & PATH
  GEN --> WORLD
```

---

## 3. Where things live

| File | Responsibility | Owns state? | May import |
|---|---|---|---|
| `src/main.ts` | Wires everything: starts the sim, routes messages, handles input, runs the frame loop | UI session state (tool, hover, last snapshot) | anything outside `sim/host`, `sim/worker` |
| `src/simLink.ts` | Starts the sim in an inlined Web Worker; after a 4 s timeout or an error, runs it on the main thread | link mode | `sim/host`, `sim/protocol` |
| **sim (pure, no DOM)** | | | only other `sim/*` |
| `sim/protocol.ts` | Message and `Command` types, the only contract between threads | — | `sim/resources` (types) |
| `sim/host.ts` | `SimHost`: owns the **clock** (fixed-step accumulator), batches ticks, posts snapshots, applies commands | clock: speed, accumulator | `sim/sim` |
| `sim/worker.ts` | Five lines: binds `SimHost` to the worker's `postMessage` | — | `sim/host` |
| `sim/sim.ts` | `Simulation`: `step()` (the systems), `apply(cmd)`, snapshots, reachability cache | movers, stockpile, tick count, RNG | everything in `sim/` |
| `sim/world.ts` | `World`: per-hex typed arrays; fertility rule; canal step rule (`waterStepOk`); `labelComponents` | all hex fields | `hex`, `terrain` |
| `sim/mapgen.ts` | One-time world generation (elevation → landform → water → climate → biome → forest → deposits → fertility) | — (fills a `World`) | `noise`, `rng`, `terrain`, `world` |
| `sim/terrain.ts` | **Tables**: landforms, water kinds, biomes (with the Azgaar matrix), deposits, `collectable()` | — | `resources` (types) |
| `sim/movers.ts` | `MoverType` (Land/Boat) with `canEnter` / `enterCost` / `canStep` rules, `Mover` records, `MOVER_TYPES` table | per-mover data | `terrain`, `resources` |
| `sim/path.ts` | A* with preallocated scratch memory, no garbage per search | scratch buffers | `hex` |
| `sim/hex.ts` | Hex coordinate math, neighbour table | — | — |
| `sim/rng.ts`, `sim/noise.ts` | Seeded RNG, hash, value-noise fBm (deterministic across engines) | — | — |
| `sim/resources.ts` | Resource keys, CU, starting stockpile | — | — |
| **render** | | | `sim/*` read-only tables and types |
| `render/worldView.ts` | Main-thread copy of hex fields, updated by `hexes` messages | mirror | `sim/hex`, `sim/protocol` |
| `render/renderer.ts` | Chunk cache (LRU), overview image, terrain layer composition, movers, hover | chunk bitmaps | `render/*`, `sim` tables |
| `render/hexgeom.ts` | Tile pixel geometry (28×32, rows 24 px), exact hex mask, pixel→hex | — | — |
| `render/camera.ts` | Pan, zoom, zoom level 1–100 ↔ zoom factor | x, y, zoom | — |
| `render/sprites/defs.ts` | Pixel-art sprites as text + palettes (peoples, movers, trees, icons) | — | — |
| `render/sprites/tiles.ts` | Builds the **atlas** once at startup: biome tiles, hills overlay, mountains, water, 64 canal shapes, tints | atlas | `defs`, `pixel`, `sim/terrain` |
| `render/sprites/pixel.ts` | Text sprite → canvas, flips, colour parse | — | — |
| **ui** | | | `render/*`, `sim` tables |
| `ui/topbar.ts` | Resource bar, speed, zoom box, tools | button state | |
| `ui/zoomLevel.ts` | Validates typed zoom: whole number 1–100 | — | — |
| `ui/gallery.ts` | Sprite sheet overlay | — | |
| `scripts/inline.mjs` | Post-build: one self-contained HTML file (`npm run build:single`) | — | node only |
| `tests/*.test.ts` | Vitest: hex math, mapgen, biome matrix, clock determinism, movers, canals, sprites, zoom | | |

**Import direction:** `ui → render → sim (tables/types only)`, and the sim never imports
upward. One exception is `src/simLink.ts`, which imports `sim/host` only to run the fallback.
Breaking this direction is how a codebase rots, so treat it as a lint rule.

---

## 4. State inventory: what exists, who writes it, how often

| State | Lives in | Written by | Changes |
|---|---|---|---|
| Hex fields: terrain, ground, biome, temperature, elevation, moisture, fertility, forest, deposit | `World` (typed arrays, about 45 B/hex including the neighbour table) | `mapgen` once; commands (e.g. canal) afterwards | on generation / on command |
| Reachability per mover type | `Simulation.reach` cache | rebuilt lazily when `mapVersion` changes | on command |
| Canal dig order | `Simulation.canalSeq` (sparse map) | `digCanal` | on command |
| Movers (position, path, progress, health, cargo) | `Simulation.movers` | movement system | every tick |
| Stockpile | `Simulation.stock` | commands (later: economy system) | on command (later: per tick) |
| Clock (speed, accumulator) | `SimHost` | `clock` messages, pump | every wake-up |
| Hex mirror | `WorldView` | `world` / `hexes` messages | on generation / on command |
| Mover snapshot | `main.ts` (`movers`, `lastTick`) | `tick` messages | ~60 times a second |
| Chunk bitmaps, overview image | `MapRenderer` | renderer, after `markDirty` | lazily |
| Camera | `Camera` | input | per input event |
| Tool, overlay toggles, hover | `TopBar` / `main.ts` / `MapRenderer.hover` | input | per input event |

---

## 5. State machines

### 5.1 Sim clock (`SimHost`)

```mermaid
stateDiagram-v2
  [*] --> Generating: init(seed, w, h, tickMs)
  Generating --> Running: world posted, timer started
  Running --> Paused: clock(speed = 0)
  Paused --> Running: clock(speed > 0)
  state Running {
    [*] --> Sleeping
    Sleeping --> Stepping: timer fires every 16 ms
    Stepping --> Stepping: accumulator ≥ tickMs and fewer than 250 ticks this batch → step()
    Stepping --> Posting: accumulator < tickMs (or cap hit → backlog dropped)
    Posting --> Sleeping: one tick message per batch
  }
```

- **Fixed timestep:** real elapsed time × speed goes into an accumulator, and `step()` runs once
  per whole `tickMs`. Timer jitter changes how many ticks run per batch, never what a tick does.
- **No spiral of death:** after 250 ticks in one batch the backlog is dropped, so the game slows
  down instead of freezing.
- **One message per batch**, not per tick. At 10 ms ticks that is about 60 messages a second,
  not 100.
- Commands are applied between ticks, as they arrive. *Planned:* tag commands with the tick
  number for replays.

### 5.2 Mover (`Mover.state`)

```mermaid
stateDiagram-v2
  [*] --> Idle: spawned
  Idle --> Moving: routing system finds a path (A* within the reachable area)
  Idle --> Idle: no reachable destination (retried next tick, max 3 A* per mover per tick)
  Moving --> Moving: advance(dt), progress += speed / enterCost(next hex)
  Moving --> Idle: reached the last path hex
```

- A mover has no behaviour of its own. Each tick the **routing system** gives idle movers a
  destination (random for now; later orders, trade routes and AI), then the **movement system**
  advances everyone by `dt`.
- Movement cost per hex = biome cost × landform multiplier (forest and wetland are slow, hills
  ×1.6, fording a river or canal costs 3). Boats only enter their water kind.
- *Planned states:* `Loading` and `Unloading` (trader at a market or port), `Engaged` (combat),
  `Dead`.

### 5.3 Sim link (startup)

```mermaid
stateDiagram-v2
  [*] --> StartingWorker
  StartingWorker --> Worker: first message from the worker
  StartingWorker --> MainThread: constructor throws, an error event, or 4 s without an answer
  Worker --> [*]
  MainThread --> [*]
```

`file://` pages and some locked-down hosts block blob workers, so `MainThread` runs the same
`SimHost` directly.

### 5.4 Map chunk (renderer cache)

```mermaid
stateDiagram-v2
  [*] --> Missing
  Missing --> Built: visible and the frame's build budget (6) not used up
  Missing --> Missing: over budget, so the overview image fills the gap this frame
  Built --> Missing: markDirty(hex in chunk) or overlay toggled
  Built --> Missing: LRU eviction (more than 120 cached)
```

Chunks (and the overview) are drawn through **one shared world→screen transform**. Rounding
each chunk's rectangle separately leaves 1-pixel seams at non-integer zoom.

### 5.5 View level of detail

```mermaid
stateDiagram-v2
  Chunks --> Overview: zoom < 0.45 (below level 41)
  Overview --> Chunks: zoom ≥ 0.45 (level 41 and up)
```

The overview draws one colour per hex, built once and patched per changed hex.

### 5.6 Input tool

```mermaid
stateDiagram-v2
  Inspect --> Canal: C / button
  Canal --> Inspect: Esc / button
  Canal --> Canal: click → Command digCanal (sim may reject with a reason; on success it links to one parent channel)
```

---

## 6. Flows

### 6.1 Boot

```mermaid
sequenceDiagram
  participant M as main.ts
  participant L as simLink
  participant H as SimHost
  participant G as mapgen
  M->>M: buildAtlas() (all tile art, once)
  M->>L: startSim(init)
  L->>H: init(seed, w, h, tickMs)
  H->>G: generateWorld()
  G-->>H: World
  H-->>M: world (hex fields, transferred buffers)
  M->>M: WorldView + MapRenderer + camera
  loop every 16 ms
    H->>H: step() × N
    H-->>M: tick (stock, mover snapshot, timing)
  end
```

### 6.2 A command

```mermaid
sequenceDiagram
  participant U as Player
  participant M as main.ts
  participant S as Simulation
  participant R as MapRenderer
  U->>M: click hex (Canal tool)
  M->>S: cmd digCanal(i)
  alt valid
    S->>S: mutate World, recompute fertility of the hex and its neighbours, mapVersion++
    S-->>M: hexes (changed indices + new values)
    M->>R: markDirty(indices) → chunks rebuild lazily
  else invalid
    S-->>M: rejected(reason) → toast
  end
```

### 6.3 Inside one tick (`Simulation.step`)

```
tick++
1. routing   — idle movers get a path (≤ 3 A* tries each)
2. movement  — every mover.advance(dt)
(planned, in this order) economy · construction · research · equip/train · expansion
                         · combat · supply · promotion
```

---

## 7. Data per hex

| Field | Type | Meaning |
|---|---|---|
| `terrain` | u8 | Landform or water: ocean, lake, river, canal, flat, hills, mountain |
| `ground` | u8 | The landform under a river or canal |
| `biome` | u8 | One of 13 (Azgaar-derived); `MARINE` for ocean and lakes |
| `temperature` | f32 °C | Latitude (≈28 − 0.0078·lat²) minus altitude, plus noise |
| `elevation`, `moisture` | f32 | Generation inputs (moisture normalised 0..1 over land) |
| `fertility` | f32 0..1 | biome × landform + fresh water (arid land → 0.55 when irrigated) |
| `forest` | u8 0..3 | Cover density; drawn as trees; cleared by canals |
| `deposit` | u8 | copper / iron / gold |
| `canalLinks` | u8 bitmask | Canal channel directions. Each new canal links to one parent (the most recent adjacent canal, else the river or lake), so canals form paths. Boats must follow links (`waterStepOk`). |
| `nbr` | i32 × 6 | Neighbour indices (−1 off-map) |

At 512×256 (131k hexes) this is about 6 MB. The main thread mirrors only what it draws.

---

## 8. Performance budget (measured)

Measured in headless Chromium with **no GPU** (software rendering), 192×128 map, 24 movers:

| Item | Cost |
|---|---|
| World generation | ~100 ms, once |
| Atlas build (≈300 small canvases) | once at startup |
| Sim tick | ~0.05 ms (budget at 10 ms ticks and 4× speed: 2.5 ms; see DESIGN.md §3.6) |
| Frame draw | 0.1–0.2 ms (chunk blits + sprites) |
| A* long path | ~6 ms on 1024×512 (see `bench/`). This is why routing is capped per tick and why trade routes will cache paths |

**Hot-path rules:** no allocation inside per-tick loops on large arrays; no per-tick work that
scales with map size (only with entity count, or done incrementally); no A* storms (cap, cache,
or flow fields).

---

## 9. Anti-bloat gate: before adding a feature

1. **Which layer?** One-time generation data, a per-tick system, a command, or render only?
   Pick exactly one primary home.
2. **Can it be a table row?** Prefer a row in `terrain.ts` or `movers.ts` over new code paths.
3. **Per-tick cost?** State its complexity (O(movers), O(changed hexes)…). O(map) per tick is
   a no unless it is incremental.
4. **New state?** Add it to §4 with its owner and who writes it. If two places write it, redesign.
5. **New lifecycle?** Add or extend a state machine in §5.
6. **Test** the rule in `tests/` (determinism, limits). Then update this file.

---

## 10. Recipes

- **Add a biome:** add a row to `BIOMES` and a value in `B`, and adjust `BIOME_MATRIX` or the
  `biomeFor` special cases. Its art comes from the row's colours and detail.
- **Add a mover type:** add a row to `MOVER_TYPES`, subclassing `MoverType` only if it moves
  under new rules. Add a sprite in `defs.ts` and an `atlas.movers` entry.
- **Add a command:** add a variant to `Command` in `protocol.ts`, a case in
  `Simulation.apply`, return `dirty` hexes, and add a test.
- **Add a resource:** add it to `RESOURCES` and `RESOURCE_INFO`, add an icon in `ICONS`, and
  handle it in `collectable()` if it comes from hexes.
