#!/usr/bin/env node
/**
 * WeChatLink — Agent-side 5-second lightweight `state.json` poller (`examples/state-poller.mjs`).
 *
 * Reads the tiny content-free `state.json` produced by `examples/alarm-watcher.py`
 * (either over HTTPS via `STATE_URL` or from local disk via `STATE_FILE`) every 5 seconds
 * with zero LLM token usage while idle, and wakes your AI agent command when needed:
 *
 *   - Owner channel priority: any increase in `owner.seq` / `owner.last_ts` wakes IMMEDIATELY.
 *   - Stranger aggregated wake: changes in `stranger.seq` / `stranger.last_ts` wake at most
 *     once every `STRANGER_WAKE_INTERVAL_SEC` (default 600s = 10 minutes), preventing stranger
 *     spam from burning agent tokens while guaranteeing pending reports are still delivered.
 *
 * Usage:
 *   STATE_URL="https://203-0-113-10.sslip.io/state/<RANDOM_TOKEN>/state.json" \
 *   STATE_BEARER_TOKEN="<OPTIONAL_BEARER_SECRET>" \
 *   node examples/state-poller.mjs -- python3 ./my_agent_patrol.py
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_STATE_POLL_INTERVAL_SEC = 5;
export const DEFAULT_STRANGER_WAKE_INTERVAL_SEC = 600;
export const DEFAULT_FETCH_TIMEOUT_MS = 4000;

/**
 * Create mutable tracker state for `evaluateWakeDecision`.
 */
export function createWakeTracker() {
  return {
    initialized: false,
    seenOwnerSeq: 0,
    seenOwnerTs: 0,
    seenStrangerSeq: 0,
    seenStrangerTs: 0,
    pendingStrangerWake: false,
    lastStrangerWakeAt: null,
  };
}

/**
 * Pure wake decision evaluator (deterministic, unit-testable without timers or network).
 *
 * @param {ReturnType<typeof createWakeTracker>} tracker
 * @param {Record<string, any>} statePayload
 * @param {{
 *   nowSec: number,
 *   strangerWakeIntervalSec?: number,
 *   wakeInitial?: boolean
 * }} options
 */
