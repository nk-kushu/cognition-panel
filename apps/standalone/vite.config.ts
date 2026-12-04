import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import process from "node:process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { defineConfig } from "vite";

const ui = (path: string) =>
  fileURLToPath(new URL(`../../packages/ui/src/${path}`, import.meta.url));
const require = createRequire(import.meta.url);

/**
 * Where the panel is served. "/" by default. The dev stack serves it under "/kushex-panel/" so that cognition's Cloudflare tunnel can
 * route it next to its own app on one hostname (both have /api and /assets, so the panel cannot sit at the root there).
 */
function basePath(raw: string | undefined): string {
  const value = (raw ?? "/").trim();
  if (value === "" || value === "/") return "/";
  if (!/^\/?[\w.-]+(\/[\w.-]+)*\/?$/.test(value)) throw new Error(`KUSHEX_BASE_PATH must be a simple path such as /kushex-panel/, got ${value}`);
  return `/${value.replace(/^\/+|\/+$/g, "")}/`;
}
const base = basePath(process.env.KUSHEX_BASE_PATH);

export default defineConfig(async ({ command }) => ({
  base,
  plugins: [
    command === "serve" && {
      ...(await babel({
        cwd: fileURLToPath(new URL("../..", import.meta.url)),
        include: /\.[jt]sx$/,
        plugins: [require.resolve("@locator/babel-jsx")],
      })),
      enforce: "pre",
    },
    react(),
    tailwindcss(),
  ],
  resolve: {
    // Plugin entries live outside the host package; always use the host UI runtime.
    dedupe: ["react", "react-dom", "antd"],
    // Build the panel from source: HMR in dev, one Tailwind pass over the ui sources.
    alias: [
      { find: /^@kushex\/debug-events$/, replacement: fileURLToPath(new URL("../../packages/debug-events/src/index.ts", import.meta.url)) },
      { find: /^@kushex\/debug-events\/style\.css$/, replacement: fileURLToPath(new URL("../../packages/debug-events/src/style.css", import.meta.url)) },
      { find: /^@kushex\/ui$/, replacement: ui("index.ts") },
      { find: /^@kushex\/ui\/style\.css$/, replacement: ui("shared/styles/index.css") },
      { find: /^@kushex\/ui\/preflight\.css$/, replacement: ui("shared/styles/preflight.css") },
    ],
  },
  server: {
    port: 5173,
    // Cognition reaches the panel through a Cloudflare quick tunnel, and the
    // browser Host stays the tunnel's. Same suffix as cognition's vite.config.ts.
    allowedHosts: [".trycloudflare.com"],
    // Through the tunnel the browser's HMR socket must dial the tunnel's TLS port; set both only when running behind it.
    ...(process.env.KUSHEX_HMR_CLIENT_PORT
      ? { hmr: { protocol: (process.env.KUSHEX_HMR_PROTOCOL ?? "wss") as "ws" | "wss", clientPort: Number(process.env.KUSHEX_HMR_CLIENT_PORT) } }
      : {}),
    proxy: {
      "/api": {
        target: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000",
        changeOrigin: false,
        rewrite: (path: string) => path.replace(/^\/api(?=\/|$)/, ""),
      },
      // The browser calls the API under the base path; cognition's own proxy keeps using /api.
      ...(base === "/"
        ? {}
        : {
            [`${base}api`]: {
              target: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000",
              changeOrigin: false,
              rewrite: (path: string) => path.slice(`${base}api`.length) || "/",
            },
          }),
    },
  },
}));
