# 事件链唤醒（秒回警报）与防洪磁盘守护（Mode B VPS 实测方案）

> **适用场景**：模式 B（常驻 daemon 跑在 VPS / NAS / 家中常驻主机，AI Agent 在本地电脑或云端宿主按需唤醒处理消息）。
> **核心原则**：「秒回警报」= **事件链秒级唤醒 Agent 本人快速给出正式回复**。

## 为什么不用「自动发收到 ack」

早期粗写方案曾尝试在收到消息时由脚本自动秒回一句确认语，**经实测已明确否决并从代码中移除**：自动确认消息体感很差，只是没有信息量的伪响应，既不缩短真正正式答复的等待时间，还会打断多轮对话上下文；若误配给陌生人更会绕过 `report-first` 主人门禁甚至沦为垃圾消息放大器。正确做法是用极轻量的事件链直接唤醒 Agent 本人快速完成正式回复。

---

## 1. 事件链架构原理

传统定时巡检（例如每分钟唤醒一次 Agent 调 CLI 拉消息）在空闲时要么慢（主人发消息干等近一分钟）、要么高频拉起烧 Token。实测定版的**事件链唤醒链路**将「空闲监听」与「Agent 推理」彻底解耦：

```mermaid
flowchart LR
    WX["微信入站消息"] --> Daemon["VPS daemon 事件流\n(wx events watch --json)"]
    Daemon --> Watcher["同机 alarm-watcher.py\n洪水熔断 + 写入限流 + 原子写"]
    Watcher --> State["只读脱敏 state.json\n(仅含时间戳与计数 · 零正文/零 wxid)"]
    State -->|"每 5 秒轻量读取 (HTTP GET / 304)\n空闲 0 Token 消耗"| Poller["Agent 侧 state-poller.mjs\n主人立即唤醒 · 陌生人 <=1次/10分钟"]
    Poller -->|"变化触发唤醒"| Agent["唤醒 Agent 本人\n拉取未读 -> Owner Gate -> 正式回复/汇报"]
```

### 脱敏 `state.json` 数据形状

`examples/alarm-watcher.py` 通过同目录临时文件 + `fsync` + `os.replace` 原子更新 `state.json`。文件**只含时间戳与计数，绝不包含任何消息正文、昵称或真实 `wxid`**：

```json
{
  "schema_version": 1,
  "updated_at": 1766430005.12,
  "owner": {
    "seq": 18,
    "last_ts": 1766430005.12
  },
  "stranger": {
    "seq": 42,
    "last_ts": 1766429940.08,
    "active_threads_1m": 1
  },
  "flood": {
    "flooded_threads": 1,
    "dropped_events": 64,
    "last_flood_ts": 1766429810.55
  }
}
```

- **主人通道优先**：匹配 `OWNER_WXID`（严格按账号 ID 匹配，绝不按微信昵称猜测）的入站消息立即递增 `owner.seq` 并落盘；Agent 侧轮询器检测到 `owner.seq` 或 `owner.last_ts` 增长后**立即唤醒**。
- **陌生人通道隔离与聚合**：非主人会话先经洪水检测，未超限的更新在 watcher 侧最多每 60 秒聚合落盘一次，在 Agent 侧最多每 10 分钟唤醒一次，且进入 Agent 后严格走 Owner Gate `report-first`（先在微信内向主人汇报请示，**陌生人永不自动回复**）。

---

## 2. 延迟预算拆解与优化指南

**VPS 实测基线**：事件链从消息入站到**唤醒 Agent 约 1 秒**，到**发出正式回复约 1 分钟**（耗时大头在唤醒后的拉取与大模型推理/工具调用，而非唤醒链路本身）。

下表将端到端全链路拆解为 7 段，列出每段典型耗时与可调优化项：

