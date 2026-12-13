/** CodeBlock — lazy Shiki syntax highlighting (shiki/core + JS regex engine), line numbers, soft wrap, auto-collapse >25 lines, copy. */
import * as React from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  HashIcon,
  WrapTextIcon,
} from "lucide-react"
import { cn } from "cn"
import { vocab } from "@/lib/vocab"
import type { HighlighterCore, LanguageRegistration } from "shiki/core"

const COLLAPSE_THRESHOLD = 25
const COLLAPSED_PREVIEW_LINES = 18

type LangLoader = () => Promise<{ default: LanguageRegistration[] } | LanguageRegistration[]>

const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  yaml: "yaml",
  yml: "yaml",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  bash: "bash",
  sql: "sql",
  go: "go",
  golang: "go",
  py: "python",
  python: "python",
  rs: "rust",
  rust: "rust",
  css: "css",
  scss: "scss",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  markdown: "markdown",
  diff: "diff",
  patch: "diff",
  docker: "dockerfile",
  dockerfile: "dockerfile",
  toml: "toml",
  gql: "graphql",
  graphql: "graphql",
  proto: "protobuf",
  protobuf: "protobuf",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  cs: "csharp",
  csharp: "csharp",
  php: "php",
  rb: "ruby",
  ruby: "ruby",
  swift: "swift",
  kt: "kotlin",
  kotlin: "kotlin",
  ini: "ini",
  conf: "nginx",
  nginx: "nginx",
  lua: "lua",
  makefile: "makefile",
  make: "makefile",
  ps1: "powershell",
  powershell: "powershell",
}

const LANG_LOADERS: Record<string, LangLoader> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  protobuf: () => import("shiki/langs/protobuf.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  nginx: () => import("shiki/langs/nginx.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  makefile: () => import("shiki/langs/makefile.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
}

export function normalizeCodeLanguage(raw?: string): string | null {
  if (!raw) return null
  const clean = raw.trim().toLowerCase().replace(/^language-/, "")
  if (!clean) return null
  const mapped = LANG_ALIASES[clean] ?? clean
  return mapped in LANG_LOADERS ? mapped : null
}

interface HighlightToken {
  content: string
  color?: string | undefined
  fontStyle?: number | undefined
}

let highlighterPromise: Promise<HighlighterCore> | null = null
const loadedLangPromises = new Map<string, Promise<void>>()

async function getShikiHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, lightTheme, darkTheme] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        import("shiki/themes/github-light.mjs"),
        import("shiki/themes/github-dark.mjs"),
      ])
      return createHighlighterCore({
        themes: [lightTheme.default, darkTheme.default],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      })
    })()
  }
  return highlighterPromise
}

async function ensureLanguageLoaded(hl: HighlighterCore, lang: string): Promise<boolean> {
  if (hl.getLoadedLanguages().includes(lang)) return true
  const loader = LANG_LOADERS[lang]
  if (!loader) return false
  let pending = loadedLangPromises.get(lang)
  if (!pending) {
    pending = loader()
      .then((mod) => {
        const reg = "default" in mod ? mod.default : mod
        return hl.loadLanguage(reg)
      })
      .catch(() => {
        loadedLangPromises.delete(lang)
      })
    loadedLangPromises.set(lang, pending)
  }
  await pending
  return hl.getLoadedLanguages().includes(lang)
}

function readIsDark(): boolean {
  if (typeof document === "undefined") return false
  return document.documentElement.classList.contains("dark")
}

function useDocumentDarkMode(): boolean {
  const [isDark, setIsDark] = React.useState(readIsDark)

  React.useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return
    const sync = () => setIsDark(readIsDark())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    })
    return () => observer.disconnect()
  }, [])

  return isDark
}

export interface CodeBlockProps {
  code: string
  language?: string | undefined
  className?: string | undefined
  maxHeight?: string | undefined
  collapsible?: boolean | undefined
  defaultShowLineNumbers?: boolean | undefined
}

