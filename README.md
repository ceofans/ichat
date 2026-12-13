# iChat

> 轻量级、本地优先、端到端加密（OpenPGP + AES-GCM）的跨平台 PWA 即时通讯系统。
>
> Lightweight, local-first, end-to-end encrypted (OpenPGP + AES-GCM) PWA instant messenger.

- **官方主站 / Official Hub**: https://ichat.cool
- **开源仓库 / Repository**: https://github.com/ceofans/ichat
- **许可协议 / License**: [PolyForm Noncommercial License 1.0.0](./LICENSE)（非商用免费 · 商用需授权）

---

## 核心特性 / Features

- **端到端加密 · 本地优先存储**：消息、语音、图片与文件均在用户设备端加密后再传输；聊天记录永久加密保存于本机 IndexedDB（不阅后即焚），服务端仅保存账号注册信息、联系人/群组关系与待签收的临时密文（签收后自动清除）。
- **多种账号体系**：支持 **邮箱注册 + 密码登录**、**数字账号 ID（`10001` 起递增）+ 密码登录**，以及可选的短信验证码登录；支持通过 **账号 ID、邮箱、手机号、一次性邀请码或摄像头扫码** 添加好友。
- **类原生 App 聊天体验**：支持 PC 桌面端与手机 PWA（可一键添加到桌面/主屏幕），提供微信风格「按住说话 / 一键点播」语音消息、56 款全平台兼容表情、拖拽/粘贴发文件。
- **混合加密文件传输与应用内网页预览**：
  - `≤ 10 MB` 文件采用 AES-GCM-256 端到端加密云端中转（支持离线接收）；
  - `> 10 MB` 大文件采用 WebRTC 点对点直传（接收方确认后直连传输）；
  - 内置本地解密网页预览，支持 **图片、TXT/代码（自动兼容 UTF-8/GBK）、CSV、PDF、Word（`.docx`）、Excel（`.xlsx`）及音视频**，全程不经第三方在线预览服务。
- **内置运营管理后台（`/admin`）**：提供注册用户统计、实时在线人数、会话数、短信配额监控、CSV 导出、强制下线及超级管理员改密功能（严格遵守端到端加密原则，后台不可查看任何聊天明文）。

---

## 项目目录结构 / Project Structure

```text
apps/
  server/             # Node.js 后端（认证、房间/密文包、≤10MB加密文件、中继加速节点、管理后台、安全头与限流）
    001..012-*.sql    # PostgreSQL 增量迁移脚本
    main.mjs          # 主服务入口（支持 Hub 主枢纽 / Relay 中继模式）
    auth.mjs          # 邮箱注册、ID/邮箱密码登录与凭据更新
    passwords.mjs     # 异步 scrypt 密码哈希与校验
    rooms.mjs         # 好友申请/同意、群组与密文消息队列
    nodes.mjs         # 全球加速节点目录、心跳与票据签名
    relay.mjs         # 无状态社区中继加速模式
    admin.mjs         # /admin 管理后台接口
    blob-quota.mjs    # 上传限额与暂存容量控制
    request-security.mjs / security-headers.mjs / relay-proof.mjs
  web/                # TypeScript + Vite 前端 PWA（本地优先 IndexedDB + OpenPGP/AES-GCM）
    workspace.ts      # 主聊天工作台、语音/表情/文件拖拽、节点测速
    mailbox.ts        # 端到端加解密、本地持久化与增量同步
    message-index.ts  # 本地消息索引与高效历史分页
    preview.ts        # 按需懒加载文档预览（TXT/CSV/PDF/Word/Excel/音视频）
    admin.ts          # 独立管理后台前端
packages/shared/      # 前后端共享常量与校验规则
scripts/              # Vite 构建与离线资源清单生成
tests/                # 协议单测、安全单测与端到端浏览器验证脚本
```

---

## 快速自托管部署 / Quick Self-Host (Docker Compose)

> 只需安装 Docker 与 Docker Compose，3 分钟即可搭建独立节点。

```bash
git clone https://github.com/ceofans/ichat.git
cd ichat
cp .env.example .env
# 编辑 .env，设置 APP_ORIGIN（你的访问域名或地址）与 POSTGRES_PASSWORD
docker compose up -d --build
```

启动后访问 `http://localhost:18761`（生产环境建议配合 Caddy 或 Nginx 开启 HTTPS 与 WebSocket 反向代理）。

### 启用管理后台（可选）

