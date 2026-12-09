import { app, q, icon, note, api, err, fmt, standalone } from "./ui";
import {
  scenes,
  outcomes,
  people,
  vendors,
} from "../../packages/shared/demo.js";
const transport = {
  queued: "等待发送",
  sending: "正在提交",
  accepted: "推送服务已受理",
  failed: "推送服务请求失败",
  cancelled: "已取消或过期",
  unknown: "提交结果未知",
  unavailable: "未发起推送",
};
function deviceInfo() {
  const ua = navigator.userAgent;
  const os =
    ua.match(
      /(?:Android |Windows NT |(?:CPU (?:iPhone )?OS |Mac OS X ))[\d._]+/,
    )?.[0] ||
    navigator.platform ||
    "Unknown";
  const browser =
    ua
      .match(/(?:EdgA?|EdgiOS|Firefox|FxiOS|Chrome|CriOS|Version)\/[\d.]+/g)
      ?.at(-1) || "Unknown";
  return {
    os: os.replaceAll("_", "."),
    browser: browser.replace("Version/", "Safari/"),
  };
}
export async function showPush(
  s: any,
  reg: Promise<ServiceWorkerRegistration> | undefined,
  signIn: () => void,
) {
  const supported =
    !!reg && "PushManager" in window && "Notification" in window;
  const device = deviceInfo();
  app.innerHTML =
    '<section class="sheet wide"><a class="back" href="/">← 返回消息</a><div class="pageicon">' +
    icon("bell") +
    '</div><h1>推送检测</h1><div class="caps" id="caps"></div><p id="device"></p><div id="actions"></div><div id="trials"></div></section>';
  q("device").textContent =
    device.os +
    " · " +
    device.browser +
    " · " +
    (standalone() ? "独立应用" : "浏览器模式");
  for (const [name, yes] of [
    ["Service Worker", !!reg],
    ["PushManager", "PushManager" in window],
    ["Notification", "Notification" in window],
    ["Badging API", "setAppBadge" in navigator],
  ]) {
    const el = document.createElement("div");
    el.innerHTML = "<span></span><strong></strong>";
    el.firstChild!.textContent = String(name);
    el.lastChild!.textContent = yes ? "支持" : "不支持";
    q("caps").append(el);
  }
  if (!s) {
    q("actions").innerHTML =
      '<button id="choose" class="primary">手机号登录</button>';
    q("choose").onclick = signIn;
    return;
  }
  q("actions").innerHTML =
    '<h2>通知订阅</h2><p id="sub"></p><div class="actions"><button id="subscribe" class="primary">授权并订阅</button><button id="revoke">撤销订阅</button></div><h2>设备实测</h2><div class="fields"><label>设备状态<select id="scene">' +
    Object.entries(scenes)
      .map(([k, v]) => '<option value="' + k + '">' + v + "</option>")
      .join("") +
    '</select></label><label>发送时间<select id="delay"><option value="0">立即发送</option><option value="30">30 秒后</option><option value="120">2 分钟后</option></select></label></div><div class="actions"><button id="test" class="primary">发送测试通知</button><button id="unsupported">记录设备不支持</button></div>';
  const identityFields = document.createElement("div");
  identityFields.className = "fields identityFields";
  identityFields.innerHTML =
    '<label>设备品牌<select id="vendor">' +
    Object.entries(vendors)
      .map(([k, v]) => '<option value="' + k + '">' + v + "</option>")
      .join("") +
    '</select></label><label>系统和版本<input id="osVersion" maxlength="60"></label><label>浏览器和版本<input id="browserVersion" maxlength="60"></label>';
  q("actions").querySelector(".fields")!.before(identityFields);
  (q("osVersion") as HTMLInputElement).value = device.os;
  (q("browserVersion") as HTMLInputElement).value = device.browser;
  let info: any;
  const btn = (id: string) => q(id) as HTMLButtonElement;
  async function update() {
    info = await api("push/status");
    q("sub").textContent =
      (people[s.account] || "手机号账号") +
      " · " +
      ("Notification" in window
        ? { granted: "已授权", denied: "已拒绝授权", default: "待授权" }[
            Notification.permission
          ]
        : "无通知接口") +
      (info.domain ? " · " + info.domain : " · 尚未订阅");
    btn("subscribe").disabled = !supported;
    btn("test").disabled = !info.domain;
    btn("revoke").disabled = !info.domain;
    q("trials").innerHTML = "<h2>本机记录</h2>";
    if (!info.trials.length)
      q("trials").insertAdjacentHTML("beforeend", "<p>暂无检测记录</p>");
    for (const r of info.trials) {
      const row = document.createElement("div");
      row.className = "trial";
      const title = document.createElement("strong"),
        desc = document.createElement("p");
      title.textContent =
        scenes[r.scene] + " · " + (transport[r.transport] || "未知");
      desc.textContent =
        new Date(r.created).toLocaleDateString("zh-CN") +
        " " +
        fmt(r.created) +
        " · " +
        (vendors[r.vendor] || vendors.unknown) +
        " · " +
        r.os +
        " · " +
        r.browser +
        (r.domain ? " · " + r.domain : "") +
        " · " +
        (outcomes[r.observation] || "待人工观察");
      row.append(title, desc);
      if (r.transport !== "unavailable") {
        for (const result of ["seen", "missed"]) {
          const b = document.createElement("button");
          b.textContent = outcomes[result];
          b.onclick = async () => {
            try {
              await api("push/observe", { id: r.id, outcome: result });
              await update();
            } catch (e) {
              err(e);
            }
          };
          row.append(b);
        }
      }
      q("trials").append(row);
    }
  }
  q("subscribe").onclick = async () => {
    try {
      if ((await Notification.requestPermission()) !== "granted")
        throw Error("未获通知权限，可在浏览器设置中更改");
      const sw = await reg!;
      let sub = await sw.pushManager.getSubscription();
      const key = Uint8Array.from(
        atob(info.publicKey.replace(/-/g, "+").replace(/_/g, "/")),
        (c) => c.charCodeAt(0),
      );
      if (!sub)
        sub = await sw.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
      await api("push/subscribe", sub.toJSON());
      await update();
    } catch (e) {
      if (e.name === "NotAllowedError" || /permission denied/i.test(e.message))
        note("浏览器拒绝创建推送订阅，请核对通知权限及安装模式");
      else err(e);
    }
  };
  q("revoke").onclick = async () => {
    try {
      await api("push/revoke", {});
      const sw = await reg;
      await (await sw?.pushManager?.getSubscription())?.unsubscribe();
      await update();
    } catch (e) {
      err(e);
    }
  };
  for (const action of ["test", "unsupported"])
    q(action).onclick = async () => {
      try {
        await api("push/" + action, {
          os: (q("osVersion") as HTMLInputElement).value.trim(),
          browser: (q("browserVersion") as HTMLInputElement).value.trim(),
          vendor: (q("vendor") as HTMLSelectElement).value,
          scene: (q("scene") as HTMLSelectElement).value,
          delay: Number((q("delay") as HTMLSelectElement).value),
        });
        await update();
      } catch (e) {
        err(e);
      }
    };
  await update();
  setInterval(() => {
    if (!document.hidden) update().catch(() => {});
  }, 7000);
}
