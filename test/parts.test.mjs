import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Browser, forms } from "../src/browser.mjs";
import { certs } from "../src/certs.mjs";
import { assertLocal } from "../src/local.mjs";
import { FakeProvider } from "../src/provider.mjs";
import { TEXT } from "../src/text.mjs";
import { size } from "../src/value.mjs";

const bin = new URL("../bin/falsepaid.mjs", import.meta.url).pathname;
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "falsepaid-"));

test("only local addresses are allowed", async () => {
  for (const x of ["127.0.0.1", "localhost", "shop.localhost", "10.1.2.3", "172.17.0.1", "[::1]"])
    await assertLocal(`http://${x}:3000/`);
  for (const x of ["8.8.8.8", "172.32.0.1", "[2001:db8::1]", "0.0.0.0"])
    await assert.rejects(assertLocal(`https://${x}/`), /refused/);
});

test("the command refuses an app on the internet", () => {
  const r = spawnSync(process.execPath, [bin, "check", "x.mjs", "--app", "https://8.8.8.8"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr.toString(), /refused/);
});

test("the certificate works for the providers and for nothing else", async () => {
  const dir = temp();
  const tls = certs(dir);
  assert.equal(fs.existsSync(path.join(dir, "ca.key")), false);
  const provider = new FakeProvider();
  const { port } = await provider.listen(0, "127.0.0.1", tls);
  const get = (servername) =>
    new Promise((ok, no) =>
      https
        .get(
          {
            port,
            host: "127.0.0.1",
            servername,
            ca: fs.readFileSync(tls.ca),
            path: "/v1/account",
            headers: { host: servername },
          },
          (r) => ok(r.statusCode),
        )
        .on("error", no),
    );
  assert.equal(await get("api.stripe.com"), 200);
  await assert.rejects(get("example.com"));
  provider.stop();
  execFileSync("openssl", ["verify", "-CAfile", tls.ca, path.join(dir, "server.pem")]);
});

test("forms are read like a browser would send them", () => {
  const [f] = forms(`<form action="/pay?a=1&amp;b=2" method="POST">
    <input type="hidden" name="token" value="a&quot;b"><input name="qty" value="2">
    <input type="checkbox" name="news"><input type="radio" name="how" value="card" checked>
    <select name="land"><option value="KR">Korea<option value="BE" selected>Belgium</select>
    <button name="go" value="1">Pay</button></form>`);
  assert.equal(f.action, "/pay?a=1&b=2");
  assert.deepEqual(f.data, { token: 'a"b', qty: "2", how: "card", land: "BE" });
});

test("both languages have the same words", () => {
  assert.deepEqual(Object.keys(TEXT.ko).sort(), Object.keys(TEXT.en).sort());
});

test("an app that limits requests gets the pause that it asks for", async () => {
  let seen = 0;
  const server = http.createServer((q, r) => {
    r.writeHead(++seen === 1 ? 429 : 200, { "retry-after": "1" });
    r.end();
  });
  await new Promise((k) => server.listen(0, "127.0.0.1", k));
  const page = await new Browser(`http://127.0.0.1:${server.address().port}`).get("/");
  server.close();
  assert.deepEqual([page.status, seen], [200, 2]);
});

test("values: numbers stay, dates become the days that are left", () => {
  const day = 86400000;
  const at = Date.now() + 30 * day;
  assert.equal(size(10), 10);
  assert.equal(size("10.5"), 10.5);
  assert.equal(size(null), 0);
  for (const v of [new Date(at), new Date(at).toISOString(), at, Math.floor(at / 1000)])
    assert.equal(Math.round(size(v)), 30);
  assert.equal(size(Date.now() - day), 0);
  assert.throws(() => size("soon"), /bad-value/);
});
