import type { Body } from "./mailbox";
import { note } from "./ui";

const LIMIT = 30;
const MIN_MS = 600;
let micWarmed = false;

export async function warmMicPermission() {
  if (micWarmed || !navigator.mediaDevices?.getUserMedia) return;
  try {
    const p = await navigator.permissions?.query({
      name: "microphone" as PermissionName,
    });
    if (p?.state === "granted") {
      micWarmed = true;
      return;
    }
    if (p?.state === "denied") return;
  } catch {}
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    micWarmed = true;
  } catch {}
}

export function bindHoldVoice(
  button: HTMLButtonElement,
  onStart: () => void,
  onSend: (body: Body) => Promise<void>,
) {
  let holding = false;
  let cancelled = false;
  let pointerId = -1;
  let startY = 0;
  let startedAt = 0;
  let timer = 0;
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let hud: HTMLDivElement | undefined;

  function removeHud() {
    clearInterval(timer);
    timer = 0;
    hud?.remove();
    hud = undefined;
    button.classList.remove("recording", "cancelling");
    button.textContent = "按住 说话";
  }

  function releaseStream() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = undefined;
  }

  function showHud() {
    removeHud();
    const el = document.createElement("div");
    el.className = "voice-hud";
    el.setAttribute("role", "status");
    el.innerHTML = `<div class="voice-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <strong class="voice-timer">0"</strong>
      <span class="voice-hint">松开发送，上滑取消</span>`;
    document.body.append(el);
    hud = el;
    button.classList.add("recording");
    button.textContent = "松开 结束";
  }

  function setCancelling(flag: boolean) {
    cancelled = flag;
    if (!hud) return;
    hud.classList.toggle("is-cancel", flag);
    button.classList.toggle("cancelling", flag);
    button.textContent = flag ? "松开 取消" : "松开 结束";
    const hint = hud.querySelector(".voice-hint");
    if (hint) hint.textContent = flag ? "松开手指，取消发送" : "松开发送，上滑取消";
  }

  function finishRecording(cancel: boolean) {
    if (!holding) return;
    holding = false;
    cancelled = cancel;
    pointerId = -1;
    const r = recorder;
    recorder = undefined;
    removeHud();
    if (r && r.state === "recording") {
      try {
        r.stop();
      } catch {
        releaseStream();
      }
    } else {
      releaseStream();
    }
  }

  button.addEventListener("contextmenu", (e) => e.preventDefault());

  button.addEventListener("pointerdown", async (e) => {
    if (e.button !== 0 || holding) return;
    e.preventDefault();
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      note("当前浏览器不支持录制语音");
      return;
    }
    holding = true;
    cancelled = false;
    pointerId = e.pointerId;
    startY = e.clientY;
    try {
      button.setPointerCapture(e.pointerId);
    } catch {}
    onStart();

    const askTime = performance.now();
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
      micWarmed = true;
    } catch (err: any) {
      holding = false;
      pointerId = -1;
      removeHud();
      note(
        err?.name === "NotAllowedError"
          ? "未开启麦克风权限，请在浏览器设置中允许"
          : "无法启动麦克风，请检查设备权限",
      );
      return;
    }

    if (!holding) {
      media.getTracks().forEach((t) => t.stop());
      if (performance.now() - askTime > 800) {
        note("麦克风已授权，按住说话即可发送语音");
      }
      return;
    }

    stream = media;
    const mime = [
      "audio/mp4",
      "audio/webm;codecs=opus",
      "audio/ogg;codecs=opus",
    ].find((v) => MediaRecorder.isTypeSupported(v));

    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(media, {
        ...(mime ? { mimeType: mime } : {}),
        audioBitsPerSecond: 24000,
      });
    } catch {
      releaseStream();
      holding = false;
      removeHud();
      note("当前设备暂不支持语音录制");
      return;
    }

    recorder = rec;
    const chunks: BlobPart[] = [];
    let failed = false;
    startedAt = performance.now();
    showHud();

    rec.ondataavailable = (ev) => {
      if (ev.data.size) chunks.push(ev.data);
    };
    rec.onerror = () => {
      failed = true;
      finishRecording(true);
      note("录音中断，请重试");
    };
    rec.onstop = async () => {
      const elapsed = performance.now() - startedAt;
      const shouldCancel = cancelled;
      releaseStream();
      if (failed || shouldCancel) return;
      if (elapsed < MIN_MS) {
        note("说话时间太短");
        return;
      }
      const rawType = (rec.mimeType || mime || "audio/webm").split(";")[0];
      const type = ["audio/webm", "audio/mp4", "audio/ogg"].includes(rawType)
        ? rawType
        : "audio/webm";
      const blob = new Blob(chunks, { type });
      if (!blob.size || blob.size > 250000) {
        note("语音过长，请缩短后重试");
        return;
      }
      const seconds = Math.min(LIMIT, Math.max(1, Math.round(elapsed / 1000)));
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        await onSend({
          kind: "voice",
          audio: btoa(binary),
          mime: type,
          seconds,
        });
      } catch (err: any) {
        note(err?.message || "语音发送失败");
      }
    };

    rec.start(250);
    timer = window.setInterval(() => {
      const sec = Math.floor((performance.now() - startedAt) / 1000);
      const t = hud?.querySelector(".voice-timer");
      if (t) t.textContent = sec + '"';
      if (sec >= LIMIT) finishRecording(false);
    }, 200);
  });

  button.addEventListener("pointermove", (e) => {
    if (!holding || e.pointerId !== pointerId) return;
    const cancel = startY - e.clientY > 68;
    if (cancel !== cancelled) setCancelling(cancel);
  });

  const end = (e: PointerEvent) => {
    if (!holding || e.pointerId !== pointerId) return;
    finishRecording(cancelled);
  };
  button.addEventListener("pointerup", end);
  button.addEventListener("pointercancel", () => finishRecording(true));

  const onHide = () => {
    if (document.hidden && holding) finishRecording(true);
  };
  document.addEventListener("visibilitychange", onHide);

  return () => {
    document.removeEventListener("visibilitychange", onHide);
    finishRecording(true);
  };
}
