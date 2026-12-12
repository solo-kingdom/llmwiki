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

  it("opens only external links in a new tab while keeping internal /wiki and #anchor links in-tab", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Markdown,
        null,
        "[Ext](https://example.com) · [Mail](mailto:hi@example.com) · [Internal](/wiki/doc-1) · [Anchor](#sec-1)",
      ),
    )
    expect(html).toMatch(/href="https:\/\/example\.com"[^>]*target="_blank"[^>]*rel="noreferrer"/)
    expect(html).toMatch(/href="mailto:hi@example\.com"[^>]*target="_blank"[^>]*rel="noreferrer"/)
    expect(html).toContain('href="/wiki/doc-1"')
    expect(html).not.toMatch(/href="\/wiki\/doc-1"[^>]*target="_blank"/)
    expect(html).toContain('href="#sec-1"')
    expect(html).not.toMatch(/href="#sec-1"[^>]*target="_blank"/)
  })
})
