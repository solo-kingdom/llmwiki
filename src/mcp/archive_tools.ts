import path from "node:path";
import { logIngestJob } from "../activity/index.js";
import { SUPPORTED_INGEST_EXTENSIONS } from "../api/ingest_jobs.js";
import {
  defaultDirectUploadFolder,
  evaluateArchiveFolderPlacement,
  syncArchiveFolderMetaFromWiki,
  validateArchiveFolderEnforceMutation,
  validateCanonicalArchiveFolderPath,
} from "../archive/path_policy.js";
import { ArchiveStorageService, isTextEditableKind } from "../archive/storage.js";
import {
  buildFolderPolicyMap,
  normalizeArchiveMetadata,
  normalizeArchiveTags,
  parseArchiveNodeSyncPolicy,
  resolveArchiveEffectiveSyncPolicyFromStore,
  resolveEffectiveArchiveSyncPolicy,
  resolveSpaceArchiveDefaultSyncPolicy,
} from "../archive/sync_policy.js";
import {
  handleArchiveMoveOrPolicyChange,
  parseArchiveSyncTriggerMode,
  scheduleArchiveDelete,
  scheduleArchiveSync,
} from "../archive/sync_scheduler.js";
import { applyTextEdits, TextPatchError, type TextEdit } from "../engine/text_patch.js";
import { recordRulesSnapshot } from "../ingest/processor.js";
import { buildArchiveRelativePath, normalizeArchiveFolderPath, validateArchiveFilename } from "../store/postgres/archives.js";
import { SearchValidationError, validateSearchRegex } from "../store/postgres/chunks.js";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, FolderDeleteMode, IngestJob, SearchMatchMode, SpaceRole } from "../store/types.js";
import { resolveMcpSpace } from "./tools.js";
import type { McpCallContext, Tool, ToolHandler } from "./types.js";

const MAX_MCP_TEXT_READ_BYTES = 256 * 1024;
const READONLY_ARCHIVE_TOOLS = new Set(["archive_list", "archive_search", "archive_read"]);

