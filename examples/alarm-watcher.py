#!/usr/bin/env python3
"""Instant alarm watcher for agent-wechat daemon users (VPS / always-on host).

Problem: an agent that polls the daemon every minute feels slow. The owner
sends a message and hears nothing for up to a minute.

Fix: stream `wx events watch` on the same host as the daemon. The moment an
incoming message from the owner lands, send an instant ack ("👀 收到，马上回你")
within seconds. The agent's real reply follows through its normal loop.
Strangers never trigger the ack — they stay report-first (owner gate).

Usage:
  OWNER_WXID=wxid_xxx python3 alarm-watcher.py
Env:
  WX_BIN       path to wx binary        (default /root/agent-wechat/bin/wx)
  WX_DATA_DIR  daemon data dir          (default /root/agent-wechat/data)
  WX_ACCOUNT   account slot             (default max)
  OWNER_WXID   owner's wxid (required; identity by account id, not nickname)
  ACK_TEXT     ack message              (default 👀 收到，马上回你)
  ACK_COOLDOWN seconds between acks     (default 90)
"""
import json, os, subprocess, sys, time

BIN = os.environ.get("WX_BIN", "/root/agent-wechat/bin/wx")
DATA = os.environ.get("WX_DATA_DIR", "/root/agent-wechat/data")
ACCOUNT = os.environ.get("WX_ACCOUNT", "max")
OWNER = os.environ.get("OWNER_WXID", "")
ACK = os.environ.get("ACK_TEXT", "👀 收到，马上回你")
COOLDOWN = float(os.environ.get("ACK_COOLDOWN", "90"))
if not OWNER:
    sys.exit("OWNER_WXID is required (owner identity by account id, never nickname)")

last_ack = 0.0
proc = subprocess.Popen(
    [BIN, "--json", "--data-dir", DATA, "--account", ACCOUNT, "events", "watch",
     "--cursor-file", os.path.join(os.path.dirname(DATA), "alarm-cursor.txt")],
    stdout=subprocess.PIPE, text=True, bufsize=1)

for line in proc.stdout:
    line = line.strip()
    if not line:
        continue
    try:
        ev = json.loads(line)
    except json.JSONDecodeError:
        continue
    for item in ev.get("items", [ev]) if isinstance(ev, dict) else []:
        if item.get("kind") != "message.committed":
            continue
        d = item.get("data", {})
        if d.get("direction") != "incoming":
            continue
        thread = d.get("threadId", "")
        print(f"incoming from {thread} at {item.get('createdAt')}", flush=True)
        if thread == OWNER and time.time() - last_ack > COOLDOWN:
            last_ack = time.time()
            r = subprocess.run(
                [BIN, "--data-dir", DATA, "--account", ACCOUNT, "messages", "send",
                 OWNER, "--text", ACK],
                capture_output=True, text=True, timeout=30)
            print(f"ack rc={r.returncode}", flush=True)
