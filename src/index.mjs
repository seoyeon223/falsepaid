// What a connection file can import
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
export { Browser, forms } from "./browser.mjs";

// Values that differ per installation (admin account, product ids). They come from the --env file,
// and otherwise from environment variables.
export const env = process.env.FALSEPAID_ENV
  ? { ...process.env, ...JSON.parse(fs.readFileSync(process.env.FALSEPAID_ENV)) }
  : process.env;

// Run a command, for apps whose orders can only be read from a database or a console
export const sh = async (cmd, ...args) =>
  (await promisify(execFile)(cmd, args, { maxBuffer: 1e8 })).stdout.trim();
