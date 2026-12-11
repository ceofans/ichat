import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const mac = (key, channel, ticket, ip, stamp) => createHmac("sha256", key)
  .update([channel,ticket,ip,stamp].join("\\n")).digest("hex");

export function relayHeaders(credential, channel, ticket, ip) {
  const key = createHash("sha256").update(credential).digest("hex");
  const time = String(Date.now());
  return {"x-ichat-relay-ticket":ticket, "x-ichat-client-ip":ip, "x-ichat-relay-time":time,
    "x-ichat-relay-proof":mac(key,channel,ticket,ip,time)};
}

export function verifiedRelayAddress(key, channel, headers) {
  const ip = headers["x-ichat-client-ip"], time = headers["x-ichat-relay-time"], proof = headers["x-ichat-relay-proof"];
  if (typeof ip !== "string" || !isIP(ip) || !/^\d{13}$/.test(time) ||
      Math.abs(Date.now()-Number(time)) > 30000 || !/^[0-9a-f]{64}$/.test(proof)) return;
  const expected = mac(key,channel,headers["x-ichat-relay-ticket"],ip,time);
  if (timingSafeEqual(Buffer.from(expected,"hex"),Buffer.from(proof,"hex"))) return ip;
}
