// A certificate authority that exists only in this folder, and a certificate for the providers' names
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { HOSTS } from "./provider.mjs";

export function certs(dir, names = HOSTS) {
  const f = (n) => path.join(dir, n);
  const hosts = names.join("\n");
  const old = fs.existsSync(f("hosts")) ? fs.readFileSync(f("hosts"), "utf8") : "";
  if (!fs.existsSync(f("server.pem")) || old !== hosts) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const run = (...a) => execFileSync("openssl", a, { stdio: "pipe" });
    const key = ["-newkey", "rsa:2048", "-nodes"];
    fs.writeFileSync(
      f("ca.cnf"),
      `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=falsepaid local test CA\n` +
        `[v3]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n` +
        `subjectKeyIdentifier=hash\nnameConstraints=critical,${names.map((h, i) => `permitted;DNS.${i}:${h}`).join(",")}\n`,
    );
    run(
      "req",
      "-x509",
      ...key,
      "-days",
      "825",
      "-config",
      f("ca.cnf"),
      "-keyout",
      f("ca.key"),
      "-out",
      f("ca.pem"),
    );
    run(
      "req",
      ...key,
      "-subj",
      "/CN=falsepaid",
      "-keyout",
      f("server.key"),
      "-out",
      f("server.csr"),
    );
    fs.writeFileSync(
      f("server.ext"),
      `basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n` +
        `authorityKeyIdentifier=keyid\nsubjectAltName=${names.map((h) => "DNS:" + h).join(",")}\n`,
    );
    run(
      "x509",
      "-req",
      "-in",
      f("server.csr"),
      "-CA",
      f("ca.pem"),
      "-CAkey",
      f("ca.key"),
      "-CAcreateserial",
      "-days",
      "825",
      "-extfile",
      f("server.ext"),
      "-out",
      f("server.pem"),
    );
    // The authority is not needed again, so its key cannot leak
    for (const n of ["ca.key", "ca.cnf", "ca.srl", "server.csr", "server.ext"])
      fs.rmSync(f(n), { force: true });
    // The usual authorities plus this one, for images whose apps read a single bundle file
    const sys = [
      "/etc/ssl/certs/ca-certificates.crt",
      "/etc/ssl/cert.pem",
      "/etc/pki/tls/certs/ca-bundle.crt",
    ];
    const s = sys.find((x) => fs.existsSync(x));
    fs.writeFileSync(
      f("bundle.pem"),
      (s ? fs.readFileSync(s, "utf8") + "\n" : "") + fs.readFileSync(f("ca.pem"), "utf8"),
    );
    fs.writeFileSync(f(".gitignore"), "*\n");
    fs.writeFileSync(f("hosts"), hosts);
  }
  return {
    key: fs.readFileSync(f("server.key")),
    cert: fs.readFileSync(f("server.pem")),
    ca: f("ca.pem"),
    bundle: f("bundle.pem"),
  };
}
