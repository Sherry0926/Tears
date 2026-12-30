# M3 Bot Load-Test Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add a repeatable Mineflayer load test that ramps configurable bot counts, moves connected bots, and reports join, movement, tick, CPU, and memory measurements.

**Architecture:** The Rust server will accept a benchmark-only player-cap environment override and optionally emit one-second tick-work/scheduler-lag summaries. A Node.js harness will either target an existing compatible server or start the local Tears binary, create uniquely named Mineflayer clients, move them for a fixed duration, sample the server process, and emit JSON results.

**Tech Stack:** Rust/Tokio, existing `TickClock`, Node.js, Mineflayer, Windows PowerShell process sampling with `/proc` and `ps` fallbacks.

---

### Task 1: Expose repeatable Tears benchmark settings and tick telemetry

**Files:**
- Modify: `crates/tears-server/src/main.rs`
- Test: `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`

- [x] Add `TEARS_MAX_PLAYERS` parsing, reject zero or invalid values, and raise `max_connections` enough for the selected player cap plus status connections.
- [x] Add opt-in `TEARS_BENCH_METRICS=1` reporting every 20 ticks: sample count, tick-work p50/p95/p99, scheduler-lag p50/p95/p99, and over-budget count. Label tick-work separately because the current game loop has no simulation work.
- [x] Run workspace tests and strict Clippy.

### Task 2: Add the ramped bot load generator and process sampler

**Files:**
- Create: `tests/bots/bench.js`
- Test: `node --check tests/bots/bench.js`

- [x] Support `--bots`, `--duration`, `--ramp-ms`, `--host`, `--port`, `--start-server`, `--server-pid`, `--view-distance`, and `--help` with validated numeric values.
- [x] Reuse the test suite's dimension-codec shim, generate unique offline usernames, ramp logins, record join latency/errors, drive movement and periodic turns, and disconnect every bot in a `finally` cleanup.
- [x] When `--start-server` is set, run `target/debug/tears-server[.exe]` with `TEARS_MAX_PLAYERS`, `TEARS_VIEW_DISTANCE`, and `TEARS_BENCH_METRICS`; sample its cumulative CPU time and RSS once per second. Support existing server processes with `--server-pid` and external targets with `--host`/`--port`.
- [x] Emit one JSON summary with bot counts, join latency percentiles, movement counts, server CPU/RSS summaries, and parsed Tears tick metrics.

### Task 3: Document and smoke-test the M3 workflow

**Files:**
- Modify: `README.md`
- Test: `node tests/bots/bench.js --start-server --bots 5 --duration 5 --ramp-ms 500 --port 25566 --view-distance 1`

- [x] Document a small smoke-test command and the intended 100-bot command, including the caveat that current tick-work timing excludes a game simulation that does not exist yet.
- [x] Run the 5-bot smoke test, `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, and `git diff --check`.
- [x] Keep M3 uncommitted unless the user explicitly asks to commit it.