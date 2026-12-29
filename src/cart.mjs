// Finds out what the requests of an order mean, by comparing a cheap order with an expensive one
const QUANTITY = /(^|[^a-z])(qty|quantity|seats)([^a-z]|$)/i;
const KINDS = ["form", "json", "multipart", "query"];
const body = (r) => r[KINDS.find((k) => r[k])];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const at = (o, path) => path.reduce((x, k) => x?.[k], o);

// Every single value in a request body, with the way to it
function leaves(o, path = []) {
  if (o === null || typeof o !== "object") return [[path, o]];
  return Object.entries(o).flatMap(([k, v]) => leaves(v, [...path, k]));
}
const put = (r, path, value) => {
  const x = structuredClone(r);
  path.slice(0, -1).reduce((c, k) => c[k], body(x))[path.at(-1)] = value;
  return x;
};
// The cheap request, but with the current value wherever a value changes from order to order
function merge(a, b, now) {
  if (a === null || typeof a !== "object") return same(a, b) ? a : now;
  const x = Array.isArray(a) ? [] : {};
  for (const k of Object.keys(a)) x[k] = merge(a[k], b?.[k], now?.[k]);
  return x;
}
const mergeUrl = (a, b, now) => {
  const [x, y, z] = [a, b, now].map((s) => s.split(/([/?&=])/));
  return x.length === y.length && x.length === z.length ? merge(x, y, z).join("") : a;
};

// Finds the same request in another order. Its number would not do, since a connection file may look
// up other orders through the same browser at any time
function finder(rows, path) {
  const [now, ...others] = rows.map((r) => r.url.split(/([/?&=])/));
  const fixed = now.map((x, n) => others.every((o) => o[n] === x));
  const like = (r) => {
    const x = r.url.split(/([/?&=])/);
    if (r.method !== rows[0].method || x.length !== now.length) return false;
    return fixed.every((f, n) => !f || x[n] === now[n]) && at(body(r) ?? {}, path) !== undefined;
  };
  return (list) => {
    const nth = list.filter(like).length;
    return (r, sent) => like(r) && sent.filter(like).length === nth;
  };
}

// a and b are two orders of the cheap product, c is one of the expensive product
export function compare(a, b, c) {
  const like = (x) => x.length === c.length && x.every((r, i) => r.method === c[i].method);
  if (!like(a) || !like(b)) return undefined;
  const fields = [];
  const amounts = [];
  c.forEach((r, i) => {
    for (const [path, v] of leaves(body(r) ?? {})) {
      const fits = finder([r, a[i], b[i]], path)(c.slice(0, i + 1));
      const x = at(body(a[i]) ?? {}, path);
      const name = path.at(-1) ?? "";
      if (QUANTITY.test(name)) Number(v) > 0 && amounts.push({ i, fits, path, value: v });
      else if (x !== undefined && !same(x, v) && same(x, at(body(b[i]), path)))
        fields.push({ name, edit: { fits, change: (now) => put(now, path, x) } });
    }
  });
  const other = c.some((r, i) => a[i].url === b[i].url && a[i].url !== r.url);
  return { a, b, fields: fields.slice(0, 12), amounts, other: other || fields.length > 0 };
}

// Send another quantity: { i, path, value } is one from amounts
export const quantity = ({ fits, path, value }, n) => ({
  fits,
  change: (now) => put(now, path, typeof value === "string" ? String(n) : n),
});

// Add the cheap product as well, with a quantity of n
export function extra({ a, b, amounts, other }, n) {
  if (!other) return [];
  return amounts.flatMap(({ i, fits, path, value }) => {
    // An API may check only numbers, or only text
    const forms = body(a[i]).constructor === Object && a[i].json ? [n, String(n)] : [String(n)];
    if (typeof value === "string") forms.reverse();
    const list = path.findLastIndex((k, n) => Array.isArray(at(body(a[i]), path.slice(0, n))));
    return forms.map((x) => {
      const cheap = (now) => {
        const r = put(a[i], path, x);
        const kind = KINDS.find((k) => r[k]);
        const data = merge(body(r), body(put(b[i], path, x)), body(now));
        return { method: r.method, url: mergeUrl(a[i].url, b[i].url, now.url), [kind]: data };
      };
      if (list < 0) return { fits, more: cheap };
      // The cart is a list in this one request
      const change = (now) => {
        const r = structuredClone(now);
        at(body(r), path.slice(0, list)).push(at(body(cheap(now)), path.slice(0, list + 1)));
        return r;
      };
      return { fits, change };
    });
  });
}
