import { build } from "vite";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
await build({
  root: "apps/web",
  build: {
    outDir: resolve("dist"),
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve("apps/web/index.html"),
        admin: resolve("apps/web/admin.html"),
      },
    },
  },
  logLevel: "warn",
});
const files = (await readdir("dist", { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile())
  .map((e) =>
    (e.parentPath + "/" + e.name)
      .replaceAll("\\", "/")
      .split("/dist/")
      .pop()
      .replace(/^dist\//, ""),
  )
  .sort();
const adminOnly = files.filter(
  (f) => f === "admin.html" || /^assets\/admin-/.test(f),
);
const pwaFiles = files.filter((f) => !adminOnly.includes(f));
const optional = pwaFiles.filter((f) =>
  /^assets\/(browser|jsQR|direct|preview|lib|xlsx|purify(\.es)?)-/.test(f),
);
const core = pwaFiles.filter(
  (f) => !optional.includes(f) && !f.startsWith("landing/"),
);
const hash = createHash("sha256");
for (const f of files) hash.update(await readFile("dist/" + f));
const worker = await readFile("apps/web/worker.js", "utf8");
hash.update(worker);
const version = hash.digest("hex").slice(0, 16);
const html = (await readFile("dist/index.html", "utf8"))
  .replace("<head>", '<head><meta name="ichat-build" content="' + version + '">')
  .replaceAll('"/icon.svg"', '"/icon.svg?v=' + version + '"')
  .replaceAll('"/icon-192.png"', '"/icon-192.png?v=' + version + '"');
await writeFile("dist/index.html", html);
const manifest = (await readFile("dist/manifest.webmanifest", "utf8"))
  .replaceAll('"/icon-192.png"', '"/icon-192.png?v=' + version + '"')
  .replaceAll('"/icon-512.png"', '"/icon-512.png?v=' + version + '"')
  .replaceAll('"/icon.svg"', '"/icon.svg?v=' + version + '"');
await writeFile("dist/manifest.webmanifest", manifest);
await writeFile(
  "dist/sw.js",
  worker
    .replace("__VERSION__", version)
    .replace("__LAZY__",JSON.stringify(optional.map(f=>"/"+f)))
    .replace(
      "__FILES__",
      JSON.stringify(core.map((f) => (f === "index.html" ? "/" : "/" + f))),
    ),
);
console.log("Built", version, core.length, "offline resources");