| 链路阶段 | 典型 / 实测耗时 | 耗时来源与瓶颈说明 | 可调参数 / 优化手段 |
| --- | --- | --- | --- |
| **1. 事件捕获**<br>(`daemon → wx events watch`) | `< 0.2s` | daemon 提交入站消息并向标准输出推流一行 JSON | 与 daemon 同机部署；保持行缓冲流式订阅（`bufsize=1`），不用定时 cron 拉事件 |
| **2. 状态落盘**<br>(`watcher → state.json`) | `< 10ms`（空闲）<br>突发 `≤ 1.0s` | 主人消息绕过陌生人 60s 聚合窗口立即原子写；仅在 1 秒内刚写过盘时等待全局门限到期自动补刷 | `GLOBAL_WRITE_INTERVAL_SEC`（默认 `1.0` 秒）；`state.json` 放在本地 SSD 文件系统 |
| **3. 轮询间隔**<br>(`state.json → poller`) | `0 ~ 5s`<br>（实测唤醒约 `1s`） | Agent 侧每 5 秒请求一次几百字节 JSON（支持 `ETag` / `304 Not Modified`，零 Token） | `STATE_POLL_INTERVAL_SEC`（默认 `5` 秒；同机或内网可设为 `1 ~ 2` 秒，公网 HTTPS `2 ~ 5` 秒皆宜） |
| **4. 唤醒触发**<br>(`poller → Agent 运行时`) | `0.1 ~ 1.5s` | 拉起巡检脚本或唤醒常驻 Agent 会话 | 优先通知**常驻热进程**或轻量脚本，避免每次唤醒都冷启动重型容器或重读超长历史会话 |
| **5. 消息拉取**<br>(`Agent → daemon 拉取未读`) | `0.2 ~ 3s` | 跨网 SSH / HTTP 调用 daemon 拉取增量消息 | 复用长连接（SSH `ControlPersist` 或持久 HTTPS 连接）；按游标单次批量拉取增量，避免逐会话串行调用 CLI |
| **6. 回复生成**<br>(`LLM 推理 + 工具调用`) | `10 ~ 45s+`<br>（**约 1 分钟主瓶颈**） | 大模型深度思考（thinking tokens）、过长上下文或串行多轮工具调用 | ① 日常短对话选低延迟模型档位或限制 thinking 预算；<br>② 裁剪传入模型的聊天历史窗口与精简 System Prompt；<br>③ 将「拉取未读 + 门禁判定」前置在脚本一次完成，减少模型多轮工具往返 |
| **7. 发送回复**<br>(`Agent → daemon 发送`) | `0.3 ~ 2s` | 调用 daemon 发送接口回写微信消息 | 直接携带目标会话 ID 单次发送，省去发送前多余的会话列表查询 |

---

## 3. 防垃圾洪水与多层限流表

当陌生人恶意刷屏或群发塞垃圾时，系统放大点有三个：**daemon 本地存储、watcher 磁盘写放大、Agent 唤醒烧 Token**。本方案在每一层独立设卡：

| 防护层 | 实测策略与阈值 | 对应实现 / 配置项 |
| --- | --- | --- |
| **1. 单会话洪水熔断** | 单非主人会话滑动 60 秒内 **`> 30` 条/分钟**即标记为 `flooded`，**立即停止为其更新 `state.json`**，后续消息直接丢弃计数（`flood.dropped_events`）；首次熔断时可向主人发一条微信告警（告警本身默认 10 分钟冷却防刷） | `alarm-watcher.py`：`FLOOD_LIMIT_PER_MIN=30`、`FLOOD_WINDOW_SEC=60`、`FLOOD_ALERT_COOLDOWN_SEC=600` |
| **2. `state.json` 写入限流** | **全局写入 `≤ 1` 次/秒**；**陌生人聚合写入 `≤ 1` 次/60 秒**；主人消息拥有最高优先级（不受陌生人 60 秒窗口阻塞） | `alarm-watcher.py`：`GLOBAL_WRITE_INTERVAL_SEC=1`、`STRANGER_WRITE_INTERVAL_SEC=60` |
| **3. Agent 唤醒限流** | **主人通道优先、立即唤醒**；**陌生人聚合唤醒 `≤ 1` 次/10 分钟**（中间多次陌生人更新自动合并为 10 分钟窗口到期后的一次聚合汇报唤醒） | `state-poller.mjs`：`STRANGER_WAKE_INTERVAL_SEC=600` |
| **4. 回复与门禁策略** | 陌生人**永不自动回复**，一律走 Owner Gate `report-first` 先找主人汇报请示；洪水期间绝不向对方回任何消息（防止沦为放大器或触发风控封号）；无任何自动 ack | `src/owner-gate.js`（详见 [docs/owner-gate.md](owner-gate.md)） |
| **5. 附件与磁盘守卫** | 大文件由 daemon 侧边界默认不自动下载；定期清理独立缓存媒体子目录；每 **10 分钟**巡检，数据目录 **`> 2 GB`** 或磁盘 **`> 85%`** 时限频微信告警主人 | `disk-guard.py` + `wechat-disk-guard.timer` |

