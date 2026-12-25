import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from "@testing-library/svelte/vite";
import { packageTestWorkers } from "../../../scripts/lib/cpu-budget.mjs";

export default defineConfig({
  plugins: [svelte(), svelteTesting()],
  test: {
    maxWorkers: packageTestWorkers(),
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.ts"],
  },
});
