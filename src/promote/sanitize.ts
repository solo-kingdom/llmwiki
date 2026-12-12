import {
  isBlueprintLinkTarget,
  ReferenceParser,
  stripFencedCodeBlocks,
  stripInlineCodeSpans,
  WIKI_DOUBLE_BRACKET_RE,
  WIKI_LINK_RE,
} from "../engine/references.js";

export type SanitizeFindingSeverity = "block" | "warn";

export interface SanitizeFinding {
  type: string;
  severity: SanitizeFindingSeverity;
  match_masked: string;
  line: number;
}

export interface SanitizeResult {
  sanitized_title: string;
  sanitized_content: string;
  findings: SanitizeFinding[];
  blocked_reasons: string[];
}

interface PatternSpec {
  type: string;
  severity: SanitizeFindingSeverity;
  regex: RegExp;
}

const BUILTIN_PATTERNS: PatternSpec[] = [
  {
    type: "api_key",
    severity: "block",
    regex: /\bllmwiki_sk_[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    type: "secret_token",
    severity: "block",
    regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  },
  {
    type: "bearer_token",
    severity: "block",
    regex: /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
  },
  {
    type: "private_key",
    severity: "block",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  },
  {
    type: "credential_assignment",
    severity: "block",
    regex: /\b(?:password|passwd|secret|api_key|access_token)\s*[:=]\s*["']?(?!<REDACTED>)[^\s"'`<>]{6,}["']?/gi,
  },
  {
    type: "internal_ip",
    severity: "warn",
    regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g,
  },
  {
    type: "internal_host",
    severity: "warn",
    regex: /\b[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:lan|local|internal|corp|intranet)\b/gi,
  },
];

export function maskMatch(raw: string): string {
  const clean = raw.trim();
  if (clean.length <= 6) return "***";
  return `${clean.slice(0, 3)}***${clean.slice(-2)}`;
}

function buildTermRegex(term: string): RegExp | null {
  const clean = term.trim();
  if (!clean) return null;
  if (clean.startsWith("/") && clean.lastIndexOf("/") > 0) {
    const lastSlash = clean.lastIndexOf("/");
    const pattern = clean.slice(1, lastSlash);
    const flags = clean.slice(lastSlash + 1);
    const normalizedFlags = flags.includes("g") ? flags : `${flags}g`;
    try {
      return new RegExp(pattern, normalizedFlags);
    } catch {
      return null;
    }
  }
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "gi");
}

export function findRedactionTermMatches(text: string, redactionTerms: string[]): SanitizeFinding[] {
  if (!text || redactionTerms.length === 0) return [];
  const specs: PatternSpec[] = [];
  for (const term of redactionTerms) {
    const regex = buildTermRegex(term);
    if (!regex) continue;
    specs.push({ type: "custom_redaction_term", severity: "warn", regex });
  }
  if (specs.length === 0) return [];
  return collectFindings(text, specs, 0);
}

function buildAllPatterns(redactionTerms: string[]): PatternSpec[] {
  const specs: PatternSpec[] = [...BUILTIN_PATTERNS];
  for (const term of redactionTerms) {
    const regex = buildTermRegex(term);
    if (!regex) continue;
    specs.push({
      type: "custom_redaction_term",
      severity: "block",
      regex,
    });
  }
  return specs;
}

function collectFindings(text: string, specs: PatternSpec[], lineOffset = 0): SanitizeFinding[] {
  const findings: SanitizeFinding[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    for (const spec of specs) {
      const re = new RegExp(spec.regex.source, spec.regex.flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(lineText)) !== null) {
        const matched = match[0] ?? "";
        if (!matched) break;
        findings.push({
          type: spec.type,
          severity: spec.severity,
          match_masked: maskMatch(matched),
          line: lineOffset + i + 1,
        });
      }
    }
  }
  return findings;
}

function applyRedactions(text: string, specs: PatternSpec[]): string {
  let out = text;
  for (const spec of specs) {
    const re = new RegExp(spec.regex.source, spec.regex.flags);
    out = out.replace(re, "<REDACTED>");
  }
  return out;
}

export function stripPrivateSourceReferences(markdown: string): string {
  let out = markdown;
  // Strip `sources:` frontmatter entries so private archive paths/IDs never leak.
  const fmMatch = out.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fmMatch) {
    const fmLines = (fmMatch[1] ?? "").split(/\r?\n/);
    const filtered: string[] = [];
    let skippingSourcesList = false;
    for (const line of fmLines) {
      if (skippingSourcesList) {
        if (/^\s+-\s+/.test(line) || /^\s*$/.test(line)) continue;
        skippingSourcesList = false;
      }
      if (/^sources\s*:/.test(line)) {
        const afterColon = line.replace(/^sources\s*:\s*/, "").trim();
        if (!afterColon || afterColon === "[]") {
          skippingSourcesList = true;
        }
        continue;
      }
      filtered.push(line);
    }
    const rebuiltFm = `---\n${filtered.join("\n")}\n---\n`;
    out = rebuiltFm + out.slice(fmMatch[0].length);
  }
  return out;
}

