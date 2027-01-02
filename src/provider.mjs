// A stand-in for Stripe, Mollie, PayPal and Toss Payments. The checks decide whether a payment
// was made. Nothing is ever sent to a real provider.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import crypto from "node:crypto";
import { assertLocal, patiently } from "./local.mjs";
const rid = (p) => p + crypto.randomBytes(10).toString("hex");
// Stripe sends nested values as a[b][0][c]=1
const unform = (s) => {
  const o = {};
  for (const [k, v] of new URLSearchParams(s)) {
    const p = k.replace(/\]/g, "").split("[");
    let c = o;
    p.forEach((x, i) => {
      if (i === p.length - 1) c[x] = v;
      else c = c[x] ??= {};
    });
  }
  return o;
};
export const HOSTS = [
  "api.stripe.com",
  "api.mollie.com",
  "api.paypal.com",
  "api-m.paypal.com",
  "api.sandbox.paypal.com",
  "api-m.sandbox.paypal.com",
  "ipnpb.paypal.com",
  "ipnpb.sandbox.paypal.com",
  "www.paypal.com",
  "www.sandbox.paypal.com",
  "api.tosspayments.com",
];
// What the customer types on Stripe's payment page
const BUYER = {
  name: "B B",
  email: "buyer@example.test",
  phone: null,
  address: {
    line1: "s 1",
    line2: null,
    city: "x",
    state: "NY",
    postal_code: "10001",
    country: "US",
  },
};
// Without the real host name (plain HTTP with a changed base URL), the path tells the provider
const guess = (path) =>
  /^\/v1\/oauth2|^\/v2\/checkout/.test(path)
    ? "api.paypal.com"
    : path === "/cgi-bin/webscr"
      ? "www.paypal.com"
      : /^\/v2\//.test(path)
        ? "api.mollie.com"
        : /^\/v1\/payments/.test(path)
          ? "api.tosspayments.com"
          : "api.stripe.com";

// PayPal compares the fields, not their order
const same = (body) => {
  const p = new URLSearchParams(body);
  p.delete("cmd");
  p.sort();
  return p.toString();
};

