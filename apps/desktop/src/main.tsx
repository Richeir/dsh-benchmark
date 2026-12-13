import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ModelStore } from "@app/model-store";
import { platform } from "@app/platform";
import type { AppMetadata, ModelPayload, Settings, Workspace } from "@app/shared";
import { App } from "./App";
import "./styles.css";

async function boot() {
  const store = new ModelStore();

  const metadata = await platform.rpc<AppMetadata>("app_metadata");
  console.info(`dsh-benchmark ${metadata.appVersion} (schema ${metadata.schemaVersion})`);

  const [workspaces, settings] = await Promise.all([
    platform.rpc<Workspace[]>("workspace_list"),
    platform.rpc<Settings>("settings_get"),
  ]);

  store.replaceWorkspaces(workspaces);
  store.replaceSettings(settings);

  platform.listen<ModelPayload[]>("model_writes", (payloads) => {
    store.applyPayloads(payloads);
  });

  const root = document.getElementById("root");
  if (!root) throw new Error("missing #root");

  createRoot(root).render(
    <StrictMode>
      <App store={store} platform={platform} />
    </StrictMode>,
  );
}

boot().catch((error) => {
  console.error(error);
  const root = document.getElementById("root");
  if (root) root.textContent = `启动失败：${String(error)}`;
});
