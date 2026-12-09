import { panel, safeText as esc } from "./panel";
import type { FileBody } from "./mailbox";

export type PreviewKind =
  | "text"
  | "csv"
  | "pdf"
  | "docx"
  | "xlsx"
  | "video"
  | "audio"
  | "download";

const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "log",
  "json",
  "xml",
  "yml",
  "yaml",
  "ini",
  "conf",
  "cfg",
  "env",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "css",
  "scss",
  "less",
  "html",
  "htm",
  "py",
  "go",
  "rs",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "sh",
  "bat",
  "ps1",
  "sql",
  "toml",
]);

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "m4a", "wav", "ogg", "aac", "flac"]);

export function getPreviewKind(name: string, mime: string): PreviewKind {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const m = (mime || "").toLowerCase();
  if (ext === "pdf" || m === "application/pdf") return "pdf";
  if (
    ext === "docx" ||
    m ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  )
    return "docx";
  if (
    ext === "xlsx" ||
    ext === "xls" ||
    m === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    m === "application/vnd.ms-excel"
  )
    return "xlsx";
  if (ext === "csv" || ext === "tsv" || m === "text/csv") return "csv";
  if (VIDEO_EXTS.has(ext) || m.startsWith("video/")) return "video";
  if (AUDIO_EXTS.has(ext) || m.startsWith("audio/")) return "audio";
  if (TEXT_EXTS.has(ext) || m.startsWith("text/") || m === "application/json")
    return "text";
  return "download";
}

function decodeText(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return new TextDecoder("utf-8").decode(buf);
    }
  }
}

function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function buildTableElement(rows: string[][], caption: string): HTMLElement {
  const MAX_ROWS = 500;
  const MAX_COLS = 50;
  const wrap = document.createElement("div");
  wrap.className = "preview-table-wrap";
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", caption);

  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "preview-empty";
    empty.textContent = "表格为空";
    wrap.append(empty);
    return wrap;
  }

  const sliced = rows.slice(0, MAX_ROWS);
  const colCount = Math.min(
    MAX_COLS,
    Math.max(1, ...sliced.map((r) => r.length)),
  );
  const table = document.createElement("table");
  table.className = "preview-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (let c = 0; c < colCount; c++) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = String(sliced[0]?.[c] ?? "");
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (let r = 1; r < sliced.length; r++) {
    const tr = document.createElement("tr");
    for (let c = 0; c < colCount; c++) {
      const td = document.createElement("td");
      td.textContent = String(sliced[r]?.[c] ?? "");
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);

  if (rows.length > MAX_ROWS || rows.some((r) => r.length > MAX_COLS)) {
    const tip = document.createElement("p");
    tip.className = "preview-hint";
    tip.textContent = `仅预览前 ${MAX_ROWS} 行 / ${MAX_COLS} 列，完整内容请点击下方「下载原文件」。`;
    wrap.append(tip);
  }
  return wrap;
}

const DOC_ELEMENTS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "sub",
  "sup",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "a",
  "img",
  "hr",
  "span",
  "div",
];
const DOC_ATTRIBUTES = ["href", "src", "alt", "colspan", "rowspan"];

let domPurifyPromise: Promise<any> | undefined;
function loadDOMPurify() {
  domPurifyPromise ??= import("dompurify").then((m) => m.default ?? m);
  return domPurifyPromise;
}

async function safeSetDocHTML(el: HTMLElement, html: string) {
  if ("setHTML" in Element.prototype) {
    (el as any).setHTML(html, {
      sanitizer: { elements: DOC_ELEMENTS, attributes: DOC_ATTRIBUTES },
    });
  } else {
    const DOMPurify = await loadDOMPurify();
    el.innerHTML = DOMPurify.sanitize(html, {
      ALLOWED_TAGS: [...DOC_ELEMENTS, "#text"],
      ALLOWED_ATTR: DOC_ATTRIBUTES,
      ALLOWED_URI_REGEXP: /^(?:https?|mailto|blob):/i,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
    });
  }
  for (const a of el.querySelectorAll("a")) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  for (const img of el.querySelectorAll("img")) {
    const src = img.getAttribute("src") || "";
    if (!src.startsWith("blob:")) img.remove();
  }
}

