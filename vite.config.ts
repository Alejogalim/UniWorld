import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // The flag SVGs are shipped by the icon package one file per country; Flag.tsx turns them
      // into a URL map so the entry chunk never carries the drawings themselves.
      "@flags": fileURLToPath(new URL("./node_modules/country-flag-icons/3x2", import.meta.url)),
    },
  },

  build: {
    // A Tauri webview is a known modern engine (WebKitGTK / WebView2 / WKWebView), so the bundle can
    // skip the legacy downlevelling Vite applies for the open web.
    target: "esnext",
    // Flags are individual SVG files of 0.2–5 kB each. Left to the default inliner they
    // would become base64 data URLs inside the entry chunk; keep them as separate, lazily fetched
    // requests instead.
    assetsInlineLimit: (filePath) =>
      filePath.includes("country-flag-icons") && filePath.endsWith(".svg") ? false : undefined,
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
