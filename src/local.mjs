// Every request of the checks goes through here. Only apps on this computer or a private network
// may be tested, also when the app itself hands out an address somewhere else.
import dns from "node:dns/promises";
import net from "node:net";

const local = new net.BlockList();
for (const [ip, bits] of [
  ["127.0.0.0", 8],
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
])
  local.addSubnet(ip, bits, "ipv4");
local.addAddress("::1", "ipv6");
local.addSubnet("fc00::", 7, "ipv6");

const seen = new Map();
async function check(host) {
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const list = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  return list.every((x) => local.check(x.address, net.isIPv6(x.address) ? "ipv6" : "ipv4"));
}

export async function assertLocal(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (!seen.has(host)) seen.set(host, await check(host).catch(() => false));
  if (!seen.get(host)) throw Error(`refused: ${host} is not on this computer or a private network`);
}