---

## 4. 附件与磁盘容量防护（边界与实测方案）

### 4.1 明确 daemon 与 watcher 的职责边界

- **daemon 侧行为边界**：对方发来的普通图片与小附件会由 daemon 自动下载到 `WX_DATA_DIR` 数据目录；**「大文件不自动下载」是 daemon 侧自身的行为边界**。
- **watcher 能做与不能做的事**：
  - `alarm-watcher.py` 只消费 `wx events watch` JSON 事件流并写计数状态，**不能**拦截或取消 daemon 已经执行的附件落盘，也**不读取**任何媒体文件内容。
  - watcher + `examples/disk-guard.py` 能做的是：**限流阻断附件刷屏唤醒 Agent**、**按保留天数清理独立媒体缓存子目录**，以及**在磁盘被小附件慢慢填满前及时向主人发出限频微信告警**。

### 4.2 实测磁盘告警与旧媒体清理方案（`examples/disk-guard.py`）

1. **每 10 分钟定时检查**（由 systemd `wechat-disk-guard.timer` 驱动）。
2. **双阈值告警**：当 `WX_DATA_DIR` 累计体积 **`> 2.0 GB`**（`MAX_DATA_GB=2.0`）**或**所在分区磁盘使用率 **`> 85%`**（`MAX_DISK_PERCENT=85.0`）时，调用 daemon 向 `OWNER_WXID` 发送微信存储告警。
3. **告警限频防刷**：本地 `0600` 状态文件（`DISK_GUARD_STATE_FILE`）记录上次告警时间戳，默认 **`ALERT_COOLDOWN_SEC=3600`（1 小时）** 内不重复发送相同越界告警，防止每 10 分钟刷屏主人微信。
4. **安全清理过期旧媒体（可选开启）**：
   - 仅当同时显式配置 `MEDIA_CLEANUP_DIR`（**必须是专门存放缓存附件的子目录**）与 `MEDIA_RETENTION_DAYS > 0` 时才执行过期文件清理。
   - 代码内置双重防误删保护：**拒绝**将 `MEDIA_CLEANUP_DIR` 设为 `WX_DATA_DIR` 根目录或 `/`，且**自动跳过** `.db`、`.sqlite`、`.sqlite3`、`.wal`、`.shm`、`.json`、`.key` 等数据库与登录会话状态文件。

---

## 5. 无域名 `sslip.io` 方案与网络暴露安全边界

当 Agent 运行在另一台机器或云端容器、需要跨网读取 VPS 上的 `state.json` 时：

1. **没有域名怎么办（`sslip.io` 通配 DNS）**：
   - 部分云端 Agent 宿主或企业出口代理**只放行域名、直接拦截裸 IP**。
   - 在没有自备域名时，可使用 `sslip.io` 等免费通配 DNS 服务把公网 IP 映射为域名（例如将文档示例 IP `203.0.113.10` 写作 `203-0-113-10.sslip.io`，实际部署时替换为你自己的 VPS 公网 IP）。
