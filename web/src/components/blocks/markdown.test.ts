import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Markdown } from "./markdown"

describe("Markdown layout", () => {
  it("fills its parent content width instead of capping line length at 74ch", () => {
    const html = renderToStaticMarkup(
      React.createElement(Markdown, null, "# Heading\n\nBody paragraph."),
    )
    const rootMatch = /<div[^>]*data-prose[^>]*class="([^"]*)"/.exec(html)
      ?? /<div[^>]*class="([^"]*)"[^>]*data-prose/.exec(html)
    expect(rootMatch).not.toBeNull()
    const classes = (rootMatch?.[1] ?? "").split(/\s+/)
    expect(classes).toContain("w-full")
    expect(classes).toContain("min-w-0")
    expect(classes.some((c) => /^max-w-/.test(c))).toBe(false)
  })
})
