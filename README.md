# Tears

Tears is an in-progress Rust server core for Minecraft: Java Edition **1.21.11**. A Java Bukkit compatibility bridge is a future goal, not part of the current prototype.

> Status: **M2c prototype; M3 load-test tooling in progress**. The server supports offline-mode login, a mutable in-memory flat world, player list/chat, movement-driven chunk streaming, and player entity visibility/movement sync. Mineflayer validates protocol behavior; an official client confirmed entity spawn/despawn, but not every interaction. There is no performance claim yet.

### What works and what does not

| Works (bot-tested) | Not yet |
| --- | --- |
| Handshake, status ping, offline-mode login for protocol 774 (1.21.11) | Online-mode authentication and encryption |
| Packet compression (default threshold 256) and decompression-bomb limits | World saving and terrain generation |
| Configuration with keys-only registries and generated 1.21.11 tags (`tools/gen_tags.js`) | Commands and signed chat |
| Flat-world chunk streaming follows the player's view center | Survival mode, physics, and real anti-cheat |
| Creative block breaking/placing with reach, rate, and loaded-chunk checks; edits broadcast to other players | Block entities, lighting updates, and multi-block placement (doors, beds) |
| Player list and chat with rate limiting | Bukkit bridge, stress benchmarks, and persistence |
| Validated movement and player entity spawn, pose sync, and view-boundary despawn/respawn | Official-client compatibility and scalability claims |
| Packet, string, connection, and player caps | — |

World edits are memory-only and disappear on restart. Only edited chunks are stored (capped at 4096); untouched chunks share a pre-encoded copy. Lighting is not recalculated after edits, and block placement does not check for players occupying the target block.

Mineflayer cannot load the server's keys-only registries, so the bot helper supplies the overworld dimension height locally; this does not change server output. The protocol bot decodes NBT text as plain UTF-8, so non-ASCII text may differ from a Java client's modified UTF-8 handling.

## Development

Install Rust 1.85 or newer, then run:

```powershell
cargo test --workspace
cargo run -p tears-server            # listens on 0.0.0.0:25565
cargo run -p tears-server -- 127.0.0.1:25599
```

Bot tests (need Node.js; run each against a fresh server when testing block edits):

```powershell
cd tests/bots
npm install
node join.js 25599                   # join, blocks, status ping
node play.js 25599                   # player list, chat, movement, chunk streaming
node blocks.js 25599                 # break/place, late-joiner chunk encoding, refused edits
node entities.js 25599               # remote player spawn, pose sync, view transitions, leave
```

## Load testing (M3 in progress)

Build the server once, then run the local smoke test from `tests/bots`:

```powershell
cargo build -p tears-server
cd tests/bots
node bench.js --start-server --bots 5 --duration 5 --ramp-ms 500 --port 25566 --view-distance 1
```

For a 100-bot run, use `node bench.js --start-server --bots 100 --duration 60 --ramp-ms 100 --port 25566 --view-distance 1 --output tears-100.json`. The harness starts Tears with a sufficient temporary player cap, ramps Mineflayer clients, moves and turns them, then prints join latency, movement packet rates, process CPU/RSS, and tick telemetry summaries. Bots skip Mineflayer world/chunk interpretation so the runner focuses on network and server load. For external comparisons, configure the target server with the same view distance (default 1) and player cap; `--view-distance` applies only when the harness starts Tears. To compare against an already-running offline-mode compatible server, omit `--start-server`, pass `--host` and `--port`, and optionally supply `--server-pid` for process CPU/RSS sampling.

Tick-work telemetry currently measures an empty simulation loop; scheduler lag is reported separately and should not be treated as a complete game-tick benchmark. Paper/Vanilla comparisons still require equivalent hardware, view distance, world, player cap, and workload settings.

## Roadmap

See [`docs/ROADMAP.md`](docs/ROADMAP.md) for milestone status and deferred work.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).