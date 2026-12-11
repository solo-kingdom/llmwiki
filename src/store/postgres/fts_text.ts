export const DEFAULT_MAX_TSVECTOR_TOKENS = 6000;
const MAX_REPEAT_PER_TOKEN = 4;
const MAX_SINGLE_LEXEME_LEN = 128;
const MAX_FULL_CJK_RUN_LEN = 24;

// Match ASCII/numeric identifiers (allowing _ and - inside) OR CJK runs (Han + Kana + Hangul).
const TOKEN_SCAN_RE =
  /[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*|[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]+/g;
const CJK_RUN_RE =
  /^[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]+$/;
const ATOM_PART_RE =
  /[a-z0-9]+|[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]+/g;

function splitCamelCaseParts(raw: string): string[] {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  const parts = spaced
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return parts.length > 1 ? parts : [];
}

/**
 * Deterministic CJK 2-gram + ASCII identifier text normalizer for PostgreSQL `to_tsvector('simple', ...)`.
 * - Preserves identifier parts in adjacency order (so `foo_bar` / `foo-123` matches `foo <-> bar` / `foo <-> 123`
 *   without PostgreSQL treating `-123` as a negative integer lexeme).
 * - Adds camelCase sub-tokens for ASCII identifiers (e.g., `OrderDraft` -> `orderdraft`, `order`, `draft`).
 * - Expands CJK runs into full run (when <= 24 chars) + overlapping 2-char bigrams.
 * - Caps total emitted tokens and per-token repeats so huge documents never bloat GIN indexes.
 */
export function buildSearchTsvectorText(
  text: string,
  maxTokens = DEFAULT_MAX_TSVECTOR_TOKENS,
): string {
  if (!text || maxTokens <= 0) return "";
  const out: string[] = [];
  const counts = new Map<string, number>();

  const emitSingle = (token: string, countKey = token): boolean => {
    if (out.length >= maxTokens) return false;
    const clean = token.length > MAX_SINGLE_LEXEME_LEN ? token.slice(0, MAX_SINGLE_LEXEME_LEN) : token;
    if (!clean) return true;
    const prev = counts.get(countKey) ?? 0;
    if (prev >= MAX_REPEAT_PER_TOKEN) return true;
    counts.set(countKey, prev + 1);
    out.push(clean);
    return out.length < maxTokens;
  };

  for (const match of text.matchAll(TOKEN_SCAN_RE)) {
    if (out.length >= maxTokens) break;
    const raw = match[0];
    if (!raw) continue;

    if (CJK_RUN_RE.test(raw)) {
      const chars = [...raw];
      if (chars.length === 1) {
        emitSingle(chars[0]!);
      } else {
        if (chars.length <= MAX_FULL_CJK_RUN_LEN) {
          emitSingle(raw);
        }
        for (let i = 0; i + 1 < chars.length; i += 1) {
          if (!emitSingle(`${chars[i]}${chars[i + 1]}`)) break;
        }
      }
      continue;
    }

    // ASCII / numeric token (possibly containing _ or -).
    if (raw.includes("_") || raw.includes("-")) {
      const parts = raw
        .toLowerCase()
        .split(/[_-]+/)
        .filter(Boolean);
      const countKey = parts.join("_");
      const prev = counts.get(countKey) ?? 0;
      if (prev < MAX_REPEAT_PER_TOKEN && out.length + parts.length <= maxTokens) {
        counts.set(countKey, prev + 1);
        for (const part of parts) {
          out.push(part.length > MAX_SINGLE_LEXEME_LEN ? part.slice(0, MAX_SINGLE_LEXEME_LEN) : part);
        }
      }
      for (const rawPart of raw.split(/[_-]+/)) {
        const camelParts = splitCamelCaseParts(rawPart);
        for (const cp of camelParts) {
          if (!emitSingle(cp)) break;
        }
      }
    } else {
      const lower = raw.toLowerCase();
      if (!emitSingle(lower)) break;
      const camelParts = splitCamelCaseParts(raw);
      for (const cp of camelParts) {
        if (!emitSingle(cp)) break;
      }
    }
  }

  return out.join(" ");
}

/**
 * Safely converts a single query term into a PostgreSQL `to_tsquery('simple', ...)` atom.
 * Multi-part identifiers (e.g. `smart_bid_dict_v7` or `pg-pool-exhausted`) become
 * adjacent phrase atoms `(smart <-> bid <-> dict <-> v7)`.
 */
export function toTsqueryAtom(term: string, options: { prefixAscii?: boolean } = {}): string {
  const lower = term.trim().toLowerCase();
  if (!lower) return "";
  const parts = [...lower.matchAll(ATOM_PART_RE)]
    .map((m) => m[0])
    .filter(Boolean)
    .map((p) => (p.length > MAX_SINGLE_LEXEME_LEN ? p.slice(0, MAX_SINGLE_LEXEME_LEN) : p));
  if (parts.length === 0) return "";
  if (parts.length === 1) {
    const atom = parts[0]!;
    if (options.prefixAscii && /^[a-z0-9]+$/.test(atom) && atom.length >= 3) {
      return `${atom}:*`;
    }
    return atom;
  }
  return `(${parts.join(" <-> ")})`;
}

/**
 * Converts token groups (from `tokenizeSearchQuery`) into a valid PostgreSQL `to_tsquery` string.
 * Within each group terms are ORed; across groups terms are ANDed (`requireAllGroups=true`) or ORed.
 */
export function buildTsqueryFromGroups(
  groups: string[][],
  requireAllGroups: boolean,
  options: { prefixAscii?: boolean } = {},
): string {
  const groupExprs = buildGroupTsqueries(groups, options);
  if (groupExprs.length === 0) return "";
  const joiner = requireAllGroups && groupExprs.length > 1 ? " & " : " | ";
  return groupExprs.join(joiner);
}

export function buildGroupTsqueries(
  groups: string[][],
  options: { prefixAscii?: boolean } = {},
): string[] {
  const out: string[] = [];
  for (const group of groups) {
    const atoms: string[] = [];
    const seen = new Set<string>();
    for (const term of group) {
      const atom = toTsqueryAtom(term, options);
      if (!atom || seen.has(atom)) continue;
      seen.add(atom);
      atoms.push(atom);
    }
    if (atoms.length === 1) {
      out.push(atoms[0]!);
    } else if (atoms.length > 1) {
      out.push(`(${atoms.join(" | ")})`);
    }
  }
  return out;
}

/**
 * Returns up to `maxTerms` distinct tsquery atoms for term-coverage scoring
 * (suppresses single-bigram OR noise on long Chinese queries).
 */
export function buildCoverageTermTsqueries(
  flatTerms: string[],
  maxTerms = 12,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const term of flatTerms) {
    if (out.length >= maxTerms) break;
    const atom = toTsqueryAtom(term);
    if (!atom || seen.has(atom)) continue;
    seen.add(atom);
    out.push(atom);
  }
  return out;
}