生成一个管理员凭据文件 `admin.json`（`scrypt` 哈希），挂载到容器并在环境变量中指定 `ADMIN_FILE` 即可访问 `/admin`：

```bash
node -e '
  const { randomBytes, scryptSync } = require("node:crypto");
  const pass = "YourStrongPassword123";
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(pass, Buffer.from(salt, "hex"), 32).toString("hex");
  console.log(JSON.stringify({ username: "admin", passwordHash: `scrypt:${salt}:${hash}` }, null, 2));
' > admin.json
```

---

## 本地开发 / Local Development

需要 **Node.js 24+** 与 **PostgreSQL 16+**。

```bash
npm install
npm run build
npm test
npm run migrate
npm start
```

---

## 全球社区中继加速节点 / Community Relay Node

用户始终从自己的主站打开应用和登录。可在网络加速节点中选择已审核且在线的 relay-2 节点。每次连接使用限定节点和通道、30 秒有效的一次性凭据。节点只转发实时连接，不提供网页、登录或文件 API。节点能观察连接地址、时间和通话信令，应只选择信任的运营者。旧版本中继曾能接触会话 Cookie 并控制页面；使用过旧中继的用户应直接在主站重新登录。

```bash
git clone https://github.com/ceofans/ichat.git
cd ichat
HUB_URL=https://ichat.cool \
NODE_NAME="Tokyo Community Relay" \
NODE_REGION="JP" \
NODE_PUBLIC_URL=https://relay-jp.example.com \
docker compose -f docker-compose.relay.yml up -d --build
```

---

## 全球分布与加速路线图 / Roadmap

- [x] 端到端加密单聊、群聊、语音、图片与混合文件传输
- [x] 应用内本地解密文档预览（TXT / PDF / Word / Excel / 音视频）
- [x] 账号数字 ID、邮箱注册、ID/邮箱+密码登录与独立管理后台
- [x] **主枢纽节点目录 + 社区中继加速节点（Relay Mode）**：支持全球一键部署无状态中继节点、心跳注册、后台审核与客户端实时测速
- [ ] **跨服联邦互通（Federation）**：支持不同自建域名服务器之间安全互加好友与加密通信

---

## 参与贡献 / Contributing

欢迎提交 Issue 反馈问题、提出功能建议或提交 Pull Request！提交前请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [SECURITY.md](./SECURITY.md)。

---

## 合规与免责声明 / Compliance & Disclaimer

1. **合法合规使用**：本项目为开源技术研究与个人非商业通讯工具。任何个人或组织在自托管部署与使用本项目时，须严格遵守所在国家或地区的法律法规（包括但不限于数据保护、网络安全与通讯合规要求）。
2. **自托管责任界定**：所有由第三方自行部署的服务器节点均由该部署者独立运营并承担全部法律与运维责任，与本项目原作者及官方主站无关。
3. **禁止滥用**：严禁将本项目用于垃圾信息群发、诈骗、侵权或任何违法违规用途。

---

## 开源许可与商业授权 / License & Commercial Licensing

本项目采用 **[PolyForm Noncommercial License 1.0.0](./LICENSE)** 开源协议：

- **非商业用途完全免费**：允许任何人免费查看源码、下载、学习研究、个人自建部署、修改代码及提交 PR 参与社区共建；
- **商业用途需单独授权**：禁止未经授权将本项目（或其衍生版本）用于任何商业用途、对外收费服务、商业 SaaS 托管或集成至商业产品中。

如需购买 **商业授权** 或定制合作，请通过官方主站 https://ichat.cool/ 或 GitHub Issues 联系项目维护者（`@ceofans`）。

### 登录限速与反向代理

默认按实际连接地址限速。仅在前置代理覆盖 X-Real-IP 且应用端口仅对该代理开放时，设置 TRUST_PROXY=1。TRUST_PROXY_PEERS 填写应用实际看到的可信代理 IP（逗号分隔，默认仅本机回环地址）。密码登录同时限制来源地址和账号；连续 10 次失败会触发 15 分钟限速。短信验证码独立计数。

### 临时文件配额

每个账号默认每小时最多上传 30 个文件、合计 100 MiB，待签收文件总量最多 500 MiB。BLOB_HOURLY_COUNT、BLOB_HOURLY_BYTES、BLOB_TOTAL_BYTES 可分别调整。签收后释放待签收额度，已使用的小时额度在一小时后释放。
