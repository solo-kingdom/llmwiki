import { randomUUID } from "node:crypto";
import path from "node:path";
import { buildArchivedDocument, buildReopenedDocument } from "../engine/archive.js";
import { loadChunkConfig } from "../engine/chunker.js";
import {
  assertValidWikiDocumentMutation,
  DocumentMutationValidationError,
} from "../engine/document_mutation.js";
import { isOverviewPseudoPath } from "../engine/folder_overview.js";
import { normalizeWikiContent, type ExtractedReferenceEntry } from "../engine/ref_sections.js";
import { applyTextEdits, TextPatchError, type TextEdit } from "../engine/text_patch.js";
import {
  BatchOperationError,
  executeWikiBatch,
  MAX_BATCH_GET,
  type BatchDocOp,
} from "../engine/wiki_batch.js";
import {
  assertCanonicalWikiFolderPath,
  assertCanonicalWikiWritePath,
  resolveEffectiveDocLanguage,
  resolveSpaceIngestPolicy,
  validateWikiFolderEnforceMutation,
} from "../engine/placement_policy.js";
import {
  folderPathFromWikiRelPath,
  isCanonicalSlugSegment,
  isWikiSystemPath,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  validateWikiWritePath,
} from "../engine/wiki_org.js";
import {
  computeSpaceRuleFlags,
  loadSpaceRulesView,
} from "../engine/space_rules.js";
import { workspaceLayoutSummary } from "../engine/workspace_layout.js";
import {
  buildPageChunks,
  loadSpaceReferenceCatalog,
  pageDocument,
  prepareAtomicWriteRefs,
  rebuildReferences,
  storeReferenceEntries,
} from "../ingest/dbapply.js";
import { syncWikiDocumentBlueprintLinksFromContent } from "../mirror/wiki_sync.js";
import { invalidateReferencesIndexCache } from "../api/context.js";
import {
  sanitizeForPromote,
  scanUnredactedForApply,
  stripPrivateSourceReferences,
} from "../promote/sanitize.js";
import { hasSpaceRole, getEffectiveSpaceRole, type AuthContext } from "../server/auth.js";
import { isTerminalIngestStatus, parseWaitMs, submitTextIngestItem } from "../api/ingest_jobs.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import { VersionConflictError } from "../store/postgres/revisions.js";
import { DEFAULT_SPACE_ID, type Document, type IngestJob, type PageWrite, type PageWritePreconditions, type SpaceRole } from "../store/types.js";
import {
  executeLocalRead,
  executeLocalSearch,
  extractMarkdownOutline,
  extractMarkdownSection,
  resolveDocumentByIdOrPath,
} from "./local_tools.js";
import { registerArchiveTools } from "./archive_tools.js";
import { registerMirrorTools } from "./mirror_tools.js";
import type { AuditDb } from "./server.js";
import { McpServer } from "./server.js";
import type { McpCallContext, Tool, ToolHandler } from "./types.js";

export interface McpActivity {
  logMcpTool(db: Store, toolName: string): void | Promise<void>;
  logDocument(
    db: Store,
    action: string,
    documentId: string,
    relativePath: string,
    source: string,
  ): void | Promise<void>;
  logMcpRemoteToolCall(
    db: Store,
    info: {
      toolName: string;
      remoteAddr: string;
      clientAgent: string;
      durationMs: number;
      status: string;
      errorType: string;
    },
  ): void | Promise<void>;
}

export function createAuditAdapter(db: Store, activity?: McpActivity): AuditDb {
  return {
    async recordMcpToolCall(toolName, remoteAddr, clientAgent, durationMs, status, errorType) {
      await activity?.logMcpRemoteToolCall(db, {
        toolName,
        remoteAddr,
        clientAgent,
        durationMs,
        status,
        errorType,
      });
    },
  };
}

export async function runLocalMcp(
  workspace: string,
  db: Store,
  activity?: McpActivity,
): Promise<void> {
  const server = new McpServer(
    "LLM Wiki",
    "You are connected to an LLM Wiki workspace. Call `guide` first to see available spaces, and ALWAYS call `space_rules` for the target space before writing, organizing, moving, ingesting, or archiving any content.",
  );
  registerTools(server, workspace, db, activity);
  await server.runStdio();
}

export function resolveMcpSpace(
  rootDb: Store,
  args: Record<string, unknown>,
  callCtx: McpCallContext | undefined,
  requiredRole: SpaceRole,
): { spaceId: string; db: Store; auth?: AuthContext; error?: string } {
  const auth = callCtx?.auth;
  const argSpace = typeof args["space"] === "string" ? args["space"].trim() : "";
  const spaceId =
    argSpace || callCtx?.headerSpaceId || auth?.defaultSpaceId || rootDb?.spaceId || DEFAULT_SPACE_ID;
  if (auth && !hasSpaceRole(auth, spaceId, requiredRole)) {
    return {
      spaceId,
      db: rootDb,
      auth,
      error: `Error: forbidden: insufficient ${requiredRole} permission for space "${spaceId}"`,
    };
  }
  return {
    spaceId,
    db: rootDb ? scopedStore(rootDb, spaceId) : rootDb,
    auth,
  };
}

async function resolveReadableMountIds(
  rootDb: Store,
  spaceId: string,
  auth?: AuthContext,
): Promise<string[]> {
  if (!rootDb) return [];
  const out: string[] = [];
  if (typeof rootDb.listMountedSpaces === "function") {
    const mounted = await rootDb.listMountedSpaces(spaceId).catch(() => []);
    for (const s of mounted) {
      if (s.kind === "shared" && (!auth || hasSpaceRole(auth, s.id, "r"))) {
        out.push(s.id);
      }
    }
  } else if (typeof rootDb.listSpaceMounts === "function") {
    const mounts = await rootDb.listSpaceMounts(spaceId).catch(() => []);
    for (const m of mounts) {
      if (auth && !hasSpaceRole(auth, m.target_space_id, "r")) continue;
      if (typeof rootDb.getSpace === "function") {
        const target = await rootDb.getSpace(m.target_space_id).catch(() => null);
        if (!target || target.kind !== "shared") continue;
      }
      out.push(m.target_space_id);
    }
  }
  return [...new Set(out)];
}

export interface RegisterToolsOptions {
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null;
}

