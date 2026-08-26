import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          SHIFTSCAPE_PROVISIONING_MODE: "development",
        },
      },
    }),
  ],
  test: {
    include: ["test/worker/**/*.worker.ts"],
  },
});
