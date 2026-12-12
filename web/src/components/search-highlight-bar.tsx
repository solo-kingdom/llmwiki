import * as React from "react"
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  applyDomHighlights,
  clearDomHighlights,
  focusDomHighlight,
  scrollToSectionSlug,
} from "@/lib/dom-highlight"

export interface SearchHighlightBarProps {
  containerRef: React.RefObject<HTMLElement | null>
  query: string
  section?: string
  /** Change this key whenever the underlying rendered content changes so highlights re-apply cleanly. */
  contentKey: string
  onClear: () => void
}

export function SearchHighlightBar({
  containerRef,
  query,
  section,
  contentKey,
  onClear,
}: SearchHighlightBarProps) {
  const trimmedQuery = query.trim()
  const trimmedSection = (section ?? "").trim()
  const marksRef = React.useRef<HTMLElement[]>([])
  const [matchState, setMatchState] = React.useState<{ total: number; activeIndex: number }>({
    total: 0,
    activeIndex: 0,
  })

  React.useEffect(() => {
    const root = containerRef.current
    if (!root) return
    if (!trimmedQuery && !trimmedSection) {
      clearDomHighlights(root)
      marksRef.current = []
      return
    }

    let cancelled = false
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return
      const marks = trimmedQuery ? applyDomHighlights(root, trimmedQuery) : []
      marksRef.current = marks
      setMatchState({ total: marks.length, activeIndex: 0 })

      const scrolledToSection = trimmedSection ? scrollToSectionSlug(root, trimmedSection) : false
      if (marks.length > 0) {
        focusDomHighlight(marks, 0, !scrolledToSection)
      }
    })

    return () => {
      cancelled = true
      window.cancelAnimationFrame(frame)
      clearDomHighlights(root)
      marksRef.current = []
    }
  }, [containerRef, trimmedQuery, trimmedSection, contentKey])

  const step = React.useCallback((delta: number) => {
    const marks = marksRef.current
    if (marks.length === 0) return
    setMatchState((prev) => {
      const nextIndex = (prev.activeIndex + delta + marks.length) % marks.length
      focusDomHighlight(marks, nextIndex, true)
      return { total: marks.length, activeIndex: nextIndex }
    })
  }, [])

  if (!trimmedQuery) return null

  return (
    <div className="llmwiki-highlight-bar" data-search-bar="true" role="status" aria-live="polite">
      <div className="llmwiki-highlight-bar-info">
        <SearchIcon className="size-3.5 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
        <span className="truncate">
          命中高亮：<strong className="font-semibold text-foreground">{trimmedQuery}</strong>
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {matchState.total > 0
            ? `（第 ${matchState.activeIndex + 1} / ${matchState.total} 处）`
            : "（正文未找到直接匹配）"}
        </span>
      </div>
      <div className="llmwiki-highlight-bar-actions">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="上一处命中"
          title="上一处命中"
          disabled={matchState.total <= 1}
          onClick={() => step(-1)}
        >
          <ChevronUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="下一处命中"
          title="下一处命中"
          disabled={matchState.total <= 1}
          onClick={() => step(1)}
        >
          <ChevronDownIcon />
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label="清除搜索高亮"
          onClick={onClear}
        >
          <XIcon />
          <span>清除</span>
        </Button>
      </div>
    </div>
  )
}
