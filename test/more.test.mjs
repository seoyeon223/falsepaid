// Shops for the checks that the demo shop does not need: PayPal's older button payments, credits,
// carts that change, and mistakes that only show in a certain order
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { FakeProvider } from "../src/provider.mjs";
import { run } from "../src/run.mjs";

const later = (ms) => new Promise((k) => setTimeout(k, ms));

async function check(make, connect) {
  const provider = new FakeProvider();
  const { port } = await provider.listen(0, "127.0.0.1");
  const api = async (method, path, form) => {
    const body = form && new URLSearchParams(form);
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, body });
    return path.startsWith("/v1") ? r.json() : r.text();
  };
  const orders = new Map();
  const shop = { api, orders, url: "" };
  const routes = make(shop);
  const server = http.createServer(async (q, r) => {
    const u = new URL(q.url, "http://x");
    let raw = "";
    for await (const x of q) raw += x;
    const text = await routes[u.pathname](raw, u.searchParams);
    r.end(text ?? "");
  });
  await new Promise((k) => server.listen(0, "127.0.0.1", k));
  shop.url = `http://127.0.0.1:${server.address().port}`;
  try {
    const app = { paid: (id) => orders.get(id).paid, ...connect(orders) };
    const list = await run(app, provider, shop.url, { timeout: 3000 });
    return Object.fromEntries(list.map((x) => [x.id, x.note ? `${x.result} ${x.note}` : x.result]));
  } finally {
    server.closeAllConnections();
    server.close();
    provider.stop();
  }
}

function paypalShop(careful) {
  return (shop) => {
    const { api, orders } = shop;
    const seen = new Set();
    return {
      "/buy": (raw, q) => {
        const id = orders.size + 1;
        orders.set(id, { price: q.get("price"), paid: false });
        const fields = {
          cmd: "_xclick",
          business: "shop@example.test",
          amount: q.get("price") + ".00",
          currency_code: "USD",
          notify_url: shop.url + "/ipn?order=" + id,
          return: shop.url + "/done",
          custom: id,
        };
        const inputs = Object.entries(fields)
          .map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`)
          .join("");
        const form = `<form action="https://www.paypal.com/cgi-bin/webscr" method="post">${inputs}</form>`;
        return JSON.stringify({ id, form });
      },
      "/ipn": async (raw, q) => {
        const p = new URLSearchParams(raw);
        const order = orders.get(Number(q.get("order")));
        const answer = await api("POST", "/cgi-bin/webscr", "cmd=_notify-validate&" + raw);
        if (answer !== "VERIFIED") return;
        const fine =
          p.get("payment_status") === "Completed" &&
          p.get("business") === "shop@example.test" &&
          p.get("custom") === q.get("order") &&
          p.get("mc_currency") === "USD" &&
          Number(p.get("mc_gross")) >= Number(order.price) &&
          !seen.has(p.get("txn_id"));
        seen.add(p.get("txn_id"));
        if (fine || !careful) order.paid = true;
      },
      "/done": () => {},
    };
  };
}
const paypal = () => ({
  start: async (o) => JSON.parse((await o.browser.get("/buy?price=" + (o.big ? 99 : 5))).text).id,
});

test("PayPal button payments: careless shop", async () => {
  assert.deepEqual(await check(paypalShop(false), paypal), {
    normal: "ok",
    "webhook-unsigned": "blocked",
    "wrong-receiver": "open",
    unpaid: "blocked",
    pending: "open",
    reuse: "open",
    "cheap-for-expensive": "open",
    "lower-amount": "open",
    "cheap-currency": "open",
    "normal-again": "ok",
  });
});

test("PayPal button payments: careful shop", async () => {
  const r = await check(paypalShop(true), paypal);
  for (const [id, x] of Object.entries(r))
    assert.equal(x, id.startsWith("normal") ? "ok" : "blocked", id);
  assert.equal(Object.keys(r).length, 10);
});

// Credits through Stripe. `bug` names the one mistake that the shop makes
function creditShop(bug) {
  return ({ api, orders }) => {
    const used = new Set();
    const settle = async (order, session, webhook) => {
      const again = used.has(session.id);
      if (bug === "same-moment") await later(50);
      const careless = bug === "other-order-first" || bug === "webhook-repeat";
      if (again && !(webhook && careless)) {
        if (bug === "forgets" && session.id !== order.session) order.paid = false;
        return;
      }
      used.add(session.id);
      order.paid = true;
      if (bug === "webhook-repeat" || !again) order.credits += 10;
    };
    return {
      "/buy": async (raw, q) => {
        const id = orders.size + 1;
        const order = { paid: false, credits: 0, price: Number(q.get("price")) * 100 };
        orders.set(id, order);
        const s = await api("POST", "/v1/checkout/sessions", {
          mode: "payment",
          success_url: `${q.get("url")}/done?order=${id}&session={CHECKOUT_SESSION_ID}`,
          client_reference_id: id,
          "line_items[0][price_data][currency]": "usd",
          "line_items[0][price_data][unit_amount]": order.price,
        });
        order.session = s.id;
        return String(id);
      },
      "/done": async (raw, q) => {
        const order = orders.get(Number(q.get("order")));
        const s = await api("GET", "/v1/checkout/sessions/" + q.get("session"));
        const loose = bug === "other-order-first" || bug === "same-moment";
        const mine =
          bug === "forgets" ||
          s.id === order.session ||
          (loose && order.session && s.amount_total === order.price);
        if (s.payment_status === "paid" && mine) await settle(order, s);
      },
      "/webhook": async (raw) => {
        const s = JSON.parse(raw).data.object;
        const real = await api("GET", "/v1/checkout/sessions/" + s.id);
        const order = orders.get(Number(s.client_reference_id));
        if (real.payment_status !== "paid" || s.id !== order.session) return;
        await settle(order, real, true);
      },
      "/add": async (raw, q) => {
        const order = orders.get(Number(q.get("order")));
        const s = await api("GET", "/v1/checkout/sessions/" + order.session);
        // A changed cart needs a new payment. The mistake: a paid session stays valid
        if (bug !== "after-paying" || s.payment_status !== "paid") order.session = null;
      },
    };
  };
}
const credits = (orders) => ({
  webhook: "/webhook",
  webhookSecret: "whsec_x",
  start: async ({ browser, big }) =>
    Number((await browser.get(`/buy?price=${big ? 99 : 5}&url=${browser.base}`)).text),
  value: (id) => orders.get(id).credits,
  enlarge: ({ browser, order }) => browser.get("/add?order=" + order),
});

for (const [bug, id] of [
  ["other-order-first", "reuse"],
  ["same-moment", "reuse"],
  ["webhook-repeat", "webhook-repeat"],
  ["after-paying", "enlarge"],
  [null, null],
])
  test("credits: " + (bug ?? "no mistake"), async () => {
    const r = await check(creditShop(bug), credits);
    for (const [k, x] of Object.entries(r)) {
      const good = k.startsWith("normal") ? "ok" : "blocked";
      const bad = id === bug ? "open" : "open " + bug;
      assert.equal(x, k === id ? bad : good, k);
    }
    assert.ok("repeat" in r && "enlarge" in r);
  });

test("credits: a success counts even if the next try takes it back", async () => {
  const r = await check(creditShop("forgets"), credits);
  assert.equal(r["cheap-for-expensive"], "open");
});
