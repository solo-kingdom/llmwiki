/** Markdown — editorial reading typography (GFM tables, lists, task lists, links). Raw HTML is not rendered. */
import * as React from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import { useInRouterContext } from "react-router"
import remarkGfm from "remark-gfm"
import { cn } from "cn"
import { CodeBlock } from "@/components/blocks/code-block"
import { AppLink } from "@/components/blocks/router"

/** react-markdown passes the hast `node`; it must not reach the DOM. */
function withoutNode<P extends { node?: unknown }>(props: P): Omit<P, "node"> {
  const rest: Partial<P> = { ...props }
  delete rest.node
  return rest as Omit<P, "node">
}

const ISO_DATE_CELL_RE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/
const EXTERNAL_HREF_RE = /^(?:https?:|mailto:|tel:)/i

function plainTextOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(plainTextOf).join("")
  return ""
}

const LINK_CLASS =
  "text-primary underline decoration-primary/40 underline-offset-3 transition-colors hover:text-primary/80 hover:decoration-primary/80"

function MarkdownLink(raw: React.ComponentProps<"a"> & { node?: unknown }) {
  const { href, className, ...rest } = withoutNode(raw)
  const inRouter = useInRouterContext()
  const mergedClass = cn(LINK_CLASS, className)

  if (!href) {
    return <a {...rest} className={mergedClass} />
  }
  if (EXTERNAL_HREF_RE.test(href)) {
    return <a {...rest} href={href} target="_blank" rel="noreferrer" className={mergedClass} />
  }
  if (href.startsWith("#")) {
    return <a {...rest} href={href} className={mergedClass} />
  }
  if (href.startsWith("/") && inRouter) {
    return <AppLink {...rest} to={href} className={mergedClass} />
  }
  return <a {...rest} href={href} className={mergedClass} />
}

const components: Components = {
  a: MarkdownLink,
  code: (raw) => {
    const { className, children, ...props } = withoutNode(raw)
    const language = /language-(\S+)/.exec(className ?? "")?.[1]
    const text = String(children ?? "").replace(/\n$/, "")
    const block = language !== undefined || text.includes("\n")
    return block ? (
      <CodeBlock code={text} {...(language !== undefined ? { language } : {})} />
    ) : (
      <code {...props} className="rounded-md border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-[0.84em] text-foreground">
        {children}
      </code>
    )
  },
  pre: ({ children }) => <>{children}</>,
  table: (props) => (
    <div className="my-4 overflow-x-auto rounded-lg border border-border/85 bg-card/60">
      <table
        {...withoutNode(props)}
        className="w-full border-collapse text-[13.5px] leading-6 [&_tbody_tr]:border-t [&_tbody_tr]:border-border/70 [&_tbody_tr:hover]:bg-muted/35 [&_td]:px-2.5 [&_td]:py-2 [&_td]:align-top sm:[&_td]:px-3 [&_td+td]:border-l [&_td+td]:border-border/50 [&_th]:bg-muted/55 [&_th]:px-2.5 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_th]:whitespace-normal sm:[&_th]:px-3 sm:[&_th]:whitespace-nowrap [&_th]:text-foreground/90 [&_th+th]:border-l [&_th+th]:border-border/50"
      />
    </div>
  ),
  td: (raw) => {
    const { className, children, ...props } = withoutNode(raw)
    const text = plainTextOf(children).trim()
    const isDate = ISO_DATE_CELL_RE.test(text)
    return (
      <td
        {...props}
        className={cn(isDate ? "whitespace-nowrap tabular-nums" : "break-words", className)}
      >
        {children}
      </td>
    )
  },
}

export function Markdown({ children, className }: { children: string; className?: string | undefined }) {
  return (
    <div
      data-prose
      className={cn(
        "w-full min-w-0 text-[15px] leading-[1.78] break-words text-foreground/92",
        "[&_blockquote]:my-4 [&_blockquote]:rounded-r-lg [&_blockquote]:border-l-[3px] [&_blockquote]:border-primary/45 [&_blockquote]:bg-muted/40 [&_blockquote]:py-2 [&_blockquote]:pr-4 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground",
        "[&_h1]:mt-7 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-[-0.015em] [&_h1]:text-foreground",
        "[&_h2]:mt-7 [&_h2]:mb-3 [&_h2]:border-b [&_h2]:border-border/60 [&_h2]:pb-1.5 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-foreground",
        "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-[15.5px] [&_h3]:font-semibold [&_h3]:text-foreground",
        "[&_h4]:mt-4 [&_h4]:mb-1.5 [&_h4]:text-sm [&_h4]:font-semibold [&_h4]:text-foreground",
        "[&_hr]:my-6 [&_hr]:border-border/70",
        "[&_li]:my-1.5 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-3 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
        "[&_strong]:font-semibold [&_strong]:text-foreground",
        className,
      )}
    >
      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
