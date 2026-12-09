type Persona = {
  name: string;
  bg: string;
  shirt: string;
  hair: string;
  skin: string;
  style: "short" | "bob" | "bun" | "cap" | "curly" | "part";
  glasses?: boolean;
  tag?: string;
  online?: boolean;
};

const rows: Persona[][] = [
  [
    { name: "陈默", bg: "#dff5e8", shirt: "#07c160", hair: "#222a27", skin: "#f6d4ba", style: "short", tag: "👋 在吗", online: true },
    { name: "林知夏", bg: "#e7f0ff", shirt: "#3b7ddd", hair: "#2d2424", skin: "#fae0cc", style: "bob", online: true },
    { name: "周牧", bg: "#fff0e2", shirt: "#e67e35", hair: "#1f2428", skin: "#efc4a3", style: "cap", glasses: true },
    { name: "苏晴", bg: "#f4ebff", shirt: "#845ef7", hair: "#392628", skin: "#fce3d0", style: "bun", tag: "语音 12\"", online: true },
    { name: "陆远", bg: "#e4f7f5", shirt: "#12a594", hair: "#23272c", skin: "#f2cba9", style: "part" },
    { name: "唐棠", bg: "#ffeaf0", shirt: "#e64980", hair: "#342224", skin: "#fde2ce", style: "curly", online: true },
    { name: "顾言", bg: "#eef6e3", shirt: "#5c940d", hair: "#252826", skin: "#f4cfaF", style: "short", glasses: true },
  ],
  [
    { name: "许安然", bg: "#fef5df", shirt: "#e89f17", hair: "#2d221e", skin: "#fbe0ca", style: "bob", tag: "晚上见 ✨", online: true },
    { name: "宋清河", bg: "#e3f2fd", shirt: "#1c7ed6", hair: "#1e242b", skin: "#f1c7a6", style: "part", glasses: true, online: true },
    { name: "江小鱼", bg: "#e6f9ef", shirt: "#09a854", hair: "#2b2121", skin: "#fce4d2", style: "bun" },
    { name: "沈星回", bg: "#f0ecff", shirt: "#6741d9", hair: "#22202a", skin: "#f5d4b8", style: "short", online: true },
    { name: "叶知秋", bg: "#ffeede", shirt: "#d96528", hair: "#3a2720", skin: "#f9dcc4", style: "curly", tag: "已送达" },
    { name: "韩叙", bg: "#e5f6f3", shirt: "#0c8599", hair: "#1d2528", skin: "#eec2a0", style: "cap", online: true },
    { name: "白露", bg: "#fdebf2", shirt: "#d6336c", hair: "#302026", skin: "#fde3cf", style: "bob" },
  ],
  [
    { name: "赵一鸣", bg: "#e9f7ef", shirt: "#07b75a", hair: "#212523", skin: "#f0c8a7", style: "part", online: true },
    { name: "温宁", bg: "#fff3e6", shirt: "#f08c00", hair: "#352520", skin: "#fce2cd", style: "bun", tag: "文件已收", online: true },
    { name: "程野", bg: "#e8eeff", shirt: "#4263eb", hair: "#1c2026", skin: "#ecc09d", style: "short", glasses: true },
    { name: "夏栀", bg: "#f6ebff", shirt: "#9c36b5", hair: "#2e202b", skin: "#fde4d2", style: "bob", online: true },
    { name: "方舟", bg: "#e3f7f8", shirt: "#1098ad", hair: "#22282a", skin: "#f3cdaE", style: "cap" },
    { name: "乔木", bg: "#eef7e5", shirt: "#4d9c2a", hair: "#272420", skin: "#f7d7bc", style: "curly", online: true },
    { name: "秦朗", bg: "#ffedf0", shirt: "#e03131", hair: "#201e20", skin: "#f1c7a8", style: "short", tag: "👍" },
  ],
];

