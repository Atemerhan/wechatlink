# Instant Alarm Watcher（秒回警报 = 事件链唤醒）/ VPS 体验优化

> 适用：B 模式 daemon 跑在 VPS / 常开主机上、agent 在别处轮询的用户。
> 注意：「秒回警报」指事件链唤醒 agent 本人快速正式回复，**不是**自动发一句「收到」——自动确认消息体感很差，已实测否决。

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

## 进阶：事件链唤醒 agent（连串触发）+ 防垃圾洪水

秒回确认之外，正式回复也不该等定时闹钟。实测可行的连串链路：

```
微信消息 → daemon 事件流 → VPS watcher 写 state.json（owner/stranger 最新时间）
→ agent 侧每 5 秒轻量读 state（HTTP GET，几百字节）→ 变化即唤醒 agent
→ agent 拉消息、正式回复
```

- Agent 侧轮询的只是静态小文件，不烧 token；唤醒是事件驱动的，
  体感延迟约 5 秒 + agent 处理时间。
- 没有域名时可用 `sslip.io` 类通配 DNS 把 IP 变成主机名
  （部分出口代理只放行域名、不放行裸 IP）。
- state 端点只暴露时间戳与计数，不暴露消息内容；建议加随机路径/token。

### 防别人塞垃圾卡爆 VPS

陌生人洪水攻击的放大点有三个：daemon 存储、watcher 写入、agent 唤醒。
逐层限流：

| 层 | 策略 |
|---|---|
| 秒回 ack | 只对主人，冷却 90 秒；陌生人永不 ack |
| state 写入 | 全局 ≤1 次/秒；陌生人聚合 ≤1 次/60 秒 |
| 洪水识别 | 单会话 >30 条/分钟标记 flooded，停止为其更新状态并告警主人 |
| agent 唤醒 | 主人消息立即唤醒；陌生人聚合唤醒 ≤1 次/10 分钟 |
| 回复 | 陌生人 report-first，洪水期间绝不自动回复（避免被当放大器/封号） |
| 附件/磁盘 | 对方文件会下载到 daemon 数据目录；大文件不自动下载、定期清理旧媒体、磁盘用量告警，防大文件塞满盘 |

这样垃圾消息最多占 daemon 本地存储，烧不到 agent token，
也拖不垮 watcher；主人通道始终优先、始终秒级。
