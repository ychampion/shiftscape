/* global process */

import { spawn } from "node:child_process";

const forwarded = process.argv.slice(2);
const args = forwarded[0] === "--" ? forwarded.slice(1) : forwarded;
const executable = process.platform === "win32" ? "playwright.cmd" : "playwright";

const exitCode = await new Promise((resolve, reject) => {
  const child = spawn(executable, ["test", ...args], { stdio: "inherit" });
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
