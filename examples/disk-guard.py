#!/usr/bin/env python3
"""Disk & attachment storage guard for Mode B daemon hosts (run every 10 min via systemd timer).

Live-tested policy:
  - Incoming small attachments/images are saved by the daemon under WX_DATA_DIR
    (large files are not auto-downloaded by the daemon itself).
  - Run every 10 minutes:
      1. Optional safe media cache cleanup: ONLY if MEDIA_CLEANUP_DIR and
         MEDIA_RETENTION_DAYS > 0 are explicitly configured (never deletes `.db`,
         `.sqlite*`, or `.json` state files, and refuses to target WX_DATA_DIR root).
      2. Measure WX_DATA_DIR total size and filesystem usage %.
      3. If WX_DATA_DIR > MAX_DATA_GB (default 2.0 GB) OR disk usage > MAX_DISK_PERCENT
         (default 85.0%), send a WeChat alert to OWNER_WXID via `wx messages send`,
         throttled by ALERT_COOLDOWN_SEC (default 3600s) persisted in a 0600 state file
         so alerts never spam the owner.

Zero third-party dependencies (Python 3.9+ standard library only).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple

PROTECTED_SUFFIXES = (
    ".db",
    ".sqlite",
    ".sqlite3",
    ".db-wal",
    ".db-shm",
    ".wal",
    ".shm",
    ".json",
    ".toml",
    ".yaml",
    ".yml",
    ".key",
    ".pem",
)

BYTES_PER_GB = 1024 ** 3


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    val = float(raw)
    if val < 0:
        raise ValueError(f"{name} must be >= 0 (got {raw!r})")
    return val


def atomic_write_state(path: str, data: Dict[str, Any]) -> None:
    abs_path = os.path.abspath(path)
    parent = os.path.dirname(abs_path)
    os.makedirs(parent, exist_ok=True)
    payload = (json.dumps(data, indent=2) + "\n").encode("utf-8")
    fd, tmp_path = tempfile.mkstemp(prefix=".disk-guard.", suffix=".tmp", dir=parent)
    try:
        with os.fdopen(fd, "wb") as fp:
            fp.write(payload)
            fp.flush()
            os.fsync(fp.fileno())
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, abs_path)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def read_guard_state(path: str) -> Dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as fp:
            parsed = json.load(fp)
        return parsed if isinstance(parsed, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def compute_dir_size_bytes(root_dir: str) -> int:
    """Sum file sizes under root_dir without following symlinks."""
    total = 0
    if not os.path.exists(root_dir):
        return 0
    for dirpath, _dirnames, filenames in os.walk(root_dir, followlinks=False):
        for fname in filenames:
            fpath = os.path.join(dirpath, fname)
            try:
                if not os.path.islink(fpath):
                    total += os.path.getsize(fpath)
            except OSError:
                continue
    return total


def cleanup_old_media(
    media_dir: str,
    *,
    data_dir: str,
    retention_days: float,
    now: float,
    dry_run: bool = False,
) -> Tuple[int, int]:
    """Safely delete expired cached media files inside an explicit media subdirectory."""
    if not media_dir or retention_days <= 0:
        return (0, 0)

    real_media = os.path.realpath(media_dir)
    real_data = os.path.realpath(data_dir)
    if real_media == real_data or real_media == "/":
        raise ValueError(
            "MEDIA_CLEANUP_DIR must be a dedicated media subdirectory, never WX_DATA_DIR root or /"
        )
    if not os.path.isdir(real_media):
        return (0, 0)

    cutoff = now - (retention_days * 86400.0)
    removed_files = 0
    freed_bytes = 0

    for dirpath, _dirnames, filenames in os.walk(real_media, followlinks=False):
        for fname in filenames:
            lower = fname.lower()
            if lower.endswith(PROTECTED_SUFFIXES):
                continue
            fpath = os.path.join(dirpath, fname)
            try:
                if os.path.islink(fpath):
                    continue
                st = os.stat(fpath)
                if st.st_mtime < cutoff:
                    if not dry_run:
                        os.unlink(fpath)
                    removed_files += 1
                    freed_bytes += st.st_size
            except OSError:
                continue

    return (removed_files, freed_bytes)


def evaluate_disk_guard(
    *,
    data_bytes: int,
    disk_used_percent: float,
    max_data_gb: float = 2.0,
    max_disk_percent: float = 85.0,
    alert_cooldown_sec: float = 3600.0,
    prev_state: Optional[Dict[str, Any]] = None,
    now: float,
) -> Dict[str, Any]:
    """Pure threshold & alert-cooldown evaluation."""
    data_gb = data_bytes / BYTES_PER_GB
    reasons: List[str] = []
    if data_gb > max_data_gb:
        reasons.append(f"数据目录 {data_gb:.2f}GB > {max_data_gb:.2f}GB")
    if disk_used_percent > max_disk_percent:
        reasons.append(f"磁盘使用率 {disk_used_percent:.1f}% > {max_disk_percent:.1f}%")

    breached = len(reasons) > 0
    last_alert_ts_raw = (prev_state or {}).get("last_alert_ts")
    last_alert_ts = float(last_alert_ts_raw) if isinstance(last_alert_ts_raw, (int, float)) else None

    cooldown_active = (
        breached
        and last_alert_ts is not None
        and (now - last_alert_ts) < alert_cooldown_sec
    )
    should_alert = breached and not cooldown_active

    next_state: Dict[str, Any] = {
        "checked_at": round(now, 3),
        "breached": breached,
        "data_gb": round(data_gb, 4),
        "disk_percent": round(disk_used_percent, 2),
        "last_alert_ts": round(now, 3) if should_alert else last_alert_ts,
    }

    return {
        "breached": breached,
        "should_alert": should_alert,
        "cooldown_active": cooldown_active,
        "data_gb": data_gb,
        "disk_percent": disk_used_percent,
        "reasons": reasons,
        "next_state": next_state,
    }


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Check daemon data dir (>2GB) & disk (>85%) usage and send rate-limited WeChat alerts."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Evaluate thresholds and print JSON report without calling `wx messages send` or deleting files.",
    )
    args = parser.parse_args(argv)

    wx_bin = os.environ.get("WX_BIN", "/root/agent-wechat/bin/wx").strip()
    wx_data_dir = os.environ.get("WX_DATA_DIR", "/root/agent-wechat/data").strip()
    wx_account = os.environ.get("WX_ACCOUNT", "default").strip() or "default"
    owner_wxid = os.environ.get("OWNER_WXID", "").strip()

    if not owner_wxid and not args.dry_run:
        sys.exit("OWNER_WXID is required unless --dry-run is set")

    max_data_gb = _env_float("MAX_DATA_GB", 2.0)
    max_disk_percent = _env_float("MAX_DISK_PERCENT", 85.0)
    alert_cooldown_sec = _env_float("ALERT_COOLDOWN_SEC", 3600.0)
    default_parent = os.path.dirname(os.path.abspath(wx_data_dir))
    guard_state_file = os.environ.get(
        "DISK_GUARD_STATE_FILE", os.path.join(default_parent, "disk-guard-state.json")
    ).strip()

    media_cleanup_dir = os.environ.get("MEDIA_CLEANUP_DIR", "").strip()
    media_retention_days = _env_float("MEDIA_RETENTION_DAYS", 0.0)

    now = time.time()
    cleaned_files = 0
    freed_bytes = 0
    if media_cleanup_dir and media_retention_days > 0:
        cleaned_files, freed_bytes = cleanup_old_media(
            media_cleanup_dir,
            data_dir=wx_data_dir,
            retention_days=media_retention_days,
            now=now,
            dry_run=args.dry_run,
        )

    probe_path = wx_data_dir if os.path.exists(wx_data_dir) else default_parent
    usage = shutil.disk_usage(probe_path)
    disk_percent = (usage.used / usage.total * 100.0) if usage.total > 0 else 0.0
    data_bytes = compute_dir_size_bytes(wx_data_dir)

    prev_state = read_guard_state(guard_state_file)
    decision = evaluate_disk_guard(
        data_bytes=data_bytes,
        disk_used_percent=disk_percent,
        max_data_gb=max_data_gb,
        max_disk_percent=max_disk_percent,
        alert_cooldown_sec=alert_cooldown_sec,
        prev_state=prev_state,
        now=now,
    )

    send_rc: Optional[int] = None
    if decision["should_alert"] and not args.dry_run:
        reason_str = "；".join(decision["reasons"])
        msg = (
            f"[WeChatLink Disk Guard] 存储告警：{reason_str}。"
            f"请检查附件缓存目录或清理旧媒体文件（告警冷却 {int(alert_cooldown_sec)}s）。"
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
                msg,
            ],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        send_rc = res.returncode
        if send_rc != 0:
            # Do not advance last_alert_ts if sending the alert failed
            decision["next_state"]["last_alert_ts"] = prev_state.get("last_alert_ts")

    if not args.dry_run:
        atomic_write_state(guard_state_file, decision["next_state"])

    summary = {
        "ok": True,
        "dry_run": args.dry_run,
        "breached": decision["breached"],
        "should_alert": decision["should_alert"],
        "cooldown_active": decision["cooldown_active"],
        "data_gb": round(decision["data_gb"], 4),
        "disk_percent": round(decision["disk_percent"], 2),
        "cleaned_files": cleaned_files,
        "freed_bytes": freed_bytes,
        "send_rc": send_rc,
    }
    print(json.dumps(summary, ensure_ascii=False), flush=True)
    return 0 if (send_rc in (None, 0)) else 1


if __name__ == "__main__":
    raise SystemExit(main())
