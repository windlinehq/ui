import { expect, test } from "bun:test";
import { validateJsonSchema } from "@windline/core";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import manifest from "../windline.json";
import { listener, loadTls } from "../src/listener";
import { installation } from "./installation";

const valid = (config: unknown) => validateJsonSchema(manifest.config, config).valid;

test("the listener defaults to loopback and checks the bound interface, scheme and port", () => {
  const local = listener({});
  expect(local.hostname).toBe("127.0.0.1");
  expect(local.accepts(new URL("http://localhost:7418/"), "localhost:7418", 7418)).toBeTrue();
  expect(local.accepts(new URL("http://localhost/"), "localhost", 80)).toBeTrue();
  expect(local.accepts(new URL("http://localhost/"), "localhost", 7418)).toBeFalse();
  expect(local.accepts(new URL("http://10.10.1.5:7418/"), "10.10.1.5:7418", 7418)).toBeFalse();
  for (const host of ["10.10.1.5", "172.16.0.1", "172.31.5.2", "192.168.1.2", "100.64.0.1", "100.127.1.2", "fd7a:115c:a1e0::1"]) {
    expect(valid({ host })).toBeTrue();
    const network = listener({ host });
    expect(network.hostname).toBe(host);
    const authority = host.includes(":") ? `[${host}]:7418` : `${host}:7418`;
    const url = new URL(`http://${authority}`);
    expect(network.accepts(url, authority, 7418)).toBeTrue();
    expect(network.accepts(url, authority, 7419)).toBeFalse();
    expect(network.accepts(url, "other.test:7418", 7418)).toBeFalse();
    expect(network.accepts(new URL("http://localhost:7418"), "localhost:7418", 7418)).toBeFalse();
  }
  const secure = listener({ host: "100.75.1.1", hostnames: ["box.example.ts.net"], tls: { certFile: "/cert", keyFile: "/key" } });
  const name = "box.example.ts.net";
  expect(secure.accepts(new URL("https://" + name), name, 443)).toBeTrue();
  expect(secure.accepts(new URL("http://" + name), name, 80)).toBeFalse();
  expect(secure.accepts(new URL("https://" + name), "100.75.1.1", 443)).toBeFalse();
});

test("invalid listeners and incomplete TLS configuration fail closed", async () => {
  for (const host of ["0.0.0.0", "::", "100.63.0.1", "100.128.0.1", "172.32.0.1", "203.0.113.2", "example.com", "::ffff:127.0.0.1"]) {
    expect(valid({ host })).toBeFalse();
    expect(() => listener({ host })).toThrow();
  }
  for (const name of ["*.test", "example.com:443", "host/path", "example..com", "192.168.0.1"]) {
    expect(() => listener({ hostnames: [name] })).toThrow();
  }
  expect(valid({ tls: { certFile: "/cert" } })).toBeFalse();
  await expect(loadTls({ tls: { certFile: "relative.pem", keyFile: "/key" } })).rejects.toThrow("absolute");
  await expect(loadTls({ tls: { certFile: "/nonexistent/cert", keyFile: "/nonexistent/key" } })).rejects.toThrow();
});

test("HTTPS on a configured address enforces same-origin sign-in and sets Secure cookies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "windline-cert-"));
  try {
    const certFile = join(dir, "cert.pem");
    const keyFile = join(dir, "key.pem");
    const host = process.platform === "linux" ? "127.0.0.2" : "127.0.0.1";
    const cert = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyFile, "-out", certFile, "-days", "1", "-subj", "/CN=box.test",
      "-addext", `subjectAltName=IP:${host},DNS:box.test`]);
    expect(cert.exitCode).toBe(0);
    const site = await installation({ host, hostnames: ["box.test"], tls: { certFile, keyFile } });
    try {
      expect(site.core.rejected).toEqual([]);
      const tls = { ca: await Bun.file(certFile).text() };
      const url = site.url;
      const port = new URL(url).port;
      expect((await fetch(url, { tls })).status).toBe(200);
      expect((await fetch(url, { tls, headers: { Host: `box.test:${port}` } })).status).toBe(200);
      expect((await fetch(url, { tls, headers: { Host: `wrong.test:${port}`, "X-Forwarded-Host": `${host}:${port}` } })).status).toBe(403);
      const post = (op: string, body: object, cookie = "", origin = url) => fetch(url + "/api/" + op, {
        method: "POST", tls, body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      });
      const login = { provider: "localauth" };
      expect((await post("auth/begin", login, "", url.replace("https:", "http:"))).status).toBe(403);
      expect((await post("auth/begin", login, "", `https://box.test:${port}`)).status).toBe(403);
      const start = await post("auth/begin", login);
      expect(start.status).toBe(200);
      const visitor = start.headers.getSetCookie()[0];
      expect(visitor).toContain("; Secure");
      const { attemptId } = await start.json() as { attemptId: string };
      const complete = await post("auth/complete", {
        attemptId, payload: { username: site.username, password: site.password },
      }, visitor.split(";")[0]);
      expect(complete.status).toBe(200);
      const session = complete.headers.getSetCookie()[0];
      expect(session).toContain("; Secure");
      expect(session).toContain("HttpOnly");
      const logout = await post("auth/logout", {}, session.split(";")[0]);
      expect(logout.status).toBe(200);
      expect(logout.headers.getSetCookie().some(value => value.includes("Max-Age=0") && value.includes("; Secure"))).toBeTrue();
    } finally {
      await site.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);
