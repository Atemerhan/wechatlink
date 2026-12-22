#!/usr/bin/env python3
"""Event-chain state watcher for Mode B daemon hosts (VPS / NAS / always-on host).

Replaces the deprecated auto-ack approach with an event-driven wake chain:
  wx events watch --json
    -> alarm-watcher.py filters incoming events, enforces anti-flood & write rate limits
    -> atomically writes state.json (timestamps & counters ONLY; zero message text or wxids)
    -> remote/local agent polls state.json every 5s (zero LLM token cost while idle)
    -> changes wake the agent itself to pull unread messages and send a real reply
       (owner channel prioritized immediately; strangers remain report-first).

Anti-flood & rate-limiting guarantees:
  1. Single non-owner thread > FLOOD_LIMIT_PER_MIN (default 30) incoming messages
     within FLOOD_WINDOW_SEC (default 60s) is marked `flooded`: the watcher stops
     updating state for that thread and optionally sends a rate-limited flood alert
     to OWNER_WXID (never to strangers; never sends auto-ack messages).
  2. state.json writes are throttled to:
       - Global:   <= 1 write / GLOBAL_WRITE_INTERVAL_SEC (default 1.0s)
       - Stranger: <= 1 aggregated write / STRANGER_WRITE_INTERVAL_SEC (default 60.0s)
       - Owner:    immediate priority (bypasses stranger 60s window; if a write
                   occurred < 1s ago, flushes automatically as soon as the 1s gate opens).

Zero third-party dependencies (Python 3.9+ standard library only).
"""

from __future__ import annotations

import argparse
from collections import deque
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable, Deque, Dict, Iterable, List, Optional


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    val = float(raw)
    if val < 0:
        raise ValueError(f"{name} must be >= 0 (got {raw!r})")
    return val


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    val = int(raw)
    if val < 0:
        raise ValueError(f"{name} must be >= 0 (got {raw!r})")
    return val


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw not in ("0", "false", "no", "off")


