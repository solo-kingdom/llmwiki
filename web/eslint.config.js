import reactHooks from "eslint-plugin-react-hooks"
import tseslint from "typescript-eslint"
import uiTemplate from "./eslint/ui-template.mjs"

// Keep structural safety lint rules while dropping template-bound layout/style locks.
const safetyRules = {
  "ui-template/no-window-dialogs": "error",
  "ui-template/no-raw-internal-links": "error",
  "ui-template/no-direct-toast": "error",
  "ui-template/no-viewport-heights": "error",
  "ui-template/no-raw-scroll-containers": "error",
  "ui-template/no-adhoc-format": "error",
}

const vendored = [
  "src/components/ui/**",
  "src/components/blocks/**",
  "src/components/page-templates/**",
  "src/hooks/**",
  "src/stories/ui-kit/**",
  "src/lib/utils.ts",
  "src/lib/vocab.ts",
  ".storybook/**",
  "tests/ui-kit/**",
  "playwright.fidelity.config.ts",
  "eslint/**",
]

export default [
  { ignores: ["dist", "storybook-static", ".ui-kit", "test-results", "playwright-report", ...vendored] },
  ...tseslint.configs.recommended,
  { files: ["src/**/*.{ts,tsx}"], plugins: { "react-hooks": reactHooks }, rules: reactHooks.configs.recommended.rules },
  { files: ["src/**/*.tsx"], plugins: { "ui-template": uiTemplate }, rules: safetyRules },
]
