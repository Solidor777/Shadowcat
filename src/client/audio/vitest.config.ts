import { defineConfig } from "vitest/config";
import { packageTestWorkers } from "../../../scripts/lib/cpu-budget.mjs";
export default defineConfig({
  test: {
    maxWorkers: packageTestWorkers(),
  },
});
