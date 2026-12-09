import "./style.css";
import "./workspace.css";
import { app, q, note, api, err, standalone, icon } from "./ui";
import { panel } from "./panel";
import { landingMarkup, setupLandingVideo } from "./landing";
import { people } from "../../packages/shared/demo.js";

const ua = navigator.userAgent;
const ios =
  /iPhone|iPad|iPod/i.test(ua) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const mobile =
  ios ||
  (navigator as Navigator & { userAgentData?: { mobile: boolean } })
    .userAgentData?.mobile ||
  /Android|HarmonyOS|Mobile/i.test(ua);
const inAppWebView = /MicroMessenger|QQ\/|; wv\)/i.test(ua) ||
  (ios && /AppleWebKit/i.test(ua) && !/Safari|CriOS|FxiOS|EdgiOS/i.test(ua));
const macSafari =
  /Macintosh.*Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua);

type InstallPrompt = Event & {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};
let deferredPrompt: InstallPrompt | undefined;
let reg: Promise<ServiceWorkerRegistration> | undefined;
export const worker = () => reg;

if ("serviceWorker" in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing || !standalone()) return;
    refreshing = true;
    location.reload();
  });
  reg = navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then((r) => {
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden && standalone()) r.update().catch(() => {});
      });
      return navigator.serviceWorker.ready;
    });
  reg.catch(() => note("此浏览器未能启动离线与推送服务"));
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e as InstallPrompt;
});

window.addEventListener("appinstalled", () => {
  deferredPrompt = undefined;
  document.querySelector<HTMLDialogElement>("dialog.shortcut-sheet[open]")?.close();
  if (document.getElementById("launchBtn")) note("请从桌面的 iChat 图标打开");
});

// Prevent accidental iOS Safari pinch-to-zoom so the installed PWA stays locked at 1x native scale
for (const ev of ["gesturestart", "gesturechange"]) {
  document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false },
);

async function prepareCache() {
  if (!standalone() || !reg) return;
  const registration = await reg;
  const channel = new MessageChannel();
  await new Promise<void>((resolve) => {
    let progress: HTMLProgressElement | null = null;
    const timeout = setTimeout(() => {
      channel.port1.close();
      resolve();
    }, 12000);
    channel.port1.onmessage = (e) => {
      if (!e.data.done && !e.data.error) {
        if (!progress) {
          app.innerHTML = `<div class="boot-splash">
            <div class="boot-mark"><img class="boot-logo" src="/icon.svg" width="64" height="64" alt="" /></div>
            <div class="boot-loader"><span class="boot-spinner" aria-hidden="true"></span><h1 id="cache-title" class="boot-text">正在更新离线资源…</h1></div>
            <progress class="boot-progress" aria-labelledby="cache-title" max="100" value="0"></progress>
          </div>`;
          progress = app.querySelector("progress")!;
        }
        progress.value = e.data.percent;
        const title = app.querySelector("#cache-title");
        if (title) title.textContent = "正在更新离线资源 " + e.data.percent + "%";
        return;
      }
      clearTimeout(timeout);
      channel.port1.close();
      resolve();
    };
    registration.active!.postMessage({ type: "prepare" }, [channel.port2]);
  });
}

async function login(push = false) {
  if (!standalone()) return location.assign("/");
  const { phoneForm } = await import("./phone");
  app.innerHTML = `<section class="phone-screen">
    <div class="sheet phone-entry">
      <div class="login-brand"><img src="/icon.svg" width="56" height="56" alt=""><span>iChat</span></div>
      <div id="phone-login"></div>
      <small class="warning">${icon("lock")}端到端加密 · 聊天内容保存在本机，不阅后即焚</small>
    </div>
  </section>`;
  phoneForm(push);
}

function openShortcutSheet() {
  const version = ua.match(/OS (\d+)[_.](\d+)/);
  const chromeIOS = ios && /CriOS\//i.test(ua);
  const needsSafari = chromeIOS && version &&
    (+version[1] < 16 || (+version[1] === 16 && +version[2] < 4));
  if (inAppWebView || needsSafari) {
    const instruction = needsSafari
      ? "在 Safari 打开 iChat，再点「一秒安装 iChat」。"
      : "点右上角菜单，选择「在浏览器中打开」。";
    const sheet = panel("用浏览器打开 iChat", `<p>${instruction}</p><button type="button" id="copy-link">复制网址</button>`);
    sheet.el("#copy-link").onclick = async () => {
      try {
        await navigator.clipboard.writeText(location.origin + "/");
        note("网址已复制");
      } catch {
        note("请复制地址栏中的网址");
      }
    };
    return;
  }

  let steps: string[];
  if (chromeIOS) {
    steps = ["点 Chrome 地址栏右侧的<strong>分享</strong>。", "选<strong>添加到主屏幕</strong>，再点<strong>添加</strong>。"];
  } else if (ios) {
    const safari = /Version\/.*Safari/i.test(ua);
    steps = [
      safari ? "点 Safari 工具栏的<strong>共享</strong>，或在页面菜单中选<strong>共享</strong>。" : "打开浏览器菜单，点<strong>分享</strong>。",
      "选<strong>添加到主屏幕</strong>。",
      "如有<strong>作为网页 App 打开</strong>，保持开启，再点<strong>添加</strong>。",
    ];
  } else if (mobile) {
    steps = ["打开浏览器菜单，选<strong>添加到主屏幕</strong>或<strong>安装应用</strong>。", "点<strong>安装</strong>确认。"];
  } else if (macSafari) {
    steps = ["打开 Safari 的<strong>文件</strong>菜单。", "选<strong>添加到程序坞</strong>，再点<strong>添加</strong>。"];
  } else {
    steps = ["点浏览器地址栏的<strong>安装</strong>图标，或在菜单中找到<strong>安装 iChat</strong>。", "点<strong>安装</strong>确认。"];
  }
  const sheet = panel("安装 iChat",
    `<ol class="shortcut-steps">${steps.map(step => `<li>${step}</li>`).join("")}</ol>`);
  sheet.dialog.classList.add("shortcut-sheet");
}

