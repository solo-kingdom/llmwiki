import type { ApiContext } from "../api/context.js";
import {
  buildUnifiedSearchResults,
  computeQueryEmbedding,
  hybridMirrorSearchDetailed,
  hybridSearchDetailed,
  inferMirrorStatusFilter,
} from "../api/search.js";
import { embeddingClient } from "../llm/embeddings.js";
import {
  MIRROR_CATEGORY_KEYS,
  collectFlowSpecDrillDownSlugs,
  collectFlowSpecRefIds,
  hydrateCanvasItem,
  hydrateFlowSpec,
  isMirrorAtlasCategory,
  isMirrorCanvasCategory,
  parseMirrorCategory,
  type CanvasHydratedResult,
  type CanvasModulePayload,
  type ConfigsPayload,
  type DataPayload,
  type EntitiesPayload,
  type EnumsPayload,
  type FlowAtlasSpec,
  type InterfacesPayload,
} from "../mirror/index.js";
import {
  formatFolderOverviewMarkdown,
  formatRootOverviewMarkdown,
  isOverviewPseudoPath,
  queryFolderOverview,
  queryRootOverview,
} from "../engine/folder_overview.js";
import { lintDocuments } from "../engine/lint.js";
import { resolveEffectiveDocLanguage } from "../engine/placement_policy.js";
import {
  LINT_SEVERITY_ERROR,
  LINT_SEVERITY_INFO,
  LINT_SEVERITY_WARNING,
  type LintReport,
} from "../engine/lint_types.js";
import type { ToolLoopConfig } from "../llm/types.js";
import type { Store } from "../store/interfaces.js";
import { SearchValidationError, validateSearchRegex } from "../store/postgres/chunks.js";
import type {
  ArchiveFilter,
  ArchiveSearchHit,
  Document,
  MirrorCategoryType,
  MirrorItem,
  MirrorLinkView,
  MirrorSearchHit,
  SearchChunk,
  SearchMatchMode,
  SearchOptions,
  SearchSortMode,
} from "../store/types.js";
import type { Tool } from "./types.js";
import {
  executeLocalAudit,
  executeLocalGaps,
  executeLocalSimilar,
  executeLocalStructure,
  auditTool,
  gapsTool,
  similarTool,
  structureTool,
} from "./diagnostic_tools.js";
import { executeWebFetch, webFetchTool } from "./web_fetch.js";

export const searchTool: Tool = {
  name: "search",
  description:
    "Browse or search the knowledge vault (Wiki, Archives, and Mirror system atlases/registries). Modes: list, search, references, lint. Search supports search_mode (hybrid/keyword/semantic), match (fuzzy/all_terms/phrase/regex), folder, tags, category (for mirror), and scope (wiki/archives/mirror/all).",
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["list", "search", "references", "lint"], default: "list" },
      query: { type: "string", default: "" },
      path: { type: "string", default: "*" },
      folder: { type: "string", description: "Optional wiki/archive/mirror subfolder filter" },
      limit: { type: "integer", default: 10 },
      search_mode: { type: "string", enum: ["hybrid", "keyword", "semantic"], default: "hybrid" },
      match: { type: "string", enum: ["fuzzy", "all_terms", "phrase", "regex"], default: "fuzzy" },
      case_sensitive: { type: "boolean", default: false },
      scope: { type: "string", enum: ["wiki", "archives", "mirror", "all"], default: "wiki" },
      category: {
        type: "string",
        enum: [...MIRROR_CATEGORY_KEYS],
        description: "Optional Mirror category filter when scope is mirror or all",
      },
      sort: { type: "string", enum: ["relevance", "updated_desc", "updated_asc"], default: "relevance" },
      types: { type: "array", items: { type: "string" } },
      kinds: { type: "array", items: { type: "string" } },
      statuses: { type: "array", items: { type: "string" } },
      confidences: { type: "array", items: { type: "string" } },
      tags: { type: "array", items: { type: "string" } },
      tag_mode: { type: "string", enum: ["any", "all"], default: "any" },
      archived: { type: "string", enum: ["exclude", "include", "only"], default: "exclude" },
    },
    required: [],
  },
};

export const readTool: Tool = {
  name: "read",
  description:
    "Read a document from the knowledge vault by path or document id. Supports optional line range (line_start/line_end), heading section extraction, and outline_only mode.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path or document ID to read" },
      line_start: { type: "integer", description: "Optional 1-based start line (inclusive)" },
      line_end: { type: "integer", description: "Optional 1-based end line (inclusive)" },
      heading: { type: "string", description: "Optional Markdown heading title to extract just that section" },
      outline_only: { type: "boolean", description: "Return only Markdown headings with line numbers" },
    },
    required: ["path"],
  },
};

export const referencesTool: Tool = {
  name: "references",
  description:
    "Query the citation and link graph for a document. Returns backlinks (pages linking to this page) and forward references (pages this page links to).",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Document ID or path to query references for" },
    },
    required: ["query"],
  },
};

export const mirrorReadTool: Tool = {
  name: "mirror_read",
  description:
    "Read a Mirror digital-twin item (architecture/flows Flow Atlas or entities/enums/configs/data/interfaces registry) by id or by (category + slug). For atlases, returns a clean coordinate-free structured summary with hydrated references and links.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Mirror item ID" },
      category: { type: "string", enum: [...MIRROR_CATEGORY_KEYS], description: "Mirror category (used with slug)" },
      slug: { type: "string", description: "Mirror item slug within category" },
    },
    required: [],
  },
};

export function builtinReadonlyToolDefinitions(): Tool[] {
  return [searchTool, readTool, mirrorReadTool, webFetchTool];
}

export function builtinToolDefinitionsForMode(mode: string): Tool[] {
  const base = [searchTool, readTool, mirrorReadTool, webFetchTool];
  switch (mode) {
    case "qa":
      return [...base, referencesTool];
    case "organize":
      return [...base, referencesTool, auditTool, structureTool, gapsTool, similarTool];
    default:
      return base;
  }
}

export function toolLoopConfigForMode(mode: string): ToolLoopConfig {
  switch (mode) {
    case "qa":
      return { maxRounds: 6, maxToolCallsPerRound: 4 };
    case "organize":
      return { maxRounds: 12, maxToolCallsPerRound: 4 };
    default:
      return { maxRounds: 8, maxToolCallsPerRound: 4 };
  }
}