export function registerTools(
  server: McpServer,
  workspace: string,
  db: Store,
  activity?: McpActivity,
  options?: RegisterToolsOptions,
): void {
  const registeredTools: Tool[] = [];
  const register = (tool: Tool, handler: ToolHandler) => {
    registeredTools.push(tool);
    server.registerTool(tool, async (args, callCtx) => {
      await activity?.logMcpTool(db, tool.name);
      return handler(args, callCtx);
    });
  };

  register(
    {
      name: "guide",
      description:
        "Get started with LLM Wiki. Call this first to see available knowledge spaces, the active space's mandatory writing & organization rules, and the full workflow.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
        },
        required: [],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "r");
      if (resolved.error) return resolved.error;
      return guideText(db, resolved.db, resolved.spaceId, registeredTools, resolved.auth);
    },
  );

  register(
    {
      name: "space_rules",
      description:
        "Read the mandatory space rules (writing rules, document organization rules, research purpose, and effective write policies) for a knowledge space. MUST be called before creating, editing, moving, ingesting, archiving, or organizing content in any space.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Target space ID (defaults to active/default space)" },
          format: {
            type: "string",
            enum: ["markdown", "json"],
            default: "markdown",
            description: "Output format: markdown (default, ready to follow) or json (structured payload)",
          },
        },
        required: [],
      },
    },
    async (args, callCtx) => {
      if (!db) return "Error: database not connected";
      const resolved = resolveMcpSpace(db, args, callCtx, "r");
      if (resolved.error) return resolved.error;
      if (typeof db.getSpace === "function") {
        const space = await db.getSpace(resolved.spaceId).catch(() => null);
        if (!space) return `Error: space not found: ${resolved.spaceId}`;
      }
      const view = await loadSpaceRulesView(db, resolved.spaceId);
      if (args["format"] === "json") {
        return JSON.stringify(view, null, 2);
      }
      return view.rendered_markdown;
    },
  );

  register(
    {
      name: "search",
      description:
        "Browse or search the knowledge vault. Modes: list (browse files), search (hybrid/keyword/semantic + exact/regex + scope), references (citation graph), lint (wiki health checks). Supports space, include_mounts, and spaces.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          include_mounts: {
            type: "boolean",
            default: true,
            description: "Include mounted shared spaces in search mode",
          },
          spaces: {
            type: "array",
            items: { type: "string" },
            description: "Optional explicit list of readable spaces for federated search (or ['all_readable'] to search all spaces readable by caller)",
          },
          mode: { type: "string", enum: ["list", "search", "references", "lint"], default: "list" },
          query: { type: "string", default: "" },
          path: { type: "string", default: "*" },
          folder: { type: "string", description: "Optional wiki/archive subfolder filter" },
          limit: { type: "integer", default: 10 },
          offset: { type: "integer", default: 0 },
          search_mode: { type: "string", enum: ["hybrid", "keyword", "semantic"], default: "hybrid" },
          match: { type: "string", enum: ["fuzzy", "all_terms", "phrase", "regex"], default: "fuzzy" },
          case_sensitive: { type: "boolean", default: false },
          scope: { type: "string", enum: ["wiki", "archives", "mirror", "all"], default: "wiki" },
          category: { type: "string", description: "Optional Mirror category filter when scope=mirror or all" },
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
    },
    async (args, callCtx) => searchToolHandler(workspace, db, args, callCtx),
  );

  register(
    {
      name: "read",
      description:
        "Read a document from the knowledge vault by path or document ID. Supports optional line range (line_start/line_end), heading section extraction, and outline_only mode.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          include_mounts: {
            type: "boolean",
            default: true,
            description: "Fall back read-only to mounted shared spaces if not found in primary space",
          },
          path: { type: "string", description: "Path or document ID to read" },
          line_start: { type: "integer", description: "Optional 1-based start line (inclusive)" },
          line_end: { type: "integer", description: "Optional 1-based end line (inclusive)" },
          heading: { type: "string", description: "Optional Markdown heading title to extract just that section" },
          outline_only: { type: "boolean", description: "Return only Markdown headings with line numbers" },
        },
        required: ["path"],
      },
    },
    async (args, callCtx) => {
      if (!db) return "Error: database not connected";
      const resolved = resolveMcpSpace(db, args, callCtx, "r");
      if (resolved.error) return resolved.error;
      const includeMounts = args["include_mounts"] !== false;
      const mountedSpaceIds = includeMounts
        ? await resolveReadableMountIds(db, resolved.spaceId, resolved.auth)
        : [];
      return executeLocalRead(resolved.db, args, { mountedSpaceIds, rootDb: db });
    },
  );

  register(
    {
      name: "write",
      description:
        "Create, replace, patch, or append a wiki page. MUST read target space rules via `space_rules` (or `guide`) first to follow space-specific writing & organization rules. Supports id/relative_path targeting, atomic edits[], expected_version/expected_content_hash optimistic locking, and dry_run.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          id: { type: "string", description: "Existing document ID or relative_path (for replace/patch/append)" },
          mode: {
            type: "string",
            enum: ["create", "replace", "patch", "append"],
            description: "Write mode (default create; auto-patch if edits is provided)",
          },
          title: { type: "string", description: "Page title (for create/replace)" },
          content: { type: "string", description: "Full markdown content (create/replace) or text to append" },
          edits: {
            type: "array",
            description: "Atomic text edit operations for patch mode",
            items: { type: "object" },
          },
          path: { type: "string", description: "Target directory path (for create, default /wiki/) or document path" },
          tags: { type: "array", items: { type: "string" } },
          expected_version: { type: "integer", description: "Optimistic lock expected version" },
          expected_content_hash: { type: "string", description: "Optimistic lock expected content_hash" },
          dry_run: { type: "boolean", description: "Preview patch without persisting" },
        },
        required: [],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      return writeToolHandler(workspace, resolved.db, args, activity, options?.wakeEmbeddingWorker);
    },
  );

  register(
    {
      name: "delete",
      description:
        "Delete a single document from the knowledge vault (recorded in change_sets for rollback). Protected system pages cannot be deleted.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          path: { type: "string", description: "Document ID, relative_path, or title to delete" },
        },
        required: ["path"],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      return deleteToolHandler(resolved.db, args, activity);
    },
  );

  register(
    {
      name: "move",
      description:
        "Move or rename a wiki page to another folder while preserving document ID, history, and rewriting explicit path links. Follow target space rules (`space_rules`).",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          id: { type: "string", description: "Document ID or relative_path" },
          target_folder: { type: "string", description: "Target folder relative to wiki/ (e.g. ai-agent/agent-runtime)" },
          filename: { type: "string", description: "Optional new filename (e.g. new-name.md)" },
        },
        required: ["id", "target_folder"],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      return moveToolHandler(resolved.db, args, activity, options?.wakeEmbeddingWorker);
    },
  );

  register(
    {
      name: "folder",
      description:
        "Manage wiki folders: list, create, update metadata, move subtree, or delete (empty/move_to_parent/cascade). Check `space_rules` before creating or reorganizing folders.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          action: { type: "string", enum: ["list", "create", "update", "move", "delete"] },
          path: { type: "string", description: "Folder path relative to wiki/" },
          to_path: { type: "string", description: "Destination path for move action" },
          display_name: { type: "string" },
          description: { type: "string" },
          sort_order: { type: "integer" },
          mode: { type: "string", enum: ["empty", "move_to_parent", "cascade"], default: "empty" },
          target_folder: { type: "string" },
          on_conflict: {
            type: "string",
            enum: ["fail", "merge"],
            default: "fail",
            description: "Conflict policy for move action (fail or merge)",
          },
        },
        required: ["action"],
      },
    },
    async (args, callCtx) => {
      const role: SpaceRole = args["action"] === "list" ? "r" : "rw";
      const resolved = resolveMcpSpace(db, args, callCtx, role);
      if (resolved.error) return resolved.error;
      return folderToolHandler(resolved.db, args, activity, options?.wakeEmbeddingWorker);
    },
  );

  register(
    {
      name: "archive",
      description:
        "Archive a wiki page in-place (sets archived_at/archive_reason in frontmatter, preserves path and history, excludes from default search).",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          id: { type: "string", description: "Document ID, relative_path, or title" },
          reason: { type: "string", description: "Reason for archiving" },
          superseded_by: { type: "string", description: "Optional replacement page wikilink" },
        },
        required: ["id", "reason"],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      return archiveToolHandler(resolved.db, args, activity, options?.wakeEmbeddingWorker);
    },
  );

  register(
    {
      name: "reopen",
      description:
        "Reopen an archived wiki page in-place (clears archived_at/archive_reason, optionally updates confidence/last_verified).",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          id: { type: "string", description: "Document ID, relative_path, or title" },
          reason: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
          last_verified: { type: "string" },
        },
        required: ["id"],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      return reopenToolHandler(resolved.db, args, activity, options?.wakeEmbeddingWorker);
    },
  );

  register(
    {
      name: "batch_read",
      description:
        "Batch read multiple wiki documents by IDs, relative paths, or folder prefix (fields: meta, content, or outline; optional heading section slice).",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          ids: { type: "array", items: { type: "string" } },
          paths: { type: "array", items: { type: "string" } },
          folder: { type: "string", description: "Optional wiki subfolder filter (e.g. ops/devices)" },
          limit: { type: "integer", description: "Maximum documents to return when reading by folder (1..50)" },
          exclude_index: { type: "boolean", description: "Exclude index.md pages from results" },
          heading: { type: "string", description: "Optional Markdown heading title to extract only that section when fields=content" },
          fields: { type: "string", enum: ["meta", "content", "outline"], default: "content" },
        },
        required: [],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "r");
      if (resolved.error) return resolved.error;
      return batchReadToolHandler(resolved.db, args);
    },
  );

  register(
    {
      name: "batch_write",
      description:
        "Execute up to 100 wiki document operations (create, replace, patch, update_meta, move, archive, reopen, delete) atomically in a single change_set, with optional dry_run. MUST read target space rules via `space_rules` first.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          ops: { type: "array", items: { type: "object" } },
          summary: { type: "string" },
          dry_run: { type: "boolean", default: false },
        },
        required: ["ops"],
      },
    },
    async (args, callCtx) => {
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      return batchWriteToolHandler(resolved.db, args, options?.wakeEmbeddingWorker);
    },
  );

  register(
    {
      name: "promote",
      description:
        "Sanitize and promote a wiki page from a source space into another space (preview redactions first, then apply with no reverse pointer).",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Optional source space ID" },
          id: { type: "string", description: "Source document ID or relative_path" },
          target_space_id: { type: "string", description: "Target space ID (e.g. common)" },
          target_path: { type: "string", description: "Optional target relative_path" },
          mode: { type: "string", enum: ["preview", "apply"], default: "preview" },
          title: { type: "string", description: "Optional sanitized title override" },
          content_override: { type: "string", description: "Optional sanitized markdown override" },
        },
        required: ["id", "target_space_id"],
      },
    },
    async (args, callCtx) => promoteToolHandler(db, args, callCtx, activity, options?.wakeEmbeddingWorker),
  );

  registerArchiveTools(register, workspace, db);
  registerMirrorTools(register, db, options?.wakeEmbeddingWorker);

  register(
    {
      name: "list_spaces",
      description:
        "List visible knowledge spaces with role, description, and rule status. Supports writable=true filter. After choosing a target space, call `space_rules` before writing.",
      inputSchema: {
        type: "object",
        properties: {
          writable: { type: "boolean", default: false, description: "Only return rw/admin spaces" },
        },
        required: [],
      },
    },
    async (args, callCtx) => {
      if (!db || typeof db.listSpaces !== "function") return "Error: spaces management is not available";
      const auth = callCtx?.auth;
      const writableOnly = args["writable"] === true;
      const all = await db.listSpaces(false);
      const globalRulesPresent = Boolean((await db.getConfig("global_rules").catch(() => "")).trim());
      const spaces = [];
      for (const s of all) {
        if (auth && !hasSpaceRole(auth, s.id, "r")) continue;
        const role = auth ? getEffectiveSpaceRole(auth, s.id) : "admin";
        if (writableOnly && role !== "rw" && role !== "admin") continue;
        const mountedSpaceIds = await resolveReadableMountIds(db, s.id, auth);
        let flags = computeSpaceRuleFlags(s);
        let purposeText = s.purpose?.trim() ?? "";
        if (s.id === DEFAULT_SPACE_ID && !flags.has_rules) {
          const fallbackView = await loadSpaceRulesView(db, s.id).catch(() => null);
          if (fallbackView) {
            flags = { has_rules: fallbackView.has_rules, is_custom_rules: fallbackView.is_custom_rules };
            purposeText = fallbackView.purpose.trim();
          }
        }
        const purposePreview = purposeText ? purposeText.slice(0, 160) : "";
        spaces.push({
          id: s.id,
          name: s.name,
          role,
          description: s.description,
          kind: s.kind,
          has_global_rules: globalRulesPresent,
          has_rules: flags.has_rules,
          is_custom_rules: flags.is_custom_rules,
          ...(purposePreview ? { purpose_preview: purposePreview } : {}),
          mounted_space_ids: mountedSpaceIds,
        });
      }
      return JSON.stringify(
        {
          spaces,
          mandatory_before_write: "Call space_rules(space=<id>) before writing to follow each space's writing and document organization rules.",
        },
        null,
        2,
      );
    },
  );

  register(
    {
      name: "ingest_text",
      description:
        "Submit text/markdown for wiki ingestion (full async pipeline or direct fast-path without secondary LLM generation). Call `space_rules` for the target space before writing to align folder, taxonomy, and writing conventions.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Target space ID" },
          content: { type: "string", description: "Markdown or text content" },
          title: { type: "string" },
          filename: { type: "string" },
          source_ref: { type: "string" },
          archive_folder: {
            type: "string",
            description: "Target archive folder path (2–4 level lowercase kebab-case topic path symmetric with wiki/, e.g. products/llmwiki; defaults to inbox)",
          },
          mode: { type: "string", enum: ["full", "direct"], default: "full" },
          target_path: { type: "string", description: "Target wiki path for direct mode" },
          page_type: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          hints: {
            type: "object",
            description: "Optional placement/taxonomy hints for full mode (page_type, experience_kind, target_folder, tags, symptoms)",
          },
          on_conflict: { type: "string", enum: ["fail", "update"], default: "fail" },
          expected_version: {
            type: "integer",
            description: "Optional optimistic lock expected version for direct mode update",
          },
          expected_content_hash: {
            type: "string",
            description: "Optional optimistic lock expected content_hash for direct mode update",
          },
          wait: {
            type: "string",
            description: "Optional wait duration for async full mode (e.g. '10s', '500ms')",
          },
        },
        required: ["content"],
      },
    },
    async (args, callCtx) => {
      if (!db) return "Error: database not connected";
      const resolved = resolveMcpSpace(db, args, callCtx, "rw");
      if (resolved.error) return resolved.error;
      const waitMs = typeof args["wait"] === "string" ? parseWaitMs(args["wait"]) : 0;
      const expectedVersion =
        typeof args["expected_version"] === "number" && Number.isFinite(args["expected_version"])
          ? args["expected_version"]
          : undefined;
      const res = await submitTextIngestItem(
        {
          db: resolved.db,
          globalDb: db,
          spaceId: resolved.spaceId,
          workspace,
          lockMgr: null,
          harnessMgr: null,
          flagToken: "",
          wakeEmbeddingWorker: options?.wakeEmbeddingWorker ?? null,
        },
        {
          content: typeof args["content"] === "string" ? args["content"] : "",
          title: typeof args["title"] === "string" ? args["title"] : undefined,
          filename: typeof args["filename"] === "string" ? args["filename"] : undefined,
          source_ref: typeof args["source_ref"] === "string" ? args["source_ref"] : "mcp",
          archive_folder: typeof args["archive_folder"] === "string" ? args["archive_folder"] : undefined,
          mode: args["mode"] === "direct" ? "direct" : "full",
          target_path: typeof args["target_path"] === "string" ? args["target_path"] : undefined,
          page_type: typeof args["page_type"] === "string" ? args["page_type"] : undefined,
          tags: Array.isArray(args["tags"]) ? args["tags"].map((t) => String(t)) : undefined,
          hints:
            args["hints"] && typeof args["hints"] === "object" && !Array.isArray(args["hints"])
              ? (args["hints"] as Record<string, unknown>)
              : undefined,
          on_conflict: args["on_conflict"] === "update" ? "update" : "fail",
          ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
          ...(typeof args["expected_content_hash"] === "string"
            ? { expected_content_hash: args["expected_content_hash"] }
            : {}),
        },
        { actor: "mcp", waitMs },
      );
      if (res.status !== 200 && res.status !== 201) {
        return `Error (${res.status}): ${res.error_message || String(res.body["error"] ?? "ingest failed")}`;
      }
      const job = res.body["job"] as IngestJob | undefined;
      const af = res.body["archive_file"] as { id?: string } | undefined;
      const status = String(res.body["status"] ?? job?.status ?? "");
      const terminal = isTerminalIngestStatus(status);
      return JSON.stringify(
        {
          ok: true,
          space_id: String(res.body["space_id"] ?? resolved.spaceId),
          job_id: String(res.body["job_id"] ?? job?.id ?? ""),
          deduplicated: Boolean(res.body["deduplicated"]),
          timed_out: Boolean(res.body["timed_out"]),
          status,
          terminal,
          terminal_state: terminal ? status : null,
          error_code: String(res.body["error_code"] ?? job?.error_code ?? ""),
          remediation: String(res.body["remediation"] ?? job?.remediation ?? ""),
          archive_file_id: af?.id ?? "",
          mode: (res.body["mode"] as string | undefined) ?? "full",
          document: res.body["document"] ?? null,
        },
        null,
        2,
      );
    },
  );

  register(
    {
      name: "ingest_job_status",
      description: "Query status of one or more ingest jobs without blocking.",
      inputSchema: {
        type: "object",
        properties: {
          space: { type: "string", description: "Target space ID" },
          id: { type: "string", description: "Single job ID" },
          ids: { type: "array", items: { type: "string" }, description: "Multiple job IDs" },
        },
        required: [],
      },
    },
    async (args, callCtx) => {
      if (!db) return "Error: database not connected";
      const resolved = resolveMcpSpace(db, args, callCtx, "r");
      if (resolved.error) return resolved.error;
      const idList: string[] = [];
      if (typeof args["id"] === "string" && args["id"].trim()) idList.push(args["id"].trim());
      if (Array.isArray(args["ids"])) {
        for (const v of args["ids"]) {
          const s = String(v ?? "").trim();
          if (s) idList.push(s);
        }
      }
      if (idList.length === 0) return "Error: id or ids is required";
      const jobs = [];
      const not_found = [];
      for (const id of idList) {
        const job = await resolved.db.getIngestJob(id).catch(() => null);
        if (!job) {
          not_found.push(id);
        } else {
          const terminal = isTerminalIngestStatus(job.status);
          jobs.push({
            id: job.id,
            job_id: job.id,
            space_id: job.space_id || resolved.spaceId,
            status: job.status,
            terminal,
            terminal_state: terminal ? job.status : null,
            execution_mode: job.execution_mode ?? "async",
            error_code: job.error_code,
            error_message: job.error_message,
            remediation: job.remediation,
            result_summary: job.result_summary,
          });
        }
      }
      return JSON.stringify({ jobs, not_found }, null, 2);
    },
  );

  register(
    {
      name: "ping",
      description: "Test connectivity",
      inputSchema: { type: "object", properties: {}, required: [] },
    },
    async () => "pong",
  );
}

