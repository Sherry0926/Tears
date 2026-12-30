# Tears

Tears is an in-progress Rust server core for Minecraft: Java Edition **1.21.11**. A Java Bukkit compatibility bridge is a future goal, not part of the current prototype.

> Status: **M2c prototype**. The server supports offline-mode login, a mutable in-memory flat world, player list/chat, movement-driven chunk streaming, and player entity visibility/movement sync. Validation uses Mineflayer bots only; the official Minecraft client has not been tested. There is no performance claim yet.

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

## Roadmap

See [`docs/ROADMAP.md`](docs/ROADMAP.md) for milestone status and deferred work.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).