export function evaluateWakeDecision(tracker, statePayload, options) {
  if (!statePayload || typeof statePayload !== 'object' || Array.isArray(statePayload)) {
    return { shouldWake: false, reason: 'invalid-state' };
  }

  const nowSec = Number(options?.nowSec ?? Date.now() / 1000);
  const strangerWakeIntervalSec = Number(
    options?.strangerWakeIntervalSec ?? DEFAULT_STRANGER_WAKE_INTERVAL_SEC
  );
  const wakeInitial = Boolean(options?.wakeInitial);

  const ownerSeq = Number(statePayload.owner?.seq ?? 0);
  const ownerTs = Number(statePayload.owner?.last_ts ?? 0);
  const strangerSeq = Number(statePayload.stranger?.seq ?? 0);
  const strangerTs = Number(statePayload.stranger?.last_ts ?? 0);
  const floodedThreads = Number(statePayload.flood?.flooded_threads ?? 0);

  if (!tracker.initialized) {
    tracker.initialized = true;
    tracker.seenOwnerSeq = ownerSeq;
    tracker.seenOwnerTs = ownerTs;
    tracker.seenStrangerSeq = strangerSeq;
    tracker.seenStrangerTs = strangerTs;

    if (wakeInitial && (ownerSeq > 0 || strangerSeq > 0)) {
      if (ownerSeq > 0) {
        tracker.lastStrangerWakeAt = strangerSeq > 0 ? nowSec : tracker.lastStrangerWakeAt;
        return {
          shouldWake: true,
          reason: 'owner',
          immediate: true,
          ownerSeq,
          strangerSeq,
          floodedThreads,
        };
      }
      tracker.lastStrangerWakeAt = nowSec;
      return {
        shouldWake: true,
        reason: 'stranger-aggregated',
        immediate: false,
        ownerSeq,
        strangerSeq,
        floodedThreads,
      };
    }

    return {
      shouldWake: false,
      reason: 'baseline-initialized',
      ownerSeq,
      strangerSeq,
      floodedThreads,
    };
  }

  const ownerChanged = ownerSeq > tracker.seenOwnerSeq || ownerTs > tracker.seenOwnerTs;
  const strangerChanged =
    strangerSeq > tracker.seenStrangerSeq || strangerTs > tracker.seenStrangerTs;

  if (ownerChanged) {
    tracker.seenOwnerSeq = Math.max(tracker.seenOwnerSeq, ownerSeq);
    tracker.seenOwnerTs = Math.max(tracker.seenOwnerTs, ownerTs);
    const hadStranger = strangerChanged || tracker.pendingStrangerWake;
    if (strangerChanged) {
      tracker.seenStrangerSeq = Math.max(tracker.seenStrangerSeq, strangerSeq);
      tracker.seenStrangerTs = Math.max(tracker.seenStrangerTs, strangerTs);
    }
    if (hadStranger) {
      tracker.pendingStrangerWake = false;
      tracker.lastStrangerWakeAt = nowSec;
    }
    return {
      shouldWake: true,
      reason: 'owner',
      immediate: true,
      includesPendingStranger: hadStranger,
      ownerSeq,
      strangerSeq,
      floodedThreads,
    };
  }

  if (strangerChanged) {
    tracker.seenStrangerSeq = Math.max(tracker.seenStrangerSeq, strangerSeq);
    tracker.seenStrangerTs = Math.max(tracker.seenStrangerTs, strangerTs);
    tracker.pendingStrangerWake = true;
  }

  if (tracker.pendingStrangerWake) {
    const canWakeStranger =
      tracker.lastStrangerWakeAt === null ||
      nowSec - tracker.lastStrangerWakeAt >= strangerWakeIntervalSec;

    if (canWakeStranger) {
      tracker.pendingStrangerWake = false;
      tracker.lastStrangerWakeAt = nowSec;
      return {
        shouldWake: true,
        reason: 'stranger-aggregated',
        immediate: false,
        ownerSeq,
        strangerSeq,
        floodedThreads,
      };
    }

    return {
      shouldWake: false,
      reason: 'stranger-throttled',
      retryInSec: Math.max(0, strangerWakeIntervalSec - (nowSec - tracker.lastStrangerWakeAt)),
      ownerSeq,
      strangerSeq,
      floodedThreads,
    };
  }

  return {
    shouldWake: false,
    reason: 'unchanged',
    ownerSeq,
    strangerSeq,
    floodedThreads,
  };
}

/**
 * Fetch `state.json` from HTTP(S) URL (with optional Bearer token & ETag/If-Modified-Since)
 * or read it from a local file path.
 *
 * @param {{
 *   stateUrl?: string,
 *   stateFile?: string,
 *   bearerToken?: string,
 *   httpCache?: { etag?: string | null, lastModified?: string | null },
 *   timeoutMs?: number,
 *   fetchImpl?: typeof globalThis.fetch
 * }} source
 */
export async function fetchAlarmState(source) {
  const stateUrl = typeof source?.stateUrl === 'string' ? source.stateUrl.trim() : '';
  const stateFile = typeof source?.stateFile === 'string' ? source.stateFile.trim() : '';

  if (stateUrl) {
    const fetchImpl = source.fetchImpl ?? globalThis.fetch;
    const headers = { Accept: 'application/json' };
    if (source.bearerToken) {
      headers.Authorization = `Bearer ${source.bearerToken}`;
    }
    if (source.httpCache?.etag) {
      headers['If-None-Match'] = source.httpCache.etag;
    }
    if (source.httpCache?.lastModified) {
      headers['If-Modified-Since'] = source.httpCache.lastModified;
    }

    const res = await fetchImpl(stateUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(source.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS),
    });

    if (res.status === 304) {
      return { notModified: true, state: null };
    }
    if (!res.ok) {
      throw new Error(`State endpoint returned HTTP ${res.status}`);
    }

    if (source.httpCache) {
      const etag = res.headers.get('etag');
      const lastMod = res.headers.get('last-modified');
      if (etag) source.httpCache.etag = etag;
      if (lastMod) source.httpCache.lastModified = lastMod;
    }

    const parsed = await res.json();
    return { notModified: false, state: parsed };
  }

  if (stateFile) {
    const raw = await fs.readFile(stateFile, 'utf8');
    return { notModified: false, state: JSON.parse(raw) };
  }

  throw new Error('Either STATE_URL or STATE_FILE must be provided.');
}