async function guideText(
  rootDb: Store,
  db: Store,
  activeSpaceId: string,
  registeredTools: Tool[],
  auth?: AuthContext,
): Promise<string> {
  let output = "# LLM Wiki Guide\n\n";
  output += "## Architecture\n\n";
  output +=
    "LLM Wiki is a PostgreSQL-backed knowledge workspace with full-text & vector search,\nautomatic chunking, revision history (change_sets), and reference graph tracking.\n\n";
  output += workspaceLayoutSummary();

  if (typeof rootDb?.listSpaces === "function") {
    try {
      const spaces = await rootDb.listSpaces(false);
      const visible = spaces.filter((s) => !auth || hasSpaceRole(auth, s.id, "r"));
      output += `\n## Available Spaces (active: \`${activeSpaceId}\`)\n\n`;
      if (visible.length === 0) {
        output += "(no authorized spaces)\n";
      } else {
        for (const s of visible) {
          const mountedIds = await resolveReadableMountIds(rootDb, s.id, auth);
          const mountNote = mountedIds.length > 0 ? `, mounts=[${mountedIds.join(", ")}]` : "";
          let flags = computeSpaceRuleFlags(s);
          if (s.id === DEFAULT_SPACE_ID && !flags.has_rules) {
            const fallback = await loadSpaceRulesView(rootDb, s.id).catch(() => null);
            if (fallback) flags = { has_rules: fallback.has_rules, is_custom_rules: fallback.is_custom_rules };
          }
          const ruleNote = flags.is_custom_rules ? ", custom-rules" : flags.has_rules ? ", rules" : "";
          const activeNote = s.id === activeSpaceId ? " **(active)**" : "";
          const descNote = s.description?.trim() ? ` — ${s.description.trim()}` : "";
          output += `- \`${s.id}\` (${s.name}, kind=${s.kind}${mountNote}${ruleNote})${activeNote}${descNote}\n`;
        }
      }
    } catch {
      // ignore optional spaces summary error
    }
  }

  output += `\n## Knowledge Base Status (Space: \`${activeSpaceId}\`)\n\n`;

  try {
    const [folders, docs, archives, effectiveDocLang] = await Promise.all([
      db.listFolders(true).catch(() => []),
      db.listDocumentsFiltered({ archived: "exclude" }),
      typeof db.listArchiveFiles === "function" ? db.listArchiveFiles().catch(() => []) : Promise.resolve([]),
      resolveEffectiveDocLanguage(db).catch(() => "zh" as const),
    ]);
    const wikiDocs = docs.filter((d) => d.source_kind === "wiki");
    output += `- **Content Generation Language (\`effective_doc_language\`)**: \`${effectiveDocLang}\`\n`;
    output += `- **Active Wiki Pages**: ${wikiDocs.length}\n`;
    output += `- **Topic Folders**: ${folders.length}\n`;
    output += `- **Archive Files**: ${archives.length}\n\n`;
    if (folders.length > 0) {
      output += "### Topic Folders\n";
      for (const folder of folders.slice(0, 30)) {
        const label = folder.display_name ? `${folder.path} (${folder.display_name})` : folder.path;
        output += `- \`wiki/${label}\` — ${folder.total_count} pages\n`;
      }
      if (folders.length > 30) output += `- ...and ${folders.length - 30} more folders\n`;
      output += "\n";
    }
  } catch {
    output += "(database summary unavailable)\n\n";
  }

  try {
    const rulesView = await loadSpaceRulesView(rootDb, activeSpaceId);
    output += `\n## Space Rules — Mandatory Before Writing (Space: \`${activeSpaceId}\`)\n\n`;
    output +=
      "Before creating, updating, moving, ingesting, or organizing content in ANY space, you MUST read and follow that space's rules (call `space_rules(space=\"<id>\")` whenever switching to another space).\n\n";
    output += `${rulesView.rendered_markdown.trim()}\n\n`;
  } catch {
    // ignore optional rules summary error
  }

  output += "## Available Tools\n\n";
  for (const tool of registeredTools) {
    if (tool.name === "promote" && auth && !auth.isGlobalAdmin && !auth.allowPromote) continue;
    const summary = (tool.description ?? "").split(/\.\s+|\n/)[0]?.trim() || tool.name;
    output += `- \`${tool.name}\` — ${summary}\n`;
  }
  return output;
}

