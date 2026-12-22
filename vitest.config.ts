import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/model-store/test/**/*.test.ts",
      "apps/desktop/src/**/*.test.ts",
    ],
    environment: "node",
  },
});
