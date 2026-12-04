import "@kushex/ui/preflight.css";
import "@kushex/ui/style.css";
import { KushexPanel, type AgentUiPlugin } from "@kushex/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

if (import.meta.env.DEV) {
  const { default: setupLocatorUI } = await import("@locator/runtime");
  setupLocatorUI({
    adapter: "jsx",
    ...(import.meta.env.VITE_LOCATOR_PROJECT_PATH
      ? { projectPath: import.meta.env.VITE_LOCATOR_PROJECT_PATH }
      : {}),
  });
}

// Frontend contributions are compiled with the host and share its React runtime.
const pluginModules = import.meta.glob<{ default: AgentUiPlugin }>("../../../plugins/*/ui.tsx", {
  eager: true,
});
const agentUiPlugins = Object.values(pluginModules).map((module) => module.default);

// Served under a base path (the dev stack uses /kushex-panel/): routes and API calls live under it.
const prefix = import.meta.env.BASE_URL.replace(/\/+$/, "");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <KushexPanel
      agentUiPlugins={agentUiPlugins}
      instanceId="standalone"
      router="browser"
      {...(prefix ? { basename: prefix, apiBaseUrl: `${prefix}/api` } : {})}
      style={{ height: "100%" }}
    />
  </StrictMode>,
);
