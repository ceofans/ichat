interface AdminUser {
  account: string;
  uid: number | null;
  email: string | null;
  alias: string;
  avatar: string | null;
  phoneMasked: string | null;
  phoneHash: string;
  created: string;
  lastLogin: string | null;
  online: boolean;
  signedIn: boolean;
  sessionExpires: string | null;
  device: string | null;
  fingerprint: string | null;
  pushEnabled: boolean;
  pushDomain: string;
  directCount: number;
  groupCount: number;
}

interface RelayNode {
  id: string;
  name: string;
  region: string;
  url: string;
  status: "pending" | "approved" | "disabled";
  version: string;
  lastSeen: string | null;
  created: string;
  alive: boolean;
}

interface OverviewData {
  generatedAt: string;
  stats: {
    totalUsers: number;
    todayUsers: number;
    weekUsers: number;
    onlineUsers: number;
    activeSessions: number;
    pushEnabled: number;
    directRooms: number;
    groupRooms: number;
    smsSent24h: number;
    smsAccepted24h: number;
    smsDailyQuota: number;
    pendingPackets: number;
    pendingBytes: number;
    pendingBlobs: number;
    blobBytes: number;
  };
  users: AdminUser[];
  nodes: RelayNode[];
}

const root = document.getElementById("admin-root")!;
const toastEl = document.getElementById("admin-toast")!;
const avatarUrls = new Map<string, string>();
let toastTimer = 0;

function toast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), 3200);
}

function esc(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}

function avatarBlobUrl(dataUrl?: string | null) {
  if (!dataUrl) return "";
  const hit = avatarUrls.get(dataUrl);
  if (hit) return hit;
  const match = /^data:(image\/(?:jpeg|webp|png));base64,([A-Za-z0-9+/]+=*)$/.exec(
    dataUrl,
  );
  if (!match) return "";
  try {
    const raw = atob(match[2]);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: match[1] }));
    avatarUrls.set(dataUrl, url);
    return url;
  } catch {
    return "";
  }
}

function fmtDate(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtBytes(n: number) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}

async function adminApi(path: string, body?: object) {
  const res = await fetch("/api/admin/" + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || "请求失败"), {
      status: res.status,
    });
  }
  return data;
}

function renderLogin(unconfigured = false) {
  root.innerHTML = `<main class="login-shell">
    <section class="login-card">
      <div class="login-brand">
        <img src="/icon.svg" alt="iChat" width="44" height="44" />
        <div>
          <h1>iChat 管理后台</h1>
          <p>注册用户与平台运行监控</p>
        </div>
      </div>
      ${
        unconfigured
          ? `<p class="login-err">服务端尚未配置管理员凭据（admin.json）。</p>`
          : `<form class="login-form" id="login-form">
              <div class="field">
                <label for="admin-user">管理员账号</label>
                <input id="admin-user" name="username" autocomplete="username" value="admin" required />
              </div>
              <div class="field">
                <label for="admin-pass">管理员密码</label>
                <input id="admin-pass" name="password" type="password" autocomplete="current-password" placeholder="请输入管理员密码" required />
              </div>
              <p class="login-err" id="login-err"></p>
              <button class="btn-primary" id="login-btn" type="submit">登录后台</button>
            </form>`
      }
    </section>
  </main>`;

  const form = document.getElementById("login-form") as HTMLFormElement | null;
  if (!form) return;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("login-err")!;
    const btn = document.getElementById("login-btn") as HTMLButtonElement;
    const username = (
      document.getElementById("admin-user") as HTMLInputElement
    ).value.trim();
    const password = (document.getElementById("admin-pass") as HTMLInputElement)
      .value;
    errEl.textContent = "";
    btn.disabled = true;
    btn.textContent = "正在验证…";
    try {
      await adminApi("login", { username, password });
      await loadDashboard();
    } catch (err: any) {
      errEl.textContent = err?.message || "登录失败";
      btn.disabled = false;
      btn.textContent = "登录后台";
    }
  };
}

