import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createWakeTracker,
  evaluateWakeDecision,
  fetchAlarmState,
} from '../examples/state-poller.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES_DIR = path.join(PROJECT_ROOT, 'examples');
const WATCHER_PY = path.join(EXAMPLES_DIR, 'alarm-watcher.py');
const DISK_GUARD_PY = path.join(EXAMPLES_DIR, 'disk-guard.py');

const HAS_PYTHON3 = (() => {
  const probe = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  return probe.status === 0;
})();

/**
 * Run a Python snippet that imports modules from `examples/`.
 *
 * @param {string} code
 * @param {Record<string, string>} [extraEnv]
 */
function runPython(code, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', code], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONPATH: EXAMPLES_DIR,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({ exitCode, stdout, stderr });
    });
  });
}

describe('Mode B Event-Chain Watcher, Disk Guard & Agent 5s State Poller', () => {
  it('1. state-poller.mjs: owner immediate wake, stranger <= 1/10min wake throttle, and matured 304 batch wake', async () => {
    const tracker = createWakeTracker();

    // First read establishes baseline without waking when wakeInitial=false
    const d0 = evaluateWakeDecision(
      tracker,
      {
        schema_version: 1,
        updated_at: 1000,
        owner: { seq: 2, last_ts: 990 },
        stranger: { seq: 4, last_ts: 980 },
        flood: { flooded_threads: 0, dropped_events: 0, last_flood_ts: 0 },
      },
      { nowSec: 1000, strangerWakeIntervalSec: 600, wakeInitial: false }
    );
    assert.equal(d0.shouldWake, false);
    assert.equal(d0.reason, 'baseline-initialized');

    // Unchanged state -> no wake
    const dSame = evaluateWakeDecision(
      tracker,
      {
        owner: { seq: 2, last_ts: 990 },
        stranger: { seq: 4, last_ts: 980 },
      },
      { nowSec: 1005, strangerWakeIntervalSec: 600 }
    );
    assert.equal(dSame.shouldWake, false);
    assert.equal(dSame.reason, 'unchanged');

    // First stranger activity wakes once and starts the 600s (10 min) cooldown
    const dS1 = evaluateWakeDecision(
      tracker,
      {
        owner: { seq: 2, last_ts: 990 },
        stranger: { seq: 5, last_ts: 1010 },
      },
      { nowSec: 1010, strangerWakeIntervalSec: 600 }
    );
    assert.equal(dS1.shouldWake, true);
    assert.equal(dS1.reason, 'stranger-aggregated');

    // More stranger updates at +65s and +130s are throttled (no wake)
    const dS2 = evaluateWakeDecision(
      tracker,
      {
        owner: { seq: 2, last_ts: 990 },
        stranger: { seq: 8, last_ts: 1075 },
      },
      { nowSec: 1075, strangerWakeIntervalSec: 600 }
    );
    assert.equal(dS2.shouldWake, false);
    assert.equal(dS2.reason, 'stranger-throttled');
    assert.equal(dS2.retryInSec, 535);

    // Even if no new stranger seq arrives later, at 1010 + 600 = 1610s the pending batch matures and wakes!
    const dS3 = evaluateWakeDecision(
      tracker,
      {
        owner: { seq: 2, last_ts: 990 },
        stranger: { seq: 8, last_ts: 1075 },
      },
      { nowSec: 1610, strangerWakeIntervalSec: 600 }
    );
    assert.equal(dS3.shouldWake, true);
    assert.equal(dS3.reason, 'stranger-aggregated');

    // Another stranger arrives at 1650s (throttled), then OWNER sends a message at 1655s -> IMMEDIATE owner wake!
    const dS4 = evaluateWakeDecision(
      tracker,
      {
        owner: { seq: 2, last_ts: 990 },
        stranger: { seq: 9, last_ts: 1650 },
      },
      { nowSec: 1650, strangerWakeIntervalSec: 600 }
    );
    assert.equal(dS4.shouldWake, false);
    assert.equal(dS4.reason, 'stranger-throttled');

    const dOwner = evaluateWakeDecision(
      tracker,
      {
        owner: { seq: 3, last_ts: 1655 },
        stranger: { seq: 9, last_ts: 1650 },
      },
      { nowSec: 1655, strangerWakeIntervalSec: 600 }
    );
    assert.equal(dOwner.shouldWake, true);
    assert.equal(dOwner.reason, 'owner');
    assert.equal(dOwner.immediate, true);
    assert.equal(dOwner.includesPendingStranger, true);
  });

  it('2. state-poller.mjs: fetchAlarmState supports Bearer token, ETag 304 conditional GET, and local file reads', async () => {
    let currentPayload = {
      schema_version: 1,
      updated_at: 2000,
      owner: { seq: 1, last_ts: 2000 },
      stranger: { seq: 0, last_ts: 0 },
      flood: { flooded_threads: 0, dropped_events: 0, last_flood_ts: 0 },
    };
    let currentEtag = '"v1"';
    const seenAuth = [];

    const srv = http.createServer((req, res) => {
      seenAuth.push(req.headers.authorization || '');
      if (req.headers['if-none-match'] === currentEtag) {
        res.writeHead(304);
        res.end();
        return;
      }
      const body = JSON.stringify(currentPayload);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        ETag: currentEtag,
      });
      res.end(body);
    });

    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = /** @type {import('node:net').AddressInfo} */ (srv.address()).port;
    const url = `http://127.0.0.1:${port}/state/random_path/state.json`;
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wab-poller-'));

    try {
      const httpCache = { etag: null, lastModified: null };
      const r1 = await fetchAlarmState({
        stateUrl: url,
        bearerToken: 'placeholder_state_token',
        httpCache,
      });
      assert.equal(r1.notModified, false);
      assert.equal(r1.state.owner.seq, 1);
      assert.equal(httpCache.etag, '"v1"');
      assert.equal(seenAuth[0], 'Bearer placeholder_state_token');

      const r2 = await fetchAlarmState({
        stateUrl: url,
        bearerToken: 'placeholder_state_token',
        httpCache,
      });
      assert.equal(r2.notModified, true);
      assert.equal(r2.state, null);

      currentPayload = { ...currentPayload, owner: { seq: 2, last_ts: 2005 } };
      currentEtag = '"v2"';
      const r3 = await fetchAlarmState({
        stateUrl: url,
        bearerToken: 'placeholder_state_token',
        httpCache,
      });
      assert.equal(r3.notModified, false);
      assert.equal(r3.state.owner.seq, 2);

      const localFile = path.join(tempDir, 'state.json');
      await fs.writeFile(localFile, JSON.stringify(currentPayload), 'utf8');
      const rLocal = await fetchAlarmState({ stateFile: localFile });
      assert.equal(rLocal.notModified, false);
      assert.equal(rLocal.state.owner.seq, 2);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it(
    '3. alarm-watcher.py pure logic: content-free state shape, global <=1/s & stranger <=1/60s write limits, owner priority, and >30/min flood circuit breaker',
    { skip: !HAS_PYTHON3 },
    async () => {
      const pyTest = `
import importlib.util, json, os, sys

spec = importlib.util.spec_from_file_location("alarm_watcher", ${JSON.stringify(WATCHER_PY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

engine = mod.AlarmStateEngine(
    "wxid_placeholder_owner",
    flood_limit_per_min=30,
    flood_window_sec=60.0,
    global_write_interval_sec=1.0,
    stranger_write_interval_sec=60.0,
    flood_alert_cooldown_sec=600.0,
)

# 1) Owner first message writes immediately (0ms artificial delay)
r1 = engine.record_incoming("wxid_placeholder_owner", now=100.0)
assert r1["role"] == "owner"
assert r1["action"] == "owner_updated"
s1 = r1["state_to_write"]
assert s1 is not None
assert s1["owner"] == {"seq": 1, "last_ts": 100.0}
assert s1["stranger"]["seq"] == 0
# Strict privacy check: state.json must NEVER contain wxids or message text
dumped = json.dumps(s1)
assert "wxid_placeholder_owner" not in dumped
assert set(s1.keys()) == {"schema_version", "updated_at", "owner", "stranger", "flood"}

# 2) Global write throttle (<= 1/s): burst owner messages at 100.2s & 100.6s defer disk write until 101.0s
r2 = engine.record_incoming("wxid_placeholder_owner", now=100.2)
r3 = engine.record_incoming("wxid_placeholder_owner", now=100.6)
assert r2["state_to_write"] is None
assert r3["state_to_write"] is None
assert abs(engine.next_flush_delay(100.6) - 0.4) < 1e-6
assert engine.flush_if_due(100.99) is None
s_flushed = engine.flush_if_due(101.0)
assert s_flushed is not None
assert s_flushed["owner"] == {"seq": 3, "last_ts": 100.6}

# 3) Stranger write throttle (<= 1/60s) + Owner priority bypass
rs1 = engine.record_incoming("wxid_guest_a", now=200.0)
assert rs1["state_to_write"] is not None
assert rs1["state_to_write"]["stranger"]["seq"] == 1

rs2 = engine.record_incoming("wxid_guest_b", now=210.0)
assert rs2["state_to_write"] is None  # within 60s stranger window

# Owner sends at 215.0s -> must NOT wait for stranger's 260.0s window!
ro = engine.record_incoming("wxid_placeholder_owner", now=215.0)
assert ro["state_to_write"] is not None
assert ro["state_to_write"]["owner"]["seq"] == 4
# Pending stranger seq (2) stays held until 260.0s
assert ro["state_to_write"]["stranger"]["seq"] == 1
assert engine.flush_if_due(259.9) is None
s_stranger_due = engine.flush_if_due(260.0)
assert s_stranger_due is not None
assert s_stranger_due["stranger"]["seq"] == 2

# 4) Flood detection (>30 msgs/min on a single non-owner thread)
spammer = "wxid_spammer_01"
for i in range(30):
    out = engine.record_incoming(spammer, now=400.0 + i * 0.5)
    assert out["action"] == "stranger_updated"
    assert out["flood_alert"] is False

# 31st message within 60s triggers flooded state + rate-limited owner flood alert
out31 = engine.record_incoming(spammer, now=416.0)
assert out31["action"] == "marked_flooded"
assert out31["state_to_write"] is None
assert out31["flood_alert"] is True
assert spammer in engine.flooded_threads

# Subsequent flood messages are dropped without updating stranger seq or alerting again
seq_before = engine._pending_stranger_seq
for i in range(20):
    out_drop = engine.record_incoming(spammer, now=417.0 + i * 0.1)
    assert out_drop["action"] == "dropped_flooded"
    assert out_drop["state_to_write"] is None
    assert out_drop["flood_alert"] is False
assert engine._pending_stranger_seq == seq_before

# Second spammer within 600s flood_alert_cooldown_sec is also marked flooded, but alert is throttled
spammer2 = "wxid_spammer_02"
for i in range(30):
    engine.record_incoming(spammer2, now=420.0 + i * 0.5)
out_s2 = engine.record_incoming(spammer2, now=436.0)
assert out_s2["action"] == "marked_flooded"
assert out_s2["flood_alert"] is False

# Public state still leaks zero wxids even after floods
pub = engine.build_public_state(500.0)
pub_json = json.dumps(pub)
assert spammer not in pub_json and spammer2 not in pub_json
assert pub["flood"]["flooded_threads"] == 2
assert pub["flood"]["dropped_events"] == 22

print("OK_WATCHER_ENGINE")
`;
      const res = await runPython(pyTest);
      assert.equal(res.exitCode, 0, `Python test failed:\n${res.stderr}\n${res.stdout}`);
      assert.match(res.stdout, /OK_WATCHER_ENGINE/);
    }
  );

  it(
    '4. alarm-watcher.py --stdin CLI streaming & disk-guard.py (>2GB / >85%, cooldown, safe media cleanup)',
    { skip: !HAS_PYTHON3 },
    async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wab-py-e2e-'));
      try {
        const stateFile = path.join(tempDir, 'public', 'state.json');
        const eventsJsonl = [
          JSON.stringify({
            items: [
              {
                kind: 'message.committed',
                createdAt: '2026-12-22T12:00:00Z',
                data: { direction: 'incoming', threadId: 'wxid_placeholder_owner', text: 'secret text' },
              },
              {
                kind: 'message.committed',
                createdAt: '2026-12-22T12:00:01Z',
                data: { direction: 'outgoing', threadId: 'wxid_placeholder_owner' },
              },
            ],
          }),
        ].join('\n');

        // Stream into `alarm-watcher.py --stdin`
        const watcherRun = await new Promise((resolve, reject) => {
          const child = spawn('python3', [WATCHER_PY, '--stdin'], {
            cwd: PROJECT_ROOT,
            env: {
              ...process.env,
              OWNER_WXID: 'wxid_placeholder_owner',
              STATE_FILE: stateFile,
              STATE_FILE_MODE: '0640',
            },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          let out = '';
          let err = '';
          child.stdout.on('data', (c) => {
            out += c.toString('utf8');
          });
          child.stderr.on('data', (c) => {
            err += c.toString('utf8');
          });
          child.on('error', reject);
          child.on('close', (code) => resolve({ code, out, err }));
          child.stdin.end(`${eventsJsonl}\n`, 'utf8');
        });

        assert.equal(watcherRun.code, 0, watcherRun.err);
        // Logs must mask thread_id and never print raw wxid or message text
        assert.equal(watcherRun.out.includes('wxid_placeholder_owner'), false);
        assert.equal(watcherRun.out.includes('secret text'), false);

        const writtenState = JSON.parse(await fs.readFile(stateFile, 'utf8'));
        assert.equal(writtenState.owner.seq, 1);
        assert.equal(writtenState.stranger.seq, 0);
        assert.equal(JSON.stringify(writtenState).includes('wxid_placeholder_owner'), false);
        assert.equal(JSON.stringify(writtenState).includes('secret text'), false);

        // Test disk-guard.py pure evaluation, media cleanup protection, and cooldown CLI flow
        const pyDiskTest = `
import importlib.util, json, os, time

spec = importlib.util.spec_from_file_location("disk_guard", ${JSON.stringify(DISK_GUARD_PY)})
dg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dg)

# 1) Threshold evaluation + 1h cooldown anti-spam
ev_ok = dg.evaluate_disk_guard(
    data_bytes=int(1.2 * dg.BYTES_PER_GB),
    disk_used_percent=60.0,
    max_data_gb=2.0,
    max_disk_percent=85.0,
    alert_cooldown_sec=3600.0,
    prev_state={},
    now=1000.0,
)
assert ev_ok["breached"] is False and ev_ok["should_alert"] is False

ev_alert = dg.evaluate_disk_guard(
    data_bytes=int(2.3 * dg.BYTES_PER_GB),
    disk_used_percent=70.0,
    max_data_gb=2.0,
    max_disk_percent=85.0,
    alert_cooldown_sec=3600.0,
    prev_state=ev_ok["next_state"],
    now=1600.0,
)
assert ev_alert["breached"] is True and ev_alert["should_alert"] is True

# Next 10-min check at 2200.0s is still breached, but throttled by cooldown
ev_throttled = dg.evaluate_disk_guard(
    data_bytes=int(2.4 * dg.BYTES_PER_GB),
    disk_used_percent=88.0,
    max_data_gb=2.0,
    max_disk_percent=85.0,
    alert_cooldown_sec=3600.0,
    prev_state=ev_alert["next_state"],
    now=2200.0,
)
assert ev_throttled["breached"] is True
assert ev_throttled["cooldown_active"] is True
assert ev_throttled["should_alert"] is False

# After cooldown expires (1600 + 3600 = 5200s), alerts again
ev_again = dg.evaluate_disk_guard(
    data_bytes=int(2.4 * dg.BYTES_PER_GB),
    disk_used_percent=88.0,
    max_data_gb=2.0,
    max_disk_percent=85.0,
    alert_cooldown_sec=3600.0,
    prev_state=ev_throttled["next_state"],
    now=5201.0,
)
assert ev_again["should_alert"] is True

# 2) Safe media cleanup refuses WX_DATA_DIR root and protects .sqlite/.db/.json files
base = ${JSON.stringify(tempDir)}
data_dir = os.path.join(base, "wxdata")
media_dir = os.path.join(data_dir, "media-cache")
os.makedirs(media_dir, exist_ok=True)

try:
    dg.cleanup_old_media(data_dir, data_dir=data_dir, retention_days=7, now=1000000.0)
    raise AssertionError("Should refuse cleaning WX_DATA_DIR root")
except ValueError:
    pass

old_img = os.path.join(media_dir, "old.jpg")
protected_db = os.path.join(media_dir, "session.sqlite")
recent_img = os.path.join(media_dir, "new.jpg")
for p in (old_img, protected_db, recent_img):
    with open(p, "wb") as fp:
        fp.write(b"x" * 128)

now_ts = time.time()
old_ts = now_ts - (10 * 86400)
os.utime(old_img, (old_ts, old_ts))
os.utime(protected_db, (old_ts, old_ts))

removed, freed = dg.cleanup_old_media(media_dir, data_dir=data_dir, retention_days=7, now=now_ts)
assert removed == 1 and freed == 128
assert not os.path.exists(old_img)
assert os.path.exists(protected_db)
assert os.path.exists(recent_img)

print("OK_DISK_GUARD")
`;
        const dgRes = await runPython(pyDiskTest);
        assert.equal(dgRes.exitCode, 0, `${dgRes.stderr}\n${dgRes.stdout}`);
        assert.match(dgRes.stdout, /OK_DISK_GUARD/);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    }
  );
});