async function searchToolHandler(
  workspace: string,
  rootDb: Store,
  args: Record<string, unknown>,
  callCtx?: McpCallContext,
): Promise<string> {
  if (!rootDb) return "Error: database not connected";
  const auth = callCtx?.auth;
  const rawSpaces = Array.isArray(args["spaces"])
    ? (args["spaces"] as unknown[]).map((v) => String(v).trim()).filter(Boolean)
    : [];

  if (rawSpaces.length > 0) {
    const wantsAllReadable = rawSpaces.some((sid) => sid.toLowerCase() === "all_readable");
    let effectiveSpaces: string[];
    if (wantsAllReadable) {
      const resolved = resolveMcpSpace(rootDb, args, callCtx, "r");
      const readable: string[] = [];
      if (typeof rootDb.listSpaces === "function") {
        const allSpaces = await rootDb.listSpaces(false).catch(() => []);
        for (const s of allSpaces) {
          if (!auth || hasSpaceRole(auth, s.id, "r")) readable.push(s.id);
        }
      } else if (!resolved.error) {
        readable.push(resolved.spaceId);
      }
      const uniqueReadable = [...new Set(readable)];
      if (uniqueReadable.length === 0) {
        return 'Error: forbidden: no readable spaces available';
      }
      effectiveSpaces = uniqueReadable.includes(resolved.spaceId)
        ? [resolved.spaceId, ...uniqueReadable.filter((id) => id !== resolved.spaceId)]
        : uniqueReadable;
    } else {
      for (const sid of rawSpaces) {
        if (auth && !hasSpaceRole(auth, sid, "r")) {
          return `Error: forbidden: insufficient r permission for space "${sid}"`;
        }
      }
      effectiveSpaces = [...new Set(rawSpaces)];
    }
    const primary = effectiveSpaces[0]!;
    const mounted = effectiveSpaces.slice(1);
    return executeLocalSearch(workspace, scopedStore(rootDb, primary), args, {
      mountedSpaceIds: mounted,
      rootDb,
    });
  }

  const resolved = resolveMcpSpace(rootDb, args, callCtx, "r");
  if (resolved.error) return resolved.error;
  const includeMounts = args["include_mounts"] !== false;
  const mountedSpaceIds = includeMounts
    ? await resolveReadableMountIds(rootDb, resolved.spaceId, resolved.auth)
    : [];
  return executeLocalSearch(workspace, resolved.db, args, { mountedSpaceIds, rootDb });
}