export class FakeProvider {
  // company: another payment company, described by the connection file (its "provider" export)
  constructor({ state, company } = {}) {
    this.servers = [];
    this.company = company;
    this.state = state;
    this.db = new Map();
    this.prices = {};
    this.hooks = [];
    this.issued = new Set();
    this.log = [];
    if (state && fs.existsSync(state)) {
      const x = JSON.parse(fs.readFileSync(state));
      this.db = new Map(x.db);
      this.hooks = x.hooks;
      this.prices = x.prices;
    }
  }
  // Products and webhook addresses that the app registered are kept for the next run
  save() {
    const x = { db: [...this.db], hooks: this.hooks, prices: this.prices };
    if (this.state) fs.writeFileSync(this.state, JSON.stringify(x));
  }
  handle(q, r) {
    let d = "";
    q.on("data", (x) => (d += x));
    q.on("end", () => {
      let o;
      try {
        const u = new URL(q.url, "https://x");
        const name = (q.headers.host || "").split(":")[0];
        const own = this.company?.hosts.includes(name);
        const host = own || HOSTS.includes(name) ? name : guess(u.pathname);
        const query = { q: u.searchParams.get("email"), expand: u.searchParams.getAll("expand[]") };
        o = own
          ? this.ask(q.method, u, d)
          : this.route(host, q.method, u.pathname, d, { ...q.headers, ...query });
      } catch (e) {
        o = [500, { error: { message: e.message } }];
      }
      this.log.push(`${q.headers.host} ${q.method} ${q.url} ${o[0]}`);
      const plain = typeof o[1] === "string";
      r.writeHead(o[0], { "content-type": plain ? "text/plain" : "application/json" });
      r.end(plain ? o[1] : o[1] === null ? "" : JSON.stringify(o[1]));
    });
  }
  // tls: { key, cert } serves HTTPS, otherwise plain HTTP
  async listen(port, host, tls) {
    const f = (q, r) => this.handle(q, r);
    const server = tls ? https.createServer(tls, f) : http.createServer(f);
    await new Promise((k, j) => server.on("error", j).listen(port, host, k));
    this.servers.push(server);
    return server.address();
  }
  stop() {
    for (const s of this.servers) {
      s.closeAllConnections();
      s.close();
    }
  }
  // A request to the company of the connection file
  ask(method, { pathname: path, searchParams }, text) {
    let body = text;
    try {
      body = JSON.parse(text);
    } catch {}
    const create = (o) => {
      const p = { custom: true, status: "open", ...o };
      this.db.set(p.id, p);
      return p;
    };
    const find = (id) => this.db.get(id);
    const query = Object.fromEntries(searchParams);
    return this.company.api({ method, path, query, body, create, find }) ?? [404, {}];
  }
  route(h, m, p, d, hd) {
    return h === "api.mollie.com"
      ? this.mollie(m, p, d)
      : h === "api.stripe.com"
        ? this.stripe(m, p, d, hd)
        : h === "api.tosspayments.com"
          ? this.toss(m, p, d)
          : /^api(-m)?(\.sandbox)?\.paypal\.com$/.test(h)
            ? this.paypal(m, p, d)
            : /paypal\.com$/.test(h) && p === "/cgi-bin/webscr"
              ? [200, this.issued.has(same(d)) ? "VERIFIED" : "INVALID"]
              : [404, {}];
  }
  stripe(m, p, d, hd = {}) {
    if (/sk_live/.test(hd.authorization)) this.live = true;
    const b = unform(d),
      a = p.split("/").slice(2),
      miss = [
        404,
        {
          error: {
            type: "invalid_request_error",
            code: "resource_missing",
            message: "No such object",
          },
        },
      ];
    // Stripe takes whole numbers only, and nothing below zero
    const bad = (param) => [
      400,
      { error: { type: "invalid_request_error", param, message: `Invalid ${param}` } },
    ];
    if (a[0] === "payment_intents") {
      if (m === "POST" && !a[1]) {
        if (!/^\d+$/.test(b.amount) || +b.amount < 1) return bad("amount");
        const o = {
          id: rid("pi_"),
          object: "payment_intent",
          amount: +b.amount,
          amount_received: 0,
          currency: b.currency,
          status: "requires_payment_method",
          metadata: b.metadata || {},
          livemode: false,
          customer: b.customer ?? null,
          latest_charge: null,
          payment_method: null,
          payment_method_types: Object.values(b.payment_method_types || { 0: "card" }),
        };
        o.client_secret = o.id + "_secret_x";
        // Confirmed by the server: the payment now waits for the bank (3-D Secure)
        if (b.payment_method) o.payment_method = b.payment_method;
        if (b.confirm === "true")
          Object.assign(o, { status: "requires_action", next_action: { type: "use_stripe_sdk" } });
        this.db.set(o.id, o);
        return [200, o];
      }
      const o = this.db.get(a[1]);
      if (!o) return miss;
      if (m === "POST") Object.assign(o.metadata, b.metadata || {});
      if (m === "POST" && a[2] === "cancel") o.status = "canceled";
      const x = { ...o };
      if (hd.expand?.includes("payment_method") && o.payment_method)
        x.payment_method = this.stripe("GET", "/v1/payment_methods/" + o.payment_method, "")[1];
      if (hd.expand?.includes("latest_charge") && o.latest_charge)
        x.latest_charge = this.db.get(o.latest_charge);
      return [200, x];
    }
    if (a[0] === "checkout") {
      if (m === "POST" && !a[2]) {
        const li = Object.values(b.line_items || b.subscription_data?.items || {});
        for (const l of li) {
          if (!/^[1-9]\d*$/.test(l.quantity ?? 1)) return bad("line_items[quantity]");
          if (!/^\d+$/.test(l.price_data?.unit_amount ?? 0)) return bad("line_items[unit_amount]");
        }
        const amt = li.reduce(
            (s, l) =>
              s +
              (+l.quantity || 1) *
                +(
                  l.price_data?.unit_amount ??
                  this.prices[l.price] ??
                  this.db.get(l.price ?? l.plan)?.unit_amount ??
                  0
                ),
            0,
          ),
          o = {
            id: rid("cs_test_"),
            object: "checkout.session",
            mode: b.mode ?? (b.subscription_data ? "subscription" : "payment"),
            amount_total: amt,
            amount_subtotal: amt,
            currency:
              (li[0]?.price_data ?? this.db.get(li[0]?.price ?? li[0]?.plan))?.currency ?? "usd",
            client_reference_id: b.client_reference_id ?? null,
            metadata: b.metadata || {},
            payment_status: "unpaid",
            status: "open",
            success_url: b.success_url,
            livemode: false,
            created: Math.floor(Date.now() / 1000),
            items: li.map((l) => ({
              id: rid("li_"),
              object: "item",
              quantity: +(l.quantity ?? 1),
              price: this.db.get(l.price ?? l.plan) ?? { object: "price", ...l.price_data },
            })),
          };
        o.url = "https://checkout.stripe.com/c/pay/" + o.id;
        if (o.mode === "subscription")
          Object.assign(o, {
            email: b.customer_email,
            customer: b.customer ?? null,
            subscription: null,
            line: li[0]?.price ?? li[0]?.plan,
          });
        this.db.set(o.id, o);
        return [200, o];
      }
      const o = this.db.get(a[2]);
      if (o && a[3] === "line_items")
        return [200, { object: "list", data: o.items, has_more: false, url: p }];
      return o ? [200, o] : miss;
    }
    if (a[0] === "webhook_endpoints") {
      if (m === "POST") {
        const o = {
          id: rid("we_"),
          object: "webhook_endpoint",
          url: b.url,
          secret: rid("whsec_"),
          status: "enabled",
          enabled_events: Object.values(b.enabled_events || {}),
          livemode: false,
        };
        this.hooks.push(o);
        return [200, o];
      }
      if (m === "DELETE") return [200, { id: a[1], object: "webhook_endpoint", deleted: true }];
      const o = this.hooks.find((x) => x.id === a[1]);
      return o
        ? [200, o]
        : a[1]
          ? miss
          : [200, { object: "list", data: this.hooks, has_more: false }];
    }
    const list = (k, f = () => 1) => ({
        object: "list",
        data: [...this.db.values()].filter((x) => x.object === k && f(x)),
        has_more: false,
        url: p,
      }),
      obj = (k, pre, f = {}) => {
        const o = {
          id: rid(pre),
          object: k,
          livemode: false,
          created: Math.floor(Date.now() / 1000),
          metadata: {},
          ...b,
          ...f,
        };
        this.db.set(o.id, o);
        return [200, o];
      };
    if (a[0] === "customers") {
      if (a[1] === "search") return [200, { ...list("customer"), data: [] }];
      if (m === "POST" && !a[1])
        return obj("customer", "cus_", { subscriptions: { object: "list", data: [] } });
      if (!a[1]) return [200, list("customer", (c) => !hd.q || c.email === hd.q)];
      const o = this.db.get(a[1]);
      if (o && m === "POST") Object.assign(o, b);
      return o ? [200, o] : miss;
    }
    if (a[0] === "products" || a[0] === "prices") {
      const k = a[0].slice(0, -1);
      if (m === "POST" && !a[1])
        return obj(k, k === "price" ? "price_" : "prod_", {
          active: true,
          ...(k === "price"
            ? { unit_amount: +b.unit_amount, type: b.recurring ? "recurring" : "one_time" }
            : {}),
        });
      const o = this.db.get(a[1]);
      if (o && m === "POST") Object.assign(o, b);
      return o ? [200, o] : miss;
    }
    if (a[0] === "subscriptions") {
      const o = this.db.get(a[1]);
      return o ? [200, o] : miss;
    }
    if (a[0] === "charges") {
      const o = this.db.get(a[1]);
      return o ? [200, o] : miss;
    }
    if (a[0] === "account")
      return [
        200,
        {
          id: "acct_x",
          object: "account",
          country: "US",
          default_currency: "usd",
          charges_enabled: true,
          payouts_enabled: true,
          capabilities: { card_payments: "active", transfers: "active" },
          settings: { payments: {}, dashboard: {} },
        },
      ];
    if (a[0] === "billing_portal")
      return [200, { id: rid("bpc_"), object: "billing_portal.configuration" }];
    if (a[0] === "payment_methods")
      return [
        200,
        {
          id: a[1],
          object: "payment_method",
          type: "card",
          card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2032 },
          billing_details: { name: "B", email: null },
        },
      ];
    return miss;
  }
  mollie(m, p, d) {
    const a = p.split("/").slice(2);
    if (a[0] === "customers") return [201, { resource: "customer", id: rid("cst_") }];
    if (a[0] !== "payments") return [404, { status: 404, title: "Not Found", detail: "none" }];
    if (m === "POST") {
      const b = JSON.parse(d);
      if (!(+b.amount?.value > 0))
        return [422, { status: 422, title: "Unprocessable Entity", detail: "Invalid amount" }];
      const o = {
        resource: "payment",
        id: rid("tr_"),
        mode: "test",
        createdAt: new Date().toISOString(),
        amount: b.amount,
        description: b.description,
        method: [b.method].flat()[0] || null,
        metadata: b.metadata || null,
        status: "open",
        profileId: "pfl_x",
        sequenceType: "oneoff",
        redirectUrl: b.redirectUrl,
        webhookUrl: b.webhookUrl,
      };
      o._links = {
        self: { href: "https://api.mollie.com/v2/payments/" + o.id, type: "application/hal+json" },
        checkout: { href: "https://www.mollie.com/checkout/" + o.id, type: "text/html" },
      };
      this.db.set(o.id, o);
      return [201, o];
    }
    const o = this.db.get(a[1]);
    return o ? [200, o] : [404, { status: 404, title: "Not Found", detail: "No payment exists" }];
  }
  // PayPal Orders v2: money moves only when the app calls capture on an APPROVED order
  paypal(m, p, d) {
    if (p === "/v1/oauth2/token")
      return [200, { access_token: "t", token_type: "Bearer", expires_in: 32000, scope: "x" }];
    const a = p.split("/").slice(4),
      b = d ? JSON.parse(d) : {},
      no = (s, i) => [
        s,
        {
          name: s === 404 ? "RESOURCE_NOT_FOUND" : "UNPROCESSABLE_ENTITY",
          details: [{ issue: i }],
          message: i,
        },
      ];
    if (!p.startsWith("/v2/checkout/orders")) return no(404, "INVALID_RESOURCE_ID");
    if (m === "POST" && !a[0]) {
      if (b.purchase_units?.some((u) => !(+u.amount?.value > 0)))
        return no(422, "CANNOT_BE_ZERO_OR_NEGATIVE");
      const id = crypto.randomBytes(9).toString("hex").slice(0, 17).toUpperCase(),
        o = {
          id,
          intent: b.intent,
          status: "CREATED",
          create_time: new Date().toISOString(),
          return_url:
            b.application_context?.return_url ??
            b.payment_source?.paypal?.experience_context?.return_url,
          purchase_units: b.purchase_units.map((u) => ({ reference_id: "default", ...u })),
          links: [
            {
              href: "https://www.sandbox.paypal.com/checkoutnow?token=" + id,
              rel: "approve",
              method: "GET",
            },
            {
              href: "https://api.sandbox.paypal.com/v2/checkout/orders/" + id,
              rel: "self",
              method: "GET",
            },
          ],
        };
      this.db.set(id, o);
      return [201, o];
    }
    const o = this.db.get(a[0]);
    if (!o) return no(404, "INVALID_RESOURCE_ID");
    if (m === "PATCH") {
      for (const x of b) if (x.path.endsWith("custom_id")) o.purchase_units[0].custom_id = x.value;
      return [204, null];
    }
    if (a[1] === "capture") {
      if (o.status === "COMPLETED") return no(422, "ORDER_ALREADY_CAPTURED");
      if (o.status !== "APPROVED") return no(422, "ORDER_NOT_APPROVED");
      o.status = "COMPLETED";
      for (const u of o.purchase_units)
        u.payments = {
          captures: [
            {
              id: crypto.randomBytes(9).toString("hex").slice(0, 17).toUpperCase(),
              // The order says COMPLETED even while an eCheck is on its way
              status: o.held ? "PENDING" : "COMPLETED",
              amount: u.amount,
              final_capture: true,
              custom_id: u.custom_id,
              create_time: new Date().toISOString(),
            },
          ],
        };
    }
    return [200, o];
  }
  // Toss Payments: the payment window makes a paymentKey, and the app must call confirm
  tossStart(orderId, amount, success_url) {
    const k = rid("tviva");
    this.db.set(k, {
      toss: 1,
      success_url,
      paymentKey: k,
      orderId: String(orderId),
      totalAmount: +amount,
      status: "READY",
      method: "카드",
      useEscrow: false,
      secret: rid("ps_"),
      card: { approveNo: "00000000", issuerCode: "41" },
    });
    return k;
  }
  toss(m, p, d) {
    const a = p.split("/").slice(3),
      e = (s, code) => [s, { code, message: code }],
      find = (f) => [...this.db.values()].filter((x) => x.toss).find(f);
    if (a[0] === "confirm") {
      const b = JSON.parse(d),
        o = find((x) => x.paymentKey === b.paymentKey);
      if (!o || o.status === "READY") return e(404, "NOT_FOUND_PAYMENT_SESSION");
      if (o.status === "DONE") return e(400, "ALREADY_PROCESSED_PAYMENT");
      if (o.orderId !== b.orderId || o.totalAmount !== +b.amount) return e(400, "INVALID_REQUEST");
      Object.assign(o, { status: "DONE", approvedAt: new Date().toISOString() });
      return [200, o];
    }
    const o =
      a[0] === "orders"
        ? find((x) => x.orderId === a[1] && x.status !== "READY")
        : find((x) => x.paymentKey === a[0]);
    if (!o) return e(404, "NOT_FOUND_PAYMENT");
    if (a[1] === "cancel") o.status = "CANCELED";
    return [200, o];
  }
  charge(o, status) {
    const c = {
      id: rid("ch_"),
      object: "charge",
      amount: o.amount,
      status,
      paid: status === "succeeded",
      captured: status === "succeeded",
      customer: o.customer,
      payment_intent: o.id,
      payment_method: "pm_x",
      metadata: {},
      payment_method_details: { type: "card", card: { brand: "visa", last4: "4242" } },
    };
    this.db.set(c.id, c);
    return c.id;
  }
  // A declined card: no money moved, but Stripe keeps a failed charge that the browser can see
  decline(id) {
    const o = this.db.get(id);
    if (o.resource === "payment" || o.custom) return (o.status = "failed");
    if (o.object !== "payment_intent") return null;
    Object.assign(o, {
      status: "requires_payment_method",
      last_payment_error: { type: "card_error", code: "card_declined", message: "declined" },
    });
    return (o.latest_charge = this.charge(o, "failed"));
  }
  // The customer gave up. Returns the genuine webhook about that, if the provider sends one
  cancel(id) {
    const o = this.db.get(id);
    if (o.resource === "payment" || o.custom) o.status = "canceled";
    const session = o.object === "checkout.session";
    if (!session && o.object !== "payment_intent") return undefined;
    o.status = session ? "expired" : "canceled";
    const type = session ? "checkout.session.expired" : "payment_intent.canceled";
    const list = this.hooks.at(-1)?.enabled_events ?? [];
    // Stripe sends only the events that the app asked for
    if (list.length && !list.includes(type) && !list.includes("*")) return undefined;
    return { ...this.envelope(type), data: { object: o } };
  }
  // The customer chose a slow method, such as a bank debit. Nothing has been received yet
  hold(id) {
    const o = this.db.get(id);
    o.held = true;
    if (o.object === "payment_intent") o.status = "processing";
    else if (o.object === "checkout.session")
      Object.assign(o, { status: "complete", customer_details: BUYER });
    else if (o.purchase_units) o.status = "APPROVED";
    else o.status = "pending";
  }
  // PayPal Payments Standard: no API call, only a form in the page that leads to PayPal
  form(data) {
    const n = (k) => Number(data[k]) || 0;
    let sum = n("amount") * (n("quantity") || 1) + n("shipping") + n("tax") + n("handling");
    for (let i = 1; data["amount_" + i]; i++)
      sum += n("amount_" + i) * (n("quantity_" + i) || 1) + n("shipping_" + i) + n("tax_" + i);
    sum += n("tax_cart") + n("handling_cart") - n("discount_amount") - n("discount_amount_cart");
    const o = {
      ipn: true,
      id: crypto.randomBytes(9).toString("hex").slice(0, 17).toUpperCase(),
      data,
      amount: { value: sum.toFixed(2), currency_code: data.currency_code ?? "USD" },
      status: "created",
      notify_url: data.notify_url,
      return_url: data.return,
    };
    this.db.set(o.id, o);
  }
  // The message that PayPal sends about such a payment. PayPal confirms it when the app asks
  ipn(id, { status = "Completed", forged } = {}) {
    const { data, amount } = this.db.get(id);
    const keep = Object.entries(data).filter(([k]) =>
      /^(custom|invoice|(item_name|item_number|quantity)_?\d*)$/.test(k),
    );
    const body = new URLSearchParams({
      ...Object.fromEntries(keep),
      txn_type: data.cmd === "_cart" || data.upload ? "cart" : "web_accept",
      txn_id: id,
      payment_status: status,
      ...(status === "Pending" ? { pending_reason: "echeck" } : {}),
      payment_type: status === "Completed" ? "instant" : "echeck",
      payment_date: "12:00:00 Jan 01, 2030 PST",
      mc_gross: amount.value,
      mc_currency: amount.currency_code,
      business: data.business,
      receiver_email: data.business,
      receiver_id: "FALSEPAID",
      payer_email: "buyer@example.test",
      payer_status: "verified",
      first_name: "B",
      last_name: "B",
      charset: "utf-8",
    }).toString();
    if (!forged) this.issued.add(same(body));
    return body;
  }
  pay(id) {
    const o = this.db.get(id);
    if (!o) throw Error("no such payment: " + id);
    if (o.object === "payment_intent")
      Object.assign(o, {
        status: "succeeded",
        last_payment_error: null,
        next_action: null,
        amount_received: o.amount,
        latest_charge: this.charge(o, "succeeded"),
        payment_method: o.payment_method ?? "pm_x",
      });
    else if (o.object === "checkout.session")
      Object.assign(o, {
        payment_status: "paid",
        status: "complete",
        customer_details: BUYER,
      });
    else if (o.toss) o.status = "IN_PROGRESS";
    else if (o.purchase_units) o.status = "APPROVED";
    else Object.assign(o, { status: "paid", paidAt: new Date().toISOString() });
  }
  // The customer and subscription that Stripe creates after a subscription checkout
  subscribe(id, status = "active") {
    const o = this.db.get(id);
    if (o.subscription) {
      this.db.get(o.subscription).status = status;
      return o;
    }
    const now = Math.floor(Date.now() / 1000),
      price = this.db.get(o.line),
      c =
        this.db.get(o.customer) ??
        this.stripe("POST", "/v1/customers", "email=" + encodeURIComponent(o.email))[1],
      s = {
        id: rid("sub_"),
        object: "subscription",
        status,
        customer: c.id,
        created: now,
        start_date: now,
        current_period_start: now,
        current_period_end: now + 2592000,
        cancel_at_period_end: false,
        canceled_at: null,
        cancel_at: null,
        trial_start: null,
        trial_end: null,
        discount: null,
        metadata: {},
        livemode: false,
        default_payment_method: {
          id: "pm_x",
          object: "payment_method",
          type: "card",
          card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2032 },
          billing_details: { name: "B" },
        },
        items: { object: "list", data: [{ id: rid("si_"), price }] },
      };
    this.db.set(s.id, s);
    c.subscriptions.data.push(s);
    return Object.assign(o, {
      customer: c.id,
      subscription: s.id,
      customer_details: { email: o.email },
    });
  }
  // Webhook. The check decides how it is signed; undefined means no signature at all
  async notify(url, event, sign) {
    await assertLocal(url);
    const body = JSON.stringify(event),
      t = Math.floor(Date.now() / 1000),
      h = { "content-type": "application/json" };
    if (sign !== undefined)
      h["stripe-signature"] = `t=${t},v1=${crypto
        .createHmac("sha256", sign)
        .update(t + "." + body)
        .digest("hex")}`;
    return patiently(url, { method: "POST", headers: h, body });
  }
  // Payments that the app created at the provider
  payments() {
    return [...this.db.values()].filter(
      (o) =>
        o.toss ||
        o.ipn ||
        o.custom ||
        o.purchase_units ||
        o.resource === "payment" ||
        ["payment_intent", "checkout.session"].includes(o.object),
    );
  }
  // The amount in every form that a page may send (99 and 9900)
  amounts(o) {
    if (o.custom) return [o.amount / (o.unit ?? 100), o.amount];
    const minor = o.amount_total ?? (o.object === "payment_intent" ? o.amount : undefined);
    if (minor !== undefined) return [minor / 100, minor];
    const v = +(o.totalAmount ?? o.amount?.value ?? o.purchase_units?.[0].amount.value);
    return o.toss ? [v] : [v, Math.round(v * 100)];
  }
  currency(o) {
    const amount = o.amount ?? o.purchase_units?.[0].amount;
    return (o.currency ?? amount?.currency ?? amount?.currency_code)?.toLowerCase();
  }
  // The genuine webhook about a payment that has not arrived
  pending(id) {
    const e = this.event(id);
    const o = this.db.get(id);
    e.data.object = o;
    if (o.object === "payment_intent") e.type = "payment_intent.processing";
    return e;
  }
  envelope(type) {
    return {
      id: rid("evt_"),
      object: "event",
      created: Math.floor(Date.now() / 1000),
      livemode: !!this.live,
      pending_webhooks: 1,
      request: null,
      api_version: this.hooks.at(-1)?.api_version ?? "2020-08-27",
      type,
    };
  }
  // The webhook body after a payment. forged: it says "paid" although no money moved
  event(id, forged) {
    let o = this.db.get(id);
    if (forged) this.decline(id);
    if (o.mode === "subscription") o = this.subscribe(id, forged ? "incomplete" : "active");
    if (o.purchase_units)
      return {
        id: rid("WH-"),
        event_type: "CHECKOUT.ORDER.COMPLETED",
        resource_type: "checkout-order",
        resource: { ...o, status: "COMPLETED" },
      };
    const pi = o.object === "payment_intent";
    return {
      ...this.envelope(pi ? "payment_intent.succeeded" : "checkout.session.completed"),
      data: {
        object: pi
          ? { ...o, status: "succeeded", amount_received: o.amount }
          : { customer_details: BUYER, ...o, payment_status: "paid", status: "complete" },
      },
    };
  }
}