export function registerArchiveTools(
  register: (tool: Tool, handler: ToolHandler) => void,
  workspace: string,
  rootDb: Store,
): void {
  const storageFor = (targetDb: Store) => new ArchiveStorageService(targetDb, workspace);
  const reg = (
    tool: Tool,
    fn: (
      args: Record<string, unknown>,
      db: Store,
      storage: () => ArchiveStorageService,
    ) => Promise<string>,
  ) => {
    const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    const scopedTool: Tool = {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          space: { type: "string", description: "Optional target space ID" },
          ...props,
        },
      },
    };
    const requiredRole: SpaceRole = READONLY_ARCHIVE_TOOLS.has(tool.name) ? "r" : "rw";
    register(scopedTool, async (args: Record<string, unknown>, callCtx?: McpCallContext) => {
      const resolved = resolveMcpSpace(rootDb, args, callCtx, requiredRole);
      if (resolved.error) return resolved.error;
      return fn(args, resolved.db, () => storageFor(resolved.db));
    });
  };

  reg(
    {
      name: "archive_list",
      description:
        "List folders and files in the Archives module (raw/uploaded files separate from Wiki pages).",
      inputSchema: {
        type: "object",
        properties: {
          folder: { type: "string", description: "Filter by folder path (optional)" },
          kind: {
            type: "string",
            enum: ["markdown", "html", "image", "video", "audio", "pdf", "text", "other"],
            description: "Filter by file kind (optional)",
          },
          query: { type: "string", description: "Filename or path substring filter (optional)" },
        },
        required: [],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const folder = typeof args["folder"] === "string" ? args["folder"] : "";
      const kind = typeof args["kind"] === "string" ? args["kind"] : "";
      const q = typeof args["query"] === "string" ? args["query"] : "";
      const [folders, files, spaceDefaultPolicy] = await Promise.all([
        db.listArchiveFolders(),
        db.listArchiveFiles({ folder_path: folder, kind, q }),
        resolveSpaceArchiveDefaultSyncPolicy(db),
      ]);
      const folderPolicies = buildFolderPolicyMap(folders);
      const folderLines =
        folders.length === 0
          ? ["(none)"]
          : folders.map((f) => {
              const policyNote = f.sync_policy && f.sync_policy !== "inherit" ? `, sync_policy=${f.sync_policy}` : "";
              return `- ${f.path}/ (${f.total_count} files${policyNote})`;
            });
      const fileLines =
        files.length === 0
          ? ["(none)"]
          : files.map((f) => {
              const eff = resolveEffectiveArchiveSyncPolicy({
                filePolicy: f.sync_policy,
                folderPath: f.folder_path,
                folderPolicies,
                spaceDefaultPolicy,
              });
              const status = f.sync_status ?? "untracked";
              const policy = f.sync_policy ?? "inherit";
              return `- [${f.id}] ${f.relative_path} (${f.kind}, ${f.size} bytes, backend=${f.storage_backend}, sync=${status}, policy=${policy}→${eff})`;
            });
      return [
        `## Archive Folders (${folders.length})`,
        ...folderLines,
        "",
        `## Archive Files (${files.length})`,
        ...fileLines,
      ].join("\n");
    },
  );

  reg(
    {
      name: "archive_search",
      description:
        "Search Archive files across filename, title, relative_path, and searchable_text (supports fuzzy, all_terms, phrase, regex).",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query text or regex pattern" },
          kind: {
            type: "string",
            enum: ["all", "markdown", "html", "image", "video", "audio", "pdf", "text", "other"],
          },
          folder: { type: "string", description: "Filter by folder path prefix" },
          match: { type: "string", enum: ["fuzzy", "all_terms", "phrase", "regex"], default: "fuzzy" },
          case_sensitive: { type: "boolean", default: false },
          origin: { type: "string" },
          media_type: { type: "string" },
          tags: { type: "array", items: { type: "string" }, description: "Filter by archive tags" },
          tag_mode: { type: "string", enum: ["any", "all"], default: "any" },
          unlinked_only: { type: "boolean", default: false },
          limit: { type: "integer", default: 20 },
        },
        required: ["query"],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const query = typeof args["query"] === "string" ? args["query"].trim() : "";
      if (!query) return "Error: query is required";
      const rawMatch = typeof args["match"] === "string" ? args["match"].trim().toLowerCase() : "fuzzy";
      const match: SearchMatchMode =
        rawMatch === "all_terms" || rawMatch === "phrase" || rawMatch === "regex" ? rawMatch : "fuzzy";
      if (match === "regex") {
        try {
          validateSearchRegex(query);
        } catch (error) {
          return `Error: ${error instanceof SearchValidationError ? error.message : String(error)}`;
        }
      }
      const limit =
        typeof args["limit"] === "number" && Number.isFinite(args["limit"]) && args["limit"] > 0
          ? Math.min(100, Math.floor(args["limit"]))
          : 20;
      const tags = Array.isArray(args["tags"])
        ? (args["tags"] as unknown[]).map((v) => String(v).trim()).filter(Boolean)
        : [];
      const tagMode: "any" | "all" = args["tag_mode"] === "all" ? "all" : "any";
      const hits = await db.searchArchiveFiles(query, {
        kind: typeof args["kind"] === "string" ? args["kind"] : undefined,
        folder_path: typeof args["folder"] === "string" ? args["folder"] : undefined,
        match,
        case_sensitive: args["case_sensitive"] === true,
        origin: typeof args["origin"] === "string" ? args["origin"] : undefined,
        media_type: typeof args["media_type"] === "string" ? args["media_type"] : undefined,
        tags: tags.length > 0 ? tags : undefined,
        tag_mode: tags.length > 0 ? tagMode : undefined,
        unlinked_only: args["unlinked_only"] === true,
        limit,
      });
      if (hits.length === 0) return `No archive files found for: ${query}`;
      const lines = [`Found ${hits.length} archive result(s) for "${query}":`, ""];
      for (const hit of hits) {
        const titlePart = hit.file.title ? ` (${hit.file.title})` : "";
        lines.push(
          `- [${hit.file.id}] \`${hit.file.relative_path}\`${titlePart} [${hit.match_type}, score=${hit.score.toFixed(2)}]`,
        );
        if (hit.snippet) lines.push(`  ${hit.snippet}`);
        if (hit.matched_lines?.length) {
          lines.push(
            `  Matched lines: ${hit.matched_lines.map((ml) => `L${ml.line}: ${ml.text}`).join(" | ")}`,
          );
        }
      }
      return lines.join("\n");
    },
  );

  reg(
    {
      name: "archive_read",
      description:
        "Read archive file metadata, linked wiki documents, and text content (for markdown/html/text <= 256KB).",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Archive file ID" },
          path: { type: "string", description: "Archive relative_path (e.g. docs/readme.md)" },
        },
        required: [],
      },
    },
    async (args, db, storage) => {
      if (!db) return "Error: database not connected";
      const id = typeof args["id"] === "string" ? args["id"].trim() : "";
      const relPath = typeof args["path"] === "string" ? args["path"].trim() : "";
      if (!id && !relPath) return "Error: id or path is required";

      const file = id ? await db.getArchiveFile(id) : await db.getArchiveFileByRelativePath(relPath);
      if (!file || file.deleted_at) return `Archive file not found: ${id || relPath}`;

      const [linkedDocs, effectiveSyncPolicy] = await Promise.all([
        typeof db.listArchiveFileDocuments === "function"
          ? db.listArchiveFileDocuments(file.id)
          : Promise.resolve([]),
        resolveArchiveEffectiveSyncPolicyFromStore(db, file),
      ]);
      const header = [
        `# ${file.relative_path}`,
        `- id: ${file.id}`,
        `- kind: ${file.kind}`,
        `- media_type: ${file.media_type}`,
        `- size: ${file.size} bytes`,
        `- storage_backend: ${file.storage_backend}`,
        `- origin: ${file.origin}`,
        `- tags: ${file.tags?.length ? file.tags.join(", ") : "none"}`,
        `- metadata: ${JSON.stringify(file.metadata ?? {})}`,
        `- sync_policy: ${file.sync_policy ?? "inherit"} (effective: ${effectiveSyncPolicy})`,
        `- sync_status: ${file.sync_status ?? "untracked"}`,
        ...(file.last_review_id ? [`- last_review_id: ${file.last_review_id}`] : []),
        ...(file.ingested_sha256 ? [`- ingested_sha256: ${file.ingested_sha256}`] : []),
        ...(file.last_synced_at ? [`- last_synced_at: ${file.last_synced_at}`] : []),
        `- raw_url: /api/v1/archives/files/${file.id}/raw`,
        `- linked_wiki_documents: ${
          linkedDocs.length === 0
            ? "none"
            : linkedDocs.map((d) => `${d.title || d.relative_path} (${d.relative_path})`).join(", ")
        }`,
      ].join("\n");

      if (isTextEditableKind(file.kind) && file.size <= MAX_MCP_TEXT_READ_BYTES) {
        const bytes = await storage().readFullBytes(file);
        const text = new TextDecoder().decode(bytes);
        return `${header}\n\n---\n\n${text}`;
      }
      return `${header}\n\n(Binary or oversized file; download via /api/v1/archives/files/${file.id}/raw?download=1)`;
    },
  );

  reg(
    {
      name: "archive_mkdir",
      description: "Create a folder (and missing parent folders) in Archives. Follow target space rules (`space_rules`).",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Folder path (e.g. projects/specs)" },
          display_name: { type: "string" },
          description: { type: "string" },
          sync_policy: { type: "string", enum: ["inherit", "auto", "manual", "ignore"] },
        },
        required: ["path"],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const folderPath = typeof args["path"] === "string" ? args["path"] : "";
      if (!folderPath.trim()) return "Error: path is required";
      const checked = await validateArchiveFolderEnforceMutation(db, {
        action: "create",
        path: folderPath,
        displayName: typeof args["display_name"] === "string" ? args["display_name"] : undefined,
        description: typeof args["description"] === "string" ? args["description"] : undefined,
      });
      const syncPolicy =
        typeof args["sync_policy"] === "string"
          ? parseArchiveNodeSyncPolicy(args["sync_policy"])
          : undefined;
      const folder = await db.createArchiveFolder({
        path: checked.canonicalPath,
        display_name: checked.resolvedDisplayName || undefined,
        description: checked.resolvedDescription || undefined,
        sync_policy: syncPolicy,
      });
      await syncArchiveFolderMetaFromWiki(db, checked.canonicalPath).catch(() => undefined);
      return `Created archive folder: ${folder.path}`;
    },
  );

  reg(
    {
      name: "archive_upload",
      description:
        "Upload or overwrite a file in Archives (supports UTF-8 content or base64 binary content_base64). Check target space rules (`space_rules`) before choosing folder and tags.",
      inputSchema: {
        type: "object",
        properties: {
          filename: { type: "string", description: "Filename (e.g. demo.html)" },
          folder_path: { type: "string", description: "Target folder path (default root)" },
          title: { type: "string" },
          source_ref: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          metadata: { type: "object", description: "Optional metadata (e.g. wiki_folder_hint, page_type_hint)" },
          sync_policy: { type: "string", enum: ["inherit", "auto", "manual", "ignore"] },
          sync: { type: "string", enum: ["auto", "now", "skip"], default: "auto" },
          content: { type: "string", description: "UTF-8 text content" },
          content_base64: { type: "string", description: "Base64 encoded binary content" },
          media_type: { type: "string" },
          overwrite: { type: "boolean", default: false },
        },
        required: ["filename"],
      },
    },
    async (args, db, storage) => {
      if (!db) return "Error: database not connected";
      const filename = typeof args["filename"] === "string" ? args["filename"].trim() : "";
      if (!filename) return "Error: filename is required";
      const rawFolderPath = typeof args["folder_path"] === "string" ? args["folder_path"].trim() : "";
      const folderPath = rawFolderPath
        ? await evaluateArchiveFolderPlacement(db, rawFolderPath, { origin: "upload" })
        : defaultDirectUploadFolder();
      const content = typeof args["content"] === "string" ? args["content"] : undefined;
      const contentBase64 = typeof args["content_base64"] === "string" ? args["content_base64"] : undefined;
      if (content === undefined && contentBase64 === undefined) {
        return "Error: either content or content_base64 is required";
      }
      const bytes =
        contentBase64 !== undefined
          ? new Uint8Array(Buffer.from(contentBase64, "base64"))
          : new Uint8Array(Buffer.from(content ?? "", "utf8"));
      const tags = args["tags"] !== undefined ? normalizeArchiveTags(args["tags"]) : undefined;
      const metadata = args["metadata"] !== undefined ? normalizeArchiveMetadata(args["metadata"]) : undefined;
      const syncPolicy =
        typeof args["sync_policy"] === "string"
          ? parseArchiveNodeSyncPolicy(args["sync_policy"])
          : undefined;
      const syncMode = parseArchiveSyncTriggerMode(args["sync"]);
      const relPath = buildArchiveRelativePath(normalizeArchiveFolderPath(folderPath), validateArchiveFilename(filename));
      const existedBefore = Boolean(args["overwrite"]) && Boolean(await db.getArchiveFileByRelativePath(relPath));
      const saved = await storage().storeNewFile({
        folderPath,
        filename,
        title: typeof args["title"] === "string" ? args["title"] : undefined,
        sourceRef: typeof args["source_ref"] === "string" ? args["source_ref"] : undefined,
        tags,
        metadata,
        syncPolicy,
        bytes,
        mediaType: typeof args["media_type"] === "string" ? args["media_type"] : undefined,
        origin: "upload",
        overwrite: Boolean(args["overwrite"]),
      });
      const syncResult = await scheduleArchiveSync(
        db,
        workspace,
        saved,
        existedBefore ? "archive_update" : "archive_create",
        { sync: syncMode, sourceRef: saved.source_ref, actor: "mcp" },
      );
      const syncNote = syncResult.job_id ? `, sync=${syncResult.action}(job=${syncResult.job_id})` : `, sync=${syncResult.action}`;
      return `Uploaded archive file [${saved.id}] ${saved.relative_path} (${saved.size} bytes, backend=${saved.storage_backend}${syncNote})`;
    },
  );

  reg(
    {
      name: "archive_update",
      description:
        "Update lightweight node metadata (title, source_ref, tags, metadata, sync_policy) for an archive file or folder.",
      inputSchema: {
        type: "object",
        properties: {
          target_type: { type: "string", enum: ["file", "folder"], default: "file" },
          id: { type: "string", description: "Archive file ID (when target_type=file)" },
          path: { type: "string", description: "Archive file relative_path or folder path" },
          title: { type: "string" },
          source_ref: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          metadata: { type: "object" },
          display_name: { type: "string", description: "Folder display name (when target_type=folder)" },
          description: { type: "string", description: "Folder description (when target_type=folder)" },
          sort_order: { type: "integer", description: "Folder sort order (when target_type=folder)" },
          sync_policy: { type: "string", enum: ["inherit", "auto", "manual", "ignore"] },
        },
        required: [],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const targetType = typeof args["target_type"] === "string" ? args["target_type"].trim() : "file";
      const syncPolicy =
        typeof args["sync_policy"] === "string"
          ? parseArchiveNodeSyncPolicy(args["sync_policy"])
          : undefined;

      if (targetType === "folder") {
        const folderPath = typeof args["path"] === "string" ? args["path"].trim() : "";
        if (!folderPath) return "Error: path is required for folder update";
        const updated = await db.updateArchiveFolder(folderPath, {
          display_name: typeof args["display_name"] === "string" ? args["display_name"] : undefined,
          description: typeof args["description"] === "string" ? args["description"] : undefined,
          sort_order: typeof args["sort_order"] === "number" ? args["sort_order"] : undefined,
          sync_policy: syncPolicy,
        });
        if (!updated) return `Archive folder not found: ${folderPath}`;
        return `Updated archive folder ${updated.path} (sync_policy=${updated.sync_policy ?? "inherit"})`;
      }

      if (targetType === "file") {
        const id = typeof args["id"] === "string" ? args["id"].trim() : "";
        const relPath = typeof args["path"] === "string" ? args["path"].trim().replace(/^\/+/, "") : "";
        if (!id && !relPath) return "Error: id or path is required for file update";
        const existing = id ? await db.getArchiveFile(id) : await db.getArchiveFileByRelativePath(relPath);
        if (!existing || existing.deleted_at) return `Archive file not found: ${id || relPath}`;
        if (typeof db.updateArchiveFileMeta !== "function") {
          return "Error: updateArchiveFileMeta is not supported by this store";
        }
        const beforeEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(db, existing);
        const tags = args["tags"] !== undefined ? normalizeArchiveTags(args["tags"]) : undefined;
        const metadata = args["metadata"] !== undefined ? normalizeArchiveMetadata(args["metadata"]) : undefined;
        const updated = await db.updateArchiveFileMeta(existing.id, {
          title: typeof args["title"] === "string" ? args["title"] : undefined,
          source_ref: typeof args["source_ref"] === "string" ? args["source_ref"] : undefined,
          tags,
          metadata,
          sync_policy: syncPolicy,
        });
        if (!updated) return `Archive file not found: ${id || relPath}`;
        const moveRes = await handleArchiveMoveOrPolicyChange(db, workspace, existing, updated, {
          beforeEffectivePolicy,
          actor: "mcp",
        }).catch(() => ({ refreshed_documents: [], sync_result: undefined }));
        const syncSuffix = moveRes.sync_result ? `, sync=${moveRes.sync_result.action}` : "";
        return `Updated archive file [${updated.id}] ${updated.relative_path} (sync_policy=${updated.sync_policy ?? "inherit"}${syncSuffix})`;
      }

      return "Error: target_type must be file or folder";
    },
  );

  reg(
    {
      name: "archive_patch",
      description:
        "Apply atomic text edits (replace, replace_lines, append, prepend, insert_after) to a text-editable archive file.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Archive file ID" },
          path: { type: "string", description: "Archive relative_path (alternative to id)" },
          edits: {
            type: "array",
            description: "Atomic text edit operations",
            items: { type: "object" },
          },
          expected_sha256: { type: "string", description: "Optimistic lock expected sha256" },
          dry_run: { type: "boolean", description: "Preview patch without persisting" },
          sync: { type: "string", enum: ["auto", "now", "skip"], default: "auto" },
        },
        required: ["edits"],
      },
    },
    async (args, db, storage) => {
      if (!db) return "Error: database not connected";
      const id = typeof args["id"] === "string" ? args["id"].trim() : "";
      const relPath = typeof args["path"] === "string" ? args["path"].trim() : "";
      if (!id && !relPath) return "Error: id or path is required";
      const syncMode = parseArchiveSyncTriggerMode(args["sync"]);
      const file = id ? await db.getArchiveFile(id) : await db.getArchiveFileByRelativePath(relPath);
      if (!file || file.deleted_at) return `Archive file not found: ${id || relPath}`;
      if (!isTextEditableKind(file.kind)) {
        return `Error: archive file kind "${file.kind}" is not text-patchable`;
      }
      const expectedSha = typeof args["expected_sha256"] === "string" ? args["expected_sha256"].trim() : "";
      if (expectedSha && file.sha256 !== expectedSha) {
        return `Error: CONTENT_CONFLICT (expected ${expectedSha}, current ${file.sha256})`;
      }
      const edits = Array.isArray(args["edits"]) ? (args["edits"] as TextEdit[]) : [];
      const bytes = await storage().readFullBytes(file);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      let patched;
      try {
        patched = applyTextEdits(text, edits);
      } catch (error) {
        if (error instanceof TextPatchError) {
          return `Error: ${error.code} (${error.status}) - ${error.message}`;
        }
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (args["dry_run"] === true) {
        return `Dry-run OK: ${file.relative_path} (applied_edits=${patched.applied_edits}, changed=${patched.changed}, line_delta=${patched.line_delta})\n---\n${patched.content}`;
      }
      const result = await storage().replaceFileBytes(file, Buffer.from(patched.content, "utf8"));
      let syncNote = "";
      if (patched.changed || syncMode === "now") {
        const sr = await scheduleArchiveSync(db, workspace, result.file, "archive_update", {
          sync: syncMode,
          actor: "mcp",
        });
        syncNote = sr.job_id ? `, sync=${sr.action}(job=${sr.job_id})` : `, sync=${sr.action}`;
      }
      return `Patched archive [${result.file.id}] ${result.file.relative_path} (sha256=${result.file.sha256}, applied_edits=${patched.applied_edits}${syncNote})`;
    },
  );

  reg(
    {
      name: "archive_move",
      description: "Move or rename an archive file or folder.",
      inputSchema: {
        type: "object",
        properties: {
          target_type: { type: "string", enum: ["file", "folder"] },
          id: { type: "string", description: "File ID (when target_type=file)" },
          from_path: { type: "string", description: "Source folder path (when target_type=folder)" },
          to_folder: { type: "string", description: "Destination folder for file" },
          new_filename: { type: "string", description: "New filename for file" },
          to_path: { type: "string", description: "Destination folder path (when target_type=folder)" },
          on_conflict: {
            type: "string",
            enum: ["fail", "merge"],
            default: "fail",
            description: "Conflict policy for folder move (fail or merge)",
          },
        },
        required: ["target_type"],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const targetType = args["target_type"];
      if (targetType === "folder") {
        const fromPath = typeof args["from_path"] === "string" ? args["from_path"] : "";
        const toPath = typeof args["to_path"] === "string" ? args["to_path"] : "";
        if (!fromPath || !toPath) return "Error: from_path and to_path are required";
        const canonicalToPath = validateCanonicalArchiveFolderPath(toPath);
        const rawConflict = typeof args["on_conflict"] === "string" ? args["on_conflict"].trim().toLowerCase() : "fail";
        if (rawConflict !== "fail" && rawConflict !== "merge") {
          return "Error: on_conflict must be fail or merge";
        }
        const fromNorm = normalizeArchiveFolderPath(fromPath);
        const allFilesBefore =
          typeof db.listArchiveFiles === "function"
            ? await db.listArchiveFiles().catch(() => [])
            : [];
        const filesBefore = allFilesBefore.filter(
          (f) => f.folder_path === fromNorm || f.folder_path.startsWith(`${fromNorm}/`),
        );
        const policyBeforeById = new Map<string, Awaited<ReturnType<typeof resolveArchiveEffectiveSyncPolicyFromStore>>>();
        for (const f of filesBefore) {
          policyBeforeById.set(f.id, await resolveArchiveEffectiveSyncPolicyFromStore(db, f));
        }
        const res = await db.moveArchiveFolder(fromPath, canonicalToPath, {
          onConflict: rawConflict as "fail" | "merge",
        });
        for (const beforeFile of filesBefore) {
          const afterFile = await db.getArchiveFile(beforeFile.id).catch(() => null);
          if (!afterFile || afterFile.deleted_at) continue;
          const beforeEffectivePolicy = policyBeforeById.get(beforeFile.id) ?? "manual";
          await handleArchiveMoveOrPolicyChange(db, workspace, beforeFile, afterFile, {
            beforeEffectivePolicy,
            actor: "mcp",
          }).catch(() => undefined);
        }
        return `Moved folder ${res.from_path} -> ${res.to_path} (${res.moved_files} files)`;
      }
      if (targetType === "file") {
        const id = typeof args["id"] === "string" ? args["id"] : "";
        if (!id) return "Error: id is required for file move";
        const existing = await db.getArchiveFile(id);
        if (!existing || existing.deleted_at) return `Archive file not found: ${id}`;
        const beforeEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(db, existing);
        const toFolder =
          typeof args["to_folder"] === "string"
            ? await evaluateArchiveFolderPlacement(db, args["to_folder"], {
                origin: "move",
                allowEmpty: true,
              })
            : existing.folder_path;
        const newFilename =
          typeof args["new_filename"] === "string" ? args["new_filename"] : existing.filename;
        const updated = await db.updateArchiveFileLocation(id, toFolder, newFilename);
        const moveRes = await handleArchiveMoveOrPolicyChange(db, workspace, existing, updated, {
          beforeEffectivePolicy,
          actor: "mcp",
        }).catch(() => ({ refreshed_documents: [], sync_result: undefined }));
        const suffixParts: string[] = [];
        if (moveRes.refreshed_documents.length > 0) {
          suffixParts.push(`refreshed_docs=${moveRes.refreshed_documents.length}`);
        }
        if (moveRes.sync_result) {
          suffixParts.push(`sync=${moveRes.sync_result.action}`);
        }
        const suffix = suffixParts.length > 0 ? ` (${suffixParts.join(", ")})` : "";
        return `Moved file [${updated.id}] to ${updated.relative_path}${suffix}`;
      }
      return "Error: target_type must be file or folder";
    },
  );

  reg(
    {
      name: "archive_delete",
      description: "Delete an archive file or folder (and clean up external storage objects).",
      inputSchema: {
        type: "object",
        properties: {
          target_type: { type: "string", enum: ["file", "folder"] },
          id: { type: "string", description: "File ID (when target_type=file)" },
          path: { type: "string", description: "Folder path (when target_type=folder)" },
          mode: {
            type: "string",
            enum: ["empty", "move_to_parent", "cascade"],
            default: "empty",
          },
          sync: {
            type: "string",
            enum: ["auto", "now", "skip"],
            description: "Wiki delete convergence mode (file delete only)",
          },
        },
        required: ["target_type"],
      },
    },
    async (args, db, storage) => {
      if (!db) return "Error: database not connected";
      const targetType = args["target_type"];
      if (targetType === "file") {
        const id = typeof args["id"] === "string" ? args["id"] : "";
        if (!id) return "Error: id is required";
        const existing = await db.getArchiveFile(id);
        if (!existing || existing.deleted_at) return `Archive file not found: ${id}`;
        const syncMode = parseArchiveSyncTriggerMode(args["sync"]);
        const delRes = await scheduleArchiveDelete(db, storage(), workspace, existing, {
          sync: syncMode,
          actor: "mcp",
        });
        if (delRes.mode === "soft_queued") {
          return `Scheduled archive_delete [${existing.id}] ${existing.relative_path} (job=${delRes.job_id}, linked_documents=${delRes.linked_documents})`;
        }
        return `Deleted archive file [${existing.id}] ${existing.relative_path}`;
      }
      if (targetType === "folder") {
        const folderPath = typeof args["path"] === "string" ? args["path"] : "";
        if (!folderPath) return "Error: path is required";
        const mode = (typeof args["mode"] === "string" ? args["mode"] : "empty") as FolderDeleteMode;
        await validateArchiveFolderEnforceMutation(db, {
          action: "delete",
          path: folderPath,
          deleteMode: mode,
        });
        const res = await storage().deleteFolder(folderPath, mode);
        return `Deleted archive folder ${res.path} (mode=${res.mode}, deleted_files=${res.deleted_files})`;
      }
      return "Error: target_type must be file or folder";
    },
  );

  reg(
    {
      name: "archive_link",
      description: "Link or unlink an archive file to a Wiki document as its source.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["link", "unlink"] },
          document_id: { type: "string", description: "Wiki document ID" },
          archive_file_id: { type: "string", description: "Archive file ID" },
          path: { type: "string", description: "Archive relative_path (alternative to archive_file_id)" },
          relation: { type: "string", default: "manual_link" },
        },
        required: ["action", "document_id"],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const action = args["action"];
      const docId = typeof args["document_id"] === "string" ? args["document_id"].trim() : "";
      if (!docId) return "Error: document_id is required";
      const doc = await db.getDocument(docId);
      if (!doc) return `Document not found: ${docId}`;

      const fileId = typeof args["archive_file_id"] === "string" ? args["archive_file_id"].trim() : "";
      const relPath = typeof args["path"] === "string" ? args["path"].trim().replace(/^\/+/, "") : "";
      const file = fileId
        ? await db.getArchiveFile(fileId)
        : relPath
          ? await db.getArchiveFileByRelativePath(relPath)
          : null;
      if (!file) return `Archive file not found: ${fileId || relPath}`;

      if (action === "link") {
        const relation = typeof args["relation"] === "string" && args["relation"].trim()
          ? args["relation"].trim()
          : "manual_link";
        await db.linkDocumentArchiveSource(doc.id, file.id, "", relation);
        return `Linked archive [${file.id}] ${file.relative_path} -> wiki [${doc.id}] ${doc.relative_path}`;
      }
      if (action === "unlink") {
        const ok = await db.unlinkDocumentArchiveSource(doc.id, file.id);
        return ok
          ? `Unlinked archive [${file.id}] from wiki [${doc.id}]`
          : `Link not found between archive [${file.id}] and wiki [${doc.id}]`;
      }
      return "Error: action must be link or unlink";
    },
  );

  reg(
    {
      name: "archive_ingest",
      description: "Queue a Wiki ingest job from an existing file in Archives.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Archive file ID" },
          path: { type: "string", description: "Archive relative_path (alternative to id)" },
          source_ref: { type: "string", description: "Optional source reference label" },
        },
        required: [],
      },
    },
    async (args, db) => {
      if (!db) return "Error: database not connected";
      const id = typeof args["id"] === "string" ? args["id"].trim() : "";
      const relPath = typeof args["path"] === "string" ? args["path"].trim().replace(/^\/+/, "") : "";
      if (!id && !relPath) return "Error: id or path is required";
      const file = id ? await db.getArchiveFile(id) : await db.getArchiveFileByRelativePath(relPath);
      if (!file || file.deleted_at) return `Archive file not found: ${id || relPath}`;
      const ext = path.extname(file.filename).toLowerCase();
      if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) {
        return `Error: unsupported file extension for ingest: ${ext || "(none)"}`;
      }
      const sourceRef =
        typeof args["source_ref"] === "string" && args["source_ref"].trim()
          ? args["source_ref"].trim()
          : `archive:${file.relative_path}`;
      const job: IngestJob = {
        id: "",
        parent_job_id: "",
        input_type: "upload",
        source_path: file.relative_path,
        source_ref: sourceRef,
        archive_file_id: file.id,
        status: "queued",
        retries: 0,
        max_retries: 3,
        error: "",
        error_code: "",
        error_message: "",
        missing_dependency: "",
        remediation: "",
        result_summary: "",
        created_at: "",
        updated_at: "",
      };
      await db.createIngestJob(job);
      await recordRulesSnapshot(db, job.id, workspace);
      logIngestJob(db, job, "queued", "mcp");
      return `Queued ingest job [${job.id}] from archive [${file.id}] ${file.relative_path}`;
    },
  );

  reg(
    {
      name: "archive_batch",
      description:
        "Batch archive operations: get, move, delete, ingest, link, or unlink multiple archive files.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "move", "delete", "ingest", "link", "unlink"] },
          ids: { type: "array", items: { type: "string" } },
          paths: { type: "array", items: { type: "string" } },
          items: { type: "array", items: { type: "object" } },
          dry_run: { type: "boolean", default: false },
          include_text: { type: "boolean", default: false },
        },
        required: ["action"],
      },
    },
    async (args, db, storage) => {
      if (!db) return "Error: database not connected";
      const action = typeof args["action"] === "string" ? args["action"].trim() : "";
      const ids = Array.isArray(args["ids"]) ? (args["ids"] as unknown[]).map((v) => String(v).trim()).filter(Boolean) : [];
      const paths = Array.isArray(args["paths"]) ? (args["paths"] as unknown[]).map((v) => String(v).trim()).filter(Boolean) : [];
      const items = Array.isArray(args["items"]) ? (args["items"] as Array<Record<string, unknown>>) : [];

      switch (action) {
        case "get": {
          const found: string[] = [];
          const includeText = args["include_text"] === true;
          for (const id of ids) {
            const f = await db.getArchiveFile(id);
            if (f) found.push(`- [${f.id}] ${f.relative_path} (${f.size}B)`);
          }
          for (const p of paths) {
            const f = await db.getArchiveFileByRelativePath(p.replace(/^\/+/, ""));
            if (f) {
              let extra = "";
              if (includeText && isTextEditableKind(f.kind) && f.size <= MAX_MCP_TEXT_READ_BYTES) {
                extra = `\n${new TextDecoder().decode(await storage().readFullBytes(f))}`;
              }
              found.push(`- [${f.id}] ${f.relative_path} (${f.size}B)${extra}`);
            }
          }
          return `Archive batch get (${found.length}):\n${found.join("\n")}`;
        }
        case "move": {
          if (items.length === 0) return "Error: items is required for move";
          const dryRun = args["dry_run"] === true;
          const planned: Array<{
            file: ArchiveFile;
            nextFolder: string;
            nextFilename: string;
            nextRel: string;
          }> = [];
          for (const item of items) {
            const id = typeof item["id"] === "string" ? item["id"].trim() : "";
            const rel = typeof item["path"] === "string" ? item["path"].trim().replace(/^\/+/, "") : "";
            const f = id ? await db.getArchiveFile(id) : rel ? await db.getArchiveFileByRelativePath(rel) : null;
            if (!f) return `Error: archive file not found (${id || rel})`;
            const nextFolder =
              typeof item["folder_path"] === "string"
                ? validateCanonicalArchiveFolderPath(item["folder_path"], { allowEmpty: true })
                : f.folder_path;
            const nextFilename =
              typeof item["filename"] === "string" ? validateArchiveFilename(item["filename"]) : f.filename;
            planned.push({
              file: f,
              nextFolder,
              nextFilename,
              nextRel: buildArchiveRelativePath(nextFolder, nextFilename),
            });
          }
          if (dryRun) return `Dry-run OK: ${planned.length} file(s) ready to move`;
          for (const p of planned) {
            const beforeEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(db, p.file);
            const updated = await db.updateArchiveFileLocation(p.file.id, p.nextFolder, p.nextFilename);
            await handleArchiveMoveOrPolicyChange(db, workspace, p.file, updated, {
              beforeEffectivePolicy,
              actor: "mcp",
            }).catch(() => undefined);
          }
          return `Moved ${planned.length} archive file(s)`;
        }
        case "delete": {
          let deleted = 0;
          for (const id of ids) {
            if (await storage().deleteFile(id)) deleted += 1;
          }
          for (const p of paths) {
            const f = await db.getArchiveFileByRelativePath(p.replace(/^\/+/, ""));
            if (f && (await storage().deleteFile(f.id))) deleted += 1;
          }
          return `Deleted ${deleted} archive file(s)`;
        }
        case "ingest": {
          let queued = 0;
          const allTargets = [
            ...(await Promise.all(ids.map((id) => db.getArchiveFile(id)))),
            ...(await Promise.all(paths.map((p) => db.getArchiveFileByRelativePath(p.replace(/^\/+/, ""))))),
          ];
          for (const f of allTargets) {
            if (!f) continue;
            const ext = path.extname(f.filename).toLowerCase();
            if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) continue;
            const job: IngestJob = {
              id: "",
              parent_job_id: "",
              input_type: "upload",
              source_path: f.relative_path,
              source_ref: `archive:${f.relative_path}`,
              archive_file_id: f.id,
              status: "queued",
              retries: 0,
              max_retries: 3,
              error: "",
              error_code: "",
              error_message: "",
              missing_dependency: "",
              remediation: "",
              result_summary: "",
              created_at: "",
              updated_at: "",
            };
            await db.createIngestJob(job);
            await recordRulesSnapshot(db, job.id, workspace);
            logIngestJob(db, job, "queued", "mcp");
            queued += 1;
          }
          return `Queued ${queued} ingest job(s)`;
        }
        case "link":
        case "unlink": {
          let processed = 0;
          for (const item of items) {
            const docId = typeof item["document_id"] === "string" ? item["document_id"].trim() : "";
            const afId = typeof item["archive_file_id"] === "string" ? item["archive_file_id"].trim() : "";
            const rel = typeof item["path"] === "string" ? item["path"].trim().replace(/^\/+/, "") : "";
            if (!docId) continue;
            const file = afId ? await db.getArchiveFile(afId) : rel ? await db.getArchiveFileByRelativePath(rel) : null;
            if (!file) continue;
            if (action === "link") {
              await db.linkDocumentArchiveSource(docId, file.id, "", typeof item["relation"] === "string" ? item["relation"] : "manual_link");
              processed += 1;
            } else {
              if (await db.unlinkDocumentArchiveSource(docId, file.id)) processed += 1;
            }
          }
          return `${action === "link" ? "Linked" : "Unlinked"} ${processed} pair(s)`;
        }
        default:
          return `Error: unsupported archive_batch action: ${action}`;
      }
    },
  );
}