2. **`state.json` 最小暴露面与目录隔离**：
   - `state.json` 只暴露时间戳与序号计数，**不暴露任何聊天内容或联系人 `wxid`**。
   - **严禁**将整个 `WX_DATA_DIR` 挂载到 Web 服务器静态目录！务必把 `STATE_FILE` 输出到独立只读目录（例如 `/var/lib/wechat-alarm/public/<随机高熵路径>/state.json`），或在反向代理层校验 `Authorization: Bearer <STATE_BEARER_TOKEN>`。
3. **裸 IP / 明文 HTTP 的风险与 HTTPS 建议**：
   - **明文 HTTP（无论裸 IP 还是 `http://<ip>.sslip.io`）的风险**：
     - URL 中的随机路径与请求头中的 Bearer Token 在公网链路上明文裸奔，易被嗅探截获；
     - 攻击者可通过持续拉取或流量侧信道观察主人的收发消息作息节律；
     - 中间人可篡改返回的 `state.json`（伪造序号持续空唤醒 Agent，或冻结序号压制唤醒）。
   - **生产部署建议**：
     - 若走公网：使用 Caddy 或 Nginx 配合 `<YOUR-VPS-IP-DASHED>.sslip.io` 自动申请 Let's Encrypt 证书，**强制开启 HTTPS（TLS）**，并配置高熵随机路径或 Bearer 鉴权；
     - 若可控两端网络：优先走 **Tailscale / WireGuard / Cloudflare Tunnel** 私网传输，公网零端口暴露。

---

## 6. 环境变量配置总表

### 6.1 `examples/alarm-watcher.py`（VPS 事件链状态监视器）

| 环境变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `OWNER_WXID` | **必填** | 无 | 主人微信账号 ID（严格按账号 ID 识别主人，**绝不认昵称**） |
| `WX_BIN` | 否 | `/root/agent-wechat/bin/wx` | daemon CLI 二进制文件路径 |
| `WX_DATA_DIR` | 否 | `/root/agent-wechat/data` | daemon 数据目录 |
| `WX_ACCOUNT` | 否 | `default` | daemon 账号槽名称（请按实际槽位名覆盖） |
| `STATE_FILE` | 否 | `<dirname(WX_DATA_DIR)>/state/state.json` | 原子写入的脱敏 `state.json` 路径（建议置于 `WX_DATA_DIR` 之外的独立目录） |
| `STATE_FILE_MODE` | 否 | `0640` | `state.json` 八进制文件权限（由本地 Nginx/Caddy 读取时可设 `0644`） |
| `WX_CURSOR_FILE` | 否 | `<dirname(WX_DATA_DIR)>/alarm-cursor.txt` | `wx events watch` 持久化游标文件，保证重启不重放历史事件 |
| `FLOOD_LIMIT_PER_MIN` | 否 | `30` | 单非主人会话每窗口最大消息数，超过（`> 30`）即标记 `flooded` 并停止更新状态 |
| `FLOOD_WINDOW_SEC` | 否 | `60` | 洪水判定滑动时间窗口（秒） |
| `GLOBAL_WRITE_INTERVAL_SEC` | 否 | `1` | `state.json` 全局最小写入间隔秒数（保证全局 `≤ 1` 次/秒） |
| `STRANGER_WRITE_INTERVAL_SEC` | 否 | `60` | 陌生人聚合写入最小间隔秒数（保证陌生人写入 `≤ 1` 次/60 秒） |
| `FLOOD_ALERT_ENABLED` | 否 | `1` | 会话首次触发 `flooded` 时是否向主人发微信告警（`1` 开启，`0` 关闭） |
| `FLOOD_ALERT_COOLDOWN_SEC` | 否 | `600` | 主人洪水告警全局冷却秒数（默认 10 分钟最多告警 1 次防刷屏） |
| `OWNER_EXEMPT_FLOOD` | 否 | `1` | 主人自身账号是否免受洪水封禁（默认 `1`，确保主人紧急指令永不被锁死） |

### 6.2 `examples/disk-guard.py`（每 10 分钟磁盘与附件告警脚本）

