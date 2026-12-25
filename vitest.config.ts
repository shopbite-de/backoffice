import { fileURLToPath } from "node:url";
import { defineVitestProject } from "@nuxt/test-utils/config";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      // Pure server-side logic; Nitro auto-imports are stubbed per test with vi.stubGlobal.
      {
        resolve: { alias: { "#shared": fileURLToPath(new URL("./shared", import.meta.url)) } },
        test: { name: "unit", include: ["test/*.test.ts"], environment: "node" },
      },
      // Pages mounted in the real Nuxt app (auto-imports, useAsyncData, components) on jsdom.
      await defineVitestProject({
        test: {
          name: "nuxt",
          include: ["test/nuxt/*.test.ts"],
          environment: "nuxt",
          environmentOptions: { nuxt: { domEnvironment: "jsdom" } },
        },
      }),
    ],
  },
});