def _env_octal_mode(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    return int(raw, 8)


def mask_thread_id(thread_id: str) -> str:
    """Return an irreversible short digest tag for safe operational logging."""
    digest = hashlib.sha256(thread_id.encode("utf-8")).hexdigest()[:10]
    return f"sha256:{digest}"


def atomic_write_json(target_path: str, payload: Dict[str, Any], mode: int = 0o640) -> None:
    """Atomically write JSON via same-directory temp file + fsync + chmod + os.replace."""
    abs_target = os.path.abspath(target_path)
    parent_dir = os.path.dirname(abs_target)
    os.makedirs(parent_dir, exist_ok=True)

    encoded = (json.dumps(payload, indent=2, sort_keys=False) + "\n").encode("utf-8")
    fd, tmp_path = tempfile.mkstemp(
        prefix=f".{os.path.basename(abs_target)}.",
        suffix=".tmp",
        dir=parent_dir,
    )
    try:
        with os.fdopen(fd, "wb") as fp:
            fp.write(encoded)
            fp.flush()
            os.fsync(fp.fileno())
        os.chmod(tmp_path, mode)
        os.replace(tmp_path, abs_target)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def load_existing_state(target_path: str) -> Optional[Dict[str, Any]]:
    """Read existing state.json if present and valid so sequence numbers survive restarts."""
    try:
        with open(target_path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def extract_incoming_events(raw_obj: Any) -> List[Dict[str, Any]]:
    """Extract normalized incoming message.committed items from a wx JSON event line."""
    if not isinstance(raw_obj, dict):
        return []
    candidates = raw_obj.get("items")
    items: Iterable[Any] = candidates if isinstance(candidates, list) else [raw_obj]

    extracted: List[Dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        if item.get("kind") != "message.committed":
            continue
        data = item.get("data")
        if not isinstance(data, dict):
            continue
        if data.get("direction") != "incoming":
            continue
        thread_id = str(data.get("threadId") or "").strip()
        if not thread_id:
            continue
        extracted.append(
            {
                "thread_id": thread_id,
                "created_at": item.get("createdAt"),
            }
        )
    return extracted


class AlarmStateEngine:
    """Pure state, flood-detection, and write-throttling engine for alarm-watcher."""

    def __init__(
        self,
        owner_wxid: str,
        *,
        flood_limit_per_min: int = 30,
        flood_window_sec: float = 60.0,
        global_write_interval_sec: float = 1.0,
        stranger_write_interval_sec: float = 60.0,
        flood_alert_cooldown_sec: float = 600.0,
        owner_exempt_flood: bool = True,
        initial_state: Optional[Dict[str, Any]] = None,
    ) -> None:
        owner_clean = owner_wxid.strip()
        if not owner_clean:
            raise ValueError("owner_wxid is required (match by account ID, never nickname)")

        self.owner_wxid = owner_clean
        self.flood_limit_per_min = int(flood_limit_per_min)
        self.flood_window_sec = float(flood_window_sec)
        self.global_write_interval_sec = float(global_write_interval_sec)
        self.stranger_write_interval_sec = float(stranger_write_interval_sec)
        self.flood_alert_cooldown_sec = float(flood_alert_cooldown_sec)
        self.owner_exempt_flood = bool(owner_exempt_flood)

        init_owner = (initial_state or {}).get("owner") if isinstance(initial_state, dict) else {}
        init_stranger = (
            (initial_state or {}).get("stranger") if isinstance(initial_state, dict) else {}
        )
        init_flood = (initial_state or {}).get("flood") if isinstance(initial_state, dict) else {}

        self.owner_seq: int = int(init_owner.get("seq", 0)) if isinstance(init_owner, dict) else 0
        self.owner_last_ts: float = (
            float(init_owner.get("last_ts", 0.0)) if isinstance(init_owner, dict) else 0.0
        )

        self._pending_stranger_seq: int = (
            int(init_stranger.get("seq", 0)) if isinstance(init_stranger, dict) else 0
        )
        self._pending_stranger_last_ts: float = (
            float(init_stranger.get("last_ts", 0.0)) if isinstance(init_stranger, dict) else 0.0
        )
        self.published_stranger_seq: int = self._pending_stranger_seq
        self.published_stranger_last_ts: float = self._pending_stranger_last_ts

        self._base_flooded_count: int = (
            int(init_flood.get("flooded_threads", 0)) if isinstance(init_flood, dict) else 0
        )
        self.flood_dropped_events: int = (
            int(init_flood.get("dropped_events", 0)) if isinstance(init_flood, dict) else 0
        )
        self.last_flood_ts: float = (
            float(init_flood.get("last_flood_ts", 0.0)) if isinstance(init_flood, dict) else 0.0
        )

        self.flooded_threads: set[str] = set()
        self._thread_windows: Dict[str, Deque[float]] = {}

        self.owner_dirty: bool = False
        self.stranger_dirty: bool = False
        self.last_global_write_ts: Optional[float] = None
        self.last_stranger_write_ts: Optional[float] = None
        self.last_flood_alert_ts: Optional[float] = None
        self.updated_at: float = (
            float(initial_state.get("updated_at", 0.0))
            if isinstance(initial_state, dict) and isinstance(initial_state.get("updated_at"), (int, float))
            else 0.0
        )

    def _prune_windows(self, now: float) -> None:
        cutoff = now - self.flood_window_sec
        empty_keys: List[str] = []
        for tid, dq in self._thread_windows.items():
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if not dq:
                empty_keys.append(tid)
        for tid in empty_keys:
            del self._thread_windows[tid]

    def active_stranger_threads_count(self, now: float) -> int:
        self._prune_windows(now)
        return sum(
            1
            for tid in self._thread_windows
            if tid != self.owner_wxid and tid not in self.flooded_threads
        )

    def build_public_state(self, now: float) -> Dict[str, Any]:
        """Build public state.json payload: strictly timestamps & counts, zero content or wxids."""
        return {
            "schema_version": 1,
            "updated_at": round(float(now), 3),
            "owner": {
                "seq": self.owner_seq,
                "last_ts": round(float(self.owner_last_ts), 3),
            },
            "stranger": {
                "seq": self.published_stranger_seq,
                "last_ts": round(float(self.published_stranger_last_ts), 3),
                "active_threads_1m": self.active_stranger_threads_count(now),
            },
            "flood": {
                "flooded_threads": self._base_flooded_count + len(self.flooded_threads),
                "dropped_events": self.flood_dropped_events,
                "last_flood_ts": round(float(self.last_flood_ts), 3),
            },
        }

    def next_flush_delay(self, now: float) -> Optional[float]:
        """Seconds until pending dirty state becomes eligible to write, or None if clean."""
        if not self.owner_dirty and not self.stranger_dirty:
            return None

        global_wait = 0.0
        if self.last_global_write_ts is not None:
            elapsed = now - self.last_global_write_ts
            if elapsed < self.global_write_interval_sec:
                global_wait = self.global_write_interval_sec - elapsed

        if self.owner_dirty:
            return max(0.0, global_wait)

        stranger_wait = 0.0
        if self.last_stranger_write_ts is not None:
            elapsed_s = now - self.last_stranger_write_ts
            if elapsed_s < self.stranger_write_interval_sec:
                stranger_wait = self.stranger_write_interval_sec - elapsed_s

        return max(0.0, global_wait, stranger_wait)

    def flush_if_due(self, now: float) -> Optional[Dict[str, Any]]:
        """Return a new state.json snapshot if dirty and rate limits allow writing at `now`."""
        if not self.owner_dirty and not self.stranger_dirty:
            return None

        if (
            self.last_global_write_ts is not None
            and (now - self.last_global_write_ts) < self.global_write_interval_sec
        ):
            return None

        can_publish_stranger = self.stranger_dirty and (
            self.last_stranger_write_ts is None
            or (now - self.last_stranger_write_ts) >= self.stranger_write_interval_sec
        )

        if not self.owner_dirty and not can_publish_stranger:
            return None

        if self.owner_dirty:
            self.owner_dirty = False

        if can_publish_stranger:
            self.published_stranger_seq = self._pending_stranger_seq
            self.published_stranger_last_ts = self._pending_stranger_last_ts
            self.stranger_dirty = False
            self.last_stranger_write_ts = now

        self.last_global_write_ts = now
        self.updated_at = now
        return self.build_public_state(now)

    def record_incoming(self, thread_id: str, now: float) -> Dict[str, Any]:
        """Process one incoming message event and return the handling decision + optional snapshot."""
        tid = thread_id.strip()
        if not tid:
            return {"role": "invalid", "action": "ignored", "state_to_write": None, "flood_alert": False}

        is_owner = tid == self.owner_wxid

        if not (is_owner and self.owner_exempt_flood):
            if tid in self.flooded_threads:
                self.flood_dropped_events += 1
                return {
                    "role": "owner" if is_owner else "stranger",
                    "action": "dropped_flooded",
                    "state_to_write": None,
                    "flood_alert": False,
                }

            if len(self._thread_windows) > 1024:
                self._prune_windows(now)

            dq = self._thread_windows.get(tid)
            if dq is None:
                dq = deque()
                self._thread_windows[tid] = dq

            cutoff = now - self.flood_window_sec
            while dq and dq[0] <= cutoff:
                dq.popleft()
            dq.append(now)

            if len(dq) > self.flood_limit_per_min:
                self.flooded_threads.add(tid)
                self._thread_windows.pop(tid, None)
                self.flood_dropped_events += 1
                self.last_flood_ts = now

                should_alert = False
                if self.flood_alert_cooldown_sec > 0 and (
                    self.last_flood_alert_ts is None
                    or (now - self.last_flood_alert_ts) >= self.flood_alert_cooldown_sec
                ):
                    self.last_flood_alert_ts = now
                    should_alert = True

                return {
                    "role": "owner" if is_owner else "stranger",
                    "action": "marked_flooded",
                    "state_to_write": None,
                    "flood_alert": should_alert,
                }

        if is_owner:
            self.owner_seq += 1
            self.owner_last_ts = now
            self.owner_dirty = True
            snapshot = self.flush_if_due(now)
            return {
                "role": "owner",
                "action": "owner_updated",
                "state_to_write": snapshot,
                "flood_alert": False,
            }

        self._pending_stranger_seq += 1
        self._pending_stranger_last_ts = now
        self.stranger_dirty = True
        snapshot = self.flush_if_due(now)
        return {
            "role": "stranger",
            "action": "stranger_updated",
            "state_to_write": snapshot,
            "flood_alert": False,
        }


def send_owner_flood_alert(
    *,
    wx_bin: str,
    wx_data_dir: str,
    wx_account: str,
    owner_wxid: str,
    masked_thread: str,
    flood_limit_per_min: int,
    flooded_total: int,
) -> int:
    """Notify the owner in WeChat when a thread crosses the flood threshold (never replies to strangers)."""
    alert_text = (
        f"[WeChatLink Flood Guard] 检测到单会话 >{flood_limit_per_min} 条/分钟异常洪水 "
        f"({masked_thread})，已标记 flooded 并停止为其更新状态（当前累计封禁 {flooded_total} 个会话）。"
    )
    res = subprocess.run(
        [
            wx_bin,
            "--data-dir",
            wx_data_dir,
            "--account",
            wx_account,
            "messages",
            "send",
            owner_wxid,
            "--text",
            alert_text,
        ],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    return res.returncode


def run_watcher_stream(
    lines: Iterable[str],
    *,
    engine: AlarmStateEngine,
    state_file: str,
    state_mode: int = 0o640,
    now_fn: Callable[[], float] = time.time,
    on_flood_alert: Optional[Callable[[str, int], None]] = None,
    enable_background_flusher: bool = True,
) -> None:
    """Consume JSONL lines from `wx events watch --json` (or --stdin) and maintain state.json."""
    lock = threading.Lock()
    wake_cond = threading.Condition(lock)
    stopped = False

    def write_snapshot(snapshot: Dict[str, Any]) -> None:
        atomic_write_json(state_file, snapshot, mode=state_mode)

    def flusher_loop() -> None:
        while True:
            with wake_cond:
                if stopped:
                    return
                delay = engine.next_flush_delay(now_fn())
                if delay is None:
                    wake_cond.wait()
                    continue
                if delay > 0:
                    wake_cond.wait(timeout=delay)
                    continue
                snapshot = engine.flush_if_due(now_fn())
            if snapshot is not None:
                write_snapshot(snapshot)

    flusher_thread: Optional[threading.Thread] = None
    if enable_background_flusher:
        flusher_thread = threading.Thread(target=flusher_loop, name="state-flusher", daemon=True)
        flusher_thread.start()

    try:
        for raw_line in lines:
            line = raw_line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue

            for item in extract_incoming_events(ev):
                tid = item["thread_id"]
                masked = mask_thread_id(tid)
                now = now_fn()
                with wake_cond:
                    outcome = engine.record_incoming(tid, now)
                    snapshot = outcome["state_to_write"]
                    flooded_total = engine._base_flooded_count + len(engine.flooded_threads)
                    wake_cond.notify_all()

                if snapshot is not None:
                    write_snapshot(snapshot)

                print(
                    f"[alarm-watcher] role={outcome['role']} thread={masked} "
                    f"action={outcome['action']} wrote={snapshot is not None}",
                    flush=True,
                )

                if outcome["flood_alert"] and on_flood_alert is not None:
                    try:
                        on_flood_alert(masked, flooded_total)
                    except Exception as exc:
                        print(f"[alarm-watcher] flood alert warning: {exc}", file=sys.stderr, flush=True)
    finally:
        with wake_cond:
            stopped = True
            wake_cond.notify_all()
        if flusher_thread is not None:
            flusher_thread.join(timeout=2.0)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Event-chain state.json watcher for Mode B daemon hosts (no auto-ack)."
    )
    parser.add_argument(
        "--stdin",
        action="store_true",
        help="Read JSONL events from stdin instead of spawning `wx events watch` (useful for testing/piping).",
    )
    parser.add_argument(
        "--init-state",
        action="store_true",
        help="Write an initial state.json immediately on startup if one does not exist.",
    )
    args = parser.parse_args(argv)

    owner_wxid = os.environ.get("OWNER_WXID", "").strip()
    if not owner_wxid:
        sys.exit("OWNER_WXID is required (owner identity by account ID, never nickname)")

    wx_bin = os.environ.get("WX_BIN", "/root/agent-wechat/bin/wx").strip()
    wx_data_dir = os.environ.get("WX_DATA_DIR", "/root/agent-wechat/data").strip()
    wx_account = os.environ.get("WX_ACCOUNT", "default").strip() or "default"

    default_parent = os.path.dirname(os.path.abspath(wx_data_dir))
    state_file = os.environ.get(
        "STATE_FILE", os.path.join(default_parent, "state", "state.json")
    ).strip()
    cursor_file = os.environ.get(
        "WX_CURSOR_FILE", os.path.join(default_parent, "alarm-cursor.txt")
    ).strip()
    state_mode = _env_octal_mode("STATE_FILE_MODE", 0o640)

    flood_limit = _env_int("FLOOD_LIMIT_PER_MIN", 30)
    flood_window = _env_float("FLOOD_WINDOW_SEC", 60.0)
    global_write_interval = _env_float("GLOBAL_WRITE_INTERVAL_SEC", 1.0)
    stranger_write_interval = _env_float("STRANGER_WRITE_INTERVAL_SEC", 60.0)
    flood_alert_enabled = _env_bool("FLOOD_ALERT_ENABLED", True)
    flood_alert_cooldown = _env_float("FLOOD_ALERT_COOLDOWN_SEC", 600.0)
    owner_exempt_flood = _env_bool("OWNER_EXEMPT_FLOOD", True)

    existing = load_existing_state(state_file)
    engine = AlarmStateEngine(
        owner_wxid,
        flood_limit_per_min=flood_limit,
        flood_window_sec=flood_window,
        global_write_interval_sec=global_write_interval,
        stranger_write_interval_sec=stranger_write_interval,
        flood_alert_cooldown_sec=flood_alert_cooldown if flood_alert_enabled else 0.0,
        owner_exempt_flood=owner_exempt_flood,
        initial_state=existing,
    )

    if args.init_state and existing is None:
        atomic_write_json(state_file, engine.build_public_state(time.time()), mode=state_mode)

    def handle_flood_alert(masked_thread: str, flooded_total: int) -> None:
        if not flood_alert_enabled or args.stdin:
            return
        rc = send_owner_flood_alert(
            wx_bin=wx_bin,
            wx_data_dir=wx_data_dir,
            wx_account=wx_account,
            owner_wxid=owner_wxid,
            masked_thread=masked_thread,
            flood_limit_per_min=flood_limit,
            flooded_total=flooded_total,
        )
        print(f"[alarm-watcher] owner flood alert sent rc={rc}", flush=True)

    if args.stdin:
        run_watcher_stream(
            sys.stdin,
            engine=engine,
            state_file=state_file,
            state_mode=state_mode,
            on_flood_alert=handle_flood_alert,
            enable_background_flusher=False,
        )
        return 0

    os.makedirs(os.path.dirname(os.path.abspath(cursor_file)), exist_ok=True)
    proc = subprocess.Popen(
        [
            wx_bin,
            "--json",
            "--data-dir",
            wx_data_dir,
            "--account",
            wx_account,
            "events",
            "watch",
            "--cursor-file",
            cursor_file,
        ],
        stdout=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    assert proc.stdout is not None
    try:
        run_watcher_stream(
            proc.stdout,
            engine=engine,
            state_file=state_file,
            state_mode=state_mode,
            on_flood_alert=handle_flood_alert,
            enable_background_flusher=True,
        )
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

    return proc.returncode or 0


if __name__ == "__main__":
    raise SystemExit(main())
