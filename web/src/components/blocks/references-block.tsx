import * as React from "react"
import { FileTextIcon, SparklesIcon, XIcon } from "lucide-react"
import { cn } from "cn"
import { filterRedundantSourceEntries, parseInlineMarkdown } from "@/lib/references-format"
import type { ArchiveSourceSummary, ReferenceEntry, ReverseMirrorLinkSummary } from "@/types"

/** 参考资料 — structured reference entries rendered after the page body.
 * Related entries flow as quiet pills; source entries read as rows because
 * their annotations are usually longer. Unresolved targets stay visible but
 * muted and non-clickable. */

const COLLAPSE_AFTER = 12

const LABELS = {
  title: { zh: "参考资料", en: "References" },
  related: { zh: "相关", en: "Related" },
  sources: { zh: "来源", en: "Sources" },
  blueprints: { zh: "关联蓝图资产", en: "Linked Blueprints" },
  expand: { zh: "展开", en: "Show all" },
} as const

type Lang = "zh" | "en"

function InlineMarkdown({ text, allowLinks = true }: { text: string; allowLinks?: boolean }) {
  const tokens = parseInlineMarkdown(text)
  return (
    <>
      {tokens.map((token, index) => {
        switch (token.type) {
          case "code":
            return (
              <code
                key={index}
                className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground/85"
              >
                {token.text}
              </code>
            )
          case "strong":
            return (
              <strong key={index} className="font-medium text-foreground/90">
                {token.text}
              </strong>
            )
          case "em":
            return <em key={index}>{token.text}</em>
          case "del":
            return (
              <del key={index} className="opacity-70">
                {token.text}
              </del>
            )
          case "link":
            return allowLinks ? (
              <a
                key={index}
                href={token.href}
                target="_blank"
                rel="noreferrer"
                className="text-primary/90 underline-offset-2 transition-colors hover:text-primary hover:underline"
              >
                {token.text}
              </a>
            ) : (
              <React.Fragment key={index}>{token.text}</React.Fragment>
            )
          case "text":
            return <React.Fragment key={index}>{token.text}</React.Fragment>
        }
      })}
    </>
  )
}

function Pill({
  label,
  annotation,
  onClick,
}: {
  label: string
  annotation: string
  onClick?: (() => void) | undefined
}) {
  const clickable = onClick !== undefined
  return (
    <span className="inline-flex max-w-full items-baseline gap-1.5">
      <button
        type="button"
        disabled={!clickable}
        onClick={onClick}
        title={clickable ? label : `${label}（未链接）`}
        className={cn(
          "inline-flex min-h-6 max-w-56 shrink items-center truncate rounded-full border px-2.5 py-0.5 text-xs transition-colors",
          clickable
            ? "cursor-pointer border-border/70 text-foreground/85 hover:border-primary/45 hover:text-primary"
            : "cursor-default border-dashed border-border/50 text-muted-foreground",
        )}
      >
        <InlineMarkdown text={label} allowLinks={false} />
      </button>
      {annotation !== "" && (
        <span className="min-w-0 truncate text-xs text-muted-foreground/80">
          <InlineMarkdown text={annotation} />
        </span>
      )}
    </span>
  )
}

function Group({
  label,
  count,
  children,
}: {
  label: string
  count: number
  children: React.ReactNode
}) {
  if (count === 0) return null
  return (
    <div className="space-y-1.5">
      <div className="text-[0.68rem] font-medium tracking-wide text-muted-foreground/70">
        {label} <span className="tabular-nums opacity-70">{count}</span>
      </div>
      {children}
    </div>
  )
}

