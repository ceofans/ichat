import { api, q } from "./ui";
import { setIdentity } from "./store";

export function phoneForm(push: boolean) {
  const root = q("phone-login");
  root.innerHTML = `
    <h1 id="phone-title">登录 / 注册 iChat</h1>
    <div class="auth-tabs" id="auth-tabs" role="tablist">
      <button type="button" data-mode="password" class="active" role="tab" aria-selected="true">密码登录</button>
      <button type="button" data-mode="register" role="tab" aria-selected="false">邮箱注册</button>
      <button type="button" data-mode="sms" role="tab" aria-selected="false">手机验证码</button>
    </div>

    <form id="auth-login-form" class="auth-form">
      <label for="auth-id">账号 ID 或邮箱</label>
      <input id="auth-id" type="text" autocomplete="username" placeholder="如 10001 或 you@example.com" maxlength="120" required>
      <label for="auth-pass">登录密码</label>
      <input id="auth-pass" type="password" autocomplete="current-password" placeholder="请输入登录密码" minlength="8" maxlength="128" required>
      <p id="auth-login-status" class="auth-status" role="status"></p>
      <button class="primary" id="auth-login-submit" type="submit">登录</button>
    </form>

    <form id="auth-reg-form" class="auth-form" hidden>
      <label for="reg-email">邮箱地址</label>
      <input id="reg-email" type="email" autocomplete="email" placeholder="you@example.com" maxlength="120" required>
      <label for="reg-pass">设置密码（8 位及以上）</label>
      <input id="reg-pass" type="password" autocomplete="new-password" placeholder="至少 8 位任意字符" minlength="8" maxlength="128" required>
      <label for="reg-pass2">确认密码</label>
      <input id="reg-pass2" type="password" autocomplete="new-password" placeholder="再次输入密码" minlength="8" maxlength="128" required>
      <p id="auth-reg-status" class="auth-status" role="status"></p>
      <button class="primary" id="auth-reg-submit" type="submit">注册并登录</button>
    </form>

    <form id="phone-form" class="auth-form" method="post" action="/api/sms/send" aria-labelledby="phone-title" hidden>
      <label for="mobile">中国大陆手机号（+86）</label>
      <input id="mobile" name="phone" type="tel" autocomplete="tel" maxlength="32" required>
      <section id="code-step" hidden>
        <label for="sms-code">6 位短信验证码</label>
        <input id="sms-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
          pattern="[0-9]{6}" maxlength="6" enterkeyhint="done" disabled>
      </section>
      <p id="sms-status" class="auth-status" role="status"></p>
      <button class="primary" id="phone-submit" type="submit">获取验证码</button>
      <div id="sms-options" hidden><button type="button" id="resend">重新发送</button>
        <button type="button" id="change-phone">更换号码</button></div>
    </form>`;

  const loginForm = q("auth-login-form") as HTMLFormElement;
  const regForm = q("auth-reg-form") as HTMLFormElement;
  const smsForm = q("phone-form") as HTMLFormElement;
  const tabs = q("auth-tabs");

  tabs.onclick = (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("button[data-mode]");
    if (!btn) return;
    const mode = btn.dataset.mode;
    for (const b of tabs.querySelectorAll<HTMLButtonElement>("button[data-mode]")) {
      const on = b === btn;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    }
    loginForm.hidden = mode !== "password";
    regForm.hidden = mode !== "register";
    smsForm.hidden = mode !== "sms";
  };

  // 1. Password login (UID or Email + Password)
  loginForm.onsubmit = async (e) => {
    e.preventDefault();
    const status = q("auth-login-status");
    const btn = q("auth-login-submit") as HTMLButtonElement;
    const identifier = (q("auth-id") as HTMLInputElement).value.trim();
    const password = (q("auth-pass") as HTMLInputElement).value;
    status.textContent = "";
    btn.disabled = true;
    btn.textContent = "正在登录…";
    try {
      const identity = await api("auth/login", { identifier, password });
      await setIdentity(identity);
      location.replace(push ? "/push" : "/");
    } catch (error: any) {
      status.textContent = error?.message || "登录失败，请重试";
      btn.disabled = false;
      btn.textContent = "登录";
    }
  };

  // 2. Email registration
  regForm.onsubmit = async (e) => {
    e.preventDefault();
    const status = q("auth-reg-status");
    const btn = q("auth-reg-submit") as HTMLButtonElement;
    const email = (q("reg-email") as HTMLInputElement).value.trim();
    const password = (q("reg-pass") as HTMLInputElement).value;
    const password2 = (q("reg-pass2") as HTMLInputElement).value;
    status.textContent = "";
    if (password.length < 8) {
      status.textContent = "密码至少需要 8 位";
      return;
    }
    if (password !== password2) {
      status.textContent = "两次输入的密码不一致";
      return;
    }
    btn.disabled = true;
    btn.textContent = "正在创建账号…";
    try {
      const identity = await api("auth/register", { email, password });
      await setIdentity(identity);
      location.replace(push ? "/push" : "/");
    } catch (error: any) {
      status.textContent = error?.message || "注册失败，请重试";
      btn.disabled = false;
      btn.textContent = "注册并登录";
    }
  };

  // 3. SMS verification login
  const mobile = q("mobile") as HTMLInputElement;
  const code = q("sms-code") as HTMLInputElement;
  const submit = q("phone-submit") as HTMLButtonElement;
  const resend = q("resend") as HTMLButtonElement;
  const change = q("change-phone") as HTMLButtonElement;
  const status = q("sms-status");
  let challenge = "",
    busy = false,
    retryAt = 0,
    timer = 0;

  function countdown() {
    const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
    resend.disabled = busy || seconds > 0;
    resend.textContent = seconds ? seconds + " 秒后重发" : "重新发送";
    if (!seconds || !smsForm.isConnected) clearInterval(timer);
  }
  function render() {
    mobile.readOnly = busy || !!challenge;
    q("code-step").hidden = q("sms-options").hidden = !challenge;
    code.disabled = !challenge;
    code.required = !!challenge;
    submit.disabled = change.disabled = busy;
    submit.textContent = challenge ? "验证并登录" : "获取验证码";
    smsForm.action = challenge ? "/api/sms/verify" : "/api/sms/send";
    countdown();
  }
  async function run(send: boolean) {
    if (busy) return;
    busy = true;
    render();
    try {
      if (send) {
        const response = await api("sms/send", { phone: mobile.value });
        challenge = response.challenge;
        code.value = "";
        retryAt = Date.now() + response.retryAfter * 1000;
        clearInterval(timer);
        timer = window.setInterval(countdown, 1000);
        status.textContent = "验证码 5 分钟内有效。";
        render();
        code.focus();
      } else {
        const identity = await api("sms/verify", {
          phone: mobile.value,
          challenge,
          code: code.value,
        });
        await setIdentity(identity);
        location.replace(push ? "/push" : "/");
      }
    } catch (error: any) {
      status.textContent = error.message || "请求失败，请检查网络后重试";
      if (!send) {
        code.focus();
        code.select();
      }
    } finally {
      busy = false;
      render();
    }
  }
  smsForm.onsubmit = (event) => {
    event.preventDefault();
    void run(!challenge);
  };
  resend.onclick = () => void run(true);
  change.onclick = () => {
    challenge = "";
    clearInterval(timer);
    code.value = status.textContent = "";
    render();
    mobile.focus();
  };
}
