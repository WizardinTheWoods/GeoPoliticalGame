# GeoPoliticalGame: notes for coding agents

Read `docs/ARCHITECTURE.md` §1 (rules) and §3 (where things live) before changing code. Read
other sections only when you touch that area. `docs/DESIGN.md` is the game design.

Non-negotiables (details in ARCHITECTURE.md):
- One clock: all world changes happen in `Simulation.step()` (fixed `tickMs`). No per-entity timers or loops.
- `src/sim/**` is pure: no DOM, no `Math.random`, no wall-clock time. It never imports from `render/` or `ui/`.
- The UI changes the world only through `Command`s (`sim/protocol.ts`).
- Prefer table rows (`sim/terrain.ts`, `sim/movers.ts`) over new code paths.
- No per-tick work that scales with map size.
- Changing modules, state, messages or lifecycles? Update `docs/ARCHITECTURE.md` in the same commit.

Checks before pushing:
```bash
npm run typecheck && npm test && npm run build:single
```
