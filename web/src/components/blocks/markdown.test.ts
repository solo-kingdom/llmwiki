import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CodeBlock, normalizeCodeLanguage } from "./code-block"
import { Markdown, parseCalloutMarker, tableToCsv } from "./markdown"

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

  it("parses and renders GitHub Callout / Admonition blocks with custom titles", () => {
    expect(parseCalloutMarker("[!NOTE]\nBody text")).toEqual({
      kind: "note",
      title: undefined,
      rest: "Body text",
    })
    expect(parseCalloutMarker("[!warning] 熔断提醒\n主通道不可用时切备通道")).toEqual({
      kind: "warning",
      title: "熔断提醒",
      rest: "主通道不可用时切备通道",
    })
    expect(parseCalloutMarker("普通引用文本")).toBeNull()

    const html = renderToStaticMarkup(
      React.createElement(
        Markdown,
        null,
        "> [!WARNING] 关键提醒\n> 请确保幂等键已配置。\n\n> [!TIP]\n> 支持自定义标题。",
      ),
    )
    expect(html).toContain('data-callout="warning"')
    expect(html).toContain("关键提醒")
    expect(html).toContain('data-callout="tip"')
    expect(html).toContain("技巧")
  })

  it("renders inline and block KaTeX math formulas", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Markdown,
        null,
        "质能方程 $E = mc^2$ 与求和公式：\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$",
      ),
    )
    expect(html).toContain('class="katex"')
    expect(html).toContain('class="katex-display"')
  })

  it("intercepts mermaid fences into MermaidBlock without emitting error bomb SVGs", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        Markdown,
        null,
        "```mermaid\ngraph LR\n  A[下单] --> B[支付]\n```",
      ),
    )
    expect(html).toContain('data-mermaid-block="true"')
    expect(html).toContain("Mermaid")
    expect(html).not.toContain("Syntax error in text")
  })

  it("normalizes code languages and collapses CodeBlocks longer than 25 lines", () => {
    expect(normalizeCodeLanguage("ts")).toBe("typescript")
    expect(normalizeCodeLanguage("language-yml")).toBe("yaml")
    expect(normalizeCodeLanguage("sh")).toBe("bash")
    expect(normalizeCodeLanguage("py")).toBe("python")
    expect(normalizeCodeLanguage("unknown-xyz-lang")).toBeNull()

    const longCode = Array.from({ length: 32 }, (_, idx) => `const line${idx + 1} = ${idx + 1}`).join("\n")
    const html = renderToStaticMarkup(
      React.createElement(CodeBlock, { code: longCode, language: "ts" }),
    )
    expect(html).toContain(">ts<")
    expect(html).toContain("展开全部 32 行")
  })

  it("escapes CSV cells and renders standalone blueprint asset card via blueprintCardResolver", () => {
    expect(tableToCsv(["名称", "说明"], [["Order, \"A\"", "第一行\n第二行"]])).toBe(
      '名称,说明\n"Order, ""A""",第一行 第二行',
    )

    const html = renderToStaticMarkup(
      React.createElement(
        Markdown,
        {
          children: "[OrderDraft](/mirror/item/bp-1)",
          blueprintCardResolver: (href: string) =>
            href === "/mirror/item/bp-1"
              ? {
                  kind: "blueprint" as const,
                  id: "bp-1",
                  title: "OrderDraft",
                  href,
                  categoryLabel: "实体",
                  status: "verified",
                  summary: "待支付订单实体",
                  path: "trade/order-draft",
                }
              : null,
        },
      ),
    )
    expect(html).toContain('data-blueprint-card="bp-1"')
    expect(html).toContain("OrderDraft")
    expect(html).toContain("待支付订单实体")
  })
})
