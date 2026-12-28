// Runs Playwright and masks credentials in everything it prints: a failed
// navigation would otherwise echo the URL with the session token in it.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { redact } from "./redact.mjs";

export function runPlaywright(args, env = {}) {
  const child = spawn("npx", ["playwright", "test", ...args], {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => console.log(redact(line)));
  }
  return new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runPlaywright(process.argv.slice(2));
}