export function toolTemperatureForMode(mode: string): number {
  switch (mode) {
    case "qa":
      return 0.5;
    case "organize":
      return 0.6;
    default:
      return 0.7;
  }
}

export function toolMaxTokensForMode(mode: string): number {
  return mode === "organize" ? 3072 : 2048;
}

export function toolChoiceForMode(mode: string, round: number): string {
  return mode === "organize" && round === 0 ? "required" : "";
}

export interface LocalReadonlyToolOptions {
  mountedSpaceIds?: string[];
  rootDb?: Store;
}

export async function executeLocalReadonlyTool(
  workspace: string,
  db: Store,
  name: string,
  args: Record<string, unknown>,
  options?: LocalReadonlyToolOptions,
): Promise<string> {
  switch (name.trim().toLowerCase()) {
    case "web_fetch":
      return executeWebFetch(workspace, args);
    case "search":
      if (!db) return "Error: database not connected";
      return executeLocalSearch(workspace, db, args, options);
    case "read":
      if (!db) return "Error: database not connected";
      return executeLocalRead(db, args, options);
    case "mirror_read":
      if (!db) return "Error: database not connected";
      return executeLocalMirrorRead(db, args, options);
    case "references":
      if (!db) return "Error: database not connected";
      return executeLocalReferences(db, args);
    case "audit":
      if (!db) return "Error: database not connected";
      return executeLocalAudit(workspace, db, args);
    case "structure":
      if (!db) return "Error: database not connected";
      return executeLocalStructure(workspace, db);
    case "gaps":
      if (!db) return "Error: database not connected";
      return executeLocalGaps(workspace, db, args);
    case "similar":
      if (!db) return "Error: database not connected";
      return executeLocalSimilar(db, args);
    default:
      throw new Error(`unknown local tool ${JSON.stringify(name)}`);
  }
}

const MAX_SEARCH_CHUNK_PREVIEW_CHARS = 1200;
const DEFAULT_LIST_LIMIT = 50;

export function formatSearchResultPath(dirPath: string, filename: string): string {
  const cleanDir = dirPath.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  const cleanFile = filename.trim().replace(/^\/+/, "");
  if (!cleanDir) return cleanFile;
  if (!cleanFile) return cleanDir;
  if (cleanDir === cleanFile || cleanDir.endsWith(`/${cleanFile}`)) return cleanDir;
  return `${cleanDir}/${cleanFile}`;
}

export async function resolveDocumentByIdOrPath(db: Store, requested: string): Promise<Document | null> {
  const trimmed = requested.trim();
  if (!trimmed) return null;
  let doc = await db.getDocument(trimmed);
  if (doc) return doc;
  if (typeof db.getDocumentByRelativePath === "function") {
    const normalized = trimmed.replace(/^\/+/, "");
    if (normalized) {
      doc = await db.getDocumentByRelativePath(normalized);
      if (doc) return doc;
      if (!normalized.startsWith("wiki/")) {
        doc = await db.getDocumentByRelativePath(`wiki/${normalized}`);
        if (doc) return doc;
      }
    }
  }
  return db.findDocumentByName(trimmed);
}

function normalizeListPathPrefix(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "*" || trimmed === "/") return "";
  return trimmed.replace(/^\/+/, "");
}

