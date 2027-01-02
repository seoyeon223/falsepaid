import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { certs } from "./certs.mjs";
import { assertLocal } from "./local.mjs";
import { FakeProvider, HOSTS } from "./provider.mjs";
import { TEXT } from "./text.mjs";

const HELP = `falsepaid: does your app mark orders as paid that nobody paid for?

  falsepaid demo                         try it on two small example shops
  falsepaid docker [file]                print the docker options that point an app at the fake provider
  falsepaid serve [file]                 run the fake provider while you set the app up
  falsepaid check <file> --app <url>     run the checks through your connection file

The file is needed for "docker" and "serve" only if it describes its own payment company.

Options
  --listen <ip[:port]>   address of the fake provider over HTTPS (default 127.0.0.1:443)
  --http <port>          also serve plain HTTP on 127.0.0.1, for apps with a changeable provider URL
  --env <file.json>      values for the connection file (admin account, product ids)
  --json <file>          write the results as JSON
  --timeout <seconds>    how long a payment may take to be confirmed (default 60)
  --lang en|ko           language (default from LANG)
  --dir <folder>         where certificates and state are kept (default .falsepaid)

Exit code: 0 no hole found, 1 at least one hole, 2 something could not be checked.
Only apps on this computer or a private network can be tested.`;

const options = Object.fromEntries(
  ["listen", "http", "env", "json", "lang", "dir", "app", "timeout"].map((k) => [
    k,
    { type: "string" },
  ]),
);

export async function main(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: { ...options, help: { type: "boolean" } },
      allowPositionals: true,
    });
  } catch (e) {
    console.error(e.message + "\n\n" + HELP);
    return 2;
  }
  const { values: o, positionals: p } = args;
  const lang = o.lang ?? (/^ko/.test(process.env.LC_ALL || process.env.LANG || "") ? "ko" : "en");
  const text = TEXT[lang] ?? TEXT.en;
  try {
    if (p[0] === "demo") return await demo(text);
    if (p[0] === "docker") return docker(o, await load(p[1], o));
    if (p[0] === "serve") return await serve(o, await load(p[1], o));
    if (p[0] === "check" && p[1] && !o.app)
      throw Error("--app is missing: the address of your app, such as http://127.0.0.1:3000");
    if (p[0] === "check" && p[1]) return await check(p[1], o, text);
  } catch (e) {
    console.error(explain(e));
    return 2;
  }
  console.log(HELP);
  return p[0] && !o.help ? 2 : 0;
}

function explain(e) {
  if (e.code === "EACCES")
    return `cannot listen on ${e.address}:${e.port}: ports below 1024 need more rights. Use sudo, or --http with an app whose provider URL can be changed.`;
  if (e.code === "EADDRINUSE")
    return `${e.address}:${e.port} is in use. Stop "falsepaid serve" first, or pick another --listen address.`;
  if (e.code === "ENOENT" && e.path === "openssl")
    return "openssl is needed to make the test certificate.";
  return process.env.FALSEPAID_DEBUG ? e.stack : String(e.message);
}

// The connection file. It can describe a payment company that falsepaid does not know
async function load(file, o) {
  if (!file) return {};
  if (!fs.existsSync(file)) throw Error(`${file} does not exist`);
  if (o.env) process.env.FALSEPAID_ENV = path.resolve(o.env);
  return import(pathToFileURL(path.resolve(file)));
}

const names = ({ provider }) => [...HOSTS, ...(provider?.hosts ?? [])];

async function open(o, app) {
  const dir = o.dir ?? ".falsepaid";
  const tls = o.http && !o.listen ? null : certs(dir, names(app));
  fs.mkdirSync(dir, { recursive: true });
  const provider = new FakeProvider({ state: path.join(dir, "state.json"), company: app.provider });
  const at = [];
  if (tls) {
    const [ip, port = "443"] = (o.listen ?? "127.0.0.1").split(":");
    await provider.listen(+port, ip, tls);
    at.push(`https on ${ip}:${port}`);
  }
  if (o.http) {
    await provider.listen(+o.http, "127.0.0.1");
    at.push(`http on 127.0.0.1:${o.http}`);
  }
  return { provider, at };
}

function docker(o, app) {
  const { ca, bundle } = certs(o.dir ?? ".falsepaid", names(app));
  const [ip] = (o.listen ?? "127.0.0.1").split(":");
  const inside = "/etc/ssl/certs/ca-certificates.crt";
  console.log(
    [
      "--network host",
      ...names(app).map((h) => `--add-host ${h}:${ip}`),
      `-v ${path.resolve(bundle)}:${inside}:ro`,
      `-v ${path.resolve(ca)}:/falsepaid-ca.pem:ro`,
      "-e NODE_EXTRA_CA_CERTS=/falsepaid-ca.pem",
      `-e SSL_CERT_FILE=${inside}`,
      `-e REQUESTS_CA_BUNDLE=${inside}`,
    ].join(" "),
  );
  return 0;
}

async function serve(o, app) {
  const { provider, at } = await open(o, app);
  console.log(`fake provider: ${at.join(", ")}\nPress Ctrl+C when the app is set up.`);
  await new Promise((k) => ["SIGINT", "SIGTERM"].forEach((s) => process.once(s, k)));
  provider.save();
  provider.stop();
  return 0;
}

export function print(x, text) {
  if (x.id === "wait") return console.log(`         ${text.wait(x.took, x.settle)}`);
  const field = x.note?.match(/^field:(.*)/s)?.[1];
  const words = field ? text.field(field) : (text[x.note] ?? x.note);
  const note = x.note ? ` (${words})` : "";
  console.log(`${text[x.result]}  ${text[x.id]}${note}`);
}

export function verdict(results) {
  const n = (r) => results.filter((x) => x.result === r).length;
  return { open: n("open"), blocked: n("blocked"), unknown: n("unknown") + n("failed") };
}

async function check(file, o, text) {
  await assertLocal(o.app);
  process.env.URL = o.app;
  const app = await load(file, o);
  const { provider } = await open(o, app);
  try {
    const { run } = await import("./run.mjs");
    const results = await run(app, provider, o.app, {
      report: (x) => print(x, text),
      timeout: Number(o.timeout ?? 60) * 1000,
    });
    const v = verdict(results);
    console.log(`\n${text.sum(v.open, v.blocked, v.unknown)}`);
    if (!v.open && v.blocked) console.log(text.limit);
    if (o.json)
      fs.writeFileSync(o.json, JSON.stringify({ app: o.app, ...v, results }, null, 2) + "\n");
    return v.open ? 1 : v.unknown ? 2 : 0;
  } finally {
    provider.save();
    provider.stop();
  }
}

async function demo(text) {
  const { run } = await import("./run.mjs");
  const dir = fileURLToPath(new URL("../examples/demo/", import.meta.url));
  const { shop } = await import(pathToFileURL(dir + "shop.mjs"));
  const app = await import(pathToFileURL(dir + "connect.mjs"));
  for (const careful of [false, true]) {
    const provider = new FakeProvider();
    const { port } = await provider.listen(0, "127.0.0.1");
    const server = await shop({ careful, provider: `http://127.0.0.1:${port}` });
    console.log(`\n== examples/demo/shop.mjs, ${careful ? "careful" : "careless"} version`);
    await run(app, provider, server.url, { report: (x) => print(x, text) });
    server.close();
    provider.stop();
  }
  console.log(`\n${text.next}`);
  return 0;
}
