export const people = { lin: "林夏", yu: "余舟" };
export const peerOf = (account) => (account === "lin" ? "yu" : "lin");
export const phrases = [
  "你好，我已进入测试会话。",
  "收到，连接正常。",
  "我们来试试离线消息。",
  "网络已恢复，消息送达。",
  "稍后再聊。",
  "今天的测试完成了。",
];
export const scenes = {
  foreground: "前台",
  background: "后台",
  locked: "锁屏",
  closed: "浏览器关闭",
  reboot: "系统重启",
  reconnect: "断网重连",
};
export const vendors = {
  unknown: "未指定",
  apple: "苹果",
  huawei: "华为",
  xiaomi: "小米 / Redmi",
  oppo: "OPPO / 一加",
  vivo: "vivo / iQOO",
  honor: "荣耀",
  samsung: "三星",
  other: "其他",
};
export const outcomes = {
  seen: "已在设备看到",
  missed: "观察期内未看到",
  unsupported: "设备不支持",
};
export const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isCode = (code) =>
  Number.isInteger(code) && code >= 0 && code < phrases.length;