function truncateSearchChunk(content: string, maxChars = MAX_SEARCH_CHUNK_PREVIEW_CHARS): string {
  const trimmed = content.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…(truncated, use read for full content)`;
}

export async function executeLocalSearch(
  workspace: string,
  db: Store,
  args: Record<string, unknown>,
  options?: LocalReadonlyToolOptions,
): Promise<string> {
  const mode = typeof args["mode"] === "string" && args["mode"] ? args["mode"] : "list";
  const hasExplicitLimit = typeof args["limit"] === "number" && Number.isFinite(args["limit"]) && args["limit"] > 0;
  const limit = hasExplicitLimit ? Math.floor(args["limit"] as number) : 10;
  const listLimit = hasExplicitLimit ? Math.floor(args["limit"] as number) : DEFAULT_LIST_LIMIT;
  const explicitFolder = typeof args["folder"] === "string" ? args["folder"].trim() : "";
  let folder = explicitFolder;
  let pathFilter = "";
  const rawPath = typeof args["path"] === "string" ? args["path"].trim() : "";
  if (rawPath === "wiki" || rawPath === "wiki/" || rawPath === "/wiki" || rawPath === "/wiki/") {
    pathFilter = "wiki";
  } else if (rawPath.startsWith("wiki/") || rawPath.startsWith("/wiki/")) {
    const cleanSub = rawPath.replace(/^\/+|\/+$/g, "");
    pathFilter = cleanSub;
    if (!folder) folder = cleanSub.replace(/^wiki\//, "");
  } else if (rawPath === "sources" || rawPath === "raw/sources") {
    pathFilter = "sources";
  }

  const strArray = (key: string): string[] =>
    Array.isArray(args[key])
      ? (args[key] as unknown[]).filter((v): v is string => typeof v === "string" && v.trim() !== "")
      : [];
  const rawArchived = typeof args["archived"] === "string" ? args["archived"].trim().toLowerCase() : "";
  const archived: ArchiveFilter =
    rawArchived === "include" || rawArchived === "only" || rawArchived === "exclude"
      ? rawArchived
      : "exclude";
  const matchRaw = typeof args["match"] === "string" ? args["match"].trim().toLowerCase() : "fuzzy";
  const matchMode: SearchMatchMode =
    matchRaw === "all_terms" || matchRaw === "phrase" || matchRaw === "regex" ? matchRaw : "fuzzy";
  const sortRaw = typeof args["sort"] === "string" ? args["sort"].trim().toLowerCase() : "relevance";
  const sortMode: SearchSortMode =
    sortRaw === "updated_desc" || sortRaw === "updated_asc" ? sortRaw : "relevance";
  const tagMode = args["tag_mode"] === "all" ? "all" : "any";
  const caseSensitive = args["case_sensitive"] === true;

  const searchOptions: SearchOptions = {
    page_types: strArray("types"),
    experience_kinds: strArray("kinds"),
    statuses: strArray("statuses"),
    confidences: strArray("confidences"),
    tags: strArray("tags"),
    tag_mode: tagMode,
    archived,
    ...(folder ? { folder } : {}),
    match: matchMode,
    case_sensitive: caseSensitive,
    sort: sortMode,
  };

  switch (mode) {
    case "list": {
      const allDocs = await db.listDocumentsFiltered({
        page_types: searchOptions.page_types,
        experience_kinds: searchOptions.experience_kinds,
        statuses: searchOptions.statuses,
        confidences: searchOptions.confidences,
        archived,
      });
      const prefix = normalizeListPathPrefix(rawPath);
      const filtered = prefix
        ? allDocs.filter((doc) => {
            const rel = doc.relative_path.replace(/^\/+/, "");
            return rel === prefix || rel.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
          })
        : allDocs;
      if (filtered.length === 0) return "No documents found.";
      const shown = filtered.slice(0, listLimit);
      let output =
        shown.length < filtered.length
          ? `Found ${filtered.length} documents (showing first ${shown.length}; narrow with path or increase limit):\n\n`
          : `Found ${filtered.length} documents:\n\n`;
      for (const doc of shown) {
        const meta = [doc.page_type, doc.experience_kind, doc.page_status, doc.confidence]
          .filter(Boolean)
          .join("/");
        const archivedTag = doc.archived_at ? ` [archived:${doc.archived_at}]` : "";
        output += `- **${doc.title || doc.filename}** — \`${doc.relative_path}\` (id: \`${doc.id}\`) [${meta || doc.file_type}]${archivedTag}\n`;
      }
      return output;
    }
    case "search": {
      const query = typeof args["query"] === "string" ? args["query"] : "";
      if (!query.trim()) return "Error: query is required for search mode";
      if (matchMode === "regex") {
        try {
          validateSearchRegex(query.trim());
        } catch (error) {
          return `Error: ${error instanceof SearchValidationError ? error.message : String(error)}`;
        }
      }
      const rawScope = typeof args["scope"] === "string" ? args["scope"].trim().toLowerCase() : "wiki";
      const scope =
        rawScope === "archives" || rawScope === "mirror" || rawScope === "all" ? rawScope : "wiki";
      const rawSearchMode =
        typeof args["search_mode"] === "string" ? args["search_mode"].trim().toLowerCase() : "hybrid";
      const searchMode =
        rawSearchMode === "keyword" || rawSearchMode === "semantic" ? rawSearchMode : "hybrid";
      const rawMirrorCategory =
        typeof args["category"] === "string" && args["category"].trim()
          ? args["category"].trim().toLowerCase()
          : undefined;
      let mirrorCategory: MirrorCategoryType | undefined;
      if (rawMirrorCategory) {
        try {
          mirrorCategory = parseMirrorCategory(rawMirrorCategory);
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      const currentSpaceId = db.spaceId ?? "default";
      const mountedIds = options?.mountedSpaceIds?.filter((id) => id && id !== currentSpaceId) ?? [];
      const searchedSpaces = [currentSpaceId, ...mountedIds];
      const offset =
        typeof args["offset"] === "number" && Number.isFinite(args["offset"]) && args["offset"] > 0
          ? Math.floor(args["offset"] as number)
          : 0;
      const fetchLimit = Math.min(500, Math.max(offset + limit + 1, limit + 1));
      const rootDb = options?.rootDb ?? db;
      const multiReader =
        mountedIds.length > 0 && typeof rootDb.forSpaces === "function"
          ? rootDb.forSpaces(searchedSpaces)
          : undefined;
      const wikiReader = multiReader ?? db;
      const archiveReader = multiReader ?? db;
      const mirrorReader = multiReader ?? db;

      const canWikiHybrid =
        (scope === "wiki" || scope === "all") &&
        searchMode !== "keyword" &&
        matchMode !== "phrase" &&
        matchMode !== "regex" &&
        typeof wikiReader.searchVector === "function" &&
        typeof rootDb.getConfig === "function";
      const canMirrorHybrid =
        (scope === "mirror" || scope === "all") &&
        searchMode !== "keyword" &&
        matchMode !== "phrase" &&
        matchMode !== "regex" &&
        typeof mirrorReader.searchMirrorVector === "function" &&
        typeof rootDb.getConfig === "function";
      const sharedEmbedding =
        scope === "all" && (canWikiHybrid || canMirrorHybrid)
          ? computeQueryEmbedding(rootDb, query.trim())
          : undefined;

      const wikiPromise = (async (): Promise<{
        results: SearchChunk[];
        effectiveMode: string;
        degradedReason?: string;
      }> => {
        if (scope !== "wiki" && scope !== "all") {
          return { results: [], effectiveMode: "keyword" };
        }
        if (canWikiHybrid) {
          return hybridSearchDetailed(
            { db, globalDb: rootDb, workspace } as ApiContext,
            query,
            fetchLimit,
            pathFilter,
            searchOptions,
            searchMode,
            multiReader,
            embeddingClient,
            sharedEmbedding ? { precomputedEmbedding: sharedEmbedding } : undefined,
          );
        }
        const kw = await wikiReader.searchChunks(query, fetchLimit, pathFilter, searchOptions);
        return { results: kw, effectiveMode: "keyword" };
      })();

      const archivePromise: Promise<ArchiveSearchHit[]> =
        (scope === "archives" || scope === "all") && typeof archiveReader.searchArchiveFiles === "function"
          ? archiveReader.searchArchiveFiles(query.trim(), {
              folder_path: folder || undefined,
              ...(searchOptions.tags?.length ? { tags: searchOptions.tags, tag_mode: tagMode } : {}),
              match: matchMode,
              case_sensitive: caseSensitive,
              limit: fetchLimit,
            })
          : Promise.resolve([]);

      const mirrorStatus = inferMirrorStatusFilter(
        typeof args["mirror_status"] === "string" ? args["mirror_status"] : undefined,
        searchOptions.statuses,
      );
      const mirrorPromise =
        (scope === "mirror" || scope === "all") && typeof mirrorReader.searchMirrorItems === "function"
          ? hybridMirrorSearchDetailed(
              { db, globalDb: rootDb, workspace } as ApiContext,
              query.trim(),
              fetchLimit,
              {
                category: mirrorCategory,
                status: mirrorStatus,
                folder: folder || undefined,
                tags: searchOptions.tags?.length ? searchOptions.tags : undefined,
              },
              searchMode,
              mirrorReader,
              embeddingClient,
              sharedEmbedding ? { precomputedEmbedding: sharedEmbedding } : undefined,
            )
          : Promise.resolve<{ results: MirrorSearchHit[]; effectiveMode: string; degradedReason?: string }>({
              results: [],
              effectiveMode: "keyword",
            });

      const [wikiOutcome, allArchiveHits, mirrorOutcome] = await Promise.all([
        wikiPromise,
        archivePromise,
        mirrorPromise,
      ]);
      const allWikiResults = wikiOutcome.results;
      const allMirrorHits = mirrorOutcome.results;

      const effectiveMode =
        scope === "archives"
          ? "keyword"
          : scope === "mirror"
            ? mirrorOutcome.effectiveMode
            : scope === "all" && (wikiOutcome.effectiveMode === "hybrid" || mirrorOutcome.effectiveMode === "hybrid")
              ? "hybrid"
              : wikiOutcome.effectiveMode;
      const degradedReason =
        scope === "mirror"
          ? mirrorOutcome.degradedReason
          : scope === "all"
            ? (wikiOutcome.degradedReason ?? mirrorOutcome.degradedReason)
            : wikiOutcome.degradedReason;

      let results: SearchChunk[];
      let archiveHits: ArchiveSearchHit[];
      let mirrorHits: MirrorSearchHit[];
      let unifiedHasMore: boolean;

      if (scope === "all") {
        const unifiedAll = buildUnifiedSearchResults(allWikiResults, allArchiveHits, allMirrorHits, sortMode);
        const unifiedPage = unifiedAll.slice(offset, offset + limit);
        unifiedHasMore = offset + unifiedPage.length < unifiedAll.length;
        results = unifiedPage.filter((u) => u.domain === "wiki").map((u) => u.item as SearchChunk);
        archiveHits = unifiedPage.filter((u) => u.domain === "archives").map((u) => u.item as ArchiveSearchHit);
        mirrorHits = unifiedPage.filter((u) => u.domain === "mirror").map((u) => u.item as MirrorSearchHit);
      } else if (scope === "archives") {
        archiveHits = allArchiveHits.slice(offset, offset + limit);
        results = [];
        mirrorHits = [];
        unifiedHasMore = offset + archiveHits.length < allArchiveHits.length;
      } else if (scope === "mirror") {
        mirrorHits = allMirrorHits.slice(offset, offset + limit);
        results = [];
        archiveHits = [];
        unifiedHasMore = offset + mirrorHits.length < allMirrorHits.length;
      } else {
        results = allWikiResults.slice(offset, offset + limit);
        archiveHits = [];
        mirrorHits = [];
        unifiedHasMore = offset + results.length < allWikiResults.length;
      }

      const metaParts = [
        `searched_spaces: [${searchedSpaces.join(", ")}]`,
        `effective_mode: ${effectiveMode}`,
        ...(degradedReason ? [`degraded: ${degradedReason}`, `degraded_reason: ${degradedReason}`] : []),
        `unified_has_more: ${unifiedHasMore}`,
      ];
      const metaHeader = `[${metaParts.join("; ")}]`;

      if (results.length === 0 && archiveHits.length === 0 && mirrorHits.length === 0) {
        return `No results found for: ${query} ${metaHeader}`;
      }

      const summaryParts: string[] = [];
      if (scope === "wiki" || scope === "all") summaryParts.push(`${results.length} wiki results`);
      if (scope === "archives" || scope === "all") summaryParts.push(`${archiveHits.length} archive results`);
      if (scope === "mirror" || scope === "all") summaryParts.push(`${mirrorHits.length} mirror results`);
      let output = `Found ${summaryParts.join(", ")} for "${query}" ${metaHeader}:\n\n`;
      for (const result of results) {
        const meta = [result.page_type, result.experience_kind, result.page_status, result.confidence]
          .filter(Boolean)
          .join("/");
        const fullPath = result.relative_path || formatSearchResultPath(result.path, result.filename);
        const idPart = result.document_id ? `, id: \`${result.document_id}\`` : "";
        const spaceTag =
          result.space_id && result.space_id !== currentSpaceId ? ` [space:${result.space_id}]` : "";
        output += `### ${result.title || result.filename} (\`${fullPath}\`${idPart})${spaceTag} [${meta ? `${meta} · ` : ""}score: ${result.score.toFixed(2)}]\n`;
        if (result.header_breadcrumb) output += `Section: ${result.header_breadcrumb}\n`;
        if (result.symptoms && result.symptoms.length > 0) {
          output += `Symptoms: ${result.symptoms.join(", ")}\n`;
        }
        if (result.matched_lines && result.matched_lines.length > 0) {
          output += `Matched lines:\n${result.matched_lines.map((ml) => `  L${ml.line}: ${ml.text}`).join("\n")}\n`;
        }
        output += `${truncateSearchChunk(result.content)}\n\n---\n\n`;
      }
      if (archiveHits.length > 0) {
        output += `## Archive Results (${archiveHits.length}):\n\n`;
        for (const hit of archiveHits) {
          output += `- [${hit.file.id}] \`${hit.file.relative_path}\` (${hit.match_type}, score: ${hit.score.toFixed(2)})\n`;
          if (hit.snippet) output += `  ${hit.snippet}\n`;
          if (hit.matched_lines && hit.matched_lines.length > 0) {
            output += `  Matched lines: ${hit.matched_lines.map((ml) => `L${ml.line}: ${ml.text}`).join(" | ")}\n`;
          }
        }
        output += "\n";
      }
      if (mirrorHits.length > 0) {
        output += `## Mirror Results (${mirrorHits.length}, use mirror_read for details):\n\n`;
        for (const hit of mirrorHits) {
          const spaceTag = hit.space_id && hit.space_id !== currentSpaceId ? ` [space:${hit.space_id}]` : "";
          output += `- **${hit.title}** (\`${hit.category}/${hit.slug}\`, id: \`${hit.item_id}\`)${spaceTag} [${hit.match_type ?? "keyword"} · score: ${hit.score.toFixed(2)}]\n`;
          if (hit.plain) output += `  定位: ${hit.plain}\n`;
          else if (hit.snippet) output += `  ${hit.snippet}\n`;
        }
      }
      return output;
    }
    case "references":
      return executeLocalReferences(db, args);
    case "lint": {
      if (!db) return "Error: database not connected";
      const report = await lintDocuments(db);
      return formatLintMcp(report);
    }
    default:
      return `Unknown mode: ${mode}`;
  }
}