| 环境变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `OWNER_WXID` | **必填**（`--dry-run` 除外） | 无 | 接收存储告警的主人微信账号 ID |
| `WX_BIN` | 否 | `/root/agent-wechat/bin/wx` | daemon CLI 二进制文件路径 |
| `WX_DATA_DIR` | 否 | `/root/agent-wechat/data` | 被统计容量与所在分区使用率的 daemon 数据目录 |
| `WX_ACCOUNT` | 否 | `default` | daemon 账号槽名称 |
| `MAX_DATA_GB` | 否 | `2.0` | 数据目录体积告警阈值（GB，`> 2.0` 触发告警） |
| `MAX_DISK_PERCENT` | 否 | `85.0` | 所在磁盘分区使用率告警阈值（%，`> 85.0` 触发告警） |
| `ALERT_COOLDOWN_SEC` | 否 | `3600` | 磁盘微信告警冷却秒数（默认 1 小时最多发 1 次告警防刷屏） |
| `DISK_GUARD_STATE_FILE` | 否 | `<dirname(WX_DATA_DIR)>/disk-guard-state.json` | 持久化上次告警时间的本地 `0600` 状态文件 |
| `MEDIA_CLEANUP_DIR` | 否 | `""`（不启用清理） | 显式指定的**独立媒体缓存子目录**（严禁填 `WX_DATA_DIR` 根目录） |
| `MEDIA_RETENTION_DAYS` | 否 | `0`（不启用清理） | 配合 `MEDIA_CLEANUP_DIR` 清理修改时间早于该天数的过期附件（自动跳过 `.db`/`.sqlite*`/`.json`） |

### 6.3 `examples/state-poller.mjs`（Agent 侧 5 秒轻量状态轮询器）

| 环境变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `STATE_URL` | 与 `STATE_FILE` 二选一**必填** | `""` | 远端 HTTPS `state.json` URL（如 `https://203-0-113-10.sslip.io/state/<RANDOM_TOKEN>/state.json`） |
| `STATE_FILE` | 与 `STATE_URL` 二选一**必填** | `""` | 同机部署时直接读取的本地 `state.json` 文件路径 |
| `STATE_BEARER_TOKEN` | 否 | `""` | 请求 `STATE_URL` 时附带的 `Authorization: Bearer <token>` 凭据 |
| `STATE_POLL_INTERVAL_SEC` | 否 | `5` | 轮询间隔秒数（默认 5 秒，支持 `ETag` / `If-Modified-Since` `304` 省流） |
| `STRANGER_WAKE_INTERVAL_SEC` | 否 | `600` | 陌生人聚合唤醒最小间隔秒数（默认 `600` 秒 = 10 分钟最多唤醒 1 次；主人消息始终立即唤醒） |
| `WAKE_INITIAL` | 否 | `0` | 启动首次读到非零 `seq` 时是否立即唤醒一次（默认 `0` 仅对启动后的新增消息唤醒） |

---

## 7. 部署实战（systemd + HTTPS 暴露 + Agent 侧 5 秒轮询）

仓库内已在 [examples/systemd/](../examples/systemd/) 提供可直接复制修改的单元模板：
- [wechat-alarm-watcher.service](../examples/systemd/wechat-alarm-watcher.service)
- [wechat-disk-guard.service](../examples/systemd/wechat-disk-guard.service)
- [wechat-disk-guard.timer](../examples/systemd/wechat-disk-guard.timer)

> [!IMPORTANT]
> **systemd `HOME` 环境变量必写坑点**：systemd 服务默认**不设置 `HOME` 环境变量**。在 `.service` 的 `[Service]` 段中**必须显式写上 `Environment=HOME=/root`**（或实际运行用户的主目录），否则 daemon CLI 启动或发告警时会直接报错 `client configuration location unavailable`。

### 7.1 VPS 端：部署 Watcher 与每 10 分钟磁盘告警

