export interface FrontmatterEntry {
  key: string
  value: string
}

export interface ParsedFrontmatter {
  entries: FrontmatterEntry[]
  raw: string | null
  body: string
  title?: string | undefined
}

const TOP_LEVEL_KEY_RE = /^([A-Za-z0-9_.-]+)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

function parseInlineArray(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null
  const inner = trimmed.slice(1, -1).trim()
  if (!inner) return ""
  const items = inner
    .split(",")
    .map((part) => unquoteScalar(part))
    .filter((part) => part.length > 0)
  return items.join(", ")
}

function parseYamlEntries(rawBlock: string): { valid: boolean; entries: FrontmatterEntry[] } {
  const lines = rawBlock.split(/\r?\n/)
  const nonEmptyLines = lines.filter((line) => {
    const t = line.trim()
    return t.length > 0 && !t.startsWith("#")
  })
  if (nonEmptyLines.length === 0) {
    return { valid: true, entries: [] }
  }

  let hasTopLevelKey = false
  const entries: FrontmatterEntry[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i] ?? ""
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) {
      i += 1
      continue
    }

    const match = TOP_LEVEL_KEY_RE.exec(line)
    if (!match) {
      // If we haven't seen any top-level key yet, this block is probably a horizontal rule / plain markdown.
      if (!hasTopLevelKey) return { valid: false, entries: [] }
      i += 1
      continue
    }

    hasTopLevelKey = true
    const key = match[1] ?? ""
    const rest = (match[2] ?? "").trim()

    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-" || rest === "|+" || rest === ">+") {
      const folded = rest.startsWith(">")
      const blockLines: string[] = []
      i += 1
      while (i < lines.length) {
        const nextLine = lines[i] ?? ""
        if (nextLine.trim() === "") {
          blockLines.push("")
          i += 1
          continue
        }
        if (/^[ \t]+/.test(nextLine)) {
          blockLines.push(nextLine.trim())
          i += 1
          continue
        }
        break
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === "") {
        blockLines.pop()
      }
      const value = folded
        ? blockLines.filter((l) => l.length > 0).join(" ")
        : blockLines.join("\n")
      entries.push({ key, value })
      continue
    }

    if (rest === "") {
      const listItems: string[] = []
      const contLines: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const nextLine = lines[j] ?? ""
        const nextTrimmed = nextLine.trim()
        if (!nextTrimmed || nextTrimmed.startsWith("#")) {
          j += 1
          continue
        }
        if (TOP_LEVEL_KEY_RE.test(nextLine)) break
        const listMatch = /^[ \t]*-[ \t]+(.*)$/.exec(nextLine)
        if (listMatch) {
          listItems.push(unquoteScalar(listMatch[1] ?? ""))
          j += 1
          continue
        }
        if (/^[ \t]+/.test(nextLine)) {
          contLines.push(unquoteScalar(nextTrimmed))
          j += 1
          continue
        }
        break
      }
      i = j
      const value = listItems.length > 0 ? listItems.filter(Boolean).join(", ") : contLines.join(" ")
      entries.push({ key, value })
      continue
    }

    const inlineArr = parseInlineArray(rest)
    if (inlineArr !== null) {
      entries.push({ key, value: inlineArr })
      i += 1
      continue
    }

    const valueParts = [unquoteScalar(rest)]
    let j = i + 1
    while (j < lines.length) {
      const nextLine = lines[j] ?? ""
      const nextTrimmed = nextLine.trim()
      if (!nextTrimmed || nextTrimmed.startsWith("#")) break
      if (TOP_LEVEL_KEY_RE.test(nextLine)) break
      if (/^[ \t]+/.test(nextLine) && !/^[ \t]*-[ \t]+/.test(nextLine)) {
        valueParts.push(unquoteScalar(nextTrimmed))
        j += 1
        continue
      }
      break
    }
    i = j
    entries.push({ key, value: valueParts.join(" ") })
  }

  return { valid: hasTopLevelKey, entries }
}

/** Parse leading YAML frontmatter from markdown content without touching non-frontmatter horizontal rules. */
export function parseMarkdownFrontmatter(content: string): ParsedFrontmatter {
  const withoutBom = content.startsWith("\uFEFF") ? content.slice(1) : content
  const openMatch = /^---[ \t]*\r?\n/.exec(withoutBom)
  if (!openMatch) {
    return { entries: [], raw: null, body: withoutBom }
  }

  const afterOpen = withoutBom.slice(openMatch[0].length)
  // Empty frontmatter: ---\n---(\n|$)
  const emptyCloseMatch = /^---[ \t]*(?:\r?\n|$)/.exec(afterOpen)
  if (emptyCloseMatch) {
    return {
      entries: [],
      raw: "",
      body: afterOpen.slice(emptyCloseMatch[0].length),
    }
  }

  const closeMatch = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(afterOpen)
  if (!closeMatch) {
    return { entries: [], raw: null, body: withoutBom }
  }

  const rawBlock = afterOpen.slice(0, closeMatch.index)
  const parsed = parseYamlEntries(rawBlock)
  if (!parsed.valid) {
    return { entries: [], raw: null, body: withoutBom }
  }

  const body = afterOpen.slice(closeMatch.index + closeMatch[0].length)
  const titleEntry = parsed.entries.find((e) => e.key.toLowerCase() === "title" && e.value.trim().length > 0)
  return {
    entries: parsed.entries,
    raw: rawBlock,
    body,
    ...(titleEntry ? { title: titleEntry.value.trim() } : {}),
  }
}

/** Drop a leading h1 that only repeats the page title already shown in the page header. */
export function stripDuplicateTitle(body: string, title: string): string {
  const lines = body.split(/\r?\n/)
  const index = lines.findIndex((line) => line.trim() !== "")
  const match = index < 0 ? null : /^#\s+(.+?)\s*$/.exec(lines[index] ?? "")
  if (match === null) return body
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\.md$/i, "").replace(/\s+/g, " ")
  if (normalize(match[1] ?? "") !== normalize(title)) return body
  return [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n")
}

/** The page header owns the only h1; demote body headings outside fenced code blocks. */
export function demoteHeadings(content: string): string {
  let fence = ""
  return content
    .split(/\r?\n/)
    .map((line) => {
      const marker = /^\s*(```+|~~~+)/.exec(line)
      if (marker !== null) {
        const token = marker[1] ?? ""
        if (fence === "") fence = token[0] ?? "`"
        else if (token[0] === fence) fence = ""
        return line
      }
      if (fence !== "") return line
      return line.replace(/^(#{1,5})(\s+)/, (_, hashes: string, space: string) => `${hashes}#${space}`)
    })
    .join("\n")
}
