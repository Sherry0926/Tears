#!/usr/bin/env node
'use strict';

const { execFile, execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const mineflayer = require('mineflayer');
const nbt = require('prismarine-nbt');

const DEFAULTS = {
  bots: 10,
  duration: 30,
  rampMs: 100,
  host: '127.0.0.1',
  port: 25566,
  viewDistance: 1,
  startServer: false,
  serverPid: null,
  output: null
};

function usage() {
  return `Usage: node bench.js [options]

Options:
  --bots N          Number of bot clients (default: 10, max: 1000)
  --duration SEC    Movement duration after all joins (default: 30)
  --ramp-ms MS      Delay between login attempts (default: 100)
  --host HOST       Server host (default: 127.0.0.1)
  --port PORT       Server port (default: 25566)
  --view-distance N Local Tears view distance (default: 1)
  --start-server    Start the local target/debug/tears-server binary
  --server-pid PID  Sample an already running target process CPU/RSS
  --output FILE     Write the JSON summary to FILE as well as stdout
  --help            Show this help

Examples:
  node bench.js --start-server --bots 5 --duration 5 --ramp-ms 500 --port 25566 --view-distance 1
  node bench.js --start-server --bots 100 --duration 60 --ramp-ms 100 --view-distance 1
  node bench.js --host 127.0.0.1 --port 25565 --bots 100 --server-pid 1234`;
}

function parseArgs(args) {
  const config = { ...DEFAULTS };
  const numeric = new Map([
    ['--bots', ['bots', 1, 1000]],
    ['--duration', ['duration', 1, 3600]],
    ['--ramp-ms', ['rampMs', 0, 60000]],
    ['--port', ['port', 1, 65535]],
    ['--view-distance', ['viewDistance', 1, 32]],
    ['--server-pid', ['serverPid', 1, 2 ** 31 - 1]]
  ]);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help') {
      config.help = true;
      continue;
    }
    if (arg === '--start-server') {
      config.startServer = true;
      continue;
    }
    if (arg === '--host' || arg === '--output') {
      const value = args[++i];
      if (!value) throw new Error(`${arg} requires a value`);
      config[arg === '--host' ? 'host' : 'output'] = value;
      continue;
    }
    const entry = numeric.get(arg);
    if (!entry) throw new Error(`Unknown option: ${arg}`);
    const [key, min, max] = entry;
    const value = Number(args[++i]);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`${arg} must be an integer between ${min} and ${max}`);
    }
    config[key] = value;
  }

  if (config.startServer && config.serverPid !== null) {
    throw new Error('--server-pid cannot be combined with --start-server');
  }
  return config;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeBot(username, host, port) {
  const bot = mineflayer.createBot({ host, port, username, version: '1.21.11', auth: 'offline' });
  const original = bot.registry.loadDimensionCodec.bind(bot.registry);
  bot.registry.dimensionsArray = [{ name: 'minecraft:overworld' }];
  bot.registry.dimensionsByName = { overworld: { minY: -64, height: 384 } };
  bot.registry.loadDimensionCodec = (codec) => {
    if (codec.id !== 'minecraft:dimension_type') return;
    const value = nbt.comp({ min_y: nbt.int(-64), height: nbt.int(384) });
    original({ id: codec.id, entries: codec.entries.map((entry) => ({ key: entry.key, value })) });
    bot.registry.dimensionsArray = [{ name: 'minecraft:overworld' }];
    bot.registry.dimensionsByName = { overworld: { minY: -64, height: 384 } };
  };
  // Keep the benchmark focused on server packets instead of Mineflayer chunk decoding.
  bot._client.removeAllListeners('map_chunk');
  return bot;
}

function percentile(values, percent) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(sorted.length * percent / 100));
  return Number(sorted[rank - 1].toFixed(3));
}

function summarize(values) {
  return {
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99)
  };
}

function parseTickMetric(line) {
  const match = line.match(/^TEARS_TICK_METRIC\s+(.+)$/);
  if (!match) return null;
  const fields = {};
  for (const field of match[1].trim().split(/\s+/)) {
    const split = field.indexOf('=');
    if (split > 0) fields[field.slice(0, split)] = Number(field.slice(split + 1));
  }
  return fields;
}

async function portIsReady(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(500);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}

