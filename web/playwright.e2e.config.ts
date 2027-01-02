import path from "node:path"
import { defineConfig } from "@playwright/test"

const repoRoot = path.resolve(import.meta.dirname, "..")
const port = process.env.E2E_PORT || "8899"

export default defineConfig({
  testDir: path.join(import.meta.dirname, "tests"),
  testMatch: /.*\.e2e\.ts/,
  timeout: 45_000,
  retries: 0,
  workers: 1,
  outputDir: "/tmp/llmwiki-e2e-results",
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    command: `PORT=${port} exec node ${path.join(repoRoot, "scripts", "e2e_multi_space_server.mjs")}`,
    url: `http://127.0.0.1:${port}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 15_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
})
