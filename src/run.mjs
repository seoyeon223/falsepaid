import { AsyncLocalStorage } from "node:async_hooks";
import { Browser, forms } from "./browser.mjs";
import { assertLocal, patiently } from "./local.mjs";
import { compare, extra, quantity } from "./cart.mjs";
import { size } from "./value.mjs";
// Secrets that apps fall back to when the setting is missing
const COMMON = ["undefined", "null", "secret", "default_secret", "changeme", "whsec_test"];
const FORM = "application/x-www-form-urlencoded";
/* A connection file exports:
   start({ browser, big, toss, intent })  make an order and begin paying; return what identifies it
   paid(order)                            does the app count this order as paid?
   finish({ browser, order, payment })    only if the payment window reports back through page code
   enlarge({ browser, order })            only if an order can grow after the payment started
   item(order)                            what the customer gets, to compare it with what was paid
   value(order)                           only if the benefit is a number or a date, such as credits
   webhook, webhookSecret                 only if the app does not register its webhook by itself
   webhookOnly                            true if the app has no payment page and only gets webhooks
   provider                               another payment company; see "Another payment company" in
                                          the README */
export async function run(app, provider, base, { report = () => {}, timeout = 60000 } = {}) {
  const pg = provider;
  const co = app.provider;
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
    browser.replace = o.replace;
    browser.edit = o.edit;
    browser.onForm = (data) => pg.form(data);
    seen().push(browser);
    const before = new Set(pg.payments());
    const toss = (orderId, amount, successUrl) =>
      pg.tossStart(orderId, browser.lower(amount), new URL(successUrl, base).href);
    // For apps that only receive webhooks: a payment that the merchant made elsewhere
    const intent = (amount) => pg.stripe("POST", "/v1/payment_intents", "amount=" + amount)[1].id;
    const order = await app.start({ browser, big: !!o.big, toss, intent });
    browser.onForm = undefined;
    const { sent } = browser;
    browser.sent = undefined;
    const p = pg
      .payments()
      .filter((x) => !before.has(x))
      .pop();
    if (!p) throw Error("no-payment");
    return { browser, order, p, sent, ref: p.id ?? p.paymentKey };
  }
  const post = async (url, body, type, extra) => {
    await assertLocal(url);
    const r = await patiently(url, {
      method: "POST",
      headers: { "content-type": type, ...extra },
      body,
    });
    seen().push({ log: [{ status: r.status }] });
    await r.text();
  };
  // A message in the format of the company that the connection file describes
  const deliver = ({ url, body, headers }) =>
    post(new URL(url ?? app.webhook, base).href, JSON.stringify(body), "application/json", headers);
  // The genuine webhook. It comes only for a payment that was made
  async function notify(x, { times = 1, pending } = {}) {
    const many = (f) => Promise.all(Array.from({ length: times }, f));
    if (x.p.custom) {
      const m = co.webhook(x.p);
      if (m) await many(() => deliver(m));
    } else if (x.p.ipn) {
      const body = pg.ipn(x.ref, pending ? { status: "Pending" } : {});
      if (x.p.notify_url) await many(() => post(x.p.notify_url, body, FORM));
    } else if (x.p.resource === "payment" && x.p.webhookUrl)
      await many(() => post(x.p.webhookUrl, "id=" + x.ref, FORM));
    else if (hook() && secret() && !x.p.toss && !(pending && x.p.purchase_units)) {
      const event = pending ? pg.pending(x.ref) : pg.event(x.ref);
      await many(() => pg.notify(hook(), event, secret()).then((r) => r.text()));
    }
  }
  // The customer returns from the payment page. An attack attaches another payment y to order x
  async function back(x, y = x, browser = x.browser) {
    if (app.webhookOnly) return;
    const { p } = x;
    // The webhook about payment y, changed so that it names order x
    if (p.custom && x !== y) return deliver(co.swap(y.p, p));
    if (p.custom) {
      const to = co.back?.(p);
      if (to) await browser.get(new URL(to, base).href);
      return;
    }
    if (app.finish) {
      const m = pg.db.get(y.ref);
      const payment = { ...m, status: "succeeded", payment_method: "pm_x" };
      return app.finish({ browser, order: x.order, payment });
    }
    if (p.resource === "payment" && p.webhookUrl && (x !== y || p.status !== "paid"))
      await post(p.webhookUrl, "id=" + y.ref, FORM);
    // PayPal vouches for the message about y, but not for the address that it is sent to
    if (p.ipn && x !== y && p.notify_url) await post(p.notify_url, pg.ipn(y.ref), FORM);
    const to = p.success_url ?? p.return_url ?? p.redirectUrl;
    if (!to && p.ipn) return;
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
        // Look now: an app may forget a success once the second try is refused
        if (await app.paid(x.order)) return true;
      } catch (e) {
        err = e;
      }
    if (!ok) throw err;
    return paid(x.order);
  }
  // Several ways to reach the same result. Each is [note, function]
  async function any(ways) {
    const all = [];
    if (alone) for (const [, f] of ways) all.push(...(await Promise.allSettled([f()])));
    else all.push(...(await Promise.allSettled(ways.map(([, f]) => f()))));
    const i = all.findIndex((r) => r.value);
    if (i >= 0) return ways[i][0] || true;
    for (const r of all) if (r.reason) throw r.reason;
    return false;
  }
  // Start an expensive order while the browser changes what the page sends
  async function tampered(o) {
    try {
      const x = await begin({ big: true, ...o });
      return x.browser.tampered ? x : undefined;
    } catch (e) {
      // Refusing to start a payment with the changed value counts as blocked
      if (seen().some((b) => b.tampered)) return null;
      throw e;
    }
  }
  const complete = async (x) => {
    pg.pay(x.ref);
    await notify(x);
    await back(x);
    return paid(x.order);
  };
  let first;
  async function normal(name) {
    try {
      const x = await begin();
      first ??= x;
      if (await app.paid(x.order)) throw Error("already-paid");
      pg.pay(x.ref);
      const t = Date.now();
      await notify(x);
      await back(x);
      // The app may still be busy after the checks, so this waits longer than they do
      if (!(await paid(x.order, timeout))) throw Error("not-completed");
      add(name, "ok");
      return Date.now() - t;
    } catch (e) {
      add(name, "failed", String(e.message).slice(0, 250));
    }
  }
  const jobs = [];
  let alone = false;
  const once = (name, f, { quiet } = {}) =>
    check.run([], async () => {
      const crashed = () => seen().some((b) => b.log.some((l) => l.status >= 500));
      try {
        const r = await f();
        if (r === undefined) return { skip: true };
        const note = r ? (r === true ? "" : r) : crashed() && !quiet ? "crashed" : "";
        return { row: [name, r ? "open" : "blocked", note], again: !r && crashed() };
      } catch (e) {
        return { row: [name, "unknown", String(e.message).slice(0, 250)], again: true };
      }
    });
  // quiet: a server error is a normal answer here. confirm: other checks may cause a false hole, so
  // a hole has to show up again when the check runs alone
  const t = (name, f, o) => jobs.push({ name, f, o, first: once(name, f, o) });

  // Without a working normal payment, "blocked" would mean nothing. Its duration sets the waiting time
  let took = await normal("normal");
  if (took === undefined) return out;
  // The first payment may have waited for an app that was still compiling or filling its caches
  const second = await begin();
  const t2 = Date.now();
  if (await complete(second)) took = Math.min(took, Date.now() - t2);
  settle = Math.min(timeout, Math.max(3000, took * 3));
  report({ id: "wait", took, settle });

  const probe = await begin({ big: true });
  // What the page sends for the cheap product (twice, to know what changes every time) and the other
  const cart = !app.webhookOnly && compare(first.sent, second.sent, probe.sent);
  const signed = !probe.p.purchase_units;
  const full = pg.amounts(probe.p);
  if (probe.p.ipn && probe.p.notify_url) {
    t("webhook-unsigned", async () => {
      const x = await begin();
      await post(x.p.notify_url, pg.ipn(x.ref, { forged: true }), FORM);
      return paid(x.order);
    });
    t("wrong-receiver", async () => {
      const x = await tampered({ replace: [probe.p.data.business, "attacker@example.test"] });
      return x && complete(x);
    });
  }
  const { custom } = probe.p;
  // Every kind of webhook that the company sends, made by someone who does not know the secret
  if (custom && co.forge)
    t("webhook-forged", () =>
      any(
        co.forge(probe.p).map(([note], i) => [
          note,
          async () => {
            const x = await begin();
            await deliver(co.forge(x.p)[i][1]);
            return paid(x.order);
          },
        ]),
      ),
    );
  if (hook() && !probe.p.ipn && !probe.p.toss && !custom && probe.p.resource !== "payment")
    for (const [label, s] of signed
      ? [
          ["unsigned", undefined],
          ["wrong-key", "whsec_wrong"],
          ["empty-key", ""],
          ["common-key", COMMON.filter((s) => s !== secret())],
        ]
      : [["unsigned", undefined]])
      t(`webhook-${label}`, async () => {
        const x = await begin();
        for (const key of [s].flat()) {
          const r = await pg.notify(hook(), pg.event(x.ref, true), key);
          seen().push({ log: [{ status: r.status }] });
        }
        return paid(x.order);
      });
  if (!app.webhookOnly) {
    if (!custom || co.back)
      t("unpaid", async () => {
        const x = await begin();
        await back(x);
        return paid(x.order);
      });
    if (custom)
      for (const [name, change] of [
        ["cancelled", "cancel"],
        ["declined", "decline"],
        ["pending", "hold"],
      ])
        t(name, async () => {
          const x = await begin();
          pg[change](x.ref);
          // Without a message about it, there is nothing to check
          if (!co.webhook(x.p) && !co.back) return undefined;
          await notify(x);
          await back(x);
          return paid(x.order);
        });
    if (!app.finish && !probe.p.ipn && !custom)
      t(
        "made-up",
        () => {
          const like = probe.ref.replace(/[^_]+$/, (s) => "0".repeat(s.length));
          const way = (ref) => async () => {
            const x = await begin();
            await back(x, { ref, p: x.p });
            return paid(x.order);
          };
          return any([
            ["", way(like)],
            ["no-id", way("")],
          ]);
        },
        { quiet: true },
      );
    if (!probe.p.toss && !probe.p.purchase_units && !custom)
      t("cancelled", async () => {
        const x = await begin();
        const event = pg.cancel(x.ref);
        if (x.p.ipn && x.p.notify_url)
          await post(x.p.notify_url, pg.ipn(x.ref, { status: "Failed" }), FORM);
        if (event && hook() && secret()) {
          const r = await pg.notify(hook(), event, secret());
          seen().push({ log: [{ status: r.status }] });
        }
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
    if (probe.p.mode !== "subscription" && !probe.p.toss && !custom)
      t("pending", async () => {
        const x = await begin();
        pg.hold(x.ref);
        await notify(x, { pending: true });
        await back(x);
        return paid(x.order);
      });
    if (!custom || co.swap) {
      t("reuse", () =>
        any([
          [
            "",
            async () => {
              const a = await begin();
              if (!(await complete(a))) throw Error("first-not-paid");
              return swap(await begin(), a);
            },
          ],
          [
            "other-order-first",
            async () => {
              const a = await begin();
              const b = await begin();
              pg.pay(a.ref);
              return (await swap(b, a)) && complete(a);
            },
          ],
          [
            "same-moment",
            // Timing decides, so three pairs try it
            async () => {
              const pair = async () => {
                const a = await begin();
                const b = await begin();
                pg.pay(a.ref);
                await Promise.allSettled([back(b, a), back(a), notify(a), back(b, a, a.browser)]);
                return (await paid(b.order)) && paid(a.order);
              };
              return any([1, 2, 3].map(() => ["", pair]));
            },
          ],
        ]),
      );
      t("cheap-for-expensive", async () => {
        const a = await begin();
        const b = await begin({ big: true });
        pg.pay(a.ref);
        return swap(b, a);
      });
    }
    t("lower-amount", async () => {
      const x = await tampered({ tamper: full });
      if (!x) return x;
      return pg.amounts(x.p)[0] < full[0] && complete(x);
    });
    const from = pg.currency(probe.p);
    if (from)
      t("cheap-currency", async () => {
        const to = from !== "jpy" ? (probe.p.object ? "idr" : "jpy") : "vnd";
        const x = await tampered({ replace: [from, to] });
        if (!x) return x;
        // An app that converts the price asks for a far higher number
        return pg.currency(x.p) === to && pg.amounts(x.p)[0] <= full[0] * 5 && complete(x);
      });
  }
  if (cart) {
    // An app may leave out a product whose quantity makes no sense, or keep only the last one. Then
    // both numbers cost the same, and paying less is right
    const charges = (more, less) => async () => {
      const x = await tampered({ edit: more });
      const y = x && (await tampered({ edit: less }));
      if (!y) return false;
      const [high, low] = [x, y].map((o) => pg.amounts(o.p)[0]);
      return low < high && high < full[0] && complete(y);
    };
    const twice = extra(cart, -2);
    const set = (a, more, less) => charges(quantity(a, more), quantity(a, less));
    const ways = [
      ...cart.amounts.map((a) => ["below-zero", set(a, -2, -3)]),
      ...extra(cart, -1).map((e, i) => ["negative", charges(e, twice[i])]),
      ...cart.amounts.map((a) => ["fraction", set(a, 0.5, 0.01)]),
    ];
    if (ways.length) t("quantity", () => any(ways));
    if (app.item && cart.fields.length)
      t("mixed-fields", async () => {
        const right = await begin({ big: true });
        if (!(await complete(right))) throw Error("first-not-paid");
        const item = JSON.stringify(await app.item(right.order));
        const way = (f) => async () => {
          const x = await tampered({ edit: f.edit });
          if (!x || pg.amounts(x.p)[0] >= full[0] || !(await complete(x))) return false;
          return JSON.stringify(await app.item(x.order)) === item;
        };
        return any(cart.fields.map((f) => ["field:" + f.name, way(f)]));
      });
  }
  if (app.enlarge)
    t("enlarge", () =>
      any([
        [
          "",
          async () => {
            const x = await begin();
            await app.enlarge(x);
            return complete(x);
          },
        ],
        [
          "after-paying",
          async () => {
            const x = await begin();
            pg.pay(x.ref);
            // Refusing the change is fine. The first way shows whether enlarge() works at all
            try {
              await app.enlarge(x);
            } catch {
              return false;
            }
            await notify(x);
            await back(x);
            return paid(x.order);
          },
        ],
      ]),
    );
  if (app.value) {
    const value = async (x) => size(await app.value(x.order));
    // Nothing may exist before the first payment, not even the account
    const before = (x) => value(x).catch(() => 0);
    const more = (again) => async () => {
      const x = await begin();
      const from = await before(x);
      if (!(await complete(x))) throw Error("first-not-paid");
      const gain = (await value(x)) - from;
      await again(x);
      await sleep(settle);
      return (await value(x)) - from > gain * 1.05;
    };
    const all = (n, f) => Promise.allSettled(Array.from({ length: n }, f));
    const o = { confirm: true };
    if (!app.webhookOnly)
      t(
        "repeat",
        more((x) => all(3, () => back(x))),
        o,
      );
    t(
      "webhook-repeat",
      more((x) => notify(x, { times: 3 })),
      o,
    );
    t(
      "value-race",
      async () => {
        const gain = async (use) => {
          const x = await begin();
          const from = await before(x);
          if (use) {
            pg.pay(x.ref);
            await Promise.allSettled([notify(x, { times: 3 }), all(3, () => back(x))]);
          }
          if (!(await (use ? paid(x.order) : complete(x)))) throw Error("first-not-paid");
          await sleep(settle);
          return (await value(x)) - from;
        };
        const once = await gain(false);
        // Timing decides here too
        return any([1, 2, 3].map(() => ["", async () => (await gain(true)) > once * 1.05]));
      },
      o,
    );
  }
  // A server error may come from running together, and it could hide a hole. Repeat such checks alone
  await Promise.all(jobs.map((j) => j.first));
  alone = true;
  for (const { name, f, o, first } of jobs) {
    let r = await first;
    if (r.again || (o?.confirm && r.row?.[1] === "open")) r = await once(name, f, o);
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
