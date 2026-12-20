import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const stylesDir = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(stylesDir, "..");

function collectCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectCssFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".css")) out.push(full);
  }
  return out.sort();
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseCssBlocks(source: string): Array<{ selector: string; body: string }> {
  const cleaned = stripCssComments(source);
  const blocks: Array<{ selector: string; body: string }> = [];
  const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
  for (const match of cleaned.matchAll(blockRe)) {
    const selector = match[1]?.trim().replace(/\s+/g, " ") ?? "";
    const body = match[2] ?? "";
    if (selector) blocks.push({ selector, body });
  }
  return blocks;
}

const ZERO_BLUR_RING_RE = /(?:inset\s+)?0(?:px)?\s+0(?:px)?\s+0(?:px)?\s+(?:[1-9]\d*(?:\.\d+)?|0?\.[1-9]\d*)(?:px|rem|em)/i;
const SOLID_BORDER_RE = /(?:^|;)\s*border\s*:\s*(?!(?:0|none)\b)[^;]+/i;
const ZERO_BORDER_RE = /(?:^|;)\s*border\s*:\s*(?:0|none)\b/i;

describe("surface single-border invariants", () => {
  it("--surface-shadow never adds an outer 0-blur spread ring over bordered panels", () => {
    const themeCss = stripCssComments(fs.readFileSync(path.join(stylesDir, "theme.css"), "utf8"));
    const decls = [...themeCss.matchAll(/--surface-shadow\s*:\s*([^;]+);/g)].map((m) => m[1]?.trim() ?? "");

    expect(decls.length).toBeGreaterThanOrEqual(2);
    for (const value of decls) {
      expect(value, `--surface-shadow "${value}" must not include a 0-blur spread ring`).not.toMatch(
        ZERO_BLUR_RING_RE,
      );
    }
  });

  it("no bordered CSS card or surface also draws a 0-blur ring box-shadow", () => {
    const cssFiles = collectCssFiles(webSrcDir);
    const violations: string[] = [];

    for (const file of cssFiles) {
      const rel = path.relative(webSrcDir, file);
      const blocks = parseCssBlocks(fs.readFileSync(file, "utf8"));

      // Track base classes that declare an explicit solid border (and aren't reset to border: 0).
      const borderedClasses = new Set<string>();
      const zeroBorderedClasses = new Set<string>();
      for (const { selector, body } of blocks) {
        for (const part of selector.split(",")) {
          const trimmed = part.trim();
          const clsMatch = trimmed.match(/^\.([a-zA-Z0-9_-]+)$/);
          if (clsMatch?.[1] && SOLID_BORDER_RE.test(body)) borderedClasses.add(clsMatch[1]);
          const btnClsMatch = trimmed.match(/^[a-z]+\.([a-zA-Z0-9_-]+)$/);
          if (btnClsMatch?.[1] && ZERO_BORDER_RE.test(body)) zeroBorderedClasses.add(btnClsMatch[1]);
        }
      }

      for (const { selector, body } of blocks) {
        if (/:focus\b|:focus-visible\b|:focus-within\b/.test(selector)) continue;
        const shadowMatch = body.match(/box-shadow\s*:\s*([^;]+);/i);
        if (!shadowMatch?.[1] || !ZERO_BLUR_RING_RE.test(shadowMatch[1])) continue;

        const hasInlineBorder = SOLID_BORDER_RE.test(body);
        const classMatches = [...selector.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1] ?? "");
        const inheritsBorder = classMatches.some((cls) => borderedClasses.has(cls) && !zeroBorderedClasses.has(cls));

        if (hasInlineBorder || inheritsBorder) {
          violations.push(`${rel} [${selector}] box-shadow: ${shadowMatch[1].trim()}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
