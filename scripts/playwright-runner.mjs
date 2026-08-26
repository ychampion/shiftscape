/* global process */

import { spawn } from "node:child_process";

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

const exitCode = await new Promise((resolve, reject) => {
  const child = spawn(executable, commandArguments, { stdio: "inherit" });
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