export function ReferencesBlock({
  entries,
  archiveSources = [],
  mirrorLinks = [],
  lang,
  onOpen,
  onOpenArchive,
  onOpenMirror,
  onDeleteEntry,
}: {
  entries: ReferenceEntry[]
  archiveSources?: ArchiveSourceSummary[]
  mirrorLinks?: ReverseMirrorLinkSummary[]
  lang: Lang
  onOpen: (docId: string) => void
  onOpenArchive?: (archiveId: string) => void
  onOpenMirror?: (itemId: string) => void
  onDeleteEntry?: ((entry: ReferenceEntry) => void) | undefined
}) {
  const [expanded, setExpanded] = React.useState(false)
  const [sourcesExpanded, setSourcesExpanded] = React.useState(false)
  const related = entries.filter((entry) => entry.kind === "related")
  const sources = filterRedundantSourceEntries(
    entries.filter((entry) => entry.kind === "source"),
    archiveSources,
  )
  const totalSources = archiveSources.length + sources.length
  if (related.length + totalSources + mirrorLinks.length === 0) return null

  const overflow = Math.max(0, related.length - COLLAPSE_AFTER)
  const shownRelated = expanded ? related : related.slice(0, COLLAPSE_AFTER)

  const sourcesOverflow = Math.max(0, totalSources - COLLAPSE_AFTER)
  const shownArchiveSources = sourcesExpanded ? archiveSources : archiveSources.slice(0, COLLAPSE_AFTER)
  const remainingSourceSlots = Math.max(0, COLLAPSE_AFTER - shownArchiveSources.length)
  const shownSources = sourcesExpanded ? sources : sources.slice(0, remainingSourceSlots)

  return (
    <div className="mt-8 space-y-4 border-t border-border/60 pt-4" data-prose-ignore>
      <div className="text-[0.68rem] font-medium tracking-wide text-muted-foreground/70">
        {LABELS.title[lang]}
      </div>
      <Group label={LABELS.related[lang]} count={related.length}>
        <div className="flex flex-wrap gap-x-3 gap-y-1.5">
          {shownRelated.map((entry, index) => (
            <span key={`${entry.raw_text}-${index}`} className="inline-flex items-center gap-0.5">
              <Pill
                label={entry.target_title || entry.raw_text}
                annotation={entry.annotation}
                onClick={entry.target_document_id ? () => onOpen(entry.target_document_id) : undefined}
              />
              {onDeleteEntry ? (
                <button
                  type="button"
                  onClick={() => onDeleteEntry(entry)}
                  aria-label={`移除引用 ${entry.raw_text}`}
                  title={lang === "en" ? "Remove reference entry" : "移除该引用条目"}
                  className="inline-flex size-4 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-muted hover:text-destructive"
                >
                  <XIcon className="size-3" />
                </button>
              ) : null}
            </span>
          ))}
          {overflow > 0 && !expanded && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-6 items-center rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              ＋{overflow} {LABELS.expand[lang]}
            </button>
          )}
        </div>
      </Group>
      <Group label={LABELS.sources[lang]} count={totalSources}>
        <ul className="space-y-1.5">
          {shownArchiveSources.map((src) => (
            <li
              key={`archive-${src.id}`}
              className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs leading-relaxed"
            >
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <button
                type="button"
                onClick={() => onOpenArchive?.(src.id)}
                title={src.relative_path}
                className="inline-flex min-h-6 min-w-0 max-w-full items-center break-all text-left text-primary/90 transition-colors hover:text-primary hover:underline"
              >
                {src.relative_path}
              </button>
              {src.sync_status === "dirty" ? (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  {lang === "en" ? "Modified" : "已变更"}
                </span>
              ) : null}
              <span className="min-w-0 text-muted-foreground/80">
                档案源文件 · {src.kind}
              </span>
            </li>
          ))}
          {shownSources.map((entry, index) => (
            <li
              key={`${entry.raw_text}-${index}`}
              className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs leading-relaxed break-words"
            >
              {entry.target_document_id ? (
                <button
                  type="button"
                  onClick={() => onOpen(entry.target_document_id)}
                  className="inline-flex min-h-6 min-w-0 max-w-full items-center text-left text-primary/90 transition-colors hover:text-primary hover:underline"
                >
                  <InlineMarkdown text={entry.target_title || entry.raw_text} allowLinks={false} />
                </button>
              ) : (
                <span className="min-w-0 text-muted-foreground">
                  <InlineMarkdown text={entry.raw_text} />
                </span>
              )}
              {entry.annotation !== "" && (
                <span className="min-w-0 text-muted-foreground/80">
                  <InlineMarkdown text={entry.annotation} />
                </span>
              )}
              {onDeleteEntry ? (
                <button
                  type="button"
                  onClick={() => onDeleteEntry(entry)}
                  aria-label={`移除来源 ${entry.raw_text}`}
                  title={lang === "en" ? "Remove reference entry" : "移除该引用条目"}
                  className="inline-flex size-4 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-muted hover:text-destructive"
                >
                  <XIcon className="size-3" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {sourcesOverflow > 0 && !sourcesExpanded && (
          <button
            type="button"
            onClick={() => setSourcesExpanded(true)}
            className="inline-flex min-h-6 items-center rounded-md px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
          >
            ＋{sourcesOverflow} {LABELS.expand[lang]}
          </button>
        )}
      </Group>
      <Group label={LABELS.blueprints[lang]} count={mirrorLinks.length}>
        <div className="flex flex-wrap gap-2">
          {mirrorLinks.map((link) => (
            <button
              key={link.link_id}
              type="button"
              onClick={() => onOpenMirror?.(link.item_id)}
              title={`${link.category}/${link.slug} (${link.relation})`}
              className="inline-flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-2.5 py-1 text-left text-xs text-foreground/90 transition-colors hover:border-primary/50 hover:text-primary"
            >
              <SparklesIcon className="size-3 shrink-0 llmwiki-tone-violet" />
              <span className="truncate font-medium">{link.title || link.slug}</span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {link.category}/{link.slug}
              </span>
            </button>
          ))}
        </div>
      </Group>
    </div>
  )
}
