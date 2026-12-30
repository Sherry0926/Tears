# Architecture

## Current prototype scope

Tears targets Minecraft Java Edition 1.21.11 (protocol 774). The M2 prototype has bounded wire primitives, a Tokio connection state machine, offline-mode login, packet compression, a flat in-memory world, creative block edits, player list/chat, movement-driven chunk streaming, and remote player entity synchronization. It has been exercised with Mineflayer bots, not the official client.

M2c uses `Add Entity` for player appearance and absolute entity pose updates for movement/orientation. The server keeps an authoritative pose on each registered player and emits ordered lifecycle/pose events. Each observer tracks the remote entities whose chunks are in that observer's current loaded stream; moving either the observer or the remote player reconciles spawn/despawn transitions. A lagged event receiver reconciles against the current roster snapshot.

## Runtime boundaries

The current server uses connection-per-player Tokio tasks with shared in-memory player and world state protected by short-lived mutexes. There is not yet a dedicated game-state owner or a background worker pipeline. `tears-core` currently provides a tick clock and bounded FIFO primitive; those do not imply that world access has already moved to a game thread.

## Bukkit compatibility plan

Existing Bukkit plugins are JVM JARs. Tears may eventually run a separate Java bridge with a versioned RPC boundary to this Rust core.

1. Read `plugin.yml`; resolve dependency order; run `onLoad`, `onEnable`, and `onDisable`.
2. Implement plugin manager, events, commands, scheduler, permissions, and configuration APIs.
3. Add player, world, entity, and inventory facades backed by batched bridge calls.
4. Test selected open-source Bukkit plugins and publish a compatibility matrix.

Plugins relying on `net.minecraft.server`, `org.bukkit.craftbukkit`, reflection against server internals, or Paper-only APIs remain unsupported until explicit adapters exist.

## Performance rules

- Untrusted frame sizes have strict limits before allocation.
- Background work and overload handling must be bounded when those jobs are introduced.
- The tick clock exists, but repeatable tick, memory, and CPU benchmarks do not yet.
- Optimizations require benchmark evidence or a regression test; no performance claim is made before M3.