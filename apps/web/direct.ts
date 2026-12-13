import { panel, safeText } from "./panel";
import { note } from "./ui";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

type Mode = "file" | "audio" | "video";
type Session = {
  id: string;
  room: string;
  peer: string;
  mode: Mode;
  out: boolean;
  source?: File;
  size: number;
  name: string;
  pos: number;
  dialog: HTMLDialogElement;
  el: <T extends HTMLElement = HTMLElement>(selector: string) => T;
  pc?: RTCPeerConnection;
  dc?: RTCDataChannel;
  local?: MediaStream;
  ice: RTCIceCandidateInit[];
  writer?: FileSystemWritableFileStream;
  chunks: BlobPart[];
  blocks: Blob[];
  url?: string;
  paused: boolean;
  hash: ReturnType<typeof sha256.create>;
  timer?: number;
  busy: boolean;
  complete: boolean;
  generation: number;
};
export function direct(signal: (packet: any) => void) {
  let active: Session | undefined;
  function emit(s: Session, kind: string, data?: any) {
    signal({
      type: "rtc",
      id: s.id,
      to: s.peer,
      mode: s.mode,
      room: s.room,
      kind,
      data,
    });
  }
  function status(s: Session, message: string) {
    s.el("[role=status]").textContent = message;
  }
  function disconnect(s: Session) {
    s.generation++;
    const p = s.pc;
    s.pc = undefined;
    s.dc = undefined;
    p?.close();
    s.ice = [];
    s.busy = false;
    s.local?.getTracks().forEach((t) => t.stop());
    s.local = undefined;
  }
  function finish(s: Session, tell = true) {
    if (active !== s) return;
    active = undefined;
    clearTimeout(s.timer);
    if (tell) {
      try {
        emit(s, "end");
      } catch {}
    }
    disconnect(s);
    if (s.writer) void s.writer.abort().catch(() => {});
    s.chunks.length = s.blocks.length = 0;
    if (s.url) URL.revokeObjectURL(s.url);
    if (s.dialog.open) s.dialog.close();
  }
  function arm(s: Session) {
    clearTimeout(s.timer);
    s.timer = window.setTimeout(() => failure(s), 40000);
  }
  function failure(s: Session) {
    if (active !== s || s.complete) return;
    clearTimeout(s.timer);
    disconnect(s);
    status(
      s,
      s.mode === "file"
        ? "直连中断。请双方保持页面打开，发送方可以重连续传。"
        : "未能直连，请双方检查网络后重试。",
    );
    s.el<HTMLButtonElement>("#retry-direct").hidden = !s.out;
  }
  function make(
    id: string,
    room: string,
    peer: string,
    mode: Mode,
    out: boolean,
    name: string,
    size: number,
    file?: File,
  ) {
    const { dialog, el } = panel(
      mode === "file" ? "文件直传" : mode === "video" ? "视频通话" : "语音通话",
      `
      <p id="direct-title"></p><p role="status"></p><div id="streams" hidden><video id="far" autoplay playsinline controls></video><video id="near" autoplay playsinline muted></video></div>
      <progress id="file-progress" value="0" max="100" ${mode === "file" ? "" : "hidden"}></progress><small id="counter"></small>
      <div class="voice-actions"><button id="accept-direct" class="primary" hidden>接受</button><button id="retry-direct" hidden>重新连接</button><button id="pause-direct" hidden>暂停</button><button id="mute-direct" hidden>静音</button><button id="camera-direct" hidden>关闭摄像头</button><a id="save-direct" hidden download>保存文件</a></div>`,
      false,
    );
    const s: Session = {
      id,
      room,
      peer,
      mode,
      out,
      source: file,
      size,
      name,
      pos: 0,
      dialog,
      el,
      ice: [],
      chunks: [],
      blocks: [],
      paused: false,
      hash: sha256.create(),
      busy: false,
      complete: false,
      generation: 0,
    };
    active = s;
    el("#direct-title").textContent =
      mode === "file"
        ? name + " · " + (size / 1048576).toFixed(2) + " MB"
        : out
          ? "正在呼叫联系人…"
          : "联系人发来通话邀请";
    status(s, out ? "等待对方接受…" : "接受后才会建立直连。");
    dialog.addEventListener("close", () => finish(s), { once: true });
    el<HTMLButtonElement>("#retry-direct").onclick = () => {
      try {
        emit(s, "request", { name: s.name, size: s.size });
        arm(s);
        status(s, "等待对方重新接受…");
      } catch (e) {
        status(s, e.message);
      }
    };
    el<HTMLButtonElement>("#pause-direct").onclick = () => {
      if (s.dc?.readyState !== "open") return;
      if (!s.out) {
        s.dc.send(JSON.stringify({ type: "pause", value: !s.paused }));
      }
      setPause(s, !s.paused);
      if (s.out) {
        s.dc.send(JSON.stringify({ type: "pause", value: s.paused }));
        void pump(s).catch(() => failure(s));
      }
    };
    el<HTMLButtonElement>("#mute-direct").onclick = (e) => {
      const t = s.local?.getAudioTracks()[0];
      if (t) {
        t.enabled = !t.enabled;
        (e.currentTarget as HTMLElement).textContent = t.enabled
          ? "静音"
          : "取消静音";
      }
    };
    el<HTMLButtonElement>("#camera-direct").onclick = (e) => {
      const t = s.local?.getVideoTracks()[0];
      if (t) {
        t.enabled = !t.enabled;
        (e.currentTarget as HTMLElement).textContent = t.enabled
          ? "关闭摄像头"
          : "开启摄像头";
      }
    };
    if (!out) consent(s);
    arm(s);
    return s;
  }
  function consent(s: Session) {
    const accept = s.el<HTMLButtonElement>("#accept-direct");
    accept.hidden = false;
    accept.disabled = false;
    accept.onclick = async () => {
      accept.disabled = true;
      try {
        if (
          s.mode === "file" &&
          !s.writer &&
          !s.pos &&
          s.size > 32 * 1024 * 1024
        ) {
          if (!(window as any).showSaveFilePicker)
            throw Error(
              "本浏览器仅支持接收 32 MB 以内的文件，请在支持直接写入文件的桌面浏览器打开。",
            );
          const handle = await (window as any).showSaveFilePicker({
            suggestedName: s.name,
          });
          s.writer = await handle.createWritable();
          if (active !== s) {
            await s.writer.abort();
            return;
          }
        }
        await prepare(s, false);
        if (active !== s) return;
        emit(s, "accept");
        arm(s);
        accept.hidden = true;
        status(s, "正在建立直连…");
      } catch (e) {
        status(s, e.message || "权限不足，无法连接");
        accept.disabled = false;
      }
    };
  }
  function setPause(s: Session, value: boolean) {
    s.paused = value;
    s.el("#pause-direct").textContent = value ? "继续" : "暂停";
    status(s, value ? "已暂停" : "正在直传");
  }
  function progress(s: Session) {
    s.el<HTMLProgressElement>("#file-progress").value = s.size
      ? (s.pos / s.size) * 100
      : 100;
    s.el("#counter").textContent =
      (s.pos / 1048576).toFixed(2) +
      " / " +
      (s.size / 1048576).toFixed(2) +
      " MB";
  }
  async function pump(s: Session) {
    if (s.busy || !s.source || s.paused || s.complete) return;
    const dc = s.dc,
      gen = s.generation;
    if (!dc || dc.readyState !== "open") return;
    s.busy = true;
    try {
      while (
        s.pos < s.size &&
        !s.paused &&
        gen === s.generation &&
        dc.bufferedAmount < 131072
      ) {
        const bytes = new Uint8Array(
          await s.source.slice(s.pos, s.pos + 16384).arrayBuffer(),
        );
        if (s.paused || gen !== s.generation) return;
        dc.send(bytes);
        s.hash.update(bytes);
        s.pos += bytes.length;
        progress(s);
      }
      if (
        s.pos === s.size &&
        !s.paused &&
        !s.complete &&
        gen === s.generation &&
        s.el("#counter").dataset.ended !== "yes"
      ) {
        s.el("#counter").dataset.ended = "yes";
        dc.send(
          JSON.stringify({
            type: "eof",
            digest: bytesToHex(s.hash.clone().digest()),
          }),
        );
        status(s, "等待接收方校验…");
      }
    } finally {
      if (gen === s.generation) s.busy = false;
    }
  }
  function channel(s: Session, dc: RTCDataChannel) {
    if (s.dc || dc.label !== "file-v1") {
      dc.close();
      return;
    }
    s.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = 32768;
    dc.onbufferedamountlow = () => {
      if (s.dc === dc && s.out && dc.readyState === "open")
        void pump(s).catch(() => failure(s));
    };
    dc.onopen = () => {
      clearTimeout(s.timer);
      status(s, "正在直传");
      s.el("#pause-direct").hidden = false;
      if (!s.out) dc.send(JSON.stringify({ type: "ready", offset: s.pos }));
    };
    let chain = Promise.resolve();
    dc.onmessage = ({ data }) => {
      chain = chain
        .then(async () => {
          if (s.dc !== dc) return;
          if (data instanceof ArrayBuffer) {
            if (
              s.out ||
              data.byteLength > 16384 ||
              s.pos + data.byteLength > s.size
            )
              throw Error();
            const bytes = new Uint8Array(data);
            if (s.writer) await s.writer.write(bytes);
            else {
              s.chunks.push(bytes);
              if (s.chunks.length >= 64) s.blocks.push(new Blob(s.chunks.splice(0)));
            }
            s.hash.update(bytes);
            s.pos += bytes.length;
            progress(s);
            return;
          }
          const p = JSON.parse(data);
          if (
            p.type === "ready" &&
            s.out &&
            s.source &&
            Number.isSafeInteger(p.offset) &&
            p.offset >= 0 &&
            p.offset <= s.size
          ) {
            s.pos = p.offset;
            s.hash = sha256.create();
            s.busy = true;
            for (let i = 0; i < s.pos; i += 1048576) {
              s.hash.update(
                new Uint8Array(
                  await s.source
                    .slice(i, Math.min(s.pos, i + 1048576))
                    .arrayBuffer(),
                ),
              );
              if (s.dc !== dc) return;
            }
            s.busy = false;
            s.el("#counter").dataset.ended = "";
            await pump(s);
          } else if (p.type === "eof" && !s.out) {
            if (
              s.pos !== s.size ||
              bytesToHex(s.hash.clone().digest()) !== p.digest
            )
              throw Error();
            if (s.writer) {
              await s.writer.close();
              s.writer = undefined;
            } else {
              s.url = URL.createObjectURL(new Blob([...s.blocks, ...s.chunks]));
              s.chunks.length = s.blocks.length = 0;
              const a = s.el<HTMLAnchorElement>("#save-direct");
              a.href = s.url;
              a.download = s.name;
              a.hidden = false;
            }
            s.complete = true;
            dc.send(JSON.stringify({ type: "done" }));
            status(s, "接收完成 · SHA-256 校验一致");
            s.el("#pause-direct").hidden = true;
          } else if (p.type === "done" && s.out) {
            s.complete = true;
            status(s, "对方已完整接收并校验");
            s.el("#pause-direct").hidden = true;
          } else if (p.type === "pause") {
            setPause(s, p.value === true);
            if (s.out) await pump(s);
          }
        })
        .catch(() => {
          status(s, "文件传输或校验失败，请取消后重试。");
          disconnect(s);
        });
    };
    dc.onclose = () => {
      if (s.dc === dc && !s.complete) failure(s);
    };
  }
  async function prepare(s: Session, offer: boolean) {
    disconnect(s);
    s.paused = false;
    s.el("#retry-direct").hidden = true;
    const stun = import.meta.env.VITE_ICHAT_STUN_URL;
    const pc = new RTCPeerConnection({
      iceServers: stun ? [{ urls: stun }] : [],
    });
    s.pc = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate && active === s && s.pc === pc) {
        try {
          emit(s, "ice", e.candidate.toJSON());
        } catch {
          failure(s);
        }
      }
    };
    pc.onconnectionstatechange = () => {
      if (s.pc !== pc) return;
      if (pc.connectionState === "failed") failure(s);
      if (pc.connectionState === "connected") {
        clearTimeout(s.timer);
        status(s, s.mode === "file" ? "正在直传" : "通话中");
      }
    };
    if (s.mode === "file") {
      if (offer) channel(s, pc.createDataChannel("file-v1"));
      else pc.ondatachannel = (e) => channel(s, e.channel);
    } else {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: s.mode === "video",
      });
      if (active !== s || s.pc !== pc) {
        media.getTracks().forEach((t) => t.stop());
        throw Error("通话已结束");
      }
      s.local = media;
      for (const track of media.getTracks()) pc.addTrack(track, media);
      s.el("#streams").hidden = false;
      s.el<HTMLVideoElement>("#near").srcObject = media;
      s.el("#mute-direct").hidden = false;
      s.el("#camera-direct").hidden = s.mode !== "video";
      pc.ontrack = (e) => {
        s.el<HTMLVideoElement>("#far").srcObject = e.streams[0];
      };
    }
    if (offer) {
      await pc.setLocalDescription(await pc.createOffer());
      emit(s, "offer", pc.localDescription);
    }
  }
  return {
    start(room: string, peer: string, mode: Mode, file?: File) {
      if (active) throw Error("请先结束当前直连");
      if (!window.RTCPeerConnection) throw Error("当前浏览器不支持直连");
      const s = make(
        crypto.randomUUID(),
        room,
        peer,
        mode,
        true,
        file?.name || "",
        file?.size || 0,
        file,
      );
      try {
        emit(s, "request", { name: s.name, size: s.size });
      } catch (e) {
        finish(s, false);
        throw e;
      }
    },
    async receive(m: any) {
      let s = active;
      if (m.type === "absent" && s?.id === m.id) {
        status(s, "对方未在线，请稍后重试。");
        clearTimeout(s.timer);
        s.el("#retry-direct").hidden = false;
        return;
      }
      if (m.type !== "rtc") return;
      if (m.kind === "request") {
        if (s && s.id !== m.id) {
          signal({
            type: "rtc",
            room: m.room,
            to: m.from,
            id: m.id,
            mode: m.mode,
            kind: "end",
          });
          return;
        }
        if (!s) {
          const size = m.data?.size;
          if (
            !Number.isSafeInteger(size) ||
            size < 0 ||
            typeof m.data?.name !== "string"
          )
            return;
          s = make(
            m.id,
            m.room,
            m.from,
            m.mode,
            false,
            m.data.name.slice(0, 200),
            size,
          );
        } else if (!s.out && !s.complete) {
          disconnect(s);
          status(s, "对方请求重新连接");
          consent(s);
          arm(s);
        }
        return;
      }
      if (
        !s ||
        s.id !== m.id ||
        s.peer !== m.from ||
        s.room !== m.room ||
        s.mode !== m.mode
      )
        return;
      try {
        if (m.kind === "end") {
          if (s.complete) return;
          note("对方已结束直连");
          finish(s, false);
          return;
        }
        if (m.kind === "accept" && s.out) {
          await prepare(s, true);
          return;
        }
        const pc = s.pc;
        if (!pc) return;
        if (m.kind === "ice") {
          if (pc.remoteDescription) await pc.addIceCandidate(m.data);
          else s.ice.push(m.data);
          return;
        }
        if ((m.kind === "offer" && !s.out) || (m.kind === "answer" && s.out)) {
          await pc.setRemoteDescription({ type: m.kind, sdp: m.data.sdp });
          for (const candidate of s.ice.splice(0))
            await pc.addIceCandidate(candidate);
          if (!s.out) {
            await pc.setLocalDescription(await pc.createAnswer());
            emit(s, "answer", pc.localDescription);
          }
        }
      } catch {
        failure(s);
      }
    },
    stop() {
      if (active) finish(active);
    },
  };
}
