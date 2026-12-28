#!/usr/bin/env node
import { main } from "../src/cli.mjs";
process.exitCode = await main(process.argv.slice(2));
// Apps may keep connections open
setTimeout(() => process.exit(), 200).unref();