let currentData: OverviewData | null = null;
let filterTab: "all" | "online" | "signed" | "push" = "all";
let searchQuery = "";

function filteredUsers(): AdminUser[] {
  if (!currentData) return [];
  const q = searchQuery.trim().toLowerCase();
  return currentData.users.filter((u) => {
    if (filterTab === "online" && !u.online) return false;
    if (filterTab === "signed" && !u.signedIn) return false;
    if (filterTab === "push" && !u.pushEnabled) return false;
    if (!q) return true;
    return (
      u.alias.toLowerCase().includes(q) ||
      (u.uid != null && String(u.uid).includes(q)) ||
      (u.email || "").toLowerCase().includes(q) ||
      (u.phoneMasked || "").toLowerCase().includes(q) ||
      u.account.toLowerCase().includes(q) ||
      u.phoneHash.toLowerCase().includes(q)
    );
  });
}

function showDetail(u: AdminUser) {
  const dialog = document.createElement("dialog");
  dialog.className = "detail-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.innerHTML = `<div class="detail-head">
      <h3>用户详情 · ${esc(u.alias)}</h3>
      <button type="button" class="btn-ghost btn-sm" id="close-detail">关闭</button>
    </div>
    <div class="detail-body">
      <div class="kv"><span>账号 ID</span><strong class="num">${esc(u.uid != null ? String(u.uid) : "未分配")}</strong></div>
      <div class="kv"><span>用户昵称</span><strong>${esc(u.alias)}</strong></div>
      <div class="kv"><span>邮箱</span><strong>${esc(u.email || "未绑定")}</strong></div>
      <div class="kv"><span>手机号</span><strong class="num">${esc(u.phoneMasked || "未绑定")}</strong></div>
      <div class="kv"><span>账号 UUID</span><code>${esc(u.account)}</code></div>
      <div class="kv"><span>在线状态</span><strong>${u.online ? "实时在线" : u.signedIn ? "已登录（离线）" : "未登录"}</strong></div>
      <div class="kv"><span>注册时间</span><strong class="num">${esc(fmtDate(u.created))}</strong></div>
      <div class="kv"><span>最近登录</span><strong class="num">${esc(fmtDate(u.lastLogin))}</strong></div>
      <div class="kv"><span>会话到期</span><strong class="num">${esc(fmtDate(u.sessionExpires))}</strong></div>
      <div class="kv"><span>推送通知</span><strong>${u.pushEnabled ? "已开启" + (u.pushDomain ? " (" + esc(u.pushDomain) + ")" : "") : "未开启"}</strong></div>
      <div class="kv"><span>好友 / 群聊</span><strong class="num">${u.directCount} 位单聊好友 · ${u.groupCount} 个群聊</strong></div>
      <div class="kv"><span>当前设备</span><code>${esc(u.device || "—")}</code></div>
      <div class="kv"><span>公钥指纹</span><code>${esc(u.fingerprint || "尚未生成")}</code></div>
    </div>`;
  document.body.append(dialog);
  dialog.querySelector<HTMLButtonElement>("#close-detail")!.onclick = () =>
    dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.showModal();
}

function exportCsv(users: AdminUser[]) {
  const headers = [
    "账号ID",
    "昵称",
    "邮箱",
    "手机号",
    "内部UUID",
    "状态",
    "推送",
    "单聊好友数",
    "群聊数",
    "注册时间",
    "最近登录",
    "会话到期",
  ];
  const cell = (v: string | number) =>
    '"' + String(v).replaceAll('"', '""') + '"';
  const lines = [
    headers.map(cell).join(","),
    ...users.map((u) =>
      [
        u.uid ?? "",
        u.alias,
        u.email || "",
        u.phoneMasked || "",
        u.account,
        u.online ? "实时在线" : u.signedIn ? "已登录" : "未登录",
        u.pushEnabled ? "已开启" : "未开启",
        u.directCount,
        u.groupCount,
        fmtDate(u.created),
        fmtDate(u.lastLogin),
        fmtDate(u.sessionExpires),
      ]
        .map(cell)
        .join(","),
    ),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ichat-users-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function renderUsersTable() {
  const tbody = document.getElementById("users-tbody");
  const countEl = document.getElementById("users-count");
  if (!tbody || !countEl) return;
  const rows = filteredUsers();
  countEl.textContent = `共 ${rows.length} 位用户`;
  if (!rows.length) {
    tbody.innerHTML =
      '<tr><td colspan="7" class="empty-row">暂无匹配的注册用户</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map((u) => {
      const pic = avatarBlobUrl(u.avatar);
      const avatarHtml = pic
        ? `<span class="u-avatar"><img src="${esc(pic)}" alt="" /></span>`
        : `<span class="u-avatar">${esc((u.alias || "U").slice(0, 1))}</span>`;
      const statusBadge = u.online
        ? '<span class="badge badge-green"><i class="live-dot"></i>实时在线</span>'
        : u.signedIn
          ? '<span class="badge badge-blue">已登录</span>'
          : '<span class="badge badge-gray">未登录</span>';
      const pushBadge = u.pushEnabled
        ? '<span class="badge badge-green">推送已开</span>'
        : '<span class="badge badge-gray">未开推送</span>';
      return `<tr>
        <td>
          <div class="user-cell">
            ${avatarHtml}
            <div>
              <div class="u-name">${esc(u.alias)}</div>
              <div class="u-id">ID ${esc(u.uid != null ? String(u.uid) : u.account.slice(0, 8))}</div>
            </div>
          </div>
        </td>
        <td class="num">${esc(u.phoneMasked || u.email || "待重登补充")}</td>
        <td class="num">${esc(fmtDate(u.created))}</td>
        <td class="num">${esc(fmtDate(u.lastLogin))}</td>
        <td><div class="stack-badges">${statusBadge}${pushBadge}</div></td>
        <td class="num">${u.directCount} 好友 · ${u.groupCount} 群</td>
        <td>
          <div class="row-actions">
            <button type="button" class="btn-ghost btn-sm" data-detail="${esc(u.account)}">详情</button>
            ${
              u.signedIn
                ? `<button type="button" class="btn-danger-soft" data-kick="${esc(u.account)}">下线</button>`
                : ""
            }
          </div>
        </td>
      </tr>`;
    })
    .join("");
}

function showPasswordDialog() {
  const dialog = document.createElement("dialog");
  dialog.className = "detail-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.innerHTML = `<div class="detail-head">
      <h3>修改超管密码</h3>
      <button type="button" class="btn-ghost btn-sm" id="close-pwd">关闭</button>
    </div>
    <div class="detail-body">
      <form class="pwd-form" id="pwd-form">
        <div class="field">
          <label for="pwd-current">当前密码</label>
          <input id="pwd-current" type="password" autocomplete="current-password" placeholder="请输入当前密码" required />
        </div>
        <div class="field">
          <label for="pwd-new">新密码</label>
          <input id="pwd-new" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="8 位及以上任意字符" required />
        </div>
        <div class="field">
          <label for="pwd-confirm">确认新密码</label>
          <input id="pwd-confirm" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="请再次输入新密码" required />
        </div>
        <p class="pwd-hint">密码长度 8 位以上即可，修改后会立即生效并使其他设备的后台登录态失效。</p>
        <p class="login-err" id="pwd-err"></p>
        <div class="pwd-actions">
          <button type="button" class="btn-ghost" id="cancel-pwd">取消</button>
          <button type="submit" class="btn-primary" id="save-pwd">确认修改</button>
        </div>
      </form>
    </div>`;
  document.body.append(dialog);
  const close = () => dialog.close();
  dialog.querySelector<HTMLButtonElement>("#close-pwd")!.onclick = close;
  dialog.querySelector<HTMLButtonElement>("#cancel-pwd")!.onclick = close;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });

  const form = dialog.querySelector<HTMLFormElement>("#pwd-form")!;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = dialog.querySelector<HTMLElement>("#pwd-err")!;
    const btn = dialog.querySelector<HTMLButtonElement>("#save-pwd")!;
    const currentPassword = dialog.querySelector<HTMLInputElement>("#pwd-current")!.value;
    const newPassword = dialog.querySelector<HTMLInputElement>("#pwd-new")!.value;
    const confirmPassword = dialog.querySelector<HTMLInputElement>("#pwd-confirm")!.value;
    errEl.textContent = "";
    if (newPassword.length < 8) {
      errEl.textContent = "新密码至少需要 8 位";
      return;
    }
    if (newPassword !== confirmPassword) {
      errEl.textContent = "两次输入的新密码不一致";
      return;
    }
    btn.disabled = true;
    btn.textContent = "正在保存…";
    try {
      await adminApi("password", { currentPassword, newPassword });
      close();
      toast("超管密码已更新");
    } catch (err: any) {
      errEl.textContent = err?.message || "修改失败";
      btn.disabled = false;
      btn.textContent = "确认修改";
    }
  };
  dialog.showModal();
}

function renderDashboard(data: OverviewData) {
  currentData = data;
  const s = data.stats;
  const smsPct = Math.min(100, Math.round((s.smsSent24h / s.smsDailyQuota) * 100));
  const totalRelayBytes = s.pendingBytes + s.blobBytes;

  const kpiSvg = {
    users:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1.2a6.5 6.5 0 0 1 13 0V20"/><circle cx="17" cy="9" r="2.6"/><path d="M18.5 14.2a4.8 4.8 0 0 1 3 4.5V20"/></svg>',
    online:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/></svg>',
    rooms:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-8.8 8.5 11 11 0 0 1-4.3-.8L3 21l1.4-5a8.5 8.5 0 1 1 16.6-4.5Z"/></svg>',
    sms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg>',
    cloud:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  };

  root.innerHTML = `<div class="topbar-wrap">
    <header class="topbar">
      <div class="topbar-left">
        <img src="/icon.svg" alt="iChat" width="36" height="36" />
        <div>
          <div class="topbar-title-row">
            <h1>iChat 管理后台</h1>
            <span class="role-pill">超级管理员</span>
          </div>
          <small class="num">数据更新于 ${esc(fmtDate(data.generatedAt))}</small>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" class="btn-ghost" id="btn-refresh">刷新数据</button>
        <button type="button" class="btn-ghost" id="btn-export">导出 CSV</button>
        <button type="button" class="btn-ghost" id="btn-password">修改密码</button>
        <button type="button" class="btn-ghost" id="btn-logout">退出登录</button>
      </div>
    </header>
  </div>
  <div class="dash">
    <section class="kpi-grid" aria-label="平台概览">
      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">总注册用户</span>
          <span class="kpi-icon tone-green" aria-hidden="true">${kpiSvg.users}</span>
        </div>
        <div class="kpi-value num">${s.totalUsers}</div>
        <div class="kpi-foot"><div class="kpi-sub num">今日 +${s.todayUsers} · 近 7 日 +${s.weekUsers}</div></div>
      </article>
      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">当前实时在线</span>
          <span class="kpi-icon tone-teal" aria-hidden="true">${kpiSvg.online}</span>
        </div>
        <div class="kpi-value num">${s.onlineUsers}</div>
        <div class="kpi-foot"><div class="kpi-sub num">有效登录态 ${s.activeSessions} · 推送 ${s.pushEnabled}</div></div>
      </article>
      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">平台会话关系</span>
          <span class="kpi-icon tone-blue" aria-hidden="true">${kpiSvg.rooms}</span>
        </div>
        <div class="kpi-value num">${s.directRooms + s.groupRooms}</div>
        <div class="kpi-foot"><div class="kpi-sub num">${s.directRooms} 个单聊 · ${s.groupRooms} 个群聊</div></div>
      </article>
      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">近 24h 短信消耗</span>
          <span class="kpi-icon tone-amber" aria-hidden="true">${kpiSvg.sms}</span>
        </div>
        <div class="kpi-value num">${s.smsSent24h} <small>/ ${s.smsDailyQuota}</small></div>
        <div class="kpi-foot">
          <progress class="quota-progress ${smsPct >= 80 ? "warn" : ""}" max="100" value="${smsPct}"></progress>
          <div class="kpi-sub num">发送成功 ${s.smsAccepted24h} 条</div>
        </div>
      </article>
      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">云端待签收暂存</span>
          <span class="kpi-icon tone-purple" aria-hidden="true">${kpiSvg.cloud}</span>
        </div>
        <div class="kpi-value num">${s.pendingPackets + s.pendingBlobs}</div>
        <div class="kpi-foot"><div class="kpi-sub num">${s.pendingPackets} 消息包 · ${s.pendingBlobs} 文件（${esc(fmtBytes(totalRelayBytes))}）</div></div>
      </article>
    </section>

    <section class="panel">
      <div class="panel-head">
        <div class="panel-title">
          <h2>注册用户列表</h2>
          <small id="users-count" class="num"></small>
        </div>
        <div class="toolbar">
          <div class="filter-tabs" id="filter-tabs" role="tablist">
            <button type="button" data-tab="all" class="${filterTab === "all" ? "active" : ""}">全部</button>
            <button type="button" data-tab="online" class="${filterTab === "online" ? "active" : ""}">实时在线</button>
            <button type="button" data-tab="signed" class="${filterTab === "signed" ? "active" : ""}">已登录</button>
            <button type="button" data-tab="push" class="${filterTab === "push" ? "active" : ""}">已开推送</button>
          </div>
          <input class="search-box" id="user-search" type="search" placeholder="搜索昵称 / 手机号 / ID…" value="${esc(searchQuery)}" />
        </div>
      </div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="注册用户列表">
        <table>
          <thead>
            <tr>
              <th scope="col">用户</th>
              <th scope="col">手机号 / 邮箱</th>
              <th scope="col">注册时间</th>
              <th scope="col">最近登录</th>
              <th scope="col">状态与推送</th>
              <th scope="col">关系数</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody id="users-tbody"></tbody>
        </table>
      </div>
    </section>

    <section class="panel nodes-panel">
      <div class="panel-head">
        <div class="panel-title">
          <h2>全球加速节点（Relay）</h2>
          <small class="num">共 ${data.nodes.length} 个社区节点 · 在线 ${data.nodes.filter((n) => n.status === "approved" && n.alive).length}</small>
        </div>
        <div class="toolbar">
          <button type="button" class="btn-ghost" id="btn-copy-relay">复制社区节点部署命令</button>
        </div>
      </div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="全球加速节点列表">
        <table>
          <thead>
            <tr>
              <th scope="col">节点名称</th>
              <th scope="col">区域</th>
              <th scope="col">节点地址</th>
              <th scope="col">状态</th>
              <th scope="col">最近心跳</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody id="nodes-tbody">${
            data.nodes.length
              ? data.nodes
                  .map((n) => {
                    const stBadge =
                      n.status === "approved"
                        ? n.alive
                          ? '<span class="badge badge-green"><i class="live-dot"></i>已上线</span>'
                          : '<span class="badge badge-gray">已批准 · 离线</span>'
                        : n.status === "pending"
                          ? '<span class="badge badge-blue">待审核</span>'
                          : '<span class="badge badge-gray">已停用</span>';
                    return `<tr>
                      <td><strong>${esc(n.name)}</strong><div class="u-id">${esc(n.version || "relay")}</div></td>
                      <td>${esc(n.region)}</td>
                      <td><code class="u-id">${esc(n.url)}</code></td>
                      <td>${stBadge}</td>
                      <td class="num">${esc(fmtDate(n.lastSeen))}</td>
                      <td>
                        <div class="row-actions">
                          ${n.status !== "approved" ? `<button type="button" class="btn-ghost btn-sm" data-node-op="approved" data-node-id="${esc(n.id)}">批准上线</button>` : `<button type="button" class="btn-ghost btn-sm" data-node-op="disabled" data-node-id="${esc(n.id)}">停用</button>`}
                          <button type="button" class="btn-danger-soft" data-node-op="delete" data-node-id="${esc(n.id)}">删除</button>
                        </div>
                      </td>
                    </tr>`;
                  })
                  .join("")
              : '<tr><td colspan="6" class="empty-row">暂无社区中继节点接入（点击右上角可复制一键部署命令）</td></tr>'
          }</tbody>
        </table>
      </div>
    </section>

    <p class="e2e-note">端到端加密架构：聊天内容与文件仅存于用户本机，管理后台仅展示注册账号、在线状态与系统运行统计。</p>
  </div>`;

  renderUsersTable();

  document.getElementById("btn-refresh")!.onclick = async () => {
    try {
      await loadDashboard();
      toast("已刷新最新数据");
    } catch (e: any) {
      toast(e?.message || "刷新失败");
    }
  };
  document.getElementById("btn-export")!.onclick = () => {
    exportCsv(filteredUsers());
    toast("已导出 CSV 文件");
  };
  document.getElementById("btn-password")!.onclick = () => {
    showPasswordDialog();
  };
  document.getElementById("btn-logout")!.onclick = async () => {
    await adminApi("logout", {}).catch(() => {});
    renderLogin(false);
    toast("已退出管理后台");
  };
  document.getElementById("filter-tabs")!.onclick = (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("button[data-tab]");
    if (!btn) return;
    filterTab = btn.dataset.tab as any;
    for (const b of document.querySelectorAll("#filter-tabs button")) {
      b.classList.toggle("active", b === btn);
    }
    renderUsersTable();
  };
  (document.getElementById("user-search") as HTMLInputElement).oninput = (e) => {
    searchQuery = (e.target as HTMLInputElement).value;
    renderUsersTable();
  };
  document.getElementById("btn-copy-relay")!.onclick = async () => {
    const snippet =
      'HUB_URL=https://ichat.cool NODE_NAME="My Relay" NODE_REGION="SG" NODE_PUBLIC_URL=https://relay.example.com docker compose -f docker-compose.relay.yml up -d --build';
    try {
      await navigator.clipboard.writeText(snippet);
      toast("已复制社区中继节点一键部署命令");
    } catch {
      toast(snippet);
    }
  };
  document.getElementById("nodes-tbody")!.onclick = async (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("button[data-node-op]");
    if (!btn) return;
    const id = btn.dataset.nodeId!;
    const status = btn.dataset.nodeOp!;
    if (status === "delete" && !confirm("确定删除该社区中继节点吗？")) return;
    try {
      await adminApi("nodes/status", { id, status });
      toast(status === "approved" ? "节点已批准上线" : status === "disabled" ? "节点已停用" : "节点已删除");
      await loadDashboard();
    } catch (err: any) {
      toast(err?.message || "操作失败");
    }
  };
  document.getElementById("users-tbody")!.onclick = async (e) => {
    const detailBtn = (e.target as Element).closest<HTMLButtonElement>("button[data-detail]");
    if (detailBtn) {
      const u = currentData?.users.find((x) => x.account === detailBtn.dataset.detail);
      if (u) showDetail(u);
      return;
    }
    const kickBtn = (e.target as Element).closest<HTMLButtonElement>("button[data-kick]");
    if (kickBtn) {
      const acc = kickBtn.dataset.kick!;
      const u = currentData?.users.find((x) => x.account === acc);
      if (!confirm(`确定强制下线「${u?.alias || acc}」吗？\n对方需重新验证码登录，本机聊天记录不受影响。`)) {
        return;
      }
      try {
        await adminApi("users/kick", { account: acc });
        toast("已强制下线该用户");
        await loadDashboard();
      } catch (err: any) {
        toast(err?.message || "操作失败");
      }
    }
  };
}

async function loadDashboard() {
  const data = (await adminApi("overview")) as OverviewData;
  renderDashboard(data);
}

async function boot() {
  try {
    const s = await adminApi("session");
    if (!s.configured) {
      renderLogin(true);
      return;
    }
    if (!s.authenticated) {
      renderLogin(false);
      return;
    }
    await loadDashboard();
  } catch {
    renderLogin(false);
  }
}

void boot();
