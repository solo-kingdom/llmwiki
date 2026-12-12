import { splitHighlightSegments } from "@/lib/search-snippet"

const HIGHLIGHT_ATTR = "data-search-highlight"
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "MARK", "SVG"])

/** Remove all previously injected search highlight `<mark>` wrappers and restore normalized text nodes. */
export function clearDomHighlights(root: HTMLElement): void {
  const marks = root.querySelectorAll(`mark[${HIGHLIGHT_ATTR}="true"]`)
  const parents = new Set<Node>()
  for (const mark of Array.from(marks)) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    parent.removeChild(mark)
    parents.add(parent)
  }
  for (const parent of parents) {
    if (parent instanceof Element || parent instanceof DocumentFragment) {
      parent.normalize()
    }
  }
}

/**
 * Safely wrap matching text runs inside `root` with `<mark class="llmwiki-search-mark">`
 * without disturbing parent elements or event listeners. Always call `clearDomHighlights`
 * on cleanup so React reconciliation sees the untouched text node tree.
 */
export function applyDomHighlights(root: HTMLElement, query: string): HTMLElement[] {
  clearDomHighlights(root)
  const trimmed = query.trim()
  if (!trimmed) return []

  const textNodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.nodeValue
      if (!text || !text.trim()) return NodeFilter.FILTER_REJECT
      let parent: Node | null = node.parentNode
      while (parent && parent !== root) {
        if (parent instanceof HTMLElement) {
          if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT
          if (parent.hasAttribute("data-search-bar") || parent.hasAttribute("data-prose-ignore")) {
            return NodeFilter.FILTER_REJECT
          }
        }
        parent = parent.parentNode
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })

  let current = walker.nextNode()
  while (current) {
    textNodes.push(current as Text)
    current = walker.nextNode()
  }

  const marks: HTMLElement[] = []
  for (const textNode of textNodes) {
    const value = textNode.nodeValue ?? ""
    const segments = splitHighlightSegments(value, trimmed)
    if (!segments.some((seg) => seg.match)) continue
    const parent = textNode.parentNode
    if (!parent) continue
    const fragment = document.createDocumentFragment()
    for (const seg of segments) {
      if (seg.match) {
        const mark = document.createElement("mark")
        mark.className = "llmwiki-search-mark"
        mark.setAttribute(HIGHLIGHT_ATTR, "true")
        mark.textContent = seg.text
        fragment.appendChild(mark)
        marks.push(mark)
      } else {
        fragment.appendChild(document.createTextNode(seg.text))
      }
    }
    parent.replaceChild(fragment, textNode)
  }

  return marks
}

/** Mark one highlight element as active and scroll it smoothly into view. */
export function focusDomHighlight(marks: HTMLElement[], index: number, scroll = true): void {
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i]
    if (!mark) continue
    if (i === index) {
      mark.setAttribute("data-active", "true")
      if (scroll) {
        mark.scrollIntoView({ behavior: "smooth", block: "center" })
      }
    } else {
      mark.removeAttribute("data-active")
    }
  }
}

/** Scroll to a section heading element matching the given slug inside `root`. */
export function scrollToSectionSlug(root: HTMLElement, sectionSlug: string): boolean {
  const clean = sectionSlug.trim().toLowerCase()
  if (!clean) return false
  const byId = document.getElementById(clean)
  if (byId && root.contains(byId)) {
    byId.scrollIntoView({ behavior: "smooth", block: "start" })
    return true
  }
  const headings = Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"))
  const matched = headings.find((h) => {
    const id = (h.id || "").toLowerCase()
    if (id === clean || id.startsWith(`${clean}-`)) return true
    const text = (h.textContent ?? "").trim().toLowerCase()
    return text.includes(clean)
  })
  if (matched) {
    matched.scrollIntoView({ behavior: "smooth", block: "start" })
    return true
  }
  return false
}