export async function executeLocalReferences(
  db: Store,
  args: Record<string, unknown>,
): Promise<string> {
  const query = typeof args["query"] === "string" ? args["query"] : "";
  if (!query.trim()) return "Error: query (document ID) is required for references mode";
  const backlinks = await db.getBacklinks(query);
  const forward = await db.getForwardReferences(query);
  let output = `Backlinks (${backlinks.length}):\n`;
  for (const link of backlinks) {
    output += `  ← ${link.title} [${link.path}] (${link.reference_type})\n`;
  }
  output += `\nForward references (${forward.length}):\n`;
  for (const link of forward) {
    output += `  → ${link.title} [${link.path}] (${link.reference_type})\n`;
  }
  return output;
}

export interface ReadFormatOptions {
  lineStart?: number;
  lineEnd?: number;
  heading?: string;
  outlineOnly?: boolean;
}

export function extractMarkdownOutline(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const headings: string[] = [];
  let inFrontmatter = false;
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^#{1,6}\s+/.test(line)) {
      headings.push(`L${i + 1}: ${line.trim()}`);
    }
  }
  return headings;
}

export function extractMarkdownSection(content: string, heading: string): { text: string; matched: boolean } {
  const needle = heading.trim().replace(/^#+\s*/, "").trim().toLowerCase();
  if (!needle) return { text: content, matched: false };
  const lines = content.split(/\r?\n/);

  const scan = (exactOnly: boolean): { text: string; matched: boolean } => {
    let inFrontmatter = false;
    let inFence = false;
    let startIdx = -1;
    let startLevel = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (i === 0 && trimmed === "---") {
        inFrontmatter = true;
        continue;
      }
      if (inFrontmatter) {
        if (trimmed === "---") inFrontmatter = false;
        continue;
      }
      if (/^(```|~~~)/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
      if (!m) continue;
      const lvl = m[1]!.length;
      const title = m[2]!.trim().toLowerCase();
      if (startIdx < 0) {
        const hit = exactOnly ? title === needle : title === needle || title.includes(needle);
        if (hit) {
          startIdx = i;
          startLevel = lvl;
        }
      } else if (lvl <= startLevel) {
        return { text: lines.slice(startIdx, i).join("\n").trimEnd(), matched: true };
      }
    }
    if (startIdx >= 0) {
      return { text: lines.slice(startIdx).join("\n").trimEnd(), matched: true };
    }
    return { text: "", matched: false };
  };

  const exact = scan(true);
  return exact.matched ? exact : scan(false);
}

export function formatDocumentRead(doc: Document, opts: ReadFormatOptions = {}): string {
  const lines = (doc.content ?? "").split(/\r?\n/);
  const totalLines = lines.length;
  let output = `# ${doc.title}\n`;
  output += `Document ID: ${doc.id}\n`;
  output += `Path: ${doc.relative_path}\n`;
  output += `Type: ${doc.file_type}  Status: ${doc.status}  Version: ${doc.version}\n`;
  if (doc.tags.length > 0) output += `Tags: ${doc.tags.join(", ")}\n`;

  if (opts.outlineOnly) {
    const headings = extractMarkdownOutline(doc.content ?? "");
    output += `Lines: ${totalLines} (outline_only)\n\n---\n\n`;
    output += headings.length > 0 ? headings.join("\n") : "(no markdown headings)";
    return output;
  }

  if (opts.heading) {
    const sec = extractMarkdownSection(doc.content ?? "", opts.heading);
    output += `Section: ${opts.heading}${sec.matched ? "" : " (not found)"}\n\n---\n\n${sec.text}`;
    return output;
  }

  if (opts.lineStart !== undefined || opts.lineEnd !== undefined) {
    const start = Math.max(1, Math.floor(opts.lineStart ?? 1));
    const end = Math.min(totalLines, Math.floor(opts.lineEnd ?? totalLines));
    const slice = start <= end ? lines.slice(start - 1, end).join("\n") : "";
    output += `Lines: ${start}-${Math.max(start - 1, end)} / ${totalLines}\n\n---\n\n${slice}`;
    return output;
  }

  output += `\n---\n\n${doc.content}`;
  return output;
}

export function parseReadFormatOptions(args: Record<string, unknown>): ReadFormatOptions {
  const lineStart =
    typeof args["line_start"] === "number" && Number.isFinite(args["line_start"])
      ? args["line_start"]
      : undefined;
  const lineEnd =
    typeof args["line_end"] === "number" && Number.isFinite(args["line_end"])
      ? args["line_end"]
      : undefined;
  const heading =
    typeof args["heading"] === "string" && args["heading"].trim() ? args["heading"].trim() : undefined;
  const outlineOnly = args["outline_only"] === true;
  return { lineStart, lineEnd, heading, outlineOnly };
}

export async function executeLocalRead(
  db: Store,
  args: Record<string, unknown>,
  options?: LocalReadonlyToolOptions,
): Promise<string> {
  const requested = typeof args["path"] === "string" ? args["path"] : "";
  if (!requested.trim()) return "Error: path is required";
  const cleanRequested = requested.trim().replace(/^\/+/, "");
  if (isOverviewPseudoPath(cleanRequested)) {
    const docLang = await resolveEffectiveDocLanguage(db).catch(() => "zh" as const);
    if (cleanRequested === "wiki/overview.md") {
      const data = await queryRootOverview(db, docLang);
      return formatRootOverviewMarkdown(data);
    }
    const folder = cleanRequested.replace(/^wiki\//, "").replace(/\/_overview\.md$/, "");
    const data = await queryFolderOverview(db, folder, docLang);
    if (data) return formatFolderOverviewMarkdown(data);
    return `Document not found: ${requested}`;
  }
  let doc = await resolveDocumentByIdOrPath(db, requested);
  if (!doc && options?.mountedSpaceIds?.length) {
    const rootDb = options.rootDb ?? db;
    if (typeof rootDb.forSpace === "function") {
      for (const sid of options.mountedSpaceIds) {
        doc = await resolveDocumentByIdOrPath(rootDb.forSpace(sid), requested);
        if (doc) break;
      }
    }
  }
  if (!doc) return `Document not found: ${requested}`;
  return formatDocumentRead(doc, parseReadFormatOptions(args));
}

function formatAtlasSpecSummary(
  spec: FlowAtlasSpec,
  drillDownFlows: Record<string, { id: string; category: string; slug: string; title: string }>,
): string {
  const parts: string[] = [];
  if (spec.services?.length) {
    parts.push("## Services / Boundaries");
    for (const svc of spec.services) {
      parts.push(
        `- **${svc.name}**${svc.tag ? ` (${svc.tag})` : ""}${svc.repo ? ` · repo: \`${svc.repo}\`` : ""}${svc.desc ? ` — ${svc.desc}` : ""}`,
      );
    }
    parts.push("");
  }
  if (spec.nodes?.length) {
    parts.push("## Nodes");
    for (const node of spec.nodes) {
      const drill = node.drillDownFlowId ? drillDownFlows[node.drillDownFlowId] : undefined;
      const tags = [
        node.kind,
        node.lane ? `lane:${node.lane}` : "",
        node.milestone ? "milestone" : "",
        node.mainline === true ? "mainline" : "",
        drill ? `drill->${drill.category}/${drill.slug}(${drill.id})` : "",
        node.refItemId ? `ref:${node.refCategory ?? "mirror"}/${node.refSlug ?? node.refItemId}` : "",
      ].filter(Boolean);
      parts.push(`### ${node.entity}${node.name ? ` (${node.name})` : ""} [${tags.join(" · ")}]`);
      if (node.plain) parts.push(`- 定位: ${node.plain}`);
      if (node.inputs) parts.push(`- 输入: ${node.inputs}`);
      if (node.outputs) parts.push(`- 输出: ${node.outputs}`);
      if (node.desc) parts.push(`- 说明: ${node.desc}`);
      if (node.flow?.length) {
        parts.push("- 处理步骤:");
        for (const step of node.flow) {
          if (typeof step === "string") {
            parts.push(`  - ${step}`);
          } else {
            const indent = "  ".repeat((step.depth ?? 0) + 1);
            const tag = step.tag ? `[${step.tag}] ` : "";
            const uses = step.uses?.length
              ? ` (uses: ${step.uses.map((u) => `${u.op ? `${u.op}:` : ""}${u.kind}:${u.ref}`).join(", ")})`
              : "";
            parts.push(`${indent}- ${tag}${step.text}${uses}`);
          }
        }
      }
      if (node.pseudocode?.trim()) {
        parts.push("```text\n" + node.pseudocode.trim() + "\n```");
      }
    }
    parts.push("");
  }
  if (spec.edges?.length) {
    parts.push("## Edges");
    for (const edge of spec.edges) {
      const desc = edge.plain || edge.desc || "";
      parts.push(`- \`${edge.from}\` → \`${edge.to}\`${edge.label ? ` [${edge.label}]` : ""}${desc ? `: ${desc}` : ""}`);
    }
    parts.push("");
  }
  if (spec.concepts?.length) {
    parts.push("## Concepts / Referenced Assets");
    for (const c of spec.concepts) {
      parts.push(
        `- **${c.name}** [${c.cat}]${c.refItemId ? ` (mirror:${c.refCategory ?? c.cat}/${c.refSlug ?? c.refItemId})` : ""}${c.plain ? `: ${c.plain}` : c.desc ? `: ${c.desc.slice(0, 160)}` : ""}`,
      );
    }
    parts.push("");
  }
  if (spec.logicExplainers?.length) {
    parts.push("## Core Logic Explainers");
    for (const exp of spec.logicExplainers) {
      parts.push(`- **${exp.tab}**: ${exp.tldr}`);
    }
    parts.push("");
  }
  return parts.join("\n").trim();
}

function formatCanvasModuleSummary(
  payload: CanvasModulePayload,
  hydrated?: CanvasHydratedResult,
): string {
  const lines: string[] = [];
  if (payload.moduleKind) lines.push(`Module Kind: ${payload.moduleKind}`);
  if (payload.owner) lines.push(`Owner: ${payload.owner}`);
  if (payload.metrics && Object.keys(payload.metrics).length > 0) {
    lines.push(
      `Metrics: ${Object.entries(payload.metrics)
        .map(([k, v]) => `${k}=${v}`)
        .join(" · ")}`,
    );
  }
  const logic = payload.logic;
  if (logic) {
    if (logic.summary) lines.push(`\n## Business Logic\n${logic.summary}`);
    if (logic.triggers?.length) lines.push(`- Triggers: ${logic.triggers.join("; ")}`);
    if (logic.inputs) lines.push(`- Inputs: ${logic.inputs}`);
    if (logic.outputs) lines.push(`- Outputs: ${logic.outputs}`);
    if (logic.rules?.length) {
      lines.push("\n### Rules");
      for (const r of logic.rules.slice(0, 20)) {
        lines.push(
          `- **${r.title}**${r.tag ? ` [${r.tag}]` : ""}: ${r.condition ? `IF ${r.condition} → ` : ""}${r.action}`,
        );
      }
    }
    if (logic.steps?.length) {
      lines.push("\n### Steps");
      for (const s of logic.steps.slice(0, 20)) {
        if (typeof s === "string") lines.push(`- ${s}`);
        else lines.push(`${"  ".repeat(s.depth ?? 0)}- ${s.tag ? `[${s.tag}] ` : ""}${s.text}`);
      }
    }
    if (logic.pseudocode) {
      lines.push(`\n### Pseudocode\n\`\`\`\n${logic.pseudocode.slice(0, 3000)}\n\`\`\``);
    }
  }
  const nodes = payload.canvas?.nodes ?? [];
  const edges = payload.canvas?.edges ?? [];
  if (nodes.length > 0) {
    lines.push(`\n## Canvas Modules & References (${nodes.length} nodes · ${edges.length} edges)`);
    for (const n of nodes.slice(0, 40)) {
      if (n.nodeType === "module") {
        const target = n.targetId ? hydrated?.modules[n.targetId] : undefined;
        const label = target ? `${target.title} (canvas/${target.slug})` : n.targetSlug || n.targetId || n.id;
        const mode = n.displayMode === "nested" ? "nested" : "card";
        lines.push(`- [${mode}] **${label}**${n.roleLabel ? ` (${n.roleLabel})` : ""}${target?.plain ? `: ${target.plain}` : ""}`);
      } else if (n.nodeType === "mirror_item") {
        const target = n.targetId ? hydrated?.mirror_items[n.targetId] : undefined;
        const label = target ? `${target.title} (${target.category}/${target.slug})` : `${n.targetCategory ?? "mirror"}/${n.targetSlug ?? n.targetId ?? n.id}`;
        lines.push(`- [ref] ${label}${n.roleLabel ? ` (${n.roleLabel})` : ""}`);
      } else if (n.nodeType === "wiki_document") {
        const target = n.targetId ? hydrated?.wiki_docs[n.targetId] : undefined;
        lines.push(`- [wiki] ${target ? `${target.title} (${target.relative_path})` : n.targetSlug || n.targetId || n.id}`);
      } else if (n.nodeType === "note") {
        lines.push(`- [note] ${n.title || n.id}: ${(n.body ?? "").slice(0, 120)}`);
      }
    }
  }
  if (edges.length > 0) {
    lines.push("\n### Flows & Connections");
    for (const e of edges.slice(0, 30)) {
      lines.push(
        `- \`${e.from}\` ${e.bidirectional ? "↔" : "→"} \`${e.to}\` [${e.edgeKind ?? "flow"}]${e.label ? ` **${e.label}**` : ""}${e.condition ? ` (if ${e.condition})` : ""}${e.plain ? `: ${e.plain}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatMirrorItemForChat(
  item: MirrorItem,
  opts: {
    hydratedSpec?: FlowAtlasSpec;
    hydratedCanvas?: CanvasHydratedResult;
    drillDownFlows?: Record<string, { id: string; category: string; slug: string; title: string }>;
    breadcrumbs?: Array<{ id: string; slug: string; title: string }>;
    references?: { outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] };
  } = {},
): string {
  const lines: string[] = [
    `# [Mirror/${item.category}] ${item.title}`,
    `ID: ${item.id}  Slug: ${item.category}/${item.slug}  Status: ${item.status}  Version: ${item.version}`,
  ];
  if (item.subtitle) lines.push(`Subtitle: ${item.subtitle}`);
  if (item.folder_path) lines.push(`Folder: ${item.folder_path}`);
  if (item.source_ref) lines.push(`Source: ${item.source_ref}`);
  if (item.aliases.length > 0) lines.push(`Aliases: ${item.aliases.join(", ")}`);
  if (item.tags.length > 0) lines.push(`Tags: ${item.tags.join(", ")}`);
  if (opts.breadcrumbs && opts.breadcrumbs.length > 1) {
    lines.push(`Hierarchy: ${opts.breadcrumbs.map((b) => `${b.title} (${b.slug})`).join(" > ")}`);
  }
  if (item.plain) lines.push(`\n> ${item.plain}`);

  lines.push("\n---");
  if (isMirrorCanvasCategory(item.category)) {
    const p = (opts.hydratedCanvas?.payload ?? item.payload) as CanvasModulePayload;
    lines.push(formatCanvasModuleSummary(p, opts.hydratedCanvas));
  } else if (isMirrorAtlasCategory(item.category)) {
    const spec = opts.hydratedSpec ?? (item.payload as { spec?: FlowAtlasSpec }).spec;
    if (spec) {
      lines.push(formatAtlasSpecSummary(spec, opts.drillDownFlows ?? {}));
    }
  } else if (item.category === "entities") {
    const p = item.payload as EntitiesPayload;
    if (p.primaryKey) lines.push(`Primary Key: ${p.primaryKey}`);
    if (p.lifecycle) lines.push(`Lifecycle: ${p.lifecycle}`);
    if (p.storage?.length) {
      lines.push("\n## Storage");
      for (const s of p.storage) {
        lines.push(`- ${s.layer ? `[${s.layer}] ` : ""}\`${s.location}\`${s.pk ? ` (pk: ${s.pk})` : ""}${s.sync ? ` — ${s.sync}` : ""}`);
      }
    }
    if (p.fields?.length) {
      lines.push("\n## Fields");
      for (const f of p.fields) {
        lines.push(`- \`${f.name}\` (${f.type}${f.required ? ", required" : ""}): ${f.desc}`);
      }
    }
    if (p.schemaCode) lines.push(`\n\`\`\`\n${p.schemaCode.slice(0, 4000)}\n\`\`\``);
  } else if (item.category === "enums") {
    const p = item.payload as EnumsPayload;
    lines.push(`Value Type: ${p.valueType ?? "int"}`);
    if (p.collisionNotes) lines.push(`Collision Notes: ${p.collisionNotes}`);
    if (p.values?.length) {
      lines.push("\n## Values");
      for (const v of p.values) {
        lines.push(`- \`${v.value}\` **${v.name}** [${v.status}]: ${v.desc}`);
      }
    }
  } else if (item.category === "configs") {
    const p = item.payload as ConfigsPayload;
    if (p.location) lines.push(`Location: ${p.location}`);
    if (p.ttl) lines.push(`TTL: ${p.ttl}`);
    if (p.effectiveTiming) lines.push(`Effective: ${p.effectiveTiming}`);
    if (p.note) lines.push(`Note: ${p.note}`);
    if (p.content) {
      const content = p.content.length > 6000 ? `${p.content.slice(0, 6000)}\n...(truncated)` : p.content;
      lines.push(`\n\`\`\`${p.format ?? "json"}\n${content}\n\`\`\``);
    }
  } else if (item.category === "data") {
    const p = item.payload as DataPayload;
    lines.push(`Data Kind: ${p.dataKind}`);
    if (p.storage) lines.push(`Storage: ${p.storage}`);
    if (p.columns?.length) {
      lines.push("\n## Columns");
      for (const col of p.columns) lines.push(`- \`${col.name}\` (${col.type}): ${col.desc}`);
    }
    if (p.lineageRows?.length) {
      lines.push("\n## Lineage");
      for (const row of p.lineageRows) {
        lines.push(`- \`${row.field}\`: ${row.upstream} → ${row.transform} → ${row.downstream}`);
      }
    }
    if (p.sampleContent) lines.push(`\n\`\`\`${p.sampleFormat ?? "json"}\n${p.sampleContent.slice(0, 4000)}\n\`\`\``);
  } else if (item.category === "interfaces") {
    const p = item.payload as InterfacesPayload;
    lines.push(`Protocol: ${p.protocol}${p.methodOrTopic ? ` · ${p.methodOrTopic}` : ""}${p.endpoint ? ` · ${p.endpoint}` : ""}`);
    if (p.caller || p.callee) lines.push(`Caller → Callee: ${p.caller ?? "?"} → ${p.callee ?? "?"}`);
    if (p.requestSchema) lines.push(`\n### Request\n\`\`\`\n${p.requestSchema.slice(0, 3000)}\n\`\`\``);
    if (p.responseSchema) lines.push(`\n### Response\n\`\`\`\n${p.responseSchema.slice(0, 3000)}\n\`\`\``);
  }

  if (item.markdown_body.trim()) {
    lines.push(`\n## Notes\n${item.markdown_body.trim().slice(0, 4000)}`);
  }

  if (opts.references && (opts.references.outgoing.length > 0 || opts.references.incoming.length > 0)) {
    lines.push("\n## Links");
    for (const l of opts.references.outgoing.slice(0, 15)) {
      lines.push(`- → [${l.target_type}] ${l.peer_title} (${l.relation})`);
    }
    for (const l of opts.references.incoming.slice(0, 15)) {
      lines.push(`- ← [${l.peer_category ?? "mirror"}] ${l.peer_title} (${l.relation})`);
    }
  }
  return lines.join("\n");
}

export async function executeLocalMirrorRead(
  db: Store,
  args: Record<string, unknown>,
  options?: LocalReadonlyToolOptions,
): Promise<string> {
  const id = typeof args["id"] === "string" ? args["id"].trim() : "";
  const rawCategory = typeof args["category"] === "string" ? args["category"].trim() : "";
  const slug = typeof args["slug"] === "string" ? args["slug"].trim() : "";
  if (!id && (!rawCategory || !slug)) {
    return "Error: provide either id or both category and slug";
  }

  const lookupIn = async (targetDb: Store): Promise<{ item: MirrorItem; ownerDb: Store } | null> => {
    if (id && typeof targetDb.getMirrorItem === "function") {
      const found = await targetDb.getMirrorItem(id);
      if (found) return { item: found, ownerDb: targetDb };
    }
    if (rawCategory && slug && typeof targetDb.getMirrorItemBySlug === "function") {
      const cat = parseMirrorCategory(rawCategory);
      const found = await targetDb.getMirrorItemBySlug(cat, slug);
      if (found) return { item: found, ownerDb: targetDb };
    }
    return null;
  };

  let resolved: { item: MirrorItem; ownerDb: Store } | null = null;
  try {
    resolved = await lookupIn(db);
    if (!resolved && options?.mountedSpaceIds?.length) {
      const rootDb = options.rootDb ?? db;
      if (typeof rootDb.forSpace === "function") {
        for (const sid of options.mountedSpaceIds) {
          resolved = await lookupIn(rootDb.forSpace(sid));
          if (resolved) break;
        }
      }
    }
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }

  if (!resolved) {
    return `Mirror item not found: ${id || `${rawCategory}/${slug}`}`;
  }

  const { item, ownerDb } = resolved;
  const references =
    typeof ownerDb.listMirrorLinks === "function" ? await ownerDb.listMirrorLinks(item.id) : undefined;
  let hydratedSpec: FlowAtlasSpec | undefined;
  let hydratedCanvas: CanvasHydratedResult | undefined;
  let drillDownFlows: Record<string, { id: string; category: string; slug: string; title: string }> | undefined;
  let breadcrumbs: Array<{ id: string; slug: string; title: string }> | undefined;

  if (isMirrorCanvasCategory(item.category)) {
    hydratedCanvas = await hydrateCanvasItem(item, ownerDb, { depth: 2, references });
  } else if (isMirrorAtlasCategory(item.category)) {
    const spec = (item.payload as { spec?: FlowAtlasSpec }).spec;
    if (spec && typeof ownerDb.batchGetMirrorItems === "function") {
      const refIds = collectFlowSpecRefIds(spec);
      const refItems = refIds.length > 0 ? await ownerDb.batchGetMirrorItems(refIds) : [];
      const drillSlugs = collectFlowSpecDrillDownSlugs(spec);
      let slugMap: Map<string, (typeof refItems)[number]> | undefined;
      if (drillSlugs.length > 0 && typeof ownerDb.getMirrorItemBySlug === "function") {
        slugMap = new Map();
        for (const slug of drillSlugs) {
          const target =
            (await ownerDb.getMirrorItemBySlug("flows", slug)) ??
            (await ownerDb.getMirrorItemBySlug("architecture", slug));
          if (target) slugMap.set(slug, target);
        }
      }
      const res = hydrateFlowSpec(spec, new Map(refItems.map((r) => [r.id, r])), slugMap);
      hydratedSpec = res.spec;
      drillDownFlows = res.drillDownFlows;
    }
    if (typeof ownerDb.getMirrorFlowBreadcrumbs === "function") {
      breadcrumbs = await ownerDb.getMirrorFlowBreadcrumbs(item.id);
    }
  }

  return formatMirrorItemForChat(item, { hydratedSpec, hydratedCanvas, drillDownFlows, breadcrumbs, references });
}

export function formatLintMcp(report: LintReport): string {
  let errors = 0;
  let warnings = 0;
  for (const issue of report.issues) {
    if (issue.severity === LINT_SEVERITY_ERROR) errors += 1;
    else if (issue.severity === LINT_SEVERITY_WARNING) warnings += 1;
  }
  let output = `# Wiki Lint\n\n${errors} 错误, ${warnings} 警告\n\n`;
  output += `统计：${report.stats.page_count} 页（活跃 ${report.stats.active} / 已归档 ${report.stats.archived}）, ${report.stats.source_count} 源文件`;
  if (report.stats.last_updated) output += `, 最后更新 ${report.stats.last_updated}`;
  output += "\n\n";

  for (const severity of [LINT_SEVERITY_ERROR, LINT_SEVERITY_WARNING, LINT_SEVERITY_INFO]) {
    const group = report.issues.filter((issue) => issue.severity === severity);
    if (group.length === 0) continue;
    output += `## ${severity} (${group.length})\n\n`;
    for (const issue of group) {
      const location = issue.line && issue.line > 0 ? `${issue.path}:${issue.line}` : issue.path;
      output += `- **${issue.code}** \`${location}\` — ${issue.message}\n`;
    }
    output += "\n";
  }
  if (report.issues.length === 0) output += "未发现问题。\n";
  return output;
}
