/* global console, process */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

import { createServer } from "vite";

const projectRoot = process.cwd();
const outputPath = resolve(projectRoot, ".evals/webmcp-tools.json");
const server = await createServer({
  appType: "custom",
  configFile: false,
  logLevel: "silent",
  root: projectRoot,
  server: { middlewareMode: true },
});

try {
  const module = await server.ssrLoadModule("/src/webmcp/register-shift-tools.ts");
  const names = module.SHIFT_TOOL_NAMES;
  const metadata = module.SHIFT_TOOL_METADATA;

  if (!Array.isArray(names) || metadata === null || typeof metadata !== "object") {
    throw new TypeError("The WebMCP tool manifest could not be loaded.");
  }

  const tools = names.map((name) => {
    const tool = Reflect.get(metadata, name);
    if (tool === null || typeof tool !== "object") {
      throw new TypeError(`Missing WebMCP metadata for ${String(name)}.`);
    }
    return {
      name: Reflect.get(tool, "name"),
      description: Reflect.get(tool, "description"),
      inputSchema: Reflect.get(tool, "inputSchema"),
    };
  });

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify({ tools }, null, 2)}\n`, "utf8");
  console.log(`Exported ${tools.length} WebMCP tools to ${relative(projectRoot, outputPath)}.`);
} finally {
  await server.close();
}
