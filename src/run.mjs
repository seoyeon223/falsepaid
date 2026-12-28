import { AsyncLocalStorage } from "node:async_hooks";
import { Browser, forms } from "./browser.mjs";
import { assertLocal } from "./local.mjs";
/* A connection file exports:
   start({ browser, big, toss, intent })  make an order and begin paying; return what identifies it
   paid(order)                            does the app count this order as paid?
   finish({ browser, order, payment })    only if the payment window reports back through page code
   enlarge({ browser, order })            only if an order can grow after the payment started
   value(order)                           only if the benefit is a number, such as days or credits
   webhook, webhookSecret                 only if the app does not register its webhook by itself
   webhookOnly                            true if the app has no payment page and only gets webhooks */
export async function run(app, provider, base, { report = () => {}, timeout = 60000 } = {}) {
  const pg = provider;
  const out = [];
  const add = (id, result, note) => {
    out.push({ id, result, ...(note ? { note } : {}) });
    if (id.startsWith("normal")) report(out.at(-1));
  };
  const sleep = (ms) => new Promise((k) => setTimeout(k, ms));
  const hook = () => (app.webhook ? new URL(app.webhook, base).href : pg.hooks.at(-1)?.url);
  const secret = () => app.webhookSecret ?? pg.hooks.at(-1)?.secret;
  let settle = timeout;
  // Checks run together, but orders start one at a time. Otherwise it is unclear whose payment is whose
  const check = new AsyncLocalStorage();
  const seen = () => check.getStore() ?? [];
  let queue = Promise.resolve();
  const begin = (o) => {
    const p = queue.then(() => begin1(o));
    queue = p.catch(() => {});
    return p;
  };

  // Start an order, and find the payment that the app created at the provider meanwhile
  async function begin1(o = {}) {
    const browser = new Browser(base);
    browser.tamper = o.tamper;
    seen().push(browser);
    const before = new Set(pg.payments());
    const toss = (orderId, amount, successUrl) =>
      pg.tossStart(orderId, browser.lower(amount), new URL(successUrl, base).href);
    // For apps that only receive webhooks: a payment that the merchant made elsewhere
    const intent = (amount) => pg.stripe("POST", "/v1/payment_intents", "amount=" + amount)[1].id;
    const order = await app.start({ browser, big: !!o.big, toss, intent });
    const p = pg
      .payments()
      .filter((x) => !before.has(x))
      .pop();
    if (!p) throw Error("no-payment");
    return { browser, order, p, ref: p.id ?? p.paymentKey };
  }
  const post = async (url, body, type, extra) => {
    await assertLocal(url);
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": type, ...extra },
      body,
    });
    seen().push({ log: [{ status: r.status }] });
    await r.text();
  };
  // The genuine webhook. It comes only for a payment that was made
  async function notify(x) {
    if (x.p.resource === "payment" && x.p.webhookUrl)
      await post(x.p.webhookUrl, "id=" + x.ref, "application/x-www-form-urlencoded");
    else if (hook() && secret() && !x.p.toss)
      await pg.notify(hook(), pg.event(x.ref), secret()).then((r) => r.text());
  }
  // The customer returns from the payment page. An attack attaches another payment y to order x
  async function back(x, y = x, browser = x.browser) {
    if (app.webhookOnly) return;
    const { p } = x;
    if (app.finish) {
      const m = pg.db.get(y.ref);
      const payment = { ...m, status: "succeeded", payment_method: "pm_x" };
      return app.finish({ browser, order: x.order, payment });
    }
    if (p.resource === "payment" && p.webhookUrl && (x !== y || p.status !== "paid"))
      await post(p.webhookUrl, "id=" + y.ref, "application/x-www-form-urlencoded");
    const to = p.success_url ?? p.return_url ?? p.redirectUrl;
    if (!to) throw Error("no-return");
    const u = new URL(to.replaceAll("{CHECKOUT_SESSION_ID}", y.ref));
    const q = p.toss
      ? { paymentKey: y.ref, orderId: p.orderId, amount: y.p.totalAmount }
      : p.purchase_units
        ? { token: y.ref, PayerID: "X" }
        : p.resource === "payment"
          ? { id: y.ref }
          : {};
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    const page = await browser.get(u.href);
    // Pages that submit their only form by themselves
    if (/\.submit\(\)/.test(page.text) && forms(page.text).length === 1) await browser.submit(page);
  }
  const paid = async (o, ms = settle) => {
    for (const end = Date.now() + ms; ; await sleep(300)) {
      if (await app.paid(o)) return true;
      if (Date.now() > end) return false;
    }
  };
  // The attacker made both orders, so both browsers are available
  async function swap(x, y) {
    let err;
    let ok = 0;
    for (const b of [x.browser, y.browser])
      try {
        await back(x, y, b);
        ok++;
      } catch (e) {
        err = e;
      }
    if (!ok) throw err;
    return paid(x.order);
  }
  async function normal(name) {
    try {
      const x = await begin();
      if (await app.paid(x.order)) throw Error("already-paid");
      pg.pay(x.ref);
      const t = Date.now();
      await notify(x);
      await back(x);
      if (!(await paid(x.order))) throw Error("not-completed");
      add(name, "ok");
      return Date.now() - t;
    } catch (e) {
      add(name, "failed", String(e.message).slice(0, 250));
    }
  }
  const jobs = [];
  const once = (name, f) =>
    check.run([], async () => {
      const crashed = () => seen().some((b) => b.log.some((l) => l.status >= 500));
      try {
        const r = await f();
        if (r === undefined) return { skip: true };
        const note = !r && crashed() ? "crashed" : "";
        return { row: [name, r ? "open" : "blocked", note], again: !r && crashed() };
      } catch (e) {
        return { row: [name, "unknown", String(e.message).slice(0, 250)], again: true };
      }
    });
  const t = (name, f) => jobs.push({ name, f, first: once(name, f) });

  // Without a working normal payment, "blocked" would mean nothing. Its duration sets the waiting time
  const took = await normal("normal");
  if (took === undefined) return out;
  settle = Math.min(timeout, Math.max(3000, took * 3));
  report({ id: "wait", took, settle });

  const probe = await begin({ big: true });
  const signed = !probe.p.purchase_units;
  if (hook() && !probe.p.toss && probe.p.resource !== "payment")
    for (const [label, s] of signed
      ? [
          ["unsigned", undefined],
          ["wrong-key", "whsec_wrong"],
          ["empty-key", ""],
        ]
      : [["unsigned", undefined]])
      t(`webhook-${label}`, async () => {
        const x = await begin();
        const r = await pg.notify(hook(), pg.event(x.ref, true), s);
        seen().push({ log: [{ status: r.status }] });
        return paid(x.order);
      });
  if (!app.webhookOnly) {
    t("unpaid", async () => {
      const x = await begin();
      await back(x);
      return paid(x.order);
    });
    if (probe.p.object === "payment_intent" || probe.p.resource === "payment")
      t("declined", async () => {
        const x = await begin();
        pg.decline(x.ref);
        await back(x);
        return paid(x.order);
      });
    t("reuse", async () => {
      const a = await begin();
      pg.pay(a.ref);
      await notify(a);
      await back(a);
      if (!(await paid(a.order))) throw Error("first-not-paid");
      return swap(await begin(), a);
    });
    t("cheap-for-expensive", async () => {
      const a = await begin();
      const b = await begin({ big: true });
      pg.pay(a.ref);
      return swap(b, a);
    });
    t("lower-amount", async () => {
      const full = pg.amounts(probe.p);
      let x;
      try {
        x = await begin({ big: true, tamper: full });
      } catch (e) {
        // Refusing to start a payment with the lowered amount counts as blocked
        if (seen().some((b) => b.tampered)) return false;
        throw e;
      }
      if (!x.browser.tampered) return undefined;
      if (pg.amounts(x.p)[0] >= full[0]) return false;
      pg.pay(x.ref);
      await notify(x);
      await back(x);
      return paid(x.order);
    });
  }
  if (app.enlarge)
    t("enlarge", async () => {
      const x = await begin();
      await app.enlarge(x);
      pg.pay(x.ref);
      await notify(x);
      await back(x);
      return paid(x.order);
    });
  if (app.value)
    t("repeat", async () => {
      const x = await begin();
      pg.pay(x.ref);
      await notify(x);
      await back(x);
      if (!(await paid(x.order))) throw Error("first-not-paid");
      const v = await app.value(x.order);
      await Promise.all([1, 2, 3].map(() => back(x)));
      await sleep(settle);
      return (await app.value(x.order)) > v * 1.05;
    });
  // A server error may come from running together, and it could hide a hole. Repeat such checks alone
  await Promise.all(jobs.map((j) => j.first));
  for (const { name, f, first } of jobs) {
    let r = await first;
    if (r.again) r = await once(name, f);
    if (r.row) {
      add(...r.row);
    }
  }
  // If the app broke on the way, "blocked" cannot be trusted
  if ((await normal("normal-again")) === undefined)
    for (const x of out)
      if (x.result === "blocked") ((x.result = "unknown"), (x.note = "last-failed"));
  for (const x of out) if (!x.id.startsWith("normal")) report(x);
  return out;
}
