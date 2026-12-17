import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import type { ConfigRecord } from "@windline/sdk";

// Bind one interface only. DNS aliases authorize Host headers, never a bind target.
function bindAddress(host: unknown): string {
  if (host === undefined || host === "localhost") return "127.0.0.1";
  if (typeof host === "string") {
    if (isIP(host) === 4) {
      const [first, second] = host.split(".").map(Number);
      if (
        first === 127 || first === 10 ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) ||
        (first === 100 && second >= 64 && second <= 127)
      ) return host;
    }
    if (isIP(host) === 6 && !host.includes("%")) {
      const address = new URL(`http://[${host}]`).hostname.slice(1, -1);
      if (address === "::1" || /^f[cd][a-f0-9]{2}:/.test(address)) return address;
    }
  }
  throw new Error("windline-ui.host must be a loopback, private LAN or Tailscale IP address.");
}

export function listener(config: ConfigRecord) {
  const hostname = bindAddress(config.host);
  const loopback = hostname.startsWith("127.") || hostname === "::1";
  const names = new Set([hostname.includes(":") ? `[${hostname}]` : hostname]);
  if (loopback) names.add("localhost");
  for (const name of (config.hostnames ?? []) as string[]) {
    const labels = name.split(".");
    if (
      name.length > 253 ||
      !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
      !/[a-z]/i.test(labels.at(-1)!) ||
      (!loopback && name.toLowerCase() === "localhost")
    ) throw new Error("windline-ui.hostnames must contain exact DNS names without schemes or ports.");
    names.add(name.toLowerCase());
  }
  const protocol = config.tls === undefined ? "http:" : "https:";
  const defaultPort = protocol === "https:" ? 443 : 80;
  return {
    hostname,
    loopback,
    accepts(url: URL, host: string | null, port: number) {
      if (!host || url.protocol !== protocol || !names.has(url.hostname) || url.username || url.password) return false;
      const authority = `${url.hostname}:${port}`;
      return Number(url.port || defaultPort) === port &&
        (host.toLowerCase() === authority || (port === defaultPort && host.toLowerCase() === url.hostname));
    },
  };
}

export async function loadTls(config: ConfigRecord) {
  if (config.tls === undefined) return undefined;
  const { certFile, keyFile } = config.tls as ConfigRecord;
  if (typeof certFile !== "string" || typeof keyFile !== "string" || !isAbsolute(certFile) || !isAbsolute(keyFile))
    throw new Error("windline-ui.tls requires absolute certFile and keyFile paths.");
  const [cert, key] = await Promise.all([readFile(certFile), readFile(keyFile)]);
  if (!cert.length || !key.length) throw new Error("Windline UI TLS certificate and key files must not be empty.");
  return { cert, key };
}