function hairBack(p: Persona) {
  if (p.style === "bob")
    return `<path d="M17 31c0-11 7-17 15-17s15 6 15 17v11c0 2-2 4-4 4H21c-2 0-4-2-4-4Z" fill="${p.hair}"/>`;
  if (p.style === "bun")
    return `<circle cx="32" cy="12" r="6" fill="${p.hair}"/><path d="M19 29c0-9 6-14 13-14s13 5 13 14v6H19Z" fill="${p.hair}"/>`;
  if (p.style === "curly")
    return `<circle cx="20" cy="26" r="6" fill="${p.hair}"/><circle cx="44" cy="26" r="6" fill="${p.hair}"/><circle cx="24" cy="18" r="6.5" fill="${p.hair}"/><circle cx="40" cy="18" r="6.5" fill="${p.hair}"/><circle cx="32" cy="16" r="7" fill="${p.hair}"/>`;
  return "";
}

function hairFront(p: Persona) {
  if (p.style === "cap")
    return `<path d="M18 25c1-8 6-12 14-12s13 4 14 12Z" fill="${p.shirt}"/><path d="M16 25h34c1 0 2 2 0 3H16Z" fill="${p.hair}"/>`;
  if (p.style === "bob" || p.style === "bun")
    return `<path d="M19 26c2-8 7-11 13-11s11 3 13 11c-4-3-8-4-13-4s-9 1-13 4Z" fill="${p.hair}"/>`;
  if (p.style === "part")
    return `<path d="M19 27c0-9 5-14 13-14 8 0 13 5 13 14-3-4-7-5-11-5-3 2-7 4-15 5Z" fill="${p.hair}"/>`;
  if (p.style === "curly")
    return `<path d="M20 24c3-5 7-7 12-7s9 2 12 7c-4-2-8-3-12-3s-8 1-12 3Z" fill="${p.hair}"/>`;
  return `<path d="M19 27c0-9 5-14 13-14s13 5 13 14c-3-4-8-6-13-6s-10 2-13 6Z" fill="${p.hair}"/>`;
}

function portrait(p: Persona) {
  const glasses = p.glasses
    ? `<g stroke="#2c3539" stroke-width="1.5" fill="none"><circle cx="27.5" cy="30" r="3.4"/><circle cx="36.5" cy="30" r="3.4"/><path d="M31 30h2"/></g>`
    : "";
  return `<svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="18" fill="${p.bg}"/>
    <path d="M12 64c2-11 10-16 20-16s18 5 20 16Z" fill="${p.shirt}"/>
    ${hairBack(p)}
    <rect x="28.5" y="40" width="7" height="9" rx="3.5" fill="${p.skin}"/>
    <circle cx="32" cy="30.5" r="11.5" fill="${p.skin}"/>
    <circle cx="27.8" cy="30" r="1.4" fill="#222"/>
    <circle cx="36.2" cy="30" r="1.4" fill="#222"/>
    <path d="M28.5 35.5q3.5 3.2 7 0" fill="none" stroke="#b56b52" stroke-width="1.7" stroke-linecap="round"/>
    ${glasses}
    ${hairFront(p)}
  </svg>`;
}

function renderCard(p: Persona) {
  return `<div class="avatar-chip">
    <div class="avatar-pic">${portrait(p)}${p.online ? '<i class="online-dot"></i>' : ""}</div>
    <span class="avatar-name">${p.name}</span>
    ${p.tag ? `<em class="avatar-bubble">${p.tag}</em>` : ""}
  </div>`;
}

export function avatarWallMarkup() {
  return rows
    .map((group, idx) => {
      // Double items inside each half (>1300px wide) so 50% translation never exposes a gap on wide desktop screens
      const half = [...group, ...group].map(renderCard).join("");
      const dir = idx % 2 === 1 ? "reverse" : "normal";
      return `<div class="marquee-row ${dir}">
        <div class="marquee-track">
          <div class="marquee-group">${half}</div>
          <div class="marquee-group" aria-hidden="true">${half}</div>
        </div>
      </div>`;
    })
    .join("");
}
