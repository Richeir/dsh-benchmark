import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/model-store/test/**/*.test.ts"],
    environment: "node",
  },
});