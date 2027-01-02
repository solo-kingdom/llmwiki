import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { hashApiKey } from "../dist/api/api_keys.js";
import { createApp } from "../dist/server/app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const webRoot = path.join(repoRoot, "web", "dist");

const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN || "e2e-admin-secret-123";
const WORK_KEY = process.env.E2E_WORK_KEY || "llmwiki_sk_e2e_work_key_9876543210";
const PORT = Number(process.env.PORT || "8899");

// Valid 1x1 transparent PNG
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const workspace = await mkdir(path.join(os.tmpdir(), `llmwiki-e2e-${process.pid}`), { recursive: true })
  .then(() => path.join(os.tmpdir(), `llmwiki-e2e-${process.pid}`));

let cleanedUp = false;
function cleanupSync() {
  if (cleanedUp) return;
  cleanedUp = true;
  try {
    rmSync(workspace, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors on shutdown
  }
}

process.once("exit", cleanupSync);

const archivesRoot = path.join(workspace, "archives");
const workPngRel = "spaces/work/diagrams/work-diagram.png";
await mkdir(path.join(archivesRoot, "spaces", "work", "diagrams"), { recursive: true });
await writeFile(path.join(archivesRoot, workPngRel), PNG_1X1);

const now = "2026-12-01 16:00:00";

const spaces = new Map([
  [
    "personal",
    {
      id: "personal",
      name: "个人空间",
      description: "Private personal notes",
      kind: "private",
      visibility: "private",
      public_wiki: false,
      default_rules_md: "",
      redaction_terms: [],
      notify_policy: "inherit",
      created_at: now,
      updated_at: now,
    },
  ],
  [
    "work",
    {
      id: "work",
      name: "工作空间",
      description: "Private work engineering knowledge",
      kind: "private",
      visibility: "private",
      public_wiki: false,
      default_rules_md: "",
      redaction_terms: ["InternalCodename"],
      notify_policy: "off",
      created_at: now,
      updated_at: now,
    },
  ],
  [
    "common",
    {
      id: "common",
      name: "通用开发",
      description: "Shared engineering conventions",
      kind: "shared",
      visibility: "shared",
      public_wiki: false,
      default_rules_md: "",
      redaction_terms: [],
      notify_policy: "inherit",
      created_at: now,
      updated_at: now,
    },
  ],
]);

const mounts = new Map([
  [
    "work",
    [
      {
        source_space_id: "work",
        target_space_id: "common",
        mode: "ro",
        created_at: now,
      },
    ],
  ],
]);

const docs = new Map([
  [
    "doc-personal-1",
    {
      id: "doc-personal-1",
      space_id: "personal",
      user_id: "",
      filename: "personal-diary.md",
      title: "Personal Diary Note",
      path: "journal",
      relative_path: "journal/personal-diary.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 120,
      document_number: 1,
      status: "indexed",
      page_count: 1,
      content: "# Personal Diary Note\n\nSecret personal reflection: PERSONAL_ONLY_MARKER_991.\n",
      tags: ["journal"],
      date: "2026-12-01",
      metadata: "{}",
      error_message: "",
      version: 1,
      parser: "md",
      content_hash: "h-p1",
      stale_since: "",
      highlights: "",
      created_at: now,
      updated_at: now,
      page_type: "note",
      confidence: "high",
      page_status: "active",
    },
  ],
  [
    "doc-work-1",
    {
      id: "doc-work-1",
      space_id: "work",
      user_id: "",
      filename: "work-architecture.md",
      title: "Work Architecture Notes",
      path: "architecture",
      relative_path: "architecture/work-architecture.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 200,
      document_number: 2,
      status: "indexed",
      page_count: 1,
      content:
        "# Work Architecture Notes\n\nMarker: WORK_ONLY_MARKER_442.\n\nProject InternalCodename uses token sk-live-1234567890abcdef1234567890abcdef in staging.\n",
      tags: ["architecture"],
      date: "2026-12-01",
      metadata: "{}",
      error_message: "",
      version: 1,
      parser: "md",
      content_hash: "h-w1",
      stale_since: "",
      highlights: "",
      created_at: now,
      updated_at: now,
      page_type: "concept",
      confidence: "high",
      page_status: "active",
    },
  ],
  [
    "doc-common-1",
    {
      id: "doc-common-1",
      space_id: "common",
      user_id: "",
      filename: "common-guide.md",
      title: "Common Engineering Guide",
      path: "guides",
      relative_path: "guides/common-guide.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 110,
      document_number: 3,
      status: "indexed",
      page_count: 1,
      content: "# Common Engineering Guide\n\nShared guideline: COMMON_SHARED_MARKER_773.\n",
      tags: ["guide"],
      date: "2026-12-01",
      metadata: "{}",
      error_message: "",
      version: 1,
      parser: "md",
      content_hash: "h-c1",
      stale_since: "",
      highlights: "",
      created_at: now,
      updated_at: now,
      page_type: "concept",
      confidence: "high",
      page_status: "active",
    },
  ],
]);

const archiveFiles = new Map([
  [
    "arch-work-png-1",
    {
      id: "arch-work-png-1",
      space_id: "work",
      filename: "work-diagram.png",
      relative_path: "diagrams/work-diagram.png",
      folder_path: "diagrams",
      media_type: "image/png",
      ext: "png",
      size_bytes: PNG_1X1.length,
      file_size: PNG_1X1.length,
      sha256: createHash("sha256").update(PNG_1X1).digest("hex"),
      storage_path: workPngRel,
      storage_backend: "fs",
      source: "upload",
      source_url: "",
      title: "Work Architecture Diagram",
      summary: "1x1 PNG fixture",
      tags: ["diagram"],
      status: "ready",
      ingest_status: "indexed",
      ingest_job_id: "",
      ingest_error: "",
      created_at: now,
      updated_at: now,
    },
  ],
]);

const configMap = new Map();
const apiKeys = new Map([
  [
    "key-work-1",
    {
      id: "key-work-1",
      name: "Work Agent Key",
      prefix: WORK_KEY.slice(0, 10),
      key_hash: hashApiKey(WORK_KEY),
      scopes: {
        default_space_id: "work",
        spaces: { work: "rw", common: "rw" },
        allow_promote: true,
        mcp: true,
      },
      created_at: now,
      last_used_at: null,
    },
  ],
]);

function toPublicKey(k) {
  const { key_hash: _h, ...rest } = k;
  return rest;
}

function makeScoped(spaceIds) {
  const allowed = new Set(spaceIds);
  const primary = spaceIds[0] || "personal";

  return {
    spaceId: primary,
    forSpace: (sid) => makeScoped([sid]),
    forSpaces: (sids) => makeScoped(sids),
    // Spaces
    listSpaces: async () => [...spaces.values()],
    getSpace: async (id) => spaces.get(id) ?? null,
    createSpace: async (input) => {
      const rec = { ...input, created_at: now, updated_at: now };
      spaces.set(rec.id, rec);
      return rec;
    },
    updateSpace: async (id, patch) => {
      const cur = spaces.get(id);
      if (!cur) return null;
      const next = { ...cur, ...patch, updated_at: now };
      spaces.set(id, next);
      return next;
    },
    deleteSpace: async (id) => spaces.delete(id),
    listSpaceMounts: async (sid) => mounts.get(sid) ?? [],
    listMountedSpaces: async (sid) =>
      (mounts.get(sid) ?? [])
        .map((m) => spaces.get(m.target_space_id))
        .filter(Boolean),
    listAllSpaceMounts: async () => [...mounts.values()].flat(),
    setSpaceMounts: async (sid, nextMounts) => {
      const list = nextMounts.map((m) => ({ ...m, source_space_id: sid, created_at: now }));
      mounts.set(sid, list);
      return list;
    },
    // Config
    getConfig: async (key) => configMap.get(key) ?? "",
    setConfig: async (key, val) => { configMap.set(key, val); },
    getAllConfig: async () => Object.fromEntries(configMap.entries()),
    // API Keys
    createApiKey: async (input) => {
      const rec = { ...input, created_at: now, last_used_at: null };
      apiKeys.set(rec.id, rec);
      return toPublicKey(rec);
    },
    listApiKeys: async () => [...apiKeys.values()].map(toPublicKey),
    countApiKeys: async () => apiKeys.size,
    findApiKeyByHash: async (h) => {
      for (const k of apiKeys.values()) {
        if (k.key_hash === h) return toPublicKey(k);
      }
      return null;
    },
    getApiKeyById: async (id) => {
      const k = apiKeys.get(id);
      return k ? toPublicKey(k) : null;
    },
    updateApiKey: async (id, patch) => {
      const k = apiKeys.get(id);
      if (!k) return null;
      if (patch.name !== undefined) k.name = patch.name;
      if (patch.default_space_id !== undefined) k.default_space_id = patch.default_space_id;
      if (patch.scopes !== undefined) k.scopes = patch.scopes;
      if (patch.legacy_wildcard !== undefined) k.legacy_wildcard = patch.legacy_wildcard;
      return toPublicKey(k);
    },
    touchApiKey: async () => {},
    deleteApiKey: async (id) => apiKeys.delete(id),
    // Documents
    listDocuments: async () => [...docs.values()].filter((d) => allowed.has(d.space_id)),
    listDocumentsFiltered: async (opts = {}) =>
      [...docs.values()].filter((d) => {
        if (!allowed.has(d.space_id)) return false;
        if (!opts.includeArchived && d.archived_at) return false;
        return true;
      }),
    getDocument: async (id) => {
      const d = docs.get(id);
      return d && allowed.has(d.space_id) ? d : null;
    },
    getDocumentByRelativePath: async (rel) => {
      for (const d of docs.values()) {
        if (allowed.has(d.space_id) && d.relative_path === rel) return d;
      }
      return null;
    },
    listFolders: async () => {
      const set = new Set();
      for (const d of docs.values()) {
        if (allowed.has(d.space_id) && d.path) set.add(d.path);
      }
      return [...set].map((p) => ({
        path: p,
        name: p.split("/").pop() || p,
        parent_path: "",
        document_count: 1,
        created_at: now,
        updated_at: now,
      }));
    },
    searchChunks: async (query) => {
      const q = String(query || "").toLowerCase();
      const hits = [];
      for (const d of docs.values()) {
        if (!allowed.has(d.space_id)) continue;
        if (d.title.toLowerCase().includes(q) || d.content.toLowerCase().includes(q)) {
          hits.push({
            id: `chunk-${d.id}`,
            document_id: d.id,
            space_id: d.space_id,
            content: d.content,
            chunk_index: 0,
            score: 0.95,
            title: d.title,
            document_title: d.title,
            path: d.relative_path,
            relative_path: d.relative_path,
            filename: d.filename,
          });
        }
      }
      return hits;
    },
    applyChangeSet: async (cs, writes = []) => {
      const sid = cs?.space_id || primary;
      for (const w of writes) {
        if ((w.op === "create" || w.op === "update" || w.kind === "create" || w.kind === "update") && w.document) {
          const d = { ...w.document, space_id: w.document.space_id || sid, created_at: now, updated_at: now };
          docs.set(d.id, d);
        } else if (w.document) {
          const d = { ...w.document, space_id: w.document.space_id || sid, created_at: now, updated_at: now };
          docs.set(d.id, d);
        }
      }
    },
    listDocumentHistory: async () => [],
    listPageRevisions: async () => [],
    listChangeSets: async () => ({ items: [], total: 0 }),
    listChangeSetRevisions: async () => [],
    listReferenceEntries: async () => [],
    replaceReferenceEntriesInTx: async () => {},
    replaceReferencesInTx: async () => {},
    mergeReferenceEntriesInTx: async () => {},
    storeChunks: async () => {},
    deleteChunks: async () => {},
    listReferencesForDocument: async () => [],
    listBacklinksForDocument: async () => [],
    listDocumentLinks: async () => [],
    listWikiGraphEdges: async () => [],
    listDocumentArchiveSources: async () => [],
    // Archives
    listArchiveFiles: async () => [...archiveFiles.values()].filter((f) => allowed.has(f.space_id)),
    getArchiveFile: async (id) => {
      const f = archiveFiles.get(id);
      return f && allowed.has(f.space_id) ? f : null;
    },
    getArchiveFileByRelativePath: async (rel) => {
      for (const f of archiveFiles.values()) {
        if (allowed.has(f.space_id) && f.relative_path === rel) return f;
      }
      return null;
    },
    getArchiveFileBytes: async (id) => {
      const f = archiveFiles.get(id);
      return f && allowed.has(f.space_id) ? PNG_1X1 : null;
    },
    listArchiveFileDocuments: async () => [],
    listArchiveFolders: async () => [],
    // Misc
    getWorkspace: async () => ({
      id: "ws-1",
      name: "E2E Workspace",
      root_path: workspace,
      rules_md: "",
      created_at: now,
      updated_at: now,
    }),
    countActivityLogs: async () => 0,
    createActivityLog: async () => {},
    listActivityLogs: async () => [],
    listIngestJobs: async () => ({ items: [], total: 0 }),
    listIngestSessions: async () => [],
    listIngestReviews: async () => [],
    listProviders: async () => [],
    listProviderInstances: async () => [],
    listModelsByProvider: async () => [],
    listLlmInstances: async () => [],
    listHarnessAgents: async () => [],
    listChatSessions: async () => [],
    getApiStatsSummary: async () => ({ total_requests: 0, by_endpoint: [] }),
    recordApiRequest: async () => {},
    listIngestSnapshots: async () => [],
    listTags: async () => [],
  };
}

const rootDb = makeScoped(["personal"]);

const app = createApp({
  db: rootDb,
  token: ADMIN_TOKEN,
  workspace,
  webRoot,
  skillsRoot: path.join(repoRoot, "skills"),
  harnessManager: null,
  lockMgr: null,
  mcpServer: null,
  statsCollector: null,
});

const server = serve({
  fetch: app.fetch,
  port: PORT,
  hostname: "127.0.0.1",
}, (info) => {
  console.log(`E2E_READY http://127.0.0.1:${info.port}`);
});

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  cleanupSync();
  try {
    server.close();
  } catch {
    // ignore server close errors on shutdown
  }
  process.exit(exitCode);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));
process.on("uncaughtException", (err) => {
  console.error(err);
  cleanupSync();
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.error(err);
  cleanupSync();
  process.exit(1);
});
