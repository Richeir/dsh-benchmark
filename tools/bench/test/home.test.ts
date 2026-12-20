import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createIsolatedHome, removeProfileModules } from "../home.ts";

function makeSourceHome(root: string): string {
  const sourceHome = path.join(root, "source-home");
  const profileDir = path.join(sourceHome, "profiles", "desktop");
  fs.mkdirSync(path.join(profileDir, "node_modules", "dsh-ops"), { recursive: true });
  fs.mkdirSync(path.join(profileDir, "node_modules", "dsh-live-compact"), { recursive: true });
  fs.writeFileSync(path.join(sourceHome, ".credentials.yaml"), "accounts: {}\n");
  fs.writeFileSync(path.join(sourceHome, ".anonymous-user-id"), "anon-1");
  fs.writeFileSync(
    path.join(profileDir, "package.json"),
    JSON.stringify(
      {
        name: "dsh-profile-desktop",
        private: true,
        dsh: {
          profile: {
            bundles: [
              "@deepseek-ai/dsh-base",
              "@deepseek-ai/dsh-web-app",
              "@deepseek-ai/dsh-desktop-host",
              "dsh-ops",
              "dsh-live-compact",
            ],
          },
        },
        dependencies: {
          "dsh-ops": "file:D:/Games/dsh-ops-0.5.11.tgz",
          "dsh-live-compact": "file:D:/Games/dsh-live-compact-1.0.0.tgz",
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(profileDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  fs.writeFileSync(
    path.join(profileDir, "cordis.yml"),
    `# header comment
- name: "@deepseek-ai/dsh-base"
- name: dsh-ops
- name: dsh-live-compact
`,
  );
  fs.writeFileSync(
    path.join(profileDir, "cordis.patch.yml"),
    `# patch header
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: scnet
    model: DeepSeek-V4.1-Flash-261214
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers: {}
- id: agent-preset-registry
  name: "@deepseek-ai/dsh-agent-preset-registry"
  config:
    selectedDefault: ops-ptc
- id: dsh-ops
  name: dsh-ops
  config:
    enabled: true
- id: dsh-ops/helper
  name: dsh-ops/helper
  config:
    enabled: true
- id: dsh-live-compact
  name: dsh-live-compact
  config:
    enabled: true
`,
  );
  return sourceHome;
}

test("createIsolatedHome strips all non-core plugins when enabledPlugins is []", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-home-no-plugins-"));
  try {
    const sourceHome = makeSourceHome(root);
    const sweepDir = path.join(root, "sweep");
    const isolated = createIsolatedHome({
      sweepDir,
      sourceHome,
      workspaces: [],
      enabledPlugins: [],
    });
    const profileDir = path.join(isolated.home, "profiles", "desktop");
    const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8")) as {
      dsh: { profile: { bundles: string[] } };
      dependencies: Record<string, string>;
    };

    assert.deepEqual(pkg.dsh.profile.bundles, [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@deepseek-ai/dsh-desktop-host",
    ]);
    assert.deepEqual(pkg.dependencies, {});
    assert.equal(fs.existsSync(path.join(profileDir, "pnpm-lock.yaml")), false);
    assert.equal(fs.existsSync(path.join(profileDir, "node_modules")), false);

    const cordis = fs.readFileSync(isolated.profileCordisPath, "utf8");
    assert.equal(cordis.includes("dsh-ops"), false);
    assert.equal(cordis.includes("dsh-live-compact"), false);
    assert.equal(cordis.includes("@deepseek-ai/dsh-base"), true);

    const patch = fs.readFileSync(isolated.profilePatchPath, "utf8");
    assert.equal(patch.includes("agent-default-model"), true);
    assert.equal(patch.includes("llm-pi-ai"), true);
    assert.equal(patch.includes("dsh-ops"), false);
    assert.equal(patch.includes("dsh-live-compact"), false);
    assert.equal(patch.includes("selectedDefault: ops-ptc"), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("createIsolatedHome keeps only allowed plugins when enabledPlugins is specified", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-home-some-plugins-"));
  try {
    const sourceHome = makeSourceHome(root);
    const sweepDir = path.join(root, "sweep");
    const isolated = createIsolatedHome({
      sweepDir,
      sourceHome,
      workspaces: [],
      enabledPlugins: ["dsh-ops"],
    });
    const profileDir = path.join(isolated.home, "profiles", "desktop");
    const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8")) as {
      dsh: { profile: { bundles: string[] } };
      dependencies: Record<string, string>;
    };

    assert.deepEqual(pkg.dsh.profile.bundles, [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@deepseek-ai/dsh-desktop-host",
      "dsh-ops",
    ]);
    assert.deepEqual(Object.keys(pkg.dependencies), ["dsh-ops"]);
    assert.equal(fs.existsSync(path.join(profileDir, "pnpm-lock.yaml")), true);
    assert.equal(fs.existsSync(path.join(profileDir, "node_modules")), true);

    const patch = fs.readFileSync(isolated.profilePatchPath, "utf8");
    assert.equal(patch.includes("dsh-ops"), true);
    assert.equal(patch.includes("selectedDefault: ops-ptc"), true);
    assert.equal(patch.includes("dsh-live-compact"), false);

    removeProfileModules(isolated.home);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("createIsolatedHome preserves profile verbatim when enabledPlugins is omitted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-home-verbatim-"));
  try {
    const sourceHome = makeSourceHome(root);
    const sweepDir = path.join(root, "sweep");
    const isolated = createIsolatedHome({
      sweepDir,
      sourceHome,
      workspaces: [],
    });
    const profileDir = path.join(isolated.home, "profiles", "desktop");
    const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8")) as {
      dsh: { profile: { bundles: string[] } };
      dependencies: Record<string, string>;
    };

    assert.equal(pkg.dsh.profile.bundles.includes("dsh-ops"), true);
    assert.equal(pkg.dsh.profile.bundles.includes("dsh-live-compact"), true);
    assert.equal(fs.existsSync(path.join(profileDir, "pnpm-lock.yaml")), true);
    assert.equal(fs.existsSync(path.join(profileDir, "node_modules")), true);

    removeProfileModules(isolated.home);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
