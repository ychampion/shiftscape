import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const localDocumentHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "Permissions-Policy":
    "tools=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
} as const;

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    cloudflare({
      config:
        mode === "development"
          ? {
              vars: {
                SHIFTSCAPE_PROVISIONING_MODE: "development",
              },
            }
          : {},
    }),
  ],
  server: { headers: localDocumentHeaders },
  preview: { headers: localDocumentHeaders },
}));