export function sanitizeForPromote(
  title: string,
  content: string,
  redactionTerms: string[] = [],
): SanitizeResult {
  const specs = buildAllPatterns(redactionTerms);
  const titleFindings = collectFindings(title, specs, 0);
  const contentFindings = collectFindings(content, specs, 0);
  const findings = [...titleFindings, ...contentFindings];
  const blockedTypes = new Set(findings.filter((f) => f.severity === "block").map((f) => f.type));
  const blocked_reasons = [...blockedTypes].map((t) => `detected sensitive pattern: ${t}`);

  const sanitized_title = applyRedactions(title, specs);
  const sanitized_content = stripPrivateSourceReferences(applyRedactions(content, specs));

  return {
    sanitized_title,
    sanitized_content,
    findings,
    blocked_reasons,
  };
}

export interface CrossSpaceLinkWarning {
  raw: string;
  target: string;
  line: number;
  reason: string;
}

function isExternalPromoteHref(href: string): boolean {
  const lower = href.trim().toLowerCase();
  return (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("#") ||
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].some((ext) => lower.endsWith(ext))
  );
}

/**
 * Detect internal [[wikilink]] / markdown wiki links that do not exist in the target space
 * (so cross-space promote can warn users and optionally downgrade them to plain text).
 */
export function findCrossSpaceInternalLinks(
  content: string,
  sourceRelPath: string,
  targetParser: ReferenceParser | null,
): CrossSpaceLinkWarning[] {
  if (!content) return [];
  const docDir = (() => {
    const clean = sourceRelPath.replace(/^\/+/, "");
    const slash = clean.lastIndexOf("/");
    return slash >= 0 ? `/${clean.slice(0, slash)}/` : "/wiki/";
  })();

  const cleaned = stripInlineCodeSpans(stripFencedCodeBlocks(content));
  const lines = cleaned.split(/\r?\n/);
  const warnings: CrossSpaceLinkWarning[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const lineNo = i + 1;

    for (const match of lineText.matchAll(WIKI_DOUBLE_BRACKET_RE)) {
      const raw = match[0];
      const target = (match[1] ?? "").trim();
      if (!target) continue;
      const isBlueprint = isBlueprintLinkTarget(target);
      const existsInTarget = !isBlueprint && Boolean(targetParser?.resolveLink(target, docDir));
      if (existsInTarget) continue;
      const key = `${lineNo}|${raw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      warnings.push({
        raw,
        target,
        line: lineNo,
        reason: isBlueprint ? "source_space_blueprint_link" : "source_space_only_link",
      });
    }

    for (const match of lineText.matchAll(WIKI_LINK_RE)) {
      if (match[1] === "!") continue;
      const raw = match[0];
      const href = (match[3] ?? "").trim();
      if (!href || isExternalPromoteHref(href)) continue;
      const existsInTarget = Boolean(targetParser?.resolveLink(href, docDir));
      if (existsInTarget) continue;
      const key = `${lineNo}|${raw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      warnings.push({
        raw,
        target: href,
        line: lineNo,
        reason: "source_space_only_link",
      });
    }
  }
  return warnings;
}

/**
 * Downgrade unresolved cross-space internal links to plain text outside fenced code blocks,
 * preserving display labels (`[[target|Label]]` -> `Label`, `[Label](href)` -> `Label`).
 */
export function downgradeUnresolvedInternalLinks(
  content: string,
  unresolvedRaws: ReadonlySet<string>,
): string {
  if (!content || unresolvedRaws.size === 0) return content;
  const lines = content.split("\n");
  let fence = "";
  const out = lines.map((line) => {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      const ch = fm[1]![0]!;
      if (!fence) fence = ch;
      else if (fence === ch) fence = "";
      return line;
    }
    if (fence) return line;

    let next = line.replace(
      /\[\[([^\]|#]+?)(?:#[^\]|]*)?(?:\\?\|([^\]]*))?\]\]/g,
      (full, rawTarget: string, rawAlias: string | undefined) => {
        if (!unresolvedRaws.has(full)) return full;
        const alias = (rawAlias ?? "").trim();
        if (alias) return alias;
        const cleanTarget = rawTarget.trim().replace(/^(?:blueprint|mirror):/i, "");
        return cleanTarget.includes("/") ? cleanTarget.slice(cleanTarget.lastIndexOf("/") + 1) : cleanTarget;
      },
    );

    next = next.replace(/(!?)\[([^\]]*)\]\(([^)]+)\)/g, (full, prefix: string, label: string) => {
      if (prefix === "!" || !unresolvedRaws.has(full)) return full;
      return label.trim() || full;
    });
    return next;
  });
  return out.join("\n");
}

export function scanUnredactedForApply(
  title: string,
  content: string,
  redactionTerms: string[] = [],
): { findings: SanitizeFinding[]; blocked_reasons: string[] } {
  const specs = buildAllPatterns(redactionTerms).filter((s) => s.severity === "block");
  const findings = [
    ...collectFindings(title, specs, 0),
    ...collectFindings(content, specs, 0),
  ];
  const blockedTypes = new Set(findings.map((f) => f.type));
  return {
    findings,
    blocked_reasons: [...blockedTypes].map((t) => `unredacted sensitive content: ${t}`),
  };
}
