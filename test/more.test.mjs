// Shops for the checks that the demo shop does not need: PayPal's older button payments, credits,
// carts that change, and mistakes that only show in a certain order
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { FakeProvider } from "../src/provider.mjs";
import { run } from "../src/run.mjs";

const later = (ms) => new Promise((k) => setTimeout(k, ms));

async function check(make, connect, company) {
  const provider = new FakeProvider({ company });
  const { port } = await provider.listen(0, "127.0.0.1");
  const api = async (method, path, form) => {
    const body = form && new URLSearchParams(form);
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, body });
    return path.startsWith("/v1") ? r.json() : r.text();
  };
  const orders = new Map();
  const shop = { api, orders, url: "", provider: `http://127.0.0.1:${port}` };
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
    const app = { paid: (id) => orders.get(id).paid, ...connect(orders), provider: company };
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
    cancelled: "open",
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
  assert.equal(Object.keys(r).length, 11);
});

// Credits through Stripe. `bug` names the one mistake that the shop makes
function creditShop(bug) {
  return ({ api, orders }) => {
    const used = new Set();
    const settle = async (order, session, webhook) => {
      const again = used.has(session.id);
      if (bug === "same-moment") await later(50);
      // Looks first and remembers later, but never mixes up two orders
      if (bug === "value-race" && !again) await later(50);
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
        const given = q.get("session");
        if (bug === "no-id" && !given) order.paid = true;
        const s = await api("GET", "/v1/checkout/sessions/" + given);
        // The provider does not know it, and the shop takes that for a success
        if (bug === "made-up" && given && s.error) order.paid = true;
        const loose = bug === "other-order-first" || bug === "same-moment";
        const mine =
          bug === "forgets" ||
          s.id === order.session ||
          (loose && order.session && s.amount_total === order.price);
        if (s.payment_status === "paid" && mine) await settle(order, s);
      },
      "/webhook": async (raw) => {
        const s = JSON.parse(raw).data.object;
        // Any genuine message is good news
        if (bug === "cancelled")
          orders.get(Number(s.client_reference_id)).paid ||= s.status === "expired";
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
  ["value-race", "value-race"],
  ["made-up", "made-up"],
  ["no-id", "made-up"],
  ["cancelled", "cancelled"],
  [null, null],
])
  test("credits: " + (bug ?? "no mistake"), async () => {
    const r = await check(creditShop(bug), credits);
    for (const [k, x] of Object.entries(r)) {
      // These two mistakes also pay twice for a payment that is reported several times at once
      if (k === "value-race" && ["same-moment", "webhook-repeat"].includes(bug)) continue;
      const good = k.startsWith("normal") ? "ok" : "blocked";
      const bad = id === bug ? "open" : "open " + bug;
      assert.equal(x, k === id ? bad : good, k);
    }
    assert.ok("repeat" in r && "enlarge" in r && "value-race" in r);
  });

test("credits: a success counts even if the next try takes it back", async () => {
  const r = await check(creditShop("forgets"), credits);
  assert.equal(r["cheap-for-expensive"], "open");
});

// A cart. `bug` names the one mistake. "single" keeps only the last product, which is no mistake
const PRICES = { sticker: 5, laptop: 99 };
function cartShop(bug) {
  return ({ api, orders, url }) => {
    const carts = new Map();
    const good = (n) =>
      bug === "fraction" ? n > 0 : Number.isInteger(n) && (n > 0 || bug === "negative");
    const pay = async (lines, base) => {
      if (!lines.length) return "{}";
      const id = orders.size + 1;
      const total = lines.reduce((s, l) => s + PRICES[l.price] * l.quantity * 100, 0);
      orders.set(id, { item: lines[0].product, total, paid: false });
      const s = await api("POST", "/v1/checkout/sessions", {
        mode: "payment",
        success_url: `${base}/done?order=${id}&session={CHECKOUT_SESSION_ID}`,
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": Math.round(total),
      });
      if (s.error) return JSON.stringify({ error: s.error.message });
      orders.get(id).session = s.id;
      return JSON.stringify({ id });
    };
    const line = (x) => ({ ...x, price: bug === "stripeId" ? x.stripeId : x.product });
    const put = (x) => {
      const cart = Number(x.cart);
      const quantity = bug === "single" ? 1 : Number(x.quantity);
      if (!good(quantity)) return "{}";
      if (bug === "single") carts.set(cart, []);
      carts.get(cart).push(line({ ...x, quantity }));
      return "{}";
    };
    return {
      "/cart": (raw) => {
        const id = carts.size + 1;
        carts.set(id, []);
        return JSON.stringify({ id });
      },
      "/add": (raw) => put(JSON.parse(raw)),
      "/get-add": (raw, q) => put(Object.fromEntries(q)),
      "/change": (raw) => {
        const x = JSON.parse(raw);
        const cart = carts.get(x.cart);
        // Taking a negative number for "remove this" is fine
        if (!cart[1]) return "{}";
        if (x.quantity < 1 && bug !== "below-zero") cart.splice(1);
        else cart[1].quantity = x.quantity;
        return "{}";
      },
      "/pay": (raw) => {
        const x = JSON.parse(raw);
        return pay(carts.get(x.cart), x.base);
      },
      "/order": (raw) => {
        const x = JSON.parse(raw);
        if (!x.items.every((l) => good(l.quantity))) return "{}";
        return pay(x.items.map(line), x.base);
      },
      "/done": async (raw, q) => {
        const order = orders.get(Number(q.get("order")));
        const s = await api("GET", "/v1/checkout/sessions/" + q.get("session"));
        if (s.payment_status === "paid" && s.id === order.session) order.paid = true;
      },
    };
  };
}
const product = (big) => {
  const name = big ? "laptop" : "sticker";
  return { product: name, stripeId: name, quantity: 1 };
};
const byRequest = (orders) => ({
  start: async ({ browser, big }) => {
    const { id: cart } = await browser.json("POST", "/cart", {});
    await browser.json("POST", "/add", { cart, ...product(big) });
    return (await browser.json("POST", "/pay", { cart, base: browser.base })).id;
  },
  item: (id) => orders.get(id).item,
});
const byLink = (orders) => ({
  start: async ({ browser, big }) => {
    const { id: cart } = await browser.json("POST", "/cart", {});
    await browser.get("/get-add?" + new URLSearchParams({ cart, ...product(big) }));
    return (await browser.json("POST", "/pay", { cart, base: browser.base })).id;
  },
  item: (id) => orders.get(id).item,
});
const byList = (orders) => ({
  start: async ({ browser, big }) =>
    (await browser.json("POST", "/order", { items: [product(big)], base: browser.base })).id,
  item: (id) => orders.get(id).item,
});

const withExtra = (orders) => ({
  start: async ({ browser, big }) => {
    const { id: cart } = await browser.json("POST", "/cart", {});
    await browser.json("POST", "/add", { cart, ...product(big) });
    await browser.json("POST", "/add", { cart, ...product(false) });
    await browser.json("POST", "/change", { cart, quantity: 2 });
    return (await browser.json("POST", "/pay", { cart, base: browser.base })).id;
  },
  item: (id) => orders.get(id).item,
});
for (const bug of ["below-zero", null])
  test(`cart, changed later: ${bug ?? "no mistake"}`, async () => {
    const r = await check(cartShop(bug), withExtra);
    for (const [k, x] of Object.entries(r)) {
      const good = k.startsWith("normal") ? "ok" : "blocked";
      assert.equal(x, k === "quantity" && bug ? "open " + bug : good, k);
    }
  });

for (const [way, connect] of Object.entries({
  "one request each": byRequest,
  "a list": byList,
  links: byLink,
}))
  for (const [bug, id, note] of [
    ["negative", "quantity", "negative"],
    ["fraction", "quantity", "fraction"],
    ["stripeId", "mixed-fields", "field:stripeId"],
    ["single"],
    [null],
  ])
    test(`cart, ${way}: ${bug ?? "no mistake"}`, async () => {
      const r = await check(cartShop(bug), connect);
      assert.ok("quantity" in r && "mixed-fields" in r);
      for (const [k, x] of Object.entries(r))
        assert.equal(x, k === id ? "open " + note : k.startsWith("normal") ? "ok" : "blocked", k);
    });

// A payment company that only the connection file knows. Its webhook carries a signature that does
// not cover the order number
const acme = {
  hosts: ["127.0.0.1"],
  api({ method, path, body, create, find }) {
    if (method === "GET") return [200, find(path.slice(5))];
    const id = "acme" + Math.random().toString(36).slice(2);
    return [200, create({ id, amount: +body.amount, currency: "EUR", order: body.order })];
  },
  webhook: (p) => ({ body: { ...p, sign: "good" } }),
  forge: (p) => [
    ["no signature", { body: { ...p, status: "paid" } }],
    ["wrong signature", { body: { ...p, status: "paid", sign: "bad" } }],
  ],
  swap: (other, p) => ({ body: { ...other, order: p.order, sign: "good" } }),
};

function acmeShop(bug) {
  return ({ provider, orders }) => ({
    "/buy": async (raw, q) => {
      const order = orders.size + 1;
      const body = JSON.stringify({ amount: q.get("price") * 100, order });
      const p = await (await fetch(provider + "/pay", { method: "POST", body })).json();
      orders.set(order, { payment: p.id, paid: false });
      return JSON.stringify({ id: order });
    },
    "/hook": (raw) => {
      const m = JSON.parse(raw);
      const order = orders.get(m.order);
      if (m.sign !== "good" && bug !== "unsigned") return;
      if (m.status !== "paid" && bug !== "pending") return;
      if (m.id !== order.payment && bug !== "swap") return;
      order.paid = true;
    },
  });
}

const acmeApp = () => ({
  webhook: "/hook",
  start: async ({ browser, big }) =>
    (await browser.json("GET", "/buy?price=" + (big ? 990 : 5))).id,
});

test("a payment company from the connection file", async () => {
  const holes = async (bug) => {
    const r = await check(acmeShop(bug), acmeApp, acme);
    assert.equal(r.normal, "ok");
    assert.equal(r["normal-again"], "ok");
    return Object.keys(r).filter((id) => r[id].startsWith("open"));
  };
  const [none, unsigned, pending, swap] = await Promise.all(
    [undefined, "unsigned", "pending", "swap"].map(holes),
  );
  assert.deepEqual(none, []);
  assert.deepEqual(unsigned, ["webhook-forged"]);
  assert.deepEqual(pending, ["cancelled", "declined", "pending"]);
  assert.deepEqual(swap, ["reuse", "cheap-for-expensive"]);
});