function runWakeCommand(command, args, decision) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: 'inherit',
      env: {
        ...process.env,
        WECHATLINK_WAKE_REASON: decision.reason,
        WECHATLINK_OWNER_SEQ: String(decision.ownerSeq ?? 0),
        WECHATLINK_STRANGER_SEQ: String(decision.strangerSeq ?? 0),
        WECHATLINK_FLOODED_THREADS: String(decision.floodedThreads ?? 0),
      },
    });
    child.on('error', (err) => {
      console.error(`[state-poller] wake command spawn error: ${err.message}`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 0));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const argv = process.argv.slice(2);
  const dashIdx = argv.indexOf('--');
  const wakeCmdParts = dashIdx >= 0 ? argv.slice(dashIdx + 1) : argv;
  const once = dashIdx >= 0 ? argv.slice(0, dashIdx).includes('--once') : false;

  const stateUrl = (process.env.STATE_URL || '').trim();
  const stateFile = (process.env.STATE_FILE || '').trim();
  if (!stateUrl && !stateFile) {
    console.error('Error: Set STATE_URL (HTTPS state.json URL) or STATE_FILE (local path).');
    process.exit(1);
  }
  if (wakeCmdParts.length === 0) {
    console.error('Usage: STATE_URL=... node examples/state-poller.mjs [--once] -- <cmd> [args...]');
    process.exit(1);
  }

  const pollIntervalSec = Number(
    process.env.STATE_POLL_INTERVAL_SEC || DEFAULT_STATE_POLL_INTERVAL_SEC
  );
  const strangerWakeIntervalSec = Number(
    process.env.STRANGER_WAKE_INTERVAL_SEC || DEFAULT_STRANGER_WAKE_INTERVAL_SEC
  );
  const wakeInitial = ['1', 'true', 'yes'].includes(
    String(process.env.WAKE_INITIAL || '').trim().toLowerCase()
  );
  const bearerToken = (process.env.STATE_BEARER_TOKEN || '').trim();

  const tracker = createWakeTracker();
  const httpCache = { etag: null, lastModified: null };

  while (true) {
    try {
      const { notModified, state } = await fetchAlarmState({
        stateUrl,
        stateFile,
        bearerToken,
        httpCache,
      });

      if (!notModified && state) {
        const decision = evaluateWakeDecision(tracker, state, {
          nowSec: Date.now() / 1000,
          strangerWakeIntervalSec,
          wakeInitial,
        });

        if (decision.shouldWake) {
          console.log(
            `[state-poller] waking agent (reason=${decision.reason} owner_seq=${decision.ownerSeq} stranger_seq=${decision.strangerSeq})`
          );
          await runWakeCommand(wakeCmdParts[0], wakeCmdParts.slice(1), decision);
        }
      } else if (tracker.pendingStrangerWake) {
        // Even on HTTP 304 Not Modified, check if a previously throttled stranger batch has matured
        const decision = evaluateWakeDecision(
          tracker,
          {
            owner: { seq: tracker.seenOwnerSeq, last_ts: tracker.seenOwnerTs },
            stranger: { seq: tracker.seenStrangerSeq, last_ts: tracker.seenStrangerTs },
          },
          {
            nowSec: Date.now() / 1000,
            strangerWakeIntervalSec,
          }
        );
        if (decision.shouldWake) {
          console.log(
            `[state-poller] waking agent for matured stranger batch (stranger_seq=${decision.strangerSeq})`
          );
          await runWakeCommand(wakeCmdParts[0], wakeCmdParts.slice(1), decision);
        }
      }
    } catch (err) {
      console.error(`[state-poller] poll warning: ${err?.message || err}`);
    }

    if (once) {
      break;
    }
    await sleep(Math.max(0.5, pollIntervalSec) * 1000);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
