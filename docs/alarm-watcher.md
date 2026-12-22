# Instant Alarm Watcher（秒回警报）/ VPS 体验优化

> 适用：B 模式 daemon 跑在 VPS / 常开主机上、agent 在别处轮询的用户。

## 痛点

Agent 每分钟轮询一次 daemon，主人发了消息要等近一分钟才有动静，
体感像「不稳定、没人理」。轮询再加密也治标不治本，还费 token。

## 方案：事件流警报 + 秒回确认

Daemon 本身有事件流（`wx events watch`）。在 daemon 同机常驻一个
极轻的 watcher（`examples/alarm-watcher.py`，零依赖 Python）：

1. 实时读事件流，`message.committed` + `direction=incoming` 即触发；
2. 发件人是主人（按 wxid 认，不认昵称）→ 几秒内自动回一句
   「👀 收到，马上回你」，证明 agent 已看见；
3. Agent 的正式回复走原有轮询/循环随后到达；
4. 陌生人永不触发秒回，继续 report-first 主人门禁；
5. 秒回带冷却（默认 90 秒一条），连发消息不刷屏。

效果：主人侧体感从「等一分钟」变成「秒回 + 随后正式答复」，
且不增加 agent 轮询频率、不烧 token。

## 部署（systemd）

```bash
cp examples/alarm-watcher.py /root/agent-wechat/
cat > /etc/systemd/system/wechat-alarm.service <<'EOF'
[Unit]
Description=WeChat instant alarm watcher
After=network.target
[Service]
Environment=HOME=/root
Environment=OWNER_WXID=wxid_你的主人账号ID
ExecStart=/usr/bin/python3 /root/agent-wechat/alarm-watcher.py
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now wechat-alarm
```

注意 `Environment=HOME=/root` 不能省：systemd 服务默认无 HOME，
daemon CLI 会报 `client configuration location unavailable`。

## 配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `OWNER_WXID` | 必填 | 主人 wxid，身份认账号 ID 不认昵称 |
| `WX_BIN` | `/root/agent-wechat/bin/wx` | daemon 二进制路径 |
| `WX_DATA_DIR` | `/root/agent-wechat/data` | daemon 数据目录 |
| `WX_ACCOUNT` | `max` | 账号槽 |
| `ACK_TEXT` | `👀 收到，马上回你` | 秒回文案 |
| `ACK_COOLDOWN` | `90` | 秒回冷却秒数 |

## 边界

- 秒回只是确认收到，不代替正式回复；不要把业务逻辑塞进 watcher。
- 只对主人秒回。给陌生人秒回等于绕过主人门禁。
- 游标文件 `alarm-cursor.txt` 保证重启不重复触发旧消息。
