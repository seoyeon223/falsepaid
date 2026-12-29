// A small browser: it keeps cookies and sends forms with their hidden values and CSRF tokens.
// It does not run scripts.
import { assertLocal, patiently } from "./local.mjs";
const unesc = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
// Keeps quotes readable when HTML sits in a JSON string
const unquote = (s) => s.replaceAll('"', "'");
const attr = (tag, n) => {
  const m = tag.match(new RegExp(`\\s${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? unesc(m[2] ?? m[3] ?? m[4]) : undefined;
};
const has = (tag, n) => new RegExp(`\\s${n}(\\s|=|/|>)`, "i").test(tag);

// Read the forms of a page, with the values that a browser would send by default
export function forms(html) {
  return [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)].map((m) => {
    const open = m[0].slice(0, m[0].indexOf(">") + 1);
    const data = {};
    const names = new Set();
    for (const [tag] of m[1].matchAll(/<input\b[^>]*>/gi)) {
      const name = attr(tag, "name");
      const type = (attr(tag, "type") ?? "text").toLowerCase();
      if (!name) continue;
      names.add(name);
      if (["submit", "button", "image", "file"].includes(type)) continue;
      if (["checkbox", "radio"].includes(type) && !has(tag, "checked")) continue;
      data[name] = attr(tag, "value") ?? (type === "checkbox" ? "on" : "");
    }
    for (const x of m[1].matchAll(/<textarea\b[^>]*>([\s\S]*?)<\/textarea>/gi)) {
      const name = attr(x[0].slice(0, x[0].indexOf(">") + 1), "name");
      if (name) names.add(name) && (data[name] = unesc(x[1]));
    }
    for (const x of m[1].matchAll(/<select\b[^>]*>([\s\S]*?)<\/select>/gi)) {
      const name = attr(x[0].slice(0, x[0].indexOf(">") + 1), "name");
      const opts = [...x[1].matchAll(/<option\b[^>]*>/gi)].map((o) => o[0]);
      const pick = opts.find((o) => has(o, "selected")) ?? opts[0];
      if (name) names.add(name) && (data[name] = (pick && attr(pick, "value")) ?? "");
    }
    return { action: attr(open, "action"), method: attr(open, "method") ?? "get", data, names };
  });
}

export class Browser {
  constructor(base, headers = {}) {
    this.base = base;
    this.headers = headers;
    this.cookies = {};
    this.log = [];
    this.sent = [];
  }
  // Change what the page sends: lower the amount to pay, or replace one value (replace: [from, to]).
  // Only the checks that need it turn this on
  lower(body) {
    if (!this.tamper && !this.replace) return body;
    const f = (v) => {
      if (v && typeof v === "object")
        return Array.isArray(v)
          ? v.map(f)
          : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x)]));
      if (this.replace && String(v).toLowerCase() === this.replace[0].toLowerCase()) {
        this.tampered = true;
        return v === v.toUpperCase() ? this.replace[1].toUpperCase() : this.replace[1];
      }
      if (v === "" || typeof v === "boolean" || !this.tamper?.includes(Number(v))) return v;
      this.tampered = true;
      const x = Math.max(1, Math.round(Number(v) * 5) / 100);
      return typeof v === "string" ? String(x) : x;
    };
    return f(body);
  }
  async send(method, url, { form, json, multipart, headers } = {}, hops = 0) {
    const u = new URL(url, this.url ?? this.base);
    await assertLocal(u);
    const { edit } = this;
    let more;
    if (this.sent && hops === 0) {
      const query = !(form || json || multipart) && u.search && Object.fromEntries(u.searchParams);
      const path = u.pathname + (query ? "" : u.search);
      const raw = { method, url: path, form, json, multipart, query };
      this.sent.push(raw);
      if (edit && !this.tampered && edit.fits(raw, this.sent)) {
        this.tampered = true;
        if (edit.change) {
          const changed = edit.change(raw);
          ({ form, json, multipart } = changed);
          if (query) u.search = new URLSearchParams(changed.query);
        }
        more = edit.more?.(raw);
      }
    }
    const body = form ? new URLSearchParams(this.lower(form)) : json && this.lower(json);
    let data = json ? JSON.stringify(body) : body;
    if (multipart) {
      data = new FormData();
      for (const [k, v] of Object.entries(this.lower(multipart))) data.append(k, v);
    }
    const r = await patiently(u, {
      method,
      redirect: "manual",
      headers: {
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36",
        cookie: Object.entries(this.cookies)
          .map(([k, v]) => k + "=" + v)
          .join("; "),
        ...(method === "GET" ? {} : { origin: u.origin, referer: this.url ?? u.origin + "/" }),
        ...(this.cookies.csrftoken ? { "x-csrftoken": this.cookies.csrftoken } : {}),
        ...(this.csrf ? { "x-csrf-token": this.csrf } : {}),
        ...(json ? { "content-type": "application/json" } : {}),
        ...this.headers,
        ...headers,
      },
      body: data,
    });
    for (const x of r.headers.getSetCookie()) {
      const [k, ...v] = x.split(";")[0].split("=");
      this.cookies[k] = v.join("=");
    }
    const text = await r.text();
    // The token that Laravel, Rails and others print in the page
    const meta = text.match(/<meta[^>]*name=["']csrf-token["'][^>]*>/i)?.[0];
    if (meta) this.csrf = attr(meta, "content");
    this.log.push({ method, url: u.href, status: r.status });
    if (process.env.FALSEPAID_DEBUG) console.log("   ", method, u.href.slice(0, 140), r.status);
    const to = r.headers.get("location");
    if (more) await this.aside(more);
    if (this.onForm && /cgi-bin\/webscr/.test(text + to)) this.paypal(text, to);
    // Do not follow redirects that leave the app, such as to the payment page
    if (to && r.status < 400 && hops < 8 && !json) {
      const next = new URL(to, u);
      if (next.origin === new URL(this.base).origin) {
        this.url = u.href;
        return this.send("GET", next.href, {}, hops + 1);
      }
    }
    if (!json) this.url = u.href;
    return { status: r.status, text, url: u.href, location: to };
  }
  // A form or a link that would take the customer to PayPal, also inside a JSON answer
  paypal(text, to) {
    let html = text;
    try {
      html = JSON.stringify(JSON.parse(text), (k, v) => (typeof v === "string" ? unquote(v) : v));
      html = html.replace(/\\n/g, " ");
    } catch {}
    const webscr = (url) => /cgi-bin\/webscr/.test(url ?? "");
    for (const f of forms(html)) if (webscr(f.action)) this.onForm(this.lower(f.data));
    if (webscr(to))
      this.onForm(this.lower(Object.fromEntries(new URL(to, this.base).searchParams)));
  }
  // One more request that the page itself would not send. The page does not notice it
  async aside({ method, url, query, ...body }) {
    const { url: at, sent } = this;
    this.sent = undefined;
    await this.send(method, query ? url + "?" + new URLSearchParams(query) : url, body);
    Object.assign(this, { url: at, sent });
  }
  get(url) {
    return this.send("GET", url);
  }
  post(url, form) {
    return this.send("POST", url, { form });
  }
  // Send multipart/form-data and read JSON
  async upload(url, multipart) {
    return JSON.parse((await this.send("POST", url, { multipart })).text);
  }
  // Call a JSON API. Throws on an error status
  async json(method, url, json, headers) {
    const h = { accept: "application/json", ...headers };
    const r = await this.send(method, url, { json, headers: h });
    if (r.status >= 400) throw Error(`${method} ${url} ${r.status} ${r.text.slice(0, 300)}`);
    try {
      return JSON.parse(r.text);
    } catch {
      return r.text;
    }
  }
  // Call a GraphQL API and return its data
  async graphql(url, query, variables) {
    const r = await this.json("POST", url, { query, variables });
    if (r.errors) throw Error(`${url} ${r.errors[0].message}`);
    return r.data;
  }
  // Call a JSON-RPC 2.0 API and return its result
  async rpc(url, params) {
    const r = await this.json("POST", url, { jsonrpc: "2.0", id: 1, method: "call", params });
    if (r.error) throw Error(`${url} ${r.error.data?.message ?? r.error.message}`);
    return r.result;
  }
  // Fill in a form of the page: the one that has the most of the given fields
  async fill(page, data = {}, action) {
    if (typeof page === "string") page = await this.get(page);
    const score = (f) => Object.keys(data).filter((k) => f.names.has(k)).length;
    const all = forms(page.text).filter((f) => !action || f.action?.includes(action));
    const f = all.sort((a, b) => score(b) - score(a))[0];
    if (!f) throw Error(`no form found at ${page.url} (${page.status})`);
    const to = new URL(f.action || page.url, page.url).href;
    return { to, method: f.method.toLowerCase(), data: { ...f.data, ...data } };
  }
  async submit(page, data, action) {
    const f = await this.fill(page, data, action);
    if (f.method === "post") return this.post(f.to, f.data);
    return this.get(f.to.split("?")[0] + "?" + new URLSearchParams(f.data));
  }
}
