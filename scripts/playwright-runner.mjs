/* global process */

import { spawn } from "node:child_process";
import { createServer } from "node:net";

async function availableLoopbackPort() {
  const server = createServer();
  const port = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Could not allocate an isolated Playwright port."));
        return;
      }
      resolve(address.port);
    });
  });
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

const forwarded = process.argv.slice(2);
const args = forwarded[0] === "--" ? forwarded.slice(1) : forwarded;
const playwrightExecutable = process.platform === "win32" ? "playwright.cmd" : "playwright";
const useVirtualDisplay = process.platform === "linux" && process.env.SHIFTSCAPE_NO_XVFB !== "1";
const executable = useVirtualDisplay ? "xvfb-run" : playwrightExecutable;
const commandArguments = useVirtualDisplay
  ? [
      "-a",
      "-s",
      "-screen 0 1440x1024x24 -ac +extension GLX +render -noreset",
      playwrightExecutable,
      "test",
      "--headed",
      ...args,
    ]
  : ["test", ...args];
const e2ePort = process.env.SHIFTSCAPE_E2E_PORT ?? String(await availableLoopbackPort());

const exitCode = await new Promise((resolve, reject) => {
  const child = spawn(executable, commandArguments, {
    stdio: "inherit",
    env: { ...process.env, SHIFTSCAPE_E2E_PORT: e2ePort },
  });
  child.once("error", reject);
  child.once("exit", (code, signal) => {
    if (signal) {
      reject(new Error(`Playwright exited after signal ${signal}.`));
      return;
    }
    resolve(code ?? 1);
  });
});

process.exitCode = Number(exitCode);
