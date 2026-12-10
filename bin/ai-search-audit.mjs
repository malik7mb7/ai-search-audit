#!/usr/bin/env node
import { run } from "../src/cli.mjs";

// Stop quietly when the output is piped into a program that closes early.
process.stdout.on("error", (err) => process.exit(err.code === "EPIPE" ? 0 : 1));

process.exitCode = await run(process.argv.slice(2));