export function CodeBlock({
  code,
  language,
  className,
  maxHeight = "32rem",
  collapsible = true,
  defaultShowLineNumbers = false,
}: CodeBlockProps) {
  const isDark = useDocumentDarkMode()
  const [copied, setCopied] = React.useState(false)
  const [showLineNumbers, setShowLineNumbers] = React.useState(defaultShowLineNumbers)
  const [softWrap, setSoftWrap] = React.useState(false)
  const [expanded, setExpanded] = React.useState(false)
  const [tokens, setTokens] = React.useState<HighlightToken[][] | null>(null)

  const lines = React.useMemo(() => code.split("\n"), [code])
  const totalLines = lines.length
  const canCollapse = collapsible && totalLines > COLLAPSE_THRESHOLD
  const isCollapsed = canCollapse && !expanded
  const visibleLineCount = isCollapsed ? COLLAPSED_PREVIEW_LINES : totalLines

  const canonicalLang = React.useMemo(() => normalizeCodeLanguage(language), [language])
  const displayLang = (language ?? "text").trim() || "text"
  const shikiTheme = isDark ? "github-dark" : "github-light"

  React.useEffect(() => {
    if (typeof window === "undefined" || !canonicalLang || code.length > 120_000) {
      setTokens(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const hl = await getShikiHighlighter()
        const ok = await ensureLanguageLoaded(hl, canonicalLang)
        if (!ok || cancelled) return
        const result = hl.codeToTokens(code, {
          lang: canonicalLang,
          theme: shikiTheme,
        })
        if (cancelled) return
        setTokens(
          result.tokens.map((line) =>
            line.map((tok) => ({
              content: tok.content,
              color: tok.color,
              fontStyle: tok.fontStyle,
            })),
          ),
        )
      } catch {
        if (!cancelled) setTokens(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [code, canonicalLang, shikiTheme])

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }

  const renderLines = tokens && tokens.length === totalLines
    ? tokens.slice(0, visibleLineCount)
    : null

  return (
    <div
      data-code-block="true"
      className={cn(
        "group/code relative my-2.5 overflow-hidden rounded-lg border border-border/80 bg-muted/40",
        className,
      )}
    >
      <div className="flex h-8 items-center justify-between gap-2 border-b border-border/70 bg-muted/50 px-2.5 text-xs text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2">
          <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground/85">
            {displayLang}
          </span>
          <span className="text-[11px] tabular-nums opacity-75">{totalLines} 行</span>
        </div>
        <div className="flex items-center gap-0.5" role="toolbar" aria-label="代码块工具栏">
          <button
            type="button"
            aria-pressed={showLineNumbers}
            aria-label={showLineNumbers ? "隐藏行号" : "显示行号"}
            title={showLineNumbers ? "隐藏行号" : "显示行号"}
            onClick={() => setShowLineNumbers((v) => !v)}
            className={cn(
              "inline-flex size-6 items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
              showLineNumbers && "bg-muted text-foreground",
            )}
          >
            <HashIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-pressed={softWrap}
            aria-label={softWrap ? "关闭自动换行" : "开启自动换行"}
            title={softWrap ? "关闭自动换行" : "开启自动换行"}
            onClick={() => setSoftWrap((v) => !v)}
            className={cn(
              "inline-flex size-6 items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
              softWrap && "bg-muted text-foreground",
            )}
          >
            <WrapTextIcon className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onCopy}
            aria-label={copied ? vocab.copy.copied : vocab.copy.copy}
            title={copied ? vocab.copy.copied : vocab.copy.copy}
            className="inline-flex size-6 items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {copied ? <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" /> : <CopyIcon className="size-3.5" />}
          </button>
        </div>
      </div>

      <div className="relative">
        <pre
          className={cn(
            "overflow-auto p-3 font-mono text-xs leading-5",
            softWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre",
          )}
          style={!isCollapsed && maxHeight ? { maxHeight } : undefined}
        >
          <code className="block min-w-full">
            {renderLines
              ? renderLines.map((lineTokens, lineIdx) => (
                  <span key={lineIdx} className="llmwiki-code-line">
                    {showLineNumbers ? (
                      <span className="llmwiki-code-ln" aria-hidden="true">
                        {lineIdx + 1}
                      </span>
                    ) : null}
                    <span className="llmwiki-code-content">
                      {lineTokens.length > 0
                        ? lineTokens.map((tok, tokIdx) => (
                            <span
                              key={tokIdx}
                              style={{
                                ...(tok.color ? { color: tok.color } : {}),
                                ...(tok.fontStyle && (tok.fontStyle & 1) ? { fontStyle: "italic" } : {}),
                                ...(tok.fontStyle && (tok.fontStyle & 2) ? { fontWeight: 600 } : {}),
                                ...(tok.fontStyle && (tok.fontStyle & 4) ? { textDecoration: "underline" } : {}),
                              }}
                            >
                              {tok.content}
                            </span>
                          ))
                        : "\n"}
                    </span>
                  </span>
                ))
              : lines.slice(0, visibleLineCount).map((lineText, lineIdx) => (
                  <span key={lineIdx} className="llmwiki-code-line">
                    {showLineNumbers ? (
                      <span className="llmwiki-code-ln" aria-hidden="true">
                        {lineIdx + 1}
                      </span>
                    ) : null}
                    <span className="llmwiki-code-content">{lineText || " "}</span>
                  </span>
                ))}
          </code>
        </pre>

        {isCollapsed ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-background/90 to-transparent" />
        ) : null}
      </div>

      {canCollapse ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-center gap-1 border-t border-border/70 bg-muted/35 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          {expanded ? (
            <>
              <ChevronUpIcon className="size-3.5" />
              <span>收起代码</span>
            </>
          ) : (
            <>
              <ChevronDownIcon className="size-3.5" />
              <span>展开全部 {totalLines} 行</span>
            </>
          )}
        </button>
      ) : null}
    </div>
  )
}
