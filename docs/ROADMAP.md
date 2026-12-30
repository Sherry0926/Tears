# Roadmap

## M2a — Basic interaction: implemented

- Validated player movement updates the loaded chunk window.
- Player list and chat updates are broadcast to connected players.
- Packet compression is negotiated and boundary-tested.
- Mineflayer coverage exercises joins, chat, movement-driven streaming, and rate limits.

## M2b — Mutable world: implemented prototype

- Creative players can break and place supported full-cube blocks.
- Edits are server-authoritative, held in memory, and broadcast to other players.
- Reach, loaded-chunk, world-boundary, edit-budget, and rate checks are in place.
- No persistence, survival simulation, lighting updates, or block entities yet.

## M2c — Multiplayer entities: implemented prototype

- Players appear as entities after completing configuration and entering play.
- Validated position, yaw, pitch, and on-ground changes are shared with observers.
- Visibility follows each observer's currently loaded chunk stream, including spawn/despawn when either player crosses a view boundary.
- Leave removes the player-list entry and any visible entity; lagged event receivers reconcile from authoritative shared state.
- Mineflayer tests cover mutual spawn, position/orientation changes, chunk-boundary despawn/respawn, and disconnect cleanup. Official-client validation remains outstanding.

## M3 — Reproducible performance baseline: in progress

- `tests/bots/bench.js` now provides a configurable ramped Mineflayer workload, movement, join-latency reporting, and optional server CPU/RSS sampling.
- Tears can emit opt-in tick-work and scheduler-lag batches for the harness. Tick-work is an empty loop today, not a simulated game tick.
- The tool is an initial measurement harness, not yet a validated 100-bot baseline or a Paper/Vanilla comparison. Establish equivalent settings and record repeatable runs before making performance claims.
## Deferred

World persistence, online authentication/encryption, and the Bukkit bridge remain out of scope until the core and its performance baseline are more mature.