```bash
# 1. 拷贝脚本并创建独立随机路径状态目录（切勿放在 WX_DATA_DIR 内）
STATE_SECRET_PATH="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
mkdir -p "/var/lib/wechat-alarm/public/${STATE_SECRET_PATH}"
cp examples/alarm-watcher.py examples/disk-guard.py /root/agent-wechat/

# 2. 安装事件链 watcher 常驻服务
cat > /etc/systemd/system/wechat-alarm-watcher.service <<EOF
[Unit]
Description=WeChatLink Mode B Event-Chain State Watcher (no auto-ack)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=HOME=/root
Environment=OWNER_WXID=<YOUR_OWNER_WXID>
Environment=WX_BIN=/root/agent-wechat/bin/wx
Environment=WX_DATA_DIR=/root/agent-wechat/data
Environment=WX_ACCOUNT=default
Environment=STATE_FILE=/var/lib/wechat-alarm/public/${STATE_SECRET_PATH}/state.json
Environment=STATE_FILE_MODE=0644
ExecStart=/usr/bin/python3 /root/agent-wechat/alarm-watcher.py --init-state
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

# 3. 安装每 10 分钟磁盘告警 service + timer
cp examples/systemd/wechat-disk-guard.service /etc/systemd/system/
sed -i 's/<YOUR_OWNER_WXID>/替换为主人真实wxid/' /etc/systemd/system/wechat-disk-guard.service
cp examples/systemd/wechat-disk-guard.timer /etc/systemd/system/

systemctl daemon-reload
systemctl enable --now wechat-alarm-watcher.service
systemctl enable --now wechat-disk-guard.timer
```

### 7.2 VPS 端（可选跨网）：使用 Caddy + `sslip.io` 以 HTTPS 只读暴露 `state.json`

以下示例使用 RFC 5737 文档占位 IP `203.0.113.10`（对应 `203-0-113-10.sslip.io`），部署时请替换为你自己的 VPS 公网 IP：

```text
203-0-113-10.sslip.io {
    handle /state/* {
        uri strip_prefix /state
        root * /var/lib/wechat-alarm/public
        file_server
    }
    respond 404
}
```

这样只有持完整随机路径 `https://203-0-113-10.sslip.io/state/<STATE_SECRET_PATH>/state.json`（也可叠加 Caddy `@auth header Authorization "Bearer <TOKEN>"`）的 Agent 才能读取该几百字节的时间戳/计数文件。

### 7.3 Agent 端：5 秒轻量轮询并按优先级唤醒 Agent

可直接使用零依赖脚本 [examples/state-poller.mjs](../examples/state-poller.mjs)（自动处理 `ETag` `304`、主人立即唤醒、陌生人 `≤ 1 次/10 分钟` 聚合唤醒，并向被唤醒命令注入 `WECHATLINK_WAKE_REASON=owner|stranger-aggregated`）：

```bash
STATE_URL="https://203-0-113-10.sslip.io/state/<STATE_SECRET_PATH>/state.json" \
STATE_POLL_INTERVAL_SEC=5 \
STRANGER_WAKE_INTERVAL_SEC=600 \
node examples/state-poller.mjs -- python3 ./my_agent_patrol.py
```

若你想在自己的 Python / Node Agent 主循环里内嵌最小 5 秒轻量轮询逻辑，也可直接参考以下片段：

```js
import { createWakeTracker, evaluateWakeDecision, fetchAlarmState } from './examples/state-poller.mjs';

const tracker = createWakeTracker();
const httpCache = { etag: null, lastModified: null };

setInterval(async () => {
  const { notModified, state } = await fetchAlarmState({
    stateUrl: process.env.STATE_URL,
    bearerToken: process.env.STATE_BEARER_TOKEN,
    httpCache,
  });
  if (notModified || !state) return;

  const decision = evaluateWakeDecision(tracker, state, {
    nowSec: Date.now() / 1000,
    strangerWakeIntervalSec: 600, // 陌生人 <= 1 次 / 10 分钟；主人始终立即唤醒
  });
  if (decision.shouldWake) {
    // decision.reason === 'owner' (立即正式回复主人) 或 'stranger-aggregated' (走 report-first 汇报主人)
    await wakeMyAgent(decision);
  }
}, 5000);
```
