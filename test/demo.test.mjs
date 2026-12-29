import assert from "node:assert/strict";
import { test } from "node:test";
import * as connect from "../examples/demo/connect.mjs";
import { shop } from "../examples/demo/shop.mjs";
import { FakeProvider } from "../src/provider.mjs";
import { run } from "../src/run.mjs";

async function results(careful, app = connect, options) {
  const provider = new FakeProvider();
  const { port } = await provider.listen(0, "127.0.0.1");
  const server = await shop({ careful, provider: `http://127.0.0.1:${port}` });
  try {
    const list = await run(app, provider, server.url, options);
    return Object.fromEntries(list.map((x) => [x.id, x.result]));
  } finally {
    server.close();
    provider.stop();
  }
}

test("finds the holes of the careless shop", async () => {
  assert.deepEqual(await results(false), {
    normal: "ok",
    "webhook-unsigned": "open",
    "webhook-wrong-key": "open",
    "webhook-empty-key": "open",
    "webhook-common-key": "open",
    pending: "open",
    unpaid: "blocked",
    "made-up": "blocked",
    cancelled: "blocked",
    reuse: "open",
    "cheap-for-expensive": "open",
    "lower-amount": "open",
    "cheap-currency": "open",
    quantity: "open",
    "mixed-fields": "open",
    "normal-again": "ok",
  });
});

test("reports no hole in the careful shop", async () => {
  const r = await results(true);
  assert.equal(r.normal, "ok");
  assert.equal(r["normal-again"], "ok");
  const rest = Object.entries(r).filter(([id]) => !id.startsWith("normal"));
  assert.equal(rest.length, 14);
  for (const [id, x] of rest) assert.equal(x, "blocked", id);
});

test("trusts nothing when a normal payment does not work", async () => {
  assert.deepEqual(await results(true, { ...connect, paid: async () => false }, { timeout: 500 }), {
    normal: "failed",
  });
});