function installGuide() {
  if (standalone()) {
    app.innerHTML = `<section class="sheet install-entry">
      <a class="back" href="/">← 返回 iChat</a>
      <img src="/icon.svg" width="64" height="64" alt="">
      <h1>桌面快捷方式已就绪</h1>
      <p>当前正以独立 App 模式运行，聊天记录加密保存在本机，离线也可随时查阅历史消息。</p>
    </section>`;
    return;
  }
  app.innerHTML = landingMarkup;
  setupLandingVideo(app);
  if (location.origin === "https://ichat.cool" && location.pathname === "/") {
    const visits = document.createElement("iframe");
    visits.hidden = true;
    visits.title = "官网访问统计";
    visits.sandbox.add("allow-scripts");
    visits.referrerPolicy = "no-referrer";
    visits.src = "/landing/visits-v1.html";
    app.append(visits);
  }

  const launchBtn = q("launchBtn") as HTMLButtonElement;
  launchBtn.onclick = async () => {
    if (launchBtn.getAttribute("aria-disabled") === "true") return;
    launchBtn.setAttribute("aria-disabled", "true");
    try {
      if (inAppWebView) return openShortcutSheet();
      if (deferredPrompt) {
        const prompt = deferredPrompt;
        deferredPrompt = undefined;
        await prompt.prompt();
        await prompt.userChoice;
        return;
      }
      const supportsWebInstall =
        typeof (navigator as any).install === "function";
      if (supportsWebInstall) {
        await (navigator as any).install();
        return;
      }
      openShortcutSheet();
    } catch (error: any) {
      if (error?.name !== "AbortError") openShortcutSheet();
    } finally {
      launchBtn.removeAttribute("aria-disabled");
    }
  };
}

async function loadModule<T>(loader: () => Promise<T>): Promise<T> {
  try {
    return await loader();
  } catch {
    await new Promise((r) => setTimeout(r, 600));
    return await loader();
  }
}

async function start() {
  if (location.pathname !== "/push" && !standalone()) return installGuide();
  if (standalone()) {
    const hasReadyCache = await caches
      .match("/.shell-ready")
      .then((r) => !!r)
      .catch(() => false);
    if (hasReadyCache) {
      void prepareCache().catch(() => {});
    } else {
      try {
        await prepareCache();
      } catch (e) {
        err(e);
      }
    }
  }
  if (location.pathname === "/install") return installGuide();
  const bootText = app.querySelector(".boot-text");
  if (bootText) bootText.textContent = "正在连接服务…";
  const { read, clearSession, setIdentity } = await loadModule(
    () => import("./store"),
  );
  const cachedIdentity = await read("meta", "identity");
  let s = cachedIdentity;
  if (!s || location.pathname === "/push") {
    try {
      s = await api("session");
      await setIdentity(s);
    } catch (e: any) {
      if (e.status === 401) {
        await clearSession();
        s = null;
      } else {
        s = cachedIdentity;
      }
    }
  } else {
    void api("session")
      .then((fresh) => setIdentity(fresh))
      .catch(async (e: any) => {
        if (e?.status === 401) {
          await clearSession();
          location.replace("/");
        }
      });
  }
  if (location.pathname === "/push") {
    const mod = await loadModule(() => import("./push"));
    return mod.showPush(s, reg, () => login(true));
  }
  if (!s) return login();
  const bootStep = app.querySelector(".boot-text");
  if (bootStep) bootStep.textContent = "正在载入加密会话…";
  if (
    new URLSearchParams(location.search).has("legacy") &&
    Object.hasOwn(people, s.account)
  ) {
    const mod = await loadModule(() => import("./chat"));
    return mod.chat(s);
  }
  const mod = await loadModule(() => import("./workspace"));
  await mod.workspace(s);
}

start()
  .catch((error: any) => {
    const msg = String(error?.message || "");
    const storageIssue = /indexeddb|storage|quota|本机存储/i.test(msg);
    app.innerHTML = `<div class="boot-splash">
      <div class="boot-mark"><img class="boot-logo" src="/icon.svg" width="64" height="64" alt="" /></div>
      <p class="boot-text">${
        storageIssue
          ? "无法打开本地存储，请允许站点存储后重试"
          : "网络波动，未能完成加载"
      }</p>
      <button type="button" class="primary" id="boot-retry">重新加载</button>
    </div>`;
    q("boot-retry").onclick = () => location.reload();
  })
  .finally(() => app.removeAttribute("aria-busy"));
