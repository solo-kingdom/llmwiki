import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const stylesPath = path.resolve(import.meta.dirname, "../../styles/flow-atlas.css")
const viewerPath = path.resolve(import.meta.dirname, "./flow-atlas-viewer.tsx")

interface CssRule {
  selectors: string[]
  declarations: Map<string, string>
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "")
}

/**
 * Parse top-level CSS rules (skipping @-rule blocks like @media/@container)
 * so structural invariants can be checked deterministically without extra deps.
 */
function parseTopLevelCssRules(css: string): CssRule[] {
  const cleaned = stripCssComments(css)
  const rules: CssRule[] = []
  let i = 0
  const n = cleaned.length

  while (i < n) {
    while (i < n && /\s/.test(cleaned[i]!)) i += 1
    if (i >= n) break

    const openIdx = cleaned.indexOf("{", i)
    if (openIdx < 0) break
    const prelude = cleaned.slice(i, openIdx).trim()

    // Find matching closing brace (handles nested @media/@container blocks)
    let depth = 1
    let j = openIdx + 1
    while (j < n && depth > 0) {
      if (cleaned[j] === "{") depth += 1
      else if (cleaned[j] === "}") depth -= 1
      j += 1
    }
    const body = cleaned.slice(openIdx + 1, j - 1)
    i = j

    if (prelude.startsWith("@")) continue

    const selectors = prelude
      .split(",")
      .map((s) => s.trim().replace(/\s+/g, " "))
      .filter(Boolean)

    const declarations = new Map<string, string>()
    for (const part of body.split(";")) {
      const colonIdx = part.indexOf(":")
      if (colonIdx < 0) continue
      const prop = part.slice(0, colonIdx).trim().toLowerCase()
      const val = part
        .slice(colonIdx + 1)
        .trim()
        .replace(/\s*!important\s*$/i, "")
        .toLowerCase()
      if (prop && val) declarations.set(prop, val)
    }

    rules.push({ selectors, declarations })
  }

  return rules
}

describe("Flow Atlas vertical scroll structural guards", () => {
  const css = fs.readFileSync(stylesPath, "utf8")
  const rules = parseTopLevelCssRules(css)

  it("protects every vertical flex scroll container's direct children with flex-shrink: 0", () => {
    const verticalFlexScrollers = new Set<string>()
    const protectedChildContainers = new Set<string>()

    for (const rule of rules) {
      const display = rule.declarations.get("display") ?? ""
      const direction = rule.declarations.get("flex-direction") ?? ""
      const overflowY = rule.declarations.get("overflow-y") ?? ""
      const overflow = rule.declarations.get("overflow") ?? ""
      const flexShrink = rule.declarations.get("flex-shrink") ?? ""

      const isVerticalFlexScroller =
        display === "flex" &&
        direction === "column" &&
        (overflowY === "auto" || overflowY === "scroll" || overflow === "auto" || overflow === "scroll")

      if (isVerticalFlexScroller) {
        for (const sel of rule.selectors) verticalFlexScrollers.add(sel)
      }

      if (flexShrink === "0") {
        for (const sel of rule.selectors) {
          const match = sel.match(/^(.+?)\s*>\s*\*$/)
          if (match?.[1]) protectedChildContainers.add(match[1].trim())
        }
      }
    }

    expect(verticalFlexScrollers.size).toBeGreaterThan(0)

    const unprotected = [...verticalFlexScrollers].filter((sel) => !protectedChildContainers.has(sel))
    expect(
      unprotected,
      `Flexbox §4.5 guard: vertical flex scroll containers without '> * { flex-shrink: 0 }' compress overflow:hidden/auto children instead of scrolling: ${unprotected.join(", ")}`,
    ).toEqual([])
  })

  it("sets flex-shrink: 0 on overflow-bearing cards, code blocks, JSON trees, and tables", () => {
    const requiredNoShrinkClasses = [
      ".fa-fold-card",
      ".fa-code-block",
      ".fa-json-tree",
      ".fa-fields-table",
      ".fa-table-wrap",
      ".mirror-table-wrap",
      ".mirror-kv-list",
    ]

    const shrinkBySelector = new Map<string, string>()
    for (const rule of rules) {
      const flexShrink = rule.declarations.get("flex-shrink")
      if (!flexShrink) continue
      for (const sel of rule.selectors) shrinkBySelector.set(sel, flexShrink)
    }

    for (const cls of requiredNoShrinkClasses) {
      expect(
        shrinkBySelector.get(cls),
        `${cls} carries overflow clipping/scrolling and must set flex-shrink: 0 so flex-column ancestors cannot crush it`,
      ).toBe("0")
    }
  })

  it("ignores HUD/mini-card targets before calling preventDefault in canvas wheel zoom handler", () => {
    const viewerSrc = fs.readFileSync(viewerPath, "utf8")
    const wheelMatch = viewerSrc.match(/const onWheel = \(e: WheelEvent\) => \{([\s\S]*?)el\.addEventListener\("wheel"/)
    expect(wheelMatch, "onWheel listener must exist in flow-atlas-viewer.tsx").not.toBeNull()
    const body = wheelMatch![1]!
    const hudGuardIdx = body.indexOf('closest("[data-fa-hud=\'1\']")')
    const preventIdx = body.indexOf("e.preventDefault()")
    expect(hudGuardIdx, "onWheel must bail out when target is inside [data-fa-hud='1']").toBeGreaterThanOrEqual(0)
    expect(preventIdx).toBeGreaterThan(hudGuardIdx)
  })

  it("hides minimap by default and anchors it to the bottom-right corner", () => {
    const viewerSrc = fs.readFileSync(viewerPath, "utf8")
    expect(viewerSrc).toContain("const [minimapOpen, setMinimapOpen] = React.useState(false)")

    const minimapRule = rules.find((r) => r.selectors.includes(".fa-minimap"))
    expect(minimapRule, ".fa-minimap CSS rule must exist").toBeDefined()
    expect(minimapRule!.declarations.get("right")).toBe("16px")
    expect(minimapRule!.declarations.get("bottom")).toBe("58px")
    expect(minimapRule!.declarations.has("left")).toBe(false)
  })

  it("resets dragMovedRef after pointerup so subsequent clicks are never swallowed", () => {
    const viewerSrc = fs.readFileSync(viewerPath, "utf8")
    expect(viewerSrc).toContain("resetDragMovedSoon()")
    expect(viewerSrc).toContain("onPointerCancel={handlePointerUp}")
  })
})
