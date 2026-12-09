import { icon } from "./ui";

const movie = "/landing/portrait-v1.mp4";
const poster = "/landing/portrait-v1.webp";

const symbols = {
  play: '<path d="m8 5 11 7-11 7Z"/>',
  pause: '<path d="M9 5v14m6-14v14"/>',
  muted: '<path d="M3 9h4l5-4v14l-5-4H3zm13 1 5 5m0-5-5 5"/>',
  audible: '<path d="M3 9h4l5-4v14l-5-4H3zm13 0a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/>',
};
const glyph = (name: keyof typeof symbols) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[name]}</svg>`;

const githubIcon =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.04c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49 1 .11-.78.42-1.3.76-1.6-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.82.58A12 12 0 0 0 12 .5Z"/></svg>';

export const landingMarkup = `<section class="launch-screen" aria-labelledby="launch-title">
  <a class="launch-github" href="https://github.com/ceofans/ichat" target="_blank" rel="noopener noreferrer" aria-label="在 GitHub 查看 iChat 开源仓库" title="GitHub 开源仓库">${githubIcon}<span>GitHub</span></a>
  <div class="launch-film" aria-hidden="true">
    <video loop muted playsinline preload="none" poster="${poster}" tabindex="-1"></video>
  </div>
  <div class="launch-content">
    <div class="launch-brand"><img src="/icon.svg" width="44" height="44" alt=""><span>即时通讯</span></div>
    <h1 id="launch-title" lang="en">iChat</h1>
    <button type="button" class="launch-cta" id="launchBtn">一秒安装 iChat ${icon("arrow")}</button>
  </div>
  <div class="film-controls" role="group" aria-label="背景视频">
    <button type="button" data-motion aria-label="播放背景视频" title="播放背景视频">${glyph("play")}</button>
    <button type="button" data-sound aria-label="开启声音" title="开启声音">${glyph("muted")}</button>
  </div>
</section>`;

export function setupLandingVideo(root: HTMLElement) {
  const video = root.querySelector("video")!;
  const motion = root.querySelector<HTMLButtonElement>("[data-motion]")!;
  const sound = root.querySelector<HTMLButtonElement>("[data-sound]")!;
  const controls = root.querySelector<HTMLElement>(".film-controls")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  let wantsPlayback = !reduced.matches && !saveData;
  let failed = false;

  function setControl(button: HTMLButtonElement, label: string, symbol: keyof typeof symbols) {
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = glyph(symbol);
  }
  function update() {
    setControl(motion, video.paused ? "播放背景视频" : "暂停背景视频", video.paused ? "play" : "pause");
    setControl(sound, video.muted ? "开启声音" : "关闭声音", video.muted ? "muted" : "audible");
  }
  function play() {
    if (document.hidden || failed) return;
    if (!video.hasAttribute("src")) video.src = movie;
    void video.play().catch(() => {
      if (video.paused) update();
    });
  }
  video.onplay = video.onpause = video.onvolumechange = update;
  video.onerror = () => {
    failed = true;
    video.removeAttribute("src");
    video.load();
    controls.hidden = true;
  };
  motion.onclick = () => {
    wantsPlayback = video.paused;
    if (wantsPlayback) play();
    else video.pause();
  };
  sound.onclick = () => {
    video.muted = !video.muted;
    if (!video.muted) {
      wantsPlayback = true;
      play();
    }
    update();
  };
  reduced.addEventListener("change", (e) => {
    if (e.matches) {
      wantsPlayback = false;
      video.pause();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) video.pause();
    else if (wantsPlayback) play();
  });
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#000000");
  if (wantsPlayback) play();
}
