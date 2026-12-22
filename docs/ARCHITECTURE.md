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
   Each generation stage draws from its own **named seed stream** (`stream(seed, 'rivers')`), and
   per-item placement hashes `(seed, stage, hex, k)`, so changing one stage never reshuffles another.
   Cosmetic placement (tree positions, sprite variants) uses its own salt, so art changes never
   change gameplay.
4. **The UI asks; the sim decides.** The main thread changes the world only by sending a
   `Command`. AI factions will use the same API.
5. **Generate once, look up forever.** Climate, biome, landform, deposits, forest, settlements and
   the altitude map are computed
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
| `sim/sim.ts` | `Simulation`: `step()` (the systems), `apply(cmd)`, mover snapshot (layout `MS`, `MOVER_STRIDE` floats each), reachability cache | movers, stockpile, tick count, RNG | everything in `sim/` |
| `sim/commands.ts` | Creative commands (build, demolish, road/bridge, remove road, chop, plant, field, spawn, canal): validate → mutate → return dirty hexes and whether the lists changed | — | `sim/*` |
| `sim/tunables.ts` | `SIM_TUNABLES`: sim constants dev tools may change (road cost, ford cost, mover speed, creative-free) | the tunable values | — |
| `sim/world.ts` | `World`: per-hex typed arrays; fertility rule; canal step rule (`waterStepOk`); `labelComponents` | all hex fields | `hex`, `terrain` |
| `sim/mapgen.ts` | One-time world generation (elevation → landform → water → climate → biome → forest → deposits → fertility + altitude map → settlements). Each stage draws from its own named seed stream. | — (fills a `World`) | `noise`, `rng`, `terrain`, `world`, `settlements` |
| `sim/settlements.ts` | One-time settlement placement: site scoring; towns (cobbled cores of row houses), villages, hamlets; fields, windmills, woodcutter camps, sawmills, cattle pastures; roads between settlements | — (fills `World` lists and `road`/`landUse`/`cattle`) | `hex`, `movers`, `path`, `rng`, `terrain`, `buildings` |
| `sim/buildings.ts` | `BUILDING_TYPES` table (residents, jobs, health, industry, slots, storage; sawmills add saw rate, timber yield, draft animals, needs-river), `Building` instances (stable id, residents, inside, workers, health, store), slot rules | — | — |
| `sim/factions.ts` | `RACES` table (colour, strength, growth, diet, archer share and range) and the hostility pairs; `makeFactions()` (one faction per race; faction 0 = the player's humans) | — | `sim/*`, `render/*`, `ui/*` |
| `sim/military.ts` | `Military`: recruitment (residents become soldiers/archers, equipped from stock), raids on the nearest hostile settlement, combat on a cadence with an 8-hex spatial grid; orcs gain meat from kills | next raid tick per settlement | `sim/*` |
| `sim/caravans.ts` | `Caravans`: traders gather and merge into caravans (pooled capacity, size = `SIM_TUNABLES.caravanSize`), travel to a friendly settlement, deliver goods (foreign buyers pay gold) | — | `sim/*` |
| `sim/herds.ts` | `Herds`: herd entities (size, hex, state, home), sparse grass map, grazing, ranchers' drives, penning and feeding, breeding and hunger, cart replacement, nearest-herd `take()`; herd snapshot | grass levels on grazed hexes | `sim/*` |
| `sim/economy.ts` | `Economy`: arrivals of task movers (every tick) and the cadenced systems (every `ECON_PERIOD_TICKS`): labour, people, farming, timber, errands, regrowth, rates; building snapshot | visits in progress, regrowth queue, rates | `sim/*` |
| `sim/terrain.ts` | **Tables**: landforms, water kinds, biomes (with the Azgaar matrix), deposits, `collectable()` | — | `resources` (types) |
| `sim/movers.ts` | `MoverType` (Land/Boat) with `canEnter` / `enterCost` / `canStep` rules, `Mover` records (stable id, optional `task`), `MOVER_TYPES` table (person, trader, cart, barge, cog, log raft) | per-mover data | `terrain`, `resources`, `tunables` |
| `sim/path.ts` | A* with preallocated scratch memory, no garbage per search | scratch buffers | `hex` |
| `sim/hex.ts` | Hex coordinate math, neighbour table | — | — |
| `sim/rng.ts`, `sim/noise.ts` | Seeded RNG, hash, value-noise fBm (deterministic across engines) | — | — |
| `sim/resources.ts` | Resource keys, CU, starting stockpile | — | — |
| **render** | | | `sim/*` read-only tables and types |
| `render/worldView.ts` | Main-thread copy of hex fields, updated by `hexes` messages | mirror | `sim/hex`, `sim/protocol` |
| `render/renderer.ts` | Chunk cache (256×256 world px, LRU), bake orchestration, overview image, live layer (movers with walk frames, sails, banners, chimney smoke, forge glow, fires on damaged buildings, burning ruins, arrows and blade flashes, water glints, bird flocks; all render-only, culled to the screen) | chunk bitmaps; ruins of destroyed buildings (40 s, render-only) | `render/*`, `sim` tables |
| `render/ground.ts` | Per-pixel ground baker: warped hex lookup, materials, beaches/foam, fields, cobbles, roads, hill shading; `GroundContext` (ocean distance, road segments, 2-ring neighbourhoods) | ground context | `hexgeom`, `sim` tables |
| `render/scatter.ts` | Deterministic props per hex (trees, bushes, boulders, ore, buildings) and back-to-front drawing with shadows | — | `ground`, `sprites/props` |
| `render/sprites/props.ts` | Procedural 3/4-view props built once: trees, rocks, houses, race homes (tree houses, hide tents, hillside halls), workplaces and their per-race restyles (`restyle`: material palette swap + roofline trim), castle, units and folk per race with walk frames, cog and barge, ruins, banners, silhouette shadows; props may carry `smoke`/`glow` points for the live layer | prop atlas | `pixel` |
| `render/hexgeom.ts` | Tile pixel geometry (28×32, rows 24 px), exact hex mask, pixel→hex | — | — |
| `render/camera.ts` | Pan, zoom, zoom level 1–100 ↔ zoom factor | x, y, zoom | — |
| `render/sprites/defs.ts` | Pixel-art sprites as text + palettes (peoples, movers, trees, icons) | — | — |
| `render/sprites/tiles.ts` | Builds the tile **atlas** once at startup: 64 canal shapes, hover outline, grid outline, boat sprites (older hex tiles kept for the gallery) | atlas | `defs`, `pixel`, `sim/terrain` |
| `render/sprites/pixel.ts` | Text sprite → canvas, flips, colour parse | — | — |
| **ui** | | | `render/*`, `sim` tables |
| `ui/topbar.ts` | Resource bar, speed, zoom box, Inspect / Tools / Fertility / Sprites / Dev buttons | button state | |
| `ui/tools.ts` | Tool definitions (each maps a hex click to a `Command`) and the tools menu | — | `sim/protocol` types |
| `ui/moverPanel.ts` | Panel for a clicked mover (by stable id): task, health, crew, cargo capacity and contents, destination; refreshed per snapshot | open mover id | |
| `ui/herdPanel.ts` | Panel for a clicked herd: head count, state, corral, grass left | open herd id | |
| `ui/tooltip.ts` | One CSS-styled tooltip: delegated `[data-tip]` hover tips for UI, plus `showTipAt` for naming what is under the cursor on the map | — | |
| `ui/buildingPanel.ts` | Panel for a clicked building (by id): residents, people inside, workers, health, storage, what it does; refreshed from the building snapshot | open building id | |
| `ui/devtools.ts` | Sliders for render and sim tunables, tick length, world regeneration | — | `render/tunables`, `sim/tunables` |
| `render/tunables.ts` | `RENDER_TUNABLES`: frame-rate cap, wheel zoom step, shadow opacity, hill shading, border wobble, mover enlargement (`rebake` marks those baked into chunks) | the tunable values | — |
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
| Hex fields: terrain, ground, biome, temperature, elevation, **altitude**, moisture, fertility, forest, deposit, canalLinks, road, landUse | `World` (typed arrays, about 55 B/hex including the neighbour table) | `mapgen` once; commands (e.g. canal) afterwards | on generation / on command |
| Settlements, buildings, roads | `World.settlements` / `buildings` / `roads` (plain lists) | `settlements.ts` once; creative commands | on generation / on command |
| Building state (residents, inside, workers, health, store) | each `Building` | economy systems (cadence), errand arrivals | about once per sim-second |
| Visits in progress, felled-hex regrowth queue, production rates | `Economy` | economy systems | about once per sim-second |
| Herds (size, hex, state, home, hunger) | `World.herds` | `Herds` (cadence), drive arrivals, butchers, animal sawmills, Herd tool | about once per sim-second |
| Grass on grazed hexes | `Herds.grass` (sparse map; untouched hexes are full) | `Herds` | about once per sim-second |
| Reachability per mover type | `Simulation.reach` cache | rebuilt lazily when `mapVersion` changes | on command |
| Canal dig order | `Simulation.canalSeq` (sparse map) | `digCanal` | on command |
| Movers (position, path, progress, health, cargo, task) | `Simulation.movers` | movement system; economy (tasks, spawning, despawning) | every tick |
| Stockpiles, one per faction | `Simulation.stocks` (`stock` = the player's) | economy, herds, military, caravans, commands | about once per sim-second |
| Factions (race per civilisation) | `World.factions`; `Settlement.faction`, `Herd.faction`, `Mover.faction` | generation | once |
| Soldiers, archers, caravans | `Simulation.movers` (`faction`, `equip`, `members`; tasks guard/raid/caravan) | military, caravans | every combat round (10 ticks) / every sim-second |
| Next raid per settlement | `Military.nextRaid` | military | every sim-second |
| Building list changed by a system | `Simulation.listsDirty` | `removeBuildings` (combat) | host resends lists, then clears it |
| Clock (speed, tick length, accumulator) | `SimHost` / `Simulation.tickMs` | `clock` messages, pump | every wake-up |
| Sim tunables | `SIM_TUNABLES` (worker copy is authoritative) | `tune` messages, between ticks | on dev-tool change |
| Render tunables | `RENDER_TUNABLES` | dev tools, `?fps=` | on dev-tool change |
| Hex mirror | `WorldView` | `world` / `hexes` messages | on generation / on command |
| Mover snapshot | `main.ts` (`movers`, `lastTick`) | `tick` messages | ~60 times a second |
| Chunk bitmaps, overview image, ground context | `MapRenderer` | renderer, after `markDirty` | lazily |
| Camera | `Camera` | input | per input event |
| Tool, overlay toggles, hover, selected mover | `TopBar` / `main.ts` / `MapRenderer.hover` / `MapRenderer.selectedMover` | input | per input event |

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

**Tasks** (`Mover.task`) give a mover a job; the economy handles each arrival. A mover with a
task is skipped by the placeholder routing.

```mermaid
stateDiagram-v2
  state "errand" as E {
    [*] --> Go: leave home (home.inside−1, sprite spawns)
    Go --> Inside: reach target → despawn, target.inside+1 (abstract visit, 3–12 s)
    Inside --> Return: visit ends → target.inside−1, sprite spawns
    Return --> [*]: reach home → despawn, home.inside+1
  }
  state "chop" as C {
    [*] --> Walk: woodcutter leaves camp/sawmill
    Walk --> Chopping: at forest hex (6 s)
    Chopping --> Back: forest−1 (hex re-baked, regrowth queued), carries 10 logs
    Back --> [*]: logs into the building's store, despawn
  }
  state "haul" as H {
    [*] --> Pickup: free ox cart sent to a camp with ≥ 30 logs
    Pickup --> Deliver: loads logs
    Deliver --> [*]: logs into the sawmill's store; back to general traffic
  }
  state "drive" as D {
    [*] --> Driving: rancher takes a herd (herd.state = driven, cattle ride as cargo)
    Driving --> [*]: graze → grazing on fresh grass · pen → penned in the corral · cart → one ox becomes a new ox cart
  }
  state "guard" as G {
    [*] --> Post: recruited from a house (resident−1), walks beside the settlement centre
    Post --> Chase: enemy within range + 2 → walks toward it, fights in range
    Chase --> Post: enemy gone → walks back
  }
  state "raid" as RD {
    [*] --> March: garrison ≥ 4 sends half at the nearest hostile settlement (every raidMinutes)
    March --> Fight: enemy unit or building in range → stops and attacks
    Fight --> March: nothing in range → walks to the target's next building
    March --> Home: target has no buildings left (or unreachable)
    Home --> [*]: back on guard
  }
  state "caravan" as CV {
    [*] --> Gather: trader waits at a settlement; same-faction traders there merge (members add up, cargo pooled)
    Gather --> Travel: caravanSize reached or 20 s passed → loads its faction's most plentiful good
    Travel --> Gather: at a friendly settlement → unloads into that faction's stock (foreign buyer pays gold)
  }
  state "raft" as R {
    [*] --> Float: camp beside a river whose flow passes a sawmill launches a raft
    Float --> [*]: path = downstream flow pointers; at the sawmill, logs into its store, despawn
  }
```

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
  Missing --> Built: visible and the frame's bake budget (2) not used up, nearest the screen centre first
  Missing --> Missing: over budget, so the overview image fills the gap this frame
  Built --> Missing: markDirty(a hex or its props reach the chunk) or overlay toggled
  Built --> Missing: LRU eviction (more than 140 cached)
```

Chunks (and the overview) are drawn through **one shared world→screen transform**. Rounding
each chunk's rectangle separately leaves 1-pixel seams at non-integer zoom.

**What a bake does** (all deterministic from the seed, so overlapping chunks agree pixel for pixel):

```
1. ground   per pixel: warped hex lookup (noise ±11 px + 1 px jitter) → material
            (biome tones + patches, rock/snow by altitude, fields, cobbles, ocean depth,
            fresh water) → beach/foam from a pixel buffer → roads → hill shading
            (altitude blended over 2 hex rings, sun from the upper left)
2. canals   per-hex channel sprites
3. props    every prop whose hex is within reach of the chunk, sorted by ground y;
            all shadows first (silhouette sheared down-right, 28% black), then sprites
```

Cost: about 15–30 ms per 256×256 chunk (measured in headless Chromium without a GPU).
Frames stay a few dozen image copies (0.1–0.3 ms). The hex grid is hidden by default: **H**
toggles it, and the canal tool shows it.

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
  Inspect --> Inspect: click a mover → mover panel (hit test on last frame's mover positions)
  Inspect --> Tool: pick a tool in the menu (T opens it)
  Tool --> Tool: click hex → tool.command(hex) → sim validates → 'hexes' (dirty, lists?) or 'rejected' (toast)
  Tool --> Inspect: Esc / Inspect button
```

While a tool is active the hex grid shows. A successful command returns its dirty hexes; if it
changed the building or road lists, the message carries the new lists and the renderer re-indexes
buildings and rebuilds road polylines before re-baking the dirty chunks.

### 5.7 Frame loop (main thread)

The draw loop runs on `requestAnimationFrame` but draws at most `RENDER_TUNABLES.targetFps`
(default 32, `?fps=`), carrying any overshoot so the cadence stays steady. It is independent of
the sim tick (default 10 ms, in the worker). Movers are extrapolated between sim snapshots, so a
low frame rate never slows the game. Frames can only land on display refreshes, so on a 60 Hz
screen a 32 fps cap gives 30 fps.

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
1. routing   — idle movers without a task get a path (≤ 3 A* tries each)
2. movement  — every mover.advance(dt)
3. economy   — arrivals of task movers (every tick, only movers that stopped)
               every ECON_PERIOD_TICKS (100 = 1 sim-second at 10 ms):
               labour → people (each race eats its diet; fed houses fill, starving ones empty)
               → farming → timber → industry (mines, blacksmiths) → herds (grass, drives, feeding,
               breeding, cart replacement) → butchers → errands → regrowth → rates (per faction)
4. military  — every sim-second: recruit, re-equip guards, raids; every 10 ticks: combat
5. caravans  — every sim-second: spawn, merge, depart, arrive and trade
(planned, in this order) construction · research · equip/train · expansion · combat · supply
                         · promotion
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
| `altitude` | f32 0..1 | **Persistent elevation map** (percentile-curved). Drives hill shading and snowlines now; mountain rendering, passes and drainage later. Not read per tick. |
| `road` | u8 | 1 where a road runs; land movers pay half (a road over a river is a bridge) |
| `landUse` | u8 | Settlement use: plaza, housing, wheat, greens, windmill, urban (cobbled town core), pasture, industry |

| `flow` | i32 | Next hex downstream for river hexes (recorded in carve order), else −1. Log rafts follow it: one lookup per step, and it never gets stuck on the small uphill bumps rivers are allowed |
| `nbr` | i32 × 6 | Neighbour indices (−1 off-map) |

At 512×256 (131k hexes) this is about 6 MB. The main thread mirrors only what it draws.

---

## 8. Performance budget (measured)

Measured in headless Chromium with **no GPU** (software rendering), 192×128 map, 24 movers:

| Item | Cost |
|---|---|
| World generation | ~100 ms, once |
| Atlas build (≈300 small canvases) | once at startup |
| Sim tick | ~0.05 ms with four factions at war (combat uses an 8-hex grid, not all-pairs) (budget at 10 ms ticks and 4× speed: 2.5 ms; see DESIGN.md §3.6) |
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
- **Add a command:** add a variant to `Command` in `protocol.ts` and a case in
  `sim/commands.ts`. Return the `dirty` hexes (and `lists: true` if building or road lists
  changed), and add a test. For a player tool, add a row to `TOOLS` in `ui/tools.ts`.
- **Add a tunable:** add it to `SIM_TUNABLES` + `SIM_TUNABLE_DEFS` (sim) or `RENDER_TUNABLES` +
  `RENDER_TUNABLE_DEFS` (render, with `rebake` if it is baked into chunks). Read it where it's used;
  the dev panel picks it up automatically.
- **Add a resource:** add it to `RESOURCES` and `RESOURCE_INFO`, add an icon in `ICONS`, and
  handle it in `collectable()` if it comes from hexes.

### Herd lifecycle (`Herd.state`)

```mermaid
stateDiagram-v2
  [*] --> Grazing: generated near a settlement, or placed with the Herd tool
  Grazing --> Driven: grass below 25% of capacity and a rancher is free
  Driven --> Grazing: reached fresh grass (or the town centre after giving an ox for a cart)
  Driven --> Penned: no fresh grass within 5 hexes of the corral
  Penned --> Driven: fresh grass has regrown nearby
  Grazing --> Grazing: eats grass (capacity = fertility × 100, regrowth ∝ fertility²); breeds if fed
  Penned --> Penned: eats grain from nearby wheat fields, else the faction's grain, then vegetables; breeds if fed
  Grazing --> [*]: taken by butchers or animal sawmills down to 0, or starved
```

Livestock (`stock.livestock`) is set to the sum of herd sizes every economy step, so the counter
and the herds on the map always agree.

### Food and diets

Three foods: **grain** (wheat fields → windmill → milled), **vegetables** (vegetable fields) and
**meat** (butchers, 12 per cow; orcs also gain meat from kills). Each race eats only its diet,
taking from those foods in proportion to what it has: orcs meat; dwarves meat and vegetables;
humans and elves all three. Soil decides what can grow: each biome row in `terrain.ts` has
`wheat`, `greens` and `grazing` flags (taiga: vegetables and grazing, no wheat).