async function promoteToolHandler(
  rootDb: Store,
  args: Record<string, unknown>,
  callCtx?: McpCallContext,
  activity?: McpActivity,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!rootDb) return "Error: database not connected";
  const auth = callCtx?.auth;
  if (auth && !auth.isGlobalAdmin && !auth.allowPromote) {
    return "Error: forbidden: credential is not allowed to promote documents";
  }
  const sourceResolved = resolveMcpSpace(rootDb, args, callCtx, "r");
  if (sourceResolved.error) return sourceResolved.error;

  const idOrPath = typeof args["id"] === "string" ? args["id"].trim() : "";
  const targetSpaceId =
    typeof args["target_space_id"] === "string" ? args["target_space_id"].trim() : "";
  if (!idOrPath || !targetSpaceId) {
    return "Error: id and target_space_id are required";
  }
  if (targetSpaceId === sourceResolved.spaceId) {
    return "Error: target_space_id must differ from source space";
  }
  if (auth && !hasSpaceRole(auth, targetSpaceId, "rw")) {
    return `Error: forbidden: insufficient rw permission for target space "${targetSpaceId}"`;
  }
  if (typeof rootDb.getSpace === "function") {
    const targetSpace = await rootDb.getSpace(targetSpaceId);
    if (!targetSpace) return `Error: target space not found: ${targetSpaceId}`;
  }

  const doc = await resolveDocumentByIdOrPath(sourceResolved.db, idOrPath);
  if (!doc || doc.deleted_at) return `Document not found: ${idOrPath}`;

  const sourceSpace =
    typeof rootDb.getSpace === "function"
      ? await rootDb.getSpace(sourceResolved.spaceId).catch(() => null)
      : null;
  const redactionTerms = sourceSpace?.redaction_terms ?? [];

  const rawTitle = doc.title || doc.filename || doc.id;
  const rawContent = doc.content ?? "";
  const rawTargetPath = typeof args["target_path"] === "string" ? args["target_path"].trim() : "";
  const fallbackPath = doc.relative_path || `wiki/${doc.filename || `${doc.id}.md`}`;
  const cleanTargetPath = (rawTargetPath || fallbackPath).replace(/^\/+/, "");
  const suggestedPath = cleanTargetPath.endsWith(".md") ? cleanTargetPath : `${cleanTargetPath}.md`;

  const preview = sanitizeForPromote(rawTitle, rawContent, redactionTerms);
  const mode = args["mode"] === "apply" ? "apply" : "preview";
  if (mode === "preview") {
    const findingsText =
      preview.findings.length === 0
        ? "none"
        : preview.findings.map((f) => `${f.type} (${f.severity}, L${f.line}: ${f.match_masked})`).join("; ");
    return [
      `# Promote Preview -> \`${targetSpaceId}\``,
      `- suggested_path: \`${suggestedPath}\``,
      `- sanitized_title: ${preview.sanitized_title}`,
      `- findings: ${findingsText}`,
      `- blocked_reasons: ${preview.blocked_reasons.join("; ") || "none"}`,
      "",
      "---",
      "",
      preview.sanitized_content,
    ].join("\n");
  }

  const finalTitle =
    typeof args["title"] === "string" && args["title"].trim()
      ? args["title"].trim()
      : preview.sanitized_title;
  const finalContentRaw =
    typeof args["content_override"] === "string"
      ? args["content_override"]
      : preview.sanitized_content;

  const check = scanUnredactedForApply(finalTitle, finalContentRaw, redactionTerms);
  if (check.blocked_reasons.length > 0) {
    return `Error: promote blocked: ${check.blocked_reasons.join("; ")}`;
  }

  const cleanContent = stripPrivateSourceReferences(finalContentRaw);
  const targetDb = scopedStore(rootDb, targetSpaceId);
  const existing = await targetDb.getDocumentByRelativePath(suggestedPath);
  try {
    validateWikiWritePath(suggestedPath);
    await assertCanonicalWikiWritePath(targetDb, suggestedPath, {
      existing: Boolean(existing),
      origin: "manual",
    });
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
  const lastSlash = suggestedPath.lastIndexOf("/");
  const filename = lastSlash >= 0 ? suggestedPath.slice(lastSlash + 1) : suggestedPath;
  const dirPath = lastSlash >= 0 ? `/${suggestedPath.slice(0, lastSlash)}/` : "/";

  let preparedPromote;
  try {
    preparedPromote = assertValidWikiDocumentMutation({
      relPath: suggestedPath,
      content: cleanContent,
      sourceKind: "wiki",
      fileType: "md",
      pageType: doc.page_type,
    });
  } catch (error) {
    if (error instanceof DocumentMutationValidationError) {
      return `Error: ${error.message}`;
    }
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
  const targetDoc: Document = {
    id: existing?.id ?? randomUUID(),
    space_id: targetSpaceId,
    user_id: existing?.user_id ?? "",
    filename,
    title: finalTitle,
    path: dirPath,
    relative_path: suggestedPath,
    source_kind: "wiki",
    file_type: "md",
    file_size: Buffer.byteLength(preparedPromote.content, "utf8"),
    document_number: existing?.document_number ?? 0,
    status: "ready",
    page_count: 1,
    content: preparedPromote.content,
    tags: [...(doc.tags ?? [])],
    date: doc.date ?? "",
    metadata: "{}",
    error_message: "",
    version: (existing?.version ?? 0) + 1,
    parser: "md",
    content_hash: preparedPromote.contentHash,
    stale_since: "",
    highlights: "",
    created_at: existing?.created_at ?? "",
    updated_at: "",
  };

  const chunkConfig = await loadChunkConfig(targetDb);
  const promoteWrite: PageWrite = {
    relative_path: suggestedPath,
    document: targetDoc,
    operation: existing ? "update" : "create",
    chunks: buildPageChunks(targetDoc.id, preparedPromote.content, chunkConfig),
    refs: [],
  };
  const extracted = new Map<string, ExtractedReferenceEntry[]>([[suggestedPath, preparedPromote.entries]]);
  const preCatalog = await prepareAtomicWriteRefs(targetDb, [promoteWrite], extracted).catch(() => undefined);
  await targetDb.applyChangeSet(
    {
      id: randomUUID(),
      kind: "promote",
      summary: "promoted sanitized knowledge page",
      page_count: 1,
      created_at: "",
    },
    [promoteWrite],
  );
  invalidateReferencesIndexCache(rootDb, targetSpaceId);
  if (!promoteWrite.refs_persisted_in_tx) {
    const promoteCatalog = preCatalog ?? (await loadSpaceReferenceCatalog(targetDb, [targetDoc]).catch(() => undefined));
    await storeReferenceEntries(targetDb, extracted, new Set(existing ? [suggestedPath] : []), promoteCatalog).catch(() => {});
    await rebuildReferences(targetDb, [suggestedPath], promoteCatalog).catch(() => {});
  }
  await syncWikiDocumentBlueprintLinksFromContent(targetDb, targetDoc, rootDb).catch(() => undefined);
  wakeEmbeddingWorker?.();
  await activity?.logDocument(targetDb, existing ? "updated" : "created", targetDoc.id, suggestedPath, "mcp");

  return `Promoted to ${targetSpaceId}: ${targetDoc.title} (ID: ${targetDoc.id}, path: ${suggestedPath}, operation=${existing ? "update" : "create"})`;
}

function formatDocument(doc: Document): string {
  let output = `# ${doc.title}\n`;
  output += `Document ID: ${doc.id}\n`;
  output += `Path: ${doc.relative_path}\n`;
  output += `Type: ${doc.file_type}  Status: ${doc.status}  Version: ${doc.version}\n\n`;
  if (doc.tags.length > 0) output += `Tags: ${doc.tags.join(", ")}\n`;
  output += `---\n\n${doc.content}`;
  return output;
}

async function writeToolHandler(
  _workspace: string,
  db: Store,
  args: Record<string, unknown>,
  activity?: McpActivity,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const idOrPath = typeof args["id"] === "string" ? args["id"].trim() : "";
  const requestedPath = typeof args["path"] === "string" ? args["path"].trim() : "";
  const rawMode = typeof args["mode"] === "string" ? args["mode"].trim().toLowerCase() : "";
  const edits = Array.isArray(args["edits"]) ? (args["edits"] as TextEdit[]) : undefined;
  const mode = rawMode || (edits ? "patch" : "create");
  const expectedVersion =
    typeof args["expected_version"] === "number" && Number.isFinite(args["expected_version"])
      ? args["expected_version"]
      : undefined;
  const expectedHash =
    typeof args["expected_content_hash"] === "string" ? args["expected_content_hash"].trim() : "";
  const dryRun = args["dry_run"] === true;

  if (mode === "patch" || mode === "append") {
    const targetRef = idOrPath || requestedPath;
    if (!targetRef) return "Error: id or path is required for patch/append mode";
    const existing = await resolveDocumentByIdOrPath(db, targetRef);
    if (!existing) return `Document not found: ${targetRef}`;
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      return `Error: VERSION_CONFLICT (expected ${expectedVersion}, current ${existing.version}, content_hash=${existing.content_hash})`;
    }
    if (expectedHash && existing.content_hash !== expectedHash) {
      return `Error: VERSION_CONFLICT (expected hash ${expectedHash}, current ${existing.content_hash}, version=${existing.version})`;
    }
    const patchEdits: TextEdit[] =
      mode === "append"
        ? [{ op: "append", text: typeof args["content"] === "string" ? args["content"] : "" }]
        : (edits ?? []);
    let patched;
    try {
      patched = applyTextEdits(existing.content ?? "", patchEdits);
    } catch (error) {
      if (error instanceof TextPatchError) {
        return `Error: ${error.code} (${error.status}) - ${error.message}`;
      }
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (dryRun) {
      return `Dry-run OK: ${existing.relative_path} (applied_edits=${patched.applied_edits}, changed=${patched.changed}, line_delta=${patched.line_delta})\n---\n${patched.content}`;
    }
    let preparedPatch;
    try {
      preparedPatch = assertValidWikiDocumentMutation({
        relPath: existing.relative_path,
        content: patched.content,
        sourceKind: existing.source_kind || "wiki",
        fileType: existing.file_type || "md",
        pageType: existing.page_type,
      });
    } catch (error) {
      if (error instanceof DocumentMutationValidationError) {
        return `Error: ${error.code} (${error.status}) - ${error.message}`;
      }
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    const doc = await pageDocument(db, existing.relative_path, Buffer.from(preparedPatch.content, "utf8"));
    doc.id = existing.id;
    doc.version = existing.version;
    if (patched.changed) doc.stale_since = "";
    const chunkConfig = await loadChunkConfig(db);
    const preconditions: PageWritePreconditions = {
      ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
      ...(expectedHash ? { expected_content_hash: expectedHash } : {}),
    };
    const patchWrite: PageWrite = {
      relative_path: existing.relative_path,
      document: doc,
      operation: "update",
      chunks: buildPageChunks(doc.id, preparedPatch.content, chunkConfig),
      refs: [],
      ...(Object.keys(preconditions).length > 0 ? { preconditions } : {}),
    };
    const extracted = new Map<string, ExtractedReferenceEntry[]>([[existing.relative_path, preparedPatch.entries]]);
    const preCatalog = await prepareAtomicWriteRefs(db, [patchWrite], extracted).catch(() => undefined);
    try {
      await db.applyChangeSet(
        {
          id: randomUUID(),
          kind: "manual",
          summary: `mcp ${mode} ${existing.relative_path}`,
          page_count: 1,
          created_at: "",
        },
        [patchWrite],
      );
    } catch (error) {
      if (error instanceof VersionConflictError) {
        return `Error: VERSION_CONFLICT (expected ${error.expected_version ?? expectedVersion ?? "?"}, current ${error.current_version ?? "?"}, content_hash=${error.current_content_hash ?? ""})`;
      }
      throw error;
    }
    invalidateReferencesIndexCache(db, db.spaceId);
    if (!patchWrite.refs_persisted_in_tx) {
      const patchCatalog = preCatalog ?? (await loadSpaceReferenceCatalog(db, [doc]).catch(() => undefined));
      await storeReferenceEntries(db, extracted, new Set([existing.relative_path]), patchCatalog).catch(() => {});
      await rebuildReferences(db, [existing.relative_path], patchCatalog).catch(() => {});
    }
    await syncWikiDocumentBlueprintLinksFromContent(db, doc).catch(() => undefined);
    wakeEmbeddingWorker?.();
    await activity?.logDocument(db, "updated", doc.id, existing.relative_path, "mcp");
    return `Patched: ${doc.title || doc.filename} (ID: ${doc.id}, path: ${existing.relative_path}, applied_edits=${patched.applied_edits}, line_delta=${patched.line_delta})`;
  }

  const title = typeof args["title"] === "string" ? args["title"] : "";
  const content = typeof args["content"] === "string" ? args["content"] : "";
  const tags = Array.isArray(args["tags"])
    ? args["tags"].filter((item): item is string => typeof item === "string")
    : [];

  let relPath = "";
  let existing: Document | null = null;
  if (mode === "replace" && idOrPath) {
    existing = await resolveDocumentByIdOrPath(db, idOrPath);
    if (!existing) return `Document not found: ${idOrPath}`;
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      return `Error: VERSION_CONFLICT (expected ${expectedVersion}, current ${existing.version})`;
    }
    if (expectedHash && existing.content_hash !== expectedHash) {
      return `Error: VERSION_CONFLICT (expected hash ${expectedHash}, current ${existing.content_hash})`;
    }
    relPath = existing.relative_path;
  } else {
    if (!title.trim()) return "Error: title is required for create mode";
    let dirPath = "/wiki/";
    if (requestedPath) {
      let normalized = requestedPath;
      if (!normalized.startsWith("/")) normalized = `/${normalized}`;
      if (!normalized.endsWith("/")) normalized = `${normalized}/`;
      dirPath = normalized;
    }
    const asciiStem = title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!asciiStem || !isCanonicalSlugSegment(asciiStem)) {
      return "Error: non-ASCII title cannot derive a canonical English kebab-case filename; pass explicit `path` or `filename` using lowercase English kebab-case (e.g. wiki/domain/group/my-page.md)";
    }
    const filename = `${asciiStem}.md`;
    relPath = `${dirPath.replace(/^\/+/, "")}${filename}`;
    try {
      validateWikiWritePath(relPath);
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (isOverviewPseudoPath(relPath)) {
      return `Error: overview pages (${relPath}) are dynamically computed from PostgreSQL and cannot be written as files`;
    }
    existing = (await db.getDocumentByRelativePath(relPath)) ?? (await db.getDocumentByPath(filename, dirPath));
    try {
      await assertCanonicalWikiWritePath(db, relPath, {
        existing: Boolean(existing),
        origin: "manual",
      });
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (existing) {
      if (expectedVersion !== undefined && existing.version !== expectedVersion) {
        return `Error: VERSION_CONFLICT (expected ${expectedVersion}, current ${existing.version})`;
      }
      if (expectedHash && existing.content_hash !== expectedHash) {
        return `Error: VERSION_CONFLICT (expected hash ${expectedHash}, current ${existing.content_hash})`;
      }
    }
  }

  let preparedWrite;
  try {
    preparedWrite = assertValidWikiDocumentMutation({
      relPath,
      content,
      sourceKind: "wiki",
      fileType: "md",
      pageType: existing?.page_type,
    });
  } catch (error) {
    if (error instanceof DocumentMutationValidationError) {
      return `Error: ${error.code} (${error.status}) - ${error.message}`;
    }
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
  const doc = await pageDocument(db, relPath, Buffer.from(preparedWrite.content, "utf8"));
  if (title.trim()) doc.title = title.trim();
  else if (existing?.title) doc.title = existing.title;
  if (tags.length > 0) doc.tags = tags;
  else if (existing?.tags?.length) doc.tags = existing.tags;
  if (!doc.id) doc.id = existing?.id || randomUUID();
  doc.stale_since = "";

  const operation = existing ? "update" : "create";
  const chunkConfig = await loadChunkConfig(db);
  const preconditions: PageWritePreconditions = {
    ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
    ...(expectedHash ? { expected_content_hash: expectedHash } : {}),
  };
  const mcpWrite: PageWrite = {
    relative_path: relPath,
    document: doc,
    operation,
    chunks: buildPageChunks(doc.id, preparedWrite.content, chunkConfig),
    refs: [],
    ...(Object.keys(preconditions).length > 0 ? { preconditions } : {}),
  };
  const extracted = new Map<string, ExtractedReferenceEntry[]>([[relPath, preparedWrite.entries]]);
  const preCatalog = await prepareAtomicWriteRefs(db, [mcpWrite], extracted).catch(() => undefined);
  try {
    await db.applyChangeSet(
      {
        id: randomUUID(),
        kind: "manual",
        summary: `mcp write ${relPath}`,
        page_count: 1,
        created_at: "",
      },
      [mcpWrite],
    );
  } catch (error) {
    if (error instanceof VersionConflictError) {
      return `Error: VERSION_CONFLICT (expected ${error.expected_version ?? expectedVersion ?? "?"}, current ${error.current_version ?? "?"}, content_hash=${error.current_content_hash ?? ""})`;
    }
    throw error;
  }
  invalidateReferencesIndexCache(db, db.spaceId);
  if (!mcpWrite.refs_persisted_in_tx) {
    const writeCatalog = preCatalog ?? (await loadSpaceReferenceCatalog(db, [doc]).catch(() => undefined));
    await storeReferenceEntries(db, extracted, new Set(existing ? [relPath] : []), writeCatalog).catch(() => {});
    await rebuildReferences(db, [relPath], writeCatalog).catch(() => {});
  }
  await syncWikiDocumentBlueprintLinksFromContent(db, doc).catch(() => undefined);
  wakeEmbeddingWorker?.();
  await activity?.logDocument(db, existing ? "updated" : "created", doc.id, relPath, "mcp");
  return existing
    ? `Updated: ${doc.title} (ID: ${doc.id}, path: ${relPath})`
    : `Created: ${doc.title} (ID: ${doc.id}, path: ${relPath})`;
}

async function deleteToolHandler(
  db: Store,
  args: Record<string, unknown>,
  activity?: McpActivity,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const requested = typeof args["path"] === "string" ? args["path"].trim() : "";
  if (!requested) return "Error: path is required";
  const doc = await resolveDocumentByIdOrPath(db, requested);
  if (!doc) return `Document not found: ${requested}`;
  const relPath =
    doc.relative_path || `${doc.path.replace(/\/+$/, "")}/${doc.filename}`.replace(/^\/+/, "");
  if (RESERVED_TOP_LEVEL_WIKI_PAGES.has(relPath) || isWikiSystemPath(relPath)) {
    return `Error: cannot delete protected system page: ${relPath}`;
  }
  await db.applyChangeSet(
    {
      id: randomUUID(),
      kind: "manual",
      summary: `mcp delete ${relPath}`,
      page_count: 1,
      created_at: "",
    },
    [{ relative_path: relPath, document: null, operation: "delete", chunks: [], refs: [] }],
  );
  invalidateReferencesIndexCache(db, db.spaceId);
  if (doc.id && typeof db.deleteMirrorLinksForTarget === "function") {
    await db.deleteMirrorLinksForTarget("wiki_document", doc.id).catch(() => undefined);
  }
  const folder = folderPathFromWikiRelPath(relPath);
  void folder;
  await activity?.logDocument(db, "deleted", doc.id, relPath, "mcp");
  return `Deleted document: ${doc.title || doc.filename} (ID: ${doc.id}, path: ${relPath})`;
}

async function moveToolHandler(
  db: Store,
  args: Record<string, unknown>,
  activity?: McpActivity,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const idOrPath = typeof args["id"] === "string" ? args["id"].trim() : "";
  const targetFolder = typeof args["target_folder"] === "string" ? args["target_folder"].trim() : "";
  const filename = typeof args["filename"] === "string" ? args["filename"].trim() : undefined;
  if (!idOrPath || !targetFolder) return "Error: id and target_folder are required";

  const doc = await resolveDocByRef(db, idOrPath);
  if (!doc) return `Document not found: ${idOrPath}`;

  try {
    const policy = await resolveSpaceIngestPolicy(db);
    const cleanTargetFolder = targetFolder.replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
    if (policy.structurePolicyMode !== "legacy" && !cleanTargetFolder) {
      return "Error: business page cannot move to wiki root; specify a topic folder";
    }
    const nextFilename = (filename || doc.filename).toLowerCase().endsWith(".md")
      ? filename || doc.filename
      : `${filename || doc.filename}.md`;
    const nextRel = cleanTargetFolder ? `wiki/${cleanTargetFolder}/${nextFilename}` : `wiki/${nextFilename}`;
    await assertCanonicalWikiWritePath(db, nextRel, {
      existing: nextRel === doc.relative_path,
      origin: "manual",
    });
    const result = await db.moveDocument(doc.id, targetFolder, filename, "mcp");
    const toRebuild = [...new Set([result.document.relative_path, ...result.updated_link_paths])].filter(Boolean);
    if (toRebuild.length > 0) {
      await rebuildReferences(db, toRebuild).catch(() => undefined);
    }
    if (result.updated_link_paths.length > 0) {
      wakeEmbeddingWorker?.();
    }
    await activity?.logDocument(db, "moved", doc.id, result.document.relative_path, "mcp");
    return `Moved: ${result.old_relative_path} -> ${result.document.relative_path} (updated ${result.updated_link_paths.length} backlink(s))`;
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function folderToolHandler(
  db: Store,
  args: Record<string, unknown>,
  activity?: McpActivity,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const action = typeof args["action"] === "string" ? args["action"].trim() : "";
  const folderPath = typeof args["path"] === "string" ? args["path"].trim() : "";

  try {
    switch (action) {
      case "list": {
        const folders = await db.listFolders(true);
        if (folders.length === 0) return "No folders found.";
        return folders
          .map((f) => `- ${f.path}/ (${f.display_name || f.path}, ${f.total_count} pages)${f.description ? ` — ${f.description}` : ""}`)
          .join("\n");
      }
      case "create": {
        if (!folderPath) return "Error: path is required";
        const displayName = typeof args["display_name"] === "string" ? args["display_name"] : undefined;
        const { canonicalPath } = await validateWikiFolderEnforceMutation(db, {
          action: "create",
          path: folderPath,
          displayName,
        });
        const created = await db.createFolder({
          path: canonicalPath,
          display_name: displayName,
          description: typeof args["description"] === "string" ? args["description"] : undefined,
          sort_order: typeof args["sort_order"] === "number" ? args["sort_order"] : undefined,
        });
        return `Created folder: ${created.path}`;
      }
      case "update": {
        if (!folderPath) return "Error: path is required";
        const displayName = typeof args["display_name"] === "string" ? args["display_name"] : undefined;
        await validateWikiFolderEnforceMutation(db, {
          action: "update",
          path: folderPath,
          displayName,
        });
        const updated = await db.updateFolder(folderPath, {
          display_name: displayName,
          description: typeof args["description"] === "string" ? args["description"] : undefined,
          sort_order: typeof args["sort_order"] === "number" ? args["sort_order"] : undefined,
        });
        if (!updated) return `Folder not found: ${folderPath}`;
        return `Updated folder: ${updated.path}`;
      }
      case "move": {
        const toPath = typeof args["to_path"] === "string" ? args["to_path"].trim() : "";
        if (!folderPath || !toPath) return "Error: path and to_path are required";
        const canonicalToPath = await assertCanonicalWikiFolderPath(db, toPath);
        const rawConflict = typeof args["on_conflict"] === "string" ? args["on_conflict"].trim().toLowerCase() : "fail";
        if (rawConflict !== "fail" && rawConflict !== "merge") {
          return "Error: on_conflict must be fail or merge";
        }
        const result = await db.moveFolder(folderPath, canonicalToPath, "mcp", {
          onConflict: rawConflict as "fail" | "merge",
        });
        const toRebuild = [...new Set([...result.moved_doc_paths, ...result.updated_link_paths])].filter(Boolean);
        if (toRebuild.length > 0) {
          await rebuildReferences(db, toRebuild).catch(() => undefined);
        }
        if (result.updated_link_paths.length > 0) {
          wakeEmbeddingWorker?.();
        }
        invalidateReferencesIndexCache(db, db.spaceId);
        return `Moved folder: ${result.from_path} -> ${result.to_path} (${result.moved_folders} folders, ${result.moved_documents} docs)`;
      }
      case "delete": {
        if (!folderPath) return "Error: path is required";
        const mode = (typeof args["mode"] === "string" ? args["mode"] : "empty") as "empty" | "move_to_parent" | "cascade";
        const targetFolder = typeof args["target_folder"] === "string" ? args["target_folder"] : "";
        const canonicalTarget = targetFolder.trim()
          ? await assertCanonicalWikiFolderPath(db, targetFolder, { allowEmpty: true })
          : "";
        await validateWikiFolderEnforceMutation(db, {
          action: "delete",
          path: folderPath,
          deleteMode: mode,
          targetFolder: canonicalTarget,
        });
        const result = await db.deleteFolder(folderPath, mode, canonicalTarget, "mcp");
        if (mode === "move_to_parent" && result.moved_documents > 0) {
          wakeEmbeddingWorker?.();
        }
        invalidateReferencesIndexCache(db, db.spaceId);
        await activity?.logDocument(db, "folder_deleted", folderPath, `wiki/${result.path}`, "mcp");
        return `Deleted folder: ${result.path} (mode=${result.mode}, moved=${result.moved_documents}, deleted=${result.deleted_documents})`;
      }
      default:
        return `Unknown folder action: ${action}`;
    }
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function resolveDocByRef(db: Store, ref: string): Promise<Document | null> {
  let doc = await db.getDocument(ref);
  if (!doc) doc = await db.getDocumentByRelativePath(ref.replace(/^\/+/, ""));
  if (!doc) doc = await db.findDocumentByName(ref);
  return doc;
}

async function archiveToolHandler(
  db: Store,
  args: Record<string, unknown>,
  activity?: McpActivity,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const idOrPath = typeof args["id"] === "string" ? args["id"].trim() : "";
  const reason = typeof args["reason"] === "string" ? args["reason"].trim() : "";
  const supersededBy = typeof args["superseded_by"] === "string" ? args["superseded_by"].trim() : undefined;
  if (!idOrPath || !reason) return "Error: id and reason are required";
  const doc = await resolveDocByRef(db, idOrPath);
  if (!doc) return `Document not found: ${idOrPath}`;
  try {
    const archived = buildArchivedDocument(doc, { reason, supersededBy });
    const chunkConfig = await loadChunkConfig(db);
    await db.applyChangeSet(
      { id: randomUUID(), kind: "manual", summary: `archive page: ${reason}`, page_count: 1, created_at: "" },
      [{ relative_path: archived.relative_path, document: archived, operation: "archive", chunks: buildPageChunks(archived.id, archived.content, chunkConfig), refs: [] }],
    );
    wakeEmbeddingWorker?.();
    await activity?.logDocument(db, "archived", archived.id, archived.relative_path, "mcp");
    return `Archived: ${archived.relative_path} (archived_at=${archived.archived_at})`;
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function reopenToolHandler(
  db: Store,
  args: Record<string, unknown>,
  activity?: McpActivity,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const idOrPath = typeof args["id"] === "string" ? args["id"].trim() : "";
  if (!idOrPath) return "Error: id is required";
  const doc = await resolveDocByRef(db, idOrPath);
  if (!doc) return `Document not found: ${idOrPath}`;
  try {
    const reopened = buildReopenedDocument(doc, {
      reason: typeof args["reason"] === "string" ? args["reason"] : undefined,
      confidence: typeof args["confidence"] === "string" ? args["confidence"] : undefined,
      lastVerified: typeof args["last_verified"] === "string" ? args["last_verified"] : undefined,
    });
    const chunkConfig = await loadChunkConfig(db);
    await db.applyChangeSet(
      { id: randomUUID(), kind: "manual", summary: "reopen page", page_count: 1, created_at: "" },
      [{ relative_path: reopened.relative_path, document: reopened, operation: "reopen", chunks: buildPageChunks(reopened.id, reopened.content, chunkConfig), refs: [] }],
    );
    wakeEmbeddingWorker?.();
    await activity?.logDocument(db, "reopened", reopened.id, reopened.relative_path, "mcp");
    return `Reopened: ${reopened.relative_path}`;
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function batchReadToolHandler(db: Store, args: Record<string, unknown>): Promise<string> {
  if (!db) return "Error: database not connected";
  const ids = Array.isArray(args["ids"]) ? (args["ids"] as unknown[]).map((v) => String(v).trim()).filter(Boolean) : [];
  const paths = Array.isArray(args["paths"]) ? (args["paths"] as unknown[]).map((v) => String(v).trim()).filter(Boolean) : [];
  const folder = typeof args["folder"] === "string" ? args["folder"].trim() : "";
  const excludeIndex = args["exclude_index"] === true;
  const heading = typeof args["heading"] === "string" ? args["heading"].trim() : "";
  if (ids.length === 0 && paths.length === 0 && !folder) return "Error: ids, paths, or folder is required";
  if (ids.length + paths.length > MAX_BATCH_GET) return `Error: total items exceeds ${MAX_BATCH_GET}`;
  const fields = typeof args["fields"] === "string" ? args["fields"] : "content";
  const rawLimit =
    typeof args["limit"] === "number" && Number.isFinite(args["limit"]) ? Math.floor(args["limit"]) : MAX_BATCH_GET;
  const folderLimit = Math.max(1, Math.min(MAX_BATCH_GET, rawLimit));

  const seen = new Set<string>();
  const lines: string[] = [];
  const notFound: string[] = [];

  const appendDoc = (doc: Document) => {
    if (seen.has(doc.id)) return;
    if (excludeIndex && doc.filename.toLowerCase().endsWith("index.md")) return;
    seen.add(doc.id);
    const content = doc.content ?? "";
    if (fields === "meta") {
      lines.push(`- [${doc.id}] ${doc.relative_path} (v${doc.version}, ${[...content].length} chars) — ${doc.title}`);
    } else if (fields === "outline") {
      const headings = extractMarkdownOutline(content);
      lines.push(`## [${doc.id}] ${doc.relative_path}\n${headings.join("\n") || "(no headings)"}`);
    } else if (heading) {
      const sec = extractMarkdownSection(content, heading);
      lines.push(
        `## [${doc.id}] ${doc.relative_path} (v${doc.version}) — ${heading}${sec.matched ? "" : " (not found)"}\n\n${sec.text}`,
      );
    } else {
      lines.push(`## [${doc.id}] ${doc.relative_path} (v${doc.version})\n\n${content}`);
    }
  };

  if (ids.length > 0) {
    const byId = new Map<string, Document>();
    if (typeof db.getDocumentsByIds === "function") {
      const fetched = await db.getDocumentsByIds(ids);
      for (const d of fetched) byId.set(d.id, d);
    } else {
      const fetched = await Promise.all(ids.map((id) => db.getDocument(id)));
      for (const d of fetched) {
        if (d) byId.set(d.id, d);
      }
    }
    for (const id of ids) {
      const doc = byId.get(id);
      if (!doc) notFound.push(id);
      else appendDoc(doc);
    }
  }

  if (paths.length > 0) {
    const candidatePaths: string[] = [];
    const perInput = paths.map((p) => {
      const clean = p.replace(/^\/+/, "");
      const variants = clean.startsWith("wiki/") ? [clean] : [clean, `wiki/${clean}`];
      for (const v of variants) candidatePaths.push(v);
      return { raw: p, variants };
    });
    const byPath = new Map<string, Document>();
    if (typeof db.getDocumentsByRelativePaths === "function") {
      const fetched = await db.getDocumentsByRelativePaths(candidatePaths);
      for (const d of fetched) byPath.set(d.relative_path, d);
    } else {
      const uniqueCandidates = [...new Set(candidatePaths)];
      const fetched = await Promise.all(uniqueCandidates.map((c) => db.getDocumentByRelativePath(c)));
      for (const d of fetched) {
        if (d) byPath.set(d.relative_path, d);
      }
    }
    for (const entry of perInput) {
      const doc = entry.variants.map((v) => byPath.get(v)).find((d): d is Document => Boolean(d));
      if (!doc) notFound.push(entry.raw);
      else appendDoc(doc);
    }
  }

  if (folder) {
    const cleanFolder = folder.replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
    const listed = await db.listDocumentsFiltered({
      source_kind: "wiki",
      exclude_hidden: true,
      archived: "exclude",
      ...(cleanFolder ? { folder: cleanFolder } : {}),
    });
    const matched = listed
      .filter((d) => !isOverviewPseudoPath(d.relative_path))
      .filter((d) => !cleanFolder || d.relative_path.startsWith(`wiki/${cleanFolder}/`))
      .filter((d) => !excludeIndex || !d.filename.toLowerCase().endsWith("index.md"))
      .slice(0, folderLimit);
    const folderIds = matched.map((d) => d.id).filter((id) => !seen.has(id));
    if (folderIds.length > 0) {
      const byId = new Map<string, Document>();
      if (typeof db.getDocumentsByIds === "function") {
        const fetched = await db.getDocumentsByIds(folderIds);
        for (const d of fetched) byId.set(d.id, d);
      } else {
        const fetched = await Promise.all(folderIds.map((id) => db.getDocument(id)));
        for (const d of fetched) {
          if (d) byId.set(d.id, d);
        }
      }
      for (const id of folderIds) {
        const doc = byId.get(id);
        if (doc) appendDoc(doc);
      }
    }
  }

  return [
    `Found ${seen.size} document(s)${notFound.length ? `, not_found: ${notFound.join(", ")}` : ""}`,
    "",
    ...lines,
  ].join("\n");
}

async function batchWriteToolHandler(
  db: Store,
  args: Record<string, unknown>,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const ops = Array.isArray(args["ops"]) ? (args["ops"] as BatchDocOp[]) : [];
  const summary = typeof args["summary"] === "string" ? args["summary"] : undefined;
  const dryRun = args["dry_run"] === true;
  try {
    const res = await executeWikiBatch(db, { ops, summary, dry_run: dryRun }, "mcp");
    if (res.dry_run) {
      return `Dry-run OK: ${res.op_count} op(s), ${res.affected_pages} affected page(s), rewritten_links=${res.rewritten_link_pages.length}`;
    }
    if (res.affected_pages > 0) {
      wakeEmbeddingWorker?.();
    }
    return `Batch applied: change_set=${res.change_set_id}, ops=${res.op_count}, affected=${res.affected_pages}, rewritten_links=${res.rewritten_link_pages.length}`;
  } catch (error) {
    if (error instanceof BatchOperationError) {
      return `Error: ${error.code} (${error.status}) - ${error.message}`;
    }
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}