async function waitForServer(server, host, port) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`Tears exited before listening (code ${server.exitCode})`);
    if (await portIsReady(host, port)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${host}:${port}`);
}

function startLocalServer(config, tickMetrics) {
  const root = path.resolve(__dirname, '..', '..');
  const exe = path.join(root, 'target', 'debug', process.platform === 'win32' ? 'tears-server.exe' : 'tears-server');
  if (!fs.existsSync(exe)) throw new Error(`Missing ${exe}; run cargo build -p tears-server first`);
  const host = config.host.includes(':') && !config.host.startsWith('[') ? `[${config.host}]` : config.host;
  const maxPlayers = Math.max(config.bots + 10, 20);
  const server = spawn(exe, [`${host}:${config.port}`], {
    cwd: root,
    env: { ...process.env, TEARS_MAX_PLAYERS: String(maxPlayers), TEARS_VIEW_DISTANCE: String(config.viewDistance), TEARS_BENCH_METRICS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  let stdoutRemainder = '';
  server.stdout.setEncoding('utf8');
  server.stdout.on('data', (data) => {
    const lines = (stdoutRemainder + data).split(/\r?\n/);
    stdoutRemainder = lines.pop() || '';
    for (const line of lines) {
      const metric = parseTickMetric(line);
      if (metric) tickMetrics.push(metric);
    }
  });
  server.stderr.setEncoding('utf8');
  server.stderr.on('data', (data) => process.stderr.write(data));
  return { server, pid: server.pid, root };
}

function parseCpuTime(value) {
  const dayMatch = value.match(/^(\d+)-(\d+):(\d+):(\d+(?:\.\d+)?)$/);
  if (dayMatch) return Number(dayMatch[1]) * 86400 + Number(dayMatch[2]) * 3600 + Number(dayMatch[3]) * 60 + Number(dayMatch[4]);
  const parts = value.split(':');
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return Number(value);
}

function execFileText(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        if (stderr && stderr.trim()) error.message += `: ${stderr.trim()}`;
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}

async function sampleWindowsProcess(pid) {
  const command = `$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){ ConvertTo-Json -Compress @{cpuSeconds=[double]$p.CPU; rssBytes=[long]$p.WorkingSet64} }`;
  const output = (await execFileText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8', timeout: 15000, windowsHide: true
  })).trim();
  return output ? JSON.parse(output) : null;
}

let linuxClockTicks = null;
function sampleLinuxProcess(pid) {
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const rss = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
  if (!rss || fields.length < 13) return null;
  if (linuxClockTicks === null) {
    linuxClockTicks = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) || 100;
  }
  return {
    cpuSeconds: (Number(fields[11]) + Number(fields[12])) / linuxClockTicks,
    rssBytes: Number(rss[1]) * 1024
  };
}

async function sampleMacProcess(pid) {
  const output = (await execFileText('ps', ['-o', 'rss=', '-o', 'time=', '-p', String(pid)], { encoding: 'utf8' })).trim();
  if (!output) return null;
  const match = output.match(/^(\d+)\s+(.+)$/);
  if (!match) return null;
  return { rssBytes: Number(match[1]) * 1024, cpuSeconds: parseCpuTime(match[2]) };
}

async function sampleProcess(pid) {
  if (process.platform === 'win32') return sampleWindowsProcess(pid);
  if (process.platform === 'linux') return sampleLinuxProcess(pid);
  if (process.platform === 'darwin') return sampleMacProcess(pid);
  throw new Error(`Process sampling is unsupported on ${process.platform}`);
}

async function monitorProcess(pid, shouldStop, samples, errors) {
  let previous = null;
  while (!shouldStop()) {
    const startedAt = Date.now();
    try {
      const current = await sampleProcess(pid);
      const now = Date.now();
      if (current) {
        current.sampledAt = now;
        current.cpuPercent = previous
          ? Math.max(0, (current.cpuSeconds - previous.cpuSeconds) * 1000 / (now - previous.sampledAt) * 100)
          : null;
        samples.push(current);
        previous = current;
      }
    } catch (error) {
      errors.push(error.message);
      if (errors.length >= 3) return;
    }
    await sleep(Math.max(0, 1000 - (Date.now() - startedAt)));
  }
}

function connectBot(index, config, bots, movementCounts, failures) {
  const username = `Bench${index.toString(36).padStart(6, '0')}`;
  const startedAt = Date.now();
  const bot = makeBot(username, config.host, config.port);
  bots.push(bot);
  movementCounts.set(bot, 0);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      const failure = { username, reason: 'spawn timeout' };
      failures.push(failure);
      bot.quit();
      finish({ ok: false, ...failure });
    }, 60000);
    bot.once('spawn', () => finish({ ok: true, username, latencyMs: Date.now() - startedAt, bot }));
    bot.once('kicked', (reason) => {
      const failure = { username, reason: `kicked: ${JSON.stringify(reason)}` };
      failures.push(failure);
      finish({ ok: false, ...failure });
    });
    bot.on('error', (error) => {
      const failure = { username, reason: `error: ${error.message}` };
      failures.push(failure);
      finish({ ok: false, ...failure });
    });
  });
}

function aggregateProcessSamples(samples) {
  const cpu = samples.map((sample) => sample.cpuPercent).filter(Number.isFinite);
  const rss = samples.map((sample) => sample.rssBytes / (1024 * 1024)).filter(Number.isFinite);
  const average = (values) => values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2)) : null;
  return {
    samples: samples.length,
    cpu_percent_one_core: { average: average(cpu), peak: cpu.length ? Number(Math.max(...cpu).toFixed(2)) : null },
    rss_mb: { average: average(rss), peak: rss.length ? Number(Math.max(...rss).toFixed(2)) : null }
  };
}

function aggregateTickMetrics(metrics) {
  if (metrics.length === 0) return { batches: 0, over_budget: 0, work_ms: null, scheduler_lag_ms: null };
  const collect = (key) => summarize(metrics.map((metric) => metric[key]).filter(Number.isFinite));
  return {
    batches: metrics.length,
    over_budget: metrics.reduce((sum, metric) => sum + (metric.over_budget || 0), 0),
    work_ms: { p50: collect('work_p50_ms').p50, p95: collect('work_p95_ms').p95, p99: collect('work_p99_ms').p99 },
    scheduler_lag_ms: { p50: collect('scheduler_lag_p50_ms').p50, p95: collect('scheduler_lag_p95_ms').p95, p99: collect('scheduler_lag_p99_ms').p99 }
  };
}

async function run(config) {
  if (config.help) {
    console.log(usage());
    return;
  }

  const tickMetrics = [];
  const processSamples = [];
  const processSampleErrors = [];
  const failures = [];
  const bots = [];
  const movementCounts = new Map();
  let server = null;
  let serverPid = config.serverPid;
  let stopMonitoring = false;
  let monitorPromise = Promise.resolve();
  const startedAt = new Date();

  try {
    if (config.startServer) {
      const started = startLocalServer(config, tickMetrics);
      server = started.server;
      serverPid = started.pid;
      await waitForServer(server, config.host, config.port);
    } else if (!(await portIsReady(config.host, config.port))) {
      throw new Error(`No server listening at ${config.host}:${config.port}`);
    }

    if (serverPid) monitorPromise = monitorProcess(serverPid, () => stopMonitoring, processSamples, processSampleErrors);

    const launches = Array.from({ length: config.bots }, (_, index) => (
      sleep(index * config.rampMs).then(() => connectBot(index + 1, config, bots, movementCounts, failures))
    ));
    const results = await Promise.all(launches);
    const connected = results.filter((result) => result.ok);
    const joinLatencies = connected.map((result) => result.latencyMs);

    const movementStates = connected.map((result, index) => ({
      bot: result.bot,
      username: result.username,
      position: result.bot.entity.position.clone(),
      yaw: (index % 8) * Math.PI / 4,
      pitch: 0
    }));
    const movementTimer = setInterval(() => {
      for (const state of movementStates) {
        state.position.x -= Math.sin(state.yaw) * 0.03;
        state.position.z -= Math.cos(state.yaw) * 0.03;
        state.yaw += 0.001;
        state.bot._client.write('position_look', {
          x: state.position.x,
          y: state.position.y,
          z: state.position.z,
          yaw: Math.fround(state.yaw * 180 / Math.PI),
          pitch: Math.fround(state.pitch * 180 / Math.PI),
          onGround: true,
          flags: { onGround: true, hasHorizontalCollision: undefined }
        });
        movementCounts.set(state.bot, movementCounts.get(state.bot) + 1);
      }
    }, 100);
    const turnTimer = setInterval(() => {
      for (const state of movementStates) state.yaw += Math.PI / 2;
    }, 5000);

    await sleep(config.duration * 1000);
    clearInterval(movementTimer);
    clearInterval(turnTimer);
    for (const bot of bots) bot.quit();
    await sleep(1000);
    stopMonitoring = true;
    await monitorPromise;

    const movementEvents = [...movementCounts.values()].reduce((sum, value) => sum + value, 0);
    const summary = {
      schema: 1,
      started_at: startedAt.toISOString(),
      target: { host: config.host, port: config.port, tears_child_started: Boolean(server), server_pid: serverPid, view_distance: server ? config.viewDistance : null },
      load: {
        requested_bots: config.bots,
        connected_bots: connected.length,
        failed_bots: results.filter((result) => !result.ok).length,
        duration_seconds: config.duration,
        ramp_ms: config.rampMs,
        join_latency_ms: summarize(joinLatencies),
        movement_packets_sent: movementEvents,
        movement_packets_per_second: Number((movementEvents / config.duration).toFixed(2)),
        failures
      },
      server_process: serverPid ? aggregateProcessSamples(processSamples) : null,
      process_sample_errors: processSampleErrors,
      tears_tick_metrics: aggregateTickMetrics(tickMetrics),
      caveat: 'Tick work measures the current empty simulation loop; scheduler lag reflects Tokio scheduling under the load.'
    };
    const json = `${JSON.stringify(summary, null, 2)}\n`;
    if (config.output) fs.writeFileSync(path.resolve(config.output), json);
    process.stdout.write(json);
  } finally {
    stopMonitoring = true;
    for (const bot of bots) bot.quit();
    if (server && server.exitCode === null) {
      server.kill();
      await Promise.race([new Promise((resolve) => server.once('exit', resolve)), sleep(3000)]);
    }
  }
}

let config;
try {
  config = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  console.error(usage());
  process.exitCode = 2;
}
if (config) run(config).catch((error) => {
  console.error(`Benchmark failed: ${error.stack || error}`);
  process.exitCode = 1;
});