export async function openFilePreview(
  body: FileBody,
  blob: Blob,
  downloadUrl: string,
) {
  const kind = getPreviewKind(body.name, body.mime);
  if (kind === "download") {
    const a = document.createElement("a");
    a.href = downloadUrl;
    a.download = body.name;
    a.click();
    return;
  }

  const extraUrls: string[] = [];
  const p = panel(
    body.name,
    `<div class="preview-stage" id="preview-stage"><p class="preview-loading">正在准备预览…</p></div>
     <div class="preview-actions" id="preview-actions">
       <a class="primary" href="${esc(downloadUrl)}" download="${esc(body.name)}">下载原文件</a>
     </div>`,
  );
  p.dialog.classList.add("doc-preview");
  p.dialog.addEventListener(
    "close",
    () => {
      for (const u of extraUrls) URL.revokeObjectURL(u);
    },
    { once: true },
  );

  const stage = p.el("#preview-stage");
  const actions = p.el("#preview-actions");

  try {
    if (kind === "text") {
      const buf = await blob.arrayBuffer();
      const text = decodeText(buf);
      const pre = document.createElement("pre");
      pre.className = "preview-text";
      pre.textContent =
        text.length > 500000
          ? text.slice(0, 500000) + "\n\n……（内容较长，完整内容请下载查看）"
          : text;
      stage.replaceChildren(pre);
    } else if (kind === "csv") {
      const buf = await blob.arrayBuffer();
      const text = decodeText(buf);
      const sep = body.name.toLowerCase().endsWith(".tsv") ? "\t" : ",";
      const rows = parseDelimited(text, sep);
      stage.replaceChildren(buildTableElement(rows, body.name));
    } else if (kind === "pdf") {
      const pdfBlob =
        blob.type === "application/pdf"
          ? blob
          : new Blob([blob], { type: "application/pdf" });
      const pdfUrl = URL.createObjectURL(pdfBlob);
      extraUrls.push(pdfUrl);
      const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
      const frame = document.createElement("iframe");
      frame.className = isMobile
        ? "preview-pdf preview-pdf-mobile"
        : "preview-pdf";
      frame.title = body.name;
      frame.src = pdfUrl;
      stage.replaceChildren(frame);

      const openBtn = document.createElement("a");
      openBtn.href = pdfUrl;
      openBtn.target = "_blank";
      openBtn.rel = "noopener noreferrer";
      openBtn.className = isMobile ? "primary" : "secondary";
      openBtn.textContent = isMobile ? "全屏阅读 PDF" : "新窗口打开";
      if (isMobile) {
        const dl = actions.querySelector("a");
        if (dl) dl.className = "secondary";
      }
      actions.prepend(openBtn);
    } else if (kind === "docx") {
      const mod: any = await import("mammoth");
      const mammoth = mod.default ?? mod;
      const arrayBuffer = await blob.arrayBuffer();
      const result = await mammoth.convertToHtml(
        { arrayBuffer },
        {
          convertImage: mammoth.images.imgElement(async (image: any) => {
            const imgBuf = await image.readAsArrayBuffer();
            const imgBlob = new Blob([imgBuf], {
              type: image.contentType || "image/png",
            });
            const u = URL.createObjectURL(imgBlob);
            extraUrls.push(u);
            return { src: u };
          }),
        },
      );
      const doc = document.createElement("div");
      doc.className = "preview-doc";
      await safeSetDocHTML(doc, result.value || "<p>文档内容为空</p>");
      stage.replaceChildren(doc);
    } else if (kind === "xlsx") {
      const mod: any = await import("xlsx");
      const XLSX = mod.default ?? mod;
      const arrayBuffer = await blob.arrayBuffer();
      const wb = XLSX.read(arrayBuffer, { type: "array" });
      const names = wb.SheetNames || [];
      if (!names.length) {
        stage.innerHTML = '<p class="preview-empty">工作簿为空</p>';
        return;
      }
      const container = document.createElement("div");
      container.className = "preview-xlsx";
      const tableSlot = document.createElement("div");
      tableSlot.className = "preview-xlsx-slot";

      const renderSheet = (sheetName: string) => {
        const sheet = wb.Sheets[sheetName];
        const rows = XLSX.utils.sheet_to_json(sheet, {
          header: 1,
          defval: "",
        }) as any[][];
        const strRows = rows.map((r) =>
          Array.isArray(r) ? r.map((v) => String(v ?? "")) : [],
        );
        tableSlot.replaceChildren(buildTableElement(strRows, sheetName));
      };

      if (names.length > 1) {
        const tabs = document.createElement("div");
        tabs.className = "preview-sheets";
        names.forEach((n, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.textContent = n;
          if (idx === 0) btn.classList.add("active");
          btn.onclick = () => {
            tabs
              .querySelectorAll("button")
              .forEach((b) => b.classList.remove("active"));
            btn.classList.add("active");
            renderSheet(n);
          };
          tabs.append(btn);
        });
        container.append(tabs);
      }
      renderSheet(names[0]);
      container.append(tableSlot);
      stage.replaceChildren(container);
    } else if (kind === "video") {
      const video = document.createElement("video");
      video.className = "preview-video";
      video.controls = true;
      video.playsInline = true;
      video.src = downloadUrl;
      stage.replaceChildren(video);
    } else if (kind === "audio") {
      const audio = document.createElement("audio");
      audio.className = "preview-audio";
      audio.controls = true;
      audio.src = downloadUrl;
      stage.replaceChildren(audio);
    }
  } catch (e: any) {
    stage.innerHTML =
      '<p class="preview-empty">预览解析失败，请点击下方「下载原文件」用本机应用打开。</p>';
  }
}
