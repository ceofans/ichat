import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

export async function serveMovie(req, res, file) {
  const { size } = await stat(file);
  let start = 0;
  let end = size - 1;
  res.setHeader("Accept-Ranges", "bytes");
  const range = req.method === "GET" && req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), end) : end;
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    } else {
      start = size;
    }
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}`, "Content-Length": 0 });
      return res.end();
    }
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  res.setHeader("Content-Length", end - start + 1);
  if (req.method === "HEAD") return res.end();
  try {
    await pipeline(createReadStream(file, { start, end }), res);
  } catch (error) {
    if (error.code !== "ERR_STREAM_PREMATURE_CLOSE" && error.code !== "ECONNRESET") throw error;
  }
}
