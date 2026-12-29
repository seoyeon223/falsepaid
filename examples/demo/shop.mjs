// A tiny shop that takes card payments through Stripe Checkout. The careless version makes the
// mistakes that real apps made. Run it alone: node shop.mjs careless 3000 http://127.0.0.1:4010
import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

const PRICES = { sticker: 500, laptop: 99000 };

export async function shop({ careful, provider, port = 0, secret = "whsec_demo" }) {
  const orders = new Map();
  let url;
  const stripe = async (method, path, form) => {
    const headers = { authorization: "Bearer sk_test_demo" };
    const body = form && new URLSearchParams(form);
    return (await fetch(provider + "/v1/" + path, { method, headers, body })).json();
  };

  async function buy(form) {
    const id = crypto.randomUUID();
    const item = form.get("item");
    const quantity = Number(form.get("quantity") ?? 1);
    // Careless: 0.01 of a laptop is a cheap laptop
    if (careful && !(Number.isInteger(quantity) && quantity > 0)) return { error: "quantity" };
    const price = PRICES[item] * quantity;
    // Careless: the browser decides how much to pay, and in which currency
    const amount = careful ? price : Number(form.get("amount") ?? PRICES[item]) * quantity;
    const currency = careful ? "usd" : (form.get("currency") ?? "usd");
    const session = await stripe("POST", "checkout/sessions", {
      mode: "payment",
      success_url: `${url}/thanks?order=${id}&session_id={CHECKOUT_SESSION_ID}`,
      client_reference_id: id,
      "line_items[0][quantity]": 1,
      "line_items[0][price_data][currency]": currency,
      "line_items[0][price_data][unit_amount]": amount,
      "line_items[0][price_data][product_data][name]": item,
    });
    orders.set(id, { item, price, session: session.id, paid: false });
    return { id, pay: session.url };
  }

  async function thanks(query) {
    const order = orders.get(query.get("order"));
    const session = await stripe("GET", "checkout/sessions/" + query.get("session_id"));
    // Careless: any paid session is fine, also one that belongs to another order
    const mine =
      session.id === order.session &&
      session.amount_total === order.price &&
      session.currency === "usd";
    if (session.payment_status === "paid" && (mine || !careful)) order.paid = true;
    return { paid: order.paid };
  }

  function webhook(raw, signature) {
    const event = JSON.parse(raw);
    const session = event.data.object;
    // Careless: anybody can send this
    if (careful && !signed(raw, signature, secret)) return null;
    const order = orders.get(session.client_reference_id);
    // Careless: a completed checkout can still wait for a bank debit
    const arrived = session.payment_status === "paid" || !careful;
    if (event.type === "checkout.session.completed" && arrived) order.paid = true;
    return {};
  }

  const server = http.createServer(async (q, r) => {
    const { pathname, searchParams } = new URL(q.url, "http://x");
    let raw = "";
    for await (const x of q) raw += x;
    let answer;
    if (pathname === "/buy") answer = await buy(new URLSearchParams(raw));
    if (pathname === "/thanks") answer = await thanks(searchParams);
    if (pathname === "/webhook") answer = webhook(raw, q.headers["stripe-signature"] ?? "");
    if (pathname.startsWith("/orders/")) {
      const { paid, item } = orders.get(pathname.slice(8));
      answer = { paid, item };
    }
    r.writeHead(answer ? 200 : 400, { "content-type": "application/json" });
    r.end(JSON.stringify(answer ?? {}));
  });
  await new Promise((k) => server.listen(port, "127.0.0.1", k));
  url = `http://127.0.0.1:${server.address().port}`;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { url, close };
}

function signed(raw, header, secret) {
  const { t, v1 = "" } = Object.fromEntries(header.split(",").map((x) => x.split("=")));
  const want = crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return v1.length === want.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(want));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [, , kind, port, provider] = process.argv;
  console.log((await shop({ careful: kind === "careful", port: +port, provider })).url);
}
