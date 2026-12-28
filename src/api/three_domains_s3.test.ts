import { randomUUID } from "node:crypto";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  handleArchiveMoveOrPolicyChange,
  scheduleArchiveDelete,
  scheduleArchiveSync,
} from "../archive/sync_scheduler.js";
import { ensurePersonalSpaceForUser } from "../auth/provision.js";
import { executeWikiBatch } from "../engine/wiki_batch.js";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type {
  ActivityLog,
  ArchiveFile,
  ArchiveFolder,
  ArchiveLinkedDocument,
  Document,
  IngestJob,
  MirrorItem,
  MirrorLink,
  MirrorLinkTargetType,
  ReferenceEntryView,
  ReverseMirrorLinkSummary,
  Space,
  UserRecord,
  WikiFolderWithCounts,
} from "../store/types.js";

function sampleFlowSpec() {
  return {
    meta: { title: "订单结算主流程", subtitle: "从下单到结算", width: 1600, height: 600 },
    lanes: [{ id: "lane_main", label: "交易主干", x: 40, y: 80, w: 1500, h: 460 }],
    services: [{ id: "svc_order", name: "order-service", desc: "订单核心服务", nodes: ["n1", "n2"] }],
    nodes: [
      {
        id: "n1",
        entity: "OrderCreate",
        name: "订单创建",
        kind: "process",
        lane: "lane_main",
        x: 100,
        y: 160,
        w: 220,
        h: 92,
      },
      {
        id: "n2",
        entity: "PayConfirm",
        name: "支付确认",
        kind: "process",
        lane: "lane_main",
        x: 460,
        y: 160,
        w: 220,
        h: 92,
      },
    ],
    edges: [{ id: "e1", from: "n1", to: "n2", label: "支付回调" }],
    configs: {},
    concepts: [],
  };
}

function createS3MockStore() {
  const spaces = new Map<string, Space>([
    [
      "default",
      {
        id: "default",
        name: "Default",
        description: "",
        kind: "shared",
        visibility: "private",
        allow_public: false,
        owner_user_id: null,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "legacy",
        open_auto_folder_domains: null,
        ingest_review_mode: "skip",
        archive_default_sync_policy: "manual",
        doc_language: "zh",
        mirror_enabled: true,
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: 0,
        archived_at: "",
        created_at: "2026-12-01 00:00:00",
        updated_at: "2026-12-01 00:00:00",
      },
    ],
    [
      "shared-pub",
      {
        id: "shared-pub",
        name: "Shared",
        description: "",
        kind: "shared",
        visibility: "private",
        allow_public: false,
        owner_user_id: null,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "legacy",
        open_auto_folder_domains: null,
        ingest_review_mode: "skip",
        archive_default_sync_policy: "manual",
        doc_language: "zh",
        mirror_enabled: false,
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: 1,
        archived_at: "",
        created_at: "2026-12-01 00:00:00",
        updated_at: "2026-12-01 00:00:00",
      },
    ],
  ]);

  const docs = new Map<string, Document>();
  const wikiFolders = new Map<string, WikiFolderWithCounts>();
  const refEntries = new Map<string, ReferenceEntryView[]>();
  const docRefs = new Map<string, Array<{ source_id: string; target_id: string; ref_type: string }>>();
  const archiveFolders = new Map<string, ArchiveFolder>();
  const archiveFiles = new Map<string, ArchiveFile>();
  const archiveBytes = new Map<string, Uint8Array>();
  const docArchiveLinks: Array<{ document_id: string; archive_file_id: string; relation: string; created_at: string }> = [];
  const mirrorItems = new Map<string, MirrorItem>();
  const mirrorLinks: MirrorLink[] = [];
  const jobs: IngestJob[] = [];
  const activityLogs: ActivityLog[] = [];

  const makeScoped = (spaceId: string): Store => {
    const store = {
      spaceId,
      forSpace: (nextId: string) => makeScoped(nextId),
      getSpace: async (id: string) => spaces.get(id) ?? null,
      listSpaces: async () => [...spaces.values()],
      createSpace: async (input: { id: string; name: string; structure_policy_mode?: string; [k: string]: unknown }) => {
        const created: Space = {
          id: input.id,
          name: input.name,
          description: String(input.description ?? ""),
          kind: (input.kind as "private" | "shared") ?? "private",
          visibility: (input.visibility as "private" | "public_readonly") ?? "private",
          allow_public: Boolean(input.allow_public),
          owner_user_id: (input.owner_user_id as string | null) ?? null,
          purpose: String(input.purpose ?? ""),
          rules: String(input.rules ?? ""),
          prompts_step_appends: "",
          rules_supplement: "",
          structure_policy_mode: String(input.structure_policy_mode ?? ""),
          open_auto_folder_domains: null,
          ingest_review_mode: String(input.ingest_review_mode ?? ""),
          archive_default_sync_policy: "",
          doc_language: "",
          mirror_enabled: Boolean(input.mirror_enabled),
          storage_config: {},
          redaction_terms: [],
          notify_policy: "full",
          sort_order: 0,
          archived_at: "",
          created_at: "2026-12-12 00:00:00",
          updated_at: "2026-12-12 00:00:00",
        };
        spaces.set(created.id, created);
        return created;
      },
      getConfig: async () => "",
      getAllConfig: async () => ({}),
      setConfig: async () => undefined,
      createActivityLog: async (log: ActivityLog) => {
        activityLogs.push(log);
      },

      // Documents
      getDocument: async (id: string) => {
        const d = docs.get(id);
        return d && (d.space_id ?? "default") === spaceId && !d.deleted_at ? d : null;
      },
      getDocumentByRelativePath: async (rel: string) => {
        for (const d of docs.values()) {
          if ((d.space_id ?? "default") === spaceId && !d.deleted_at && d.relative_path === rel) return d;
        }
        return null;
      },
      listDocuments: async () =>
        [...docs.values()].filter((d) => (d.space_id ?? "default") === spaceId && !d.deleted_at),
      listDocumentsFiltered: async () =>
        [...docs.values()].filter((d) => (d.space_id ?? "default") === spaceId && !d.deleted_at),
      listDocumentsWithContent: async () =>
        [...docs.values()].filter((d) => (d.space_id ?? "default") === spaceId && !d.deleted_at),
      applyChangeSet: async (_cs, writes) => {
        for (const w of writes) {
          if (!w.document) {
            const target = [...docs.values()].find(
              (d) => (d.space_id ?? "default") === spaceId && d.relative_path === w.relative_path && !d.deleted_at,
            );
            if (target) {
              target.deleted_at = "2026-12-12 00:00:00";
            }
          } else {
            const id = w.document.id || randomUUID();
            const saved: Document = {
              ...w.document,
              id,
              space_id: spaceId,
              version: (docs.get(id)?.version ?? 0) + 1,
            };
            docs.set(id, saved);
            docRefs.set(
              id,
              w.refs.map((r) => ({ source_id: r.source_id, target_id: r.target_id, ref_type: r.ref_type })),
            );
          }
        }
      },
      listReferenceEntries: async (docId: string) => refEntries.get(docId) ?? [],
      replaceReferenceEntriesInTx: async (docId: string, entries) => {
        refEntries.set(
          docId,
          entries.map((e) => ({
            kind: e.kind,
            rawText: e.rawText,
            targetDocumentId: e.targetDocumentId,
            annotation: e.annotation,
            position: e.position,
            targetTitle: "",
            targetPath: "",
            targetFilename: "",
          })),
        );
      },
      replaceReferencesInTx: async (docId: string, edges: Array<{ source_id: string; target_id: string; ref_type: string }>) => {
        docRefs.set(
          docId,
          edges.map((e) => ({ source_id: e.source_id, target_id: e.target_id, ref_type: e.ref_type })),
        );
      },

      // Folders
      listFolders: async () => [...wikiFolders.values()],
      getFolder: async (p: string) => wikiFolders.get(p) ?? null,

      // Archives
      listArchiveFolders: async () => [...archiveFolders.values()],
      getArchiveFolder: async (p: string) => archiveFolders.get(p) ?? null,
      createArchiveFolder: async (input: { path: string; display_name?: string; description?: string; sync_policy?: string }) => {
        const folder: ArchiveFolder = {
          space_id: spaceId,
          path: input.path,
          display_name: input.display_name ?? input.path,
          description: input.description ?? "",
          sort_order: 0,
          sync_policy: (input.sync_policy as ArchiveFolder["sync_policy"]) ?? "inherit",
          created_at: "2026-12-12 00:00:00",
          updated_at: "2026-12-12 00:00:00",
        };
        archiveFolders.set(input.path, folder);
        return folder;
      },
      listArchiveFiles: async () =>
        [...archiveFiles.values()].filter((f) => (f.space_id ?? "default") === spaceId && !f.deleted_at),
      getArchiveFile: async (id: string) => {
        const f = archiveFiles.get(id);
        return f && (f.space_id ?? "default") === spaceId ? f : null;
      },
      getArchiveFileByRelativePath: async (rel: string) => {
        for (const f of archiveFiles.values()) {
          if ((f.space_id ?? "default") === spaceId && !f.deleted_at && f.relative_path === rel) return f;
        }
        return null;
      },
      createArchiveFile: async (file: ArchiveFile, inlineBytes: Uint8Array | null) => {
        const id = file.id || randomUUID();
        const saved: ArchiveFile = {
          ...file,
          id,
          space_id: spaceId,
          relative_path: file.folder_path ? `${file.folder_path}/${file.filename}` : file.filename,
          created_at: file.created_at || "2026-12-12 00:00:00",
          updated_at: "2026-12-12 00:00:00",
        };
        archiveFiles.set(id, saved);
        if (inlineBytes) archiveBytes.set(id, inlineBytes);
        return saved;
      },
      updateArchiveFileLocation: async (id: string, folderPath: string, filename: string) => {
        const f = archiveFiles.get(id)!;
        const updated: ArchiveFile = {
          ...f,
          folder_path: folderPath,
          filename,
          relative_path: folderPath ? `${folderPath}/${filename}` : filename,
          updated_at: "2026-12-12 01:00:00",
        };
        archiveFiles.set(id, updated);
        return updated;
      },
      updateArchiveFileSyncState: async (id: string, patch) => {
        const f = archiveFiles.get(id);
        if (!f) return null;
        const updated: ArchiveFile = {
          ...f,
          ...(patch.sync_status !== undefined ? { sync_status: patch.sync_status } : {}),
          ...(patch.ingested_sha256 !== undefined ? { ingested_sha256: patch.ingested_sha256 } : {}),
          ...(patch.ingest_job_id !== undefined ? { ingest_job_id: patch.ingest_job_id } : {}),
        };
        archiveFiles.set(id, updated);
        return updated;
      },
      softDeleteArchiveFile: async (id: string) => {
        const f = archiveFiles.get(id);
        if (!f) return null;
        f.deleted_at = "2026-12-12 01:00:00";
        return f;
      },
      deleteArchiveFile: async (id: string) => {
        const f = archiveFiles.get(id) ?? null;
        archiveFiles.delete(id);
        for (let i = mirrorLinks.length - 1; i >= 0; i -= 1) {
          if (mirrorLinks[i]!.target_type === "archive_file" && mirrorLinks[i]!.target_id === id) {
            mirrorLinks.splice(i, 1);
          }
        }
        return f;
      },
      listDocumentArchiveSources: async (docId: string) =>
        docArchiveLinks
          .filter((l) => l.document_id === docId)
          .map((l) => {
            const f = archiveFiles.get(l.archive_file_id);
            if (!f || f.deleted_at) return null;
            return {
              id: f.id,
              filename: f.filename,
              folder_path: f.folder_path,
              relative_path: f.relative_path,
              kind: f.kind,
              media_type: f.media_type,
              size: f.size,
              origin: f.origin,
              relation: l.relation,
              sync_status: f.sync_status ?? "untracked",
              updated_at: f.updated_at,
              created_at: l.created_at,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x)),
      listArchiveFileDocuments: async (archiveFileId: string): Promise<ArchiveLinkedDocument[]> =>
        docArchiveLinks
          .filter((l) => l.archive_file_id === archiveFileId)
          .map((l) => {
            const d = docs.get(l.document_id);
            if (!d || d.deleted_at) return null;
            return {
              document_id: d.id,
              title: d.title,
              relative_path: d.relative_path,
              page_type: d.page_type ?? "",
              relation: l.relation,
              created_at: l.created_at,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x)),

      // Jobs
      createIngestJob: async (job: IngestJob) => {
        job.id = job.id || randomUUID();
        jobs.push({ ...job });
      },
      insertIngestJobEvent: async () => undefined,

      // Mirror
      listMirrorFolders: async () => [],
      createMirrorFolder: async (category: string, folderPath: string) => ({
        id: randomUUID(),
        space_id: spaceId,
        category: category as MirrorItem["category"],
        path: folderPath,
        display_name: folderPath,
        description: "",
        sort_order: 0,
        created_at: "",
        updated_at: "",
      }),
      listMirrorItems: async () =>
        [...mirrorItems.values()].filter((m) => m.space_id === spaceId && !m.deleted_at),
      getMirrorItem: async (id: string) => {
        const m = mirrorItems.get(id);
        return m && m.space_id === spaceId && !m.deleted_at ? m : null;
      },
      getMirrorItemBySlug: async (category: string, slug: string) => {
        for (const m of mirrorItems.values()) {
          if (m.space_id === spaceId && !m.deleted_at && m.category === category && m.slug === slug) return m;
        }
        return null;
      },
      createMirrorItem: async (input: {
        category: MirrorItem["category"];
        folder_path?: string;
        slug: string;
        title: string;
        [k: string]: unknown;
      }) => {
        const item: MirrorItem = {
          id: randomUUID(),
          space_id: spaceId,
          category: input.category,
          folder_path: input.folder_path ?? "",
          slug: input.slug,
          title: input.title,
          subtitle: String(input.subtitle ?? ""),
          plain: String(input.plain ?? ""),
          aliases: [],
          source_ref: String(input.source_ref ?? ""),
          status: (input.status as MirrorItem["status"]) ?? "verified",
          verified_at: String(input.verified_at ?? ""),
          tags: (input.tags as string[]) ?? [],
          parent_flow_id: null,
          sort_order: 0,
          payload: (input.payload as Record<string, unknown>) ?? {},
          markdown_body: String(input.markdown_body ?? ""),
          version: 1,
          created_at: "2026-12-12 00:00:00",
          updated_at: "2026-12-12 00:00:00",
        };
        mirrorItems.set(item.id, item);
        return item;
      },
      updateMirrorItem: async (id: string, patch: Record<string, unknown>) => {
        const existing = mirrorItems.get(id);
        if (!existing) return null;
        const updated: MirrorItem = { ...existing, ...patch, version: existing.version + 1 } as MirrorItem;
        mirrorItems.set(id, updated);
        return updated;
      },
      createMirrorLink: async (input: {
        source_item_id: string;
        target_type: MirrorLinkTargetType;
        target_id: string;
        relation?: string;
        meta?: Record<string, unknown>;
      }) => {
        const rel = input.relation || "references";
        const existing = mirrorLinks.find(
          (l) =>
            l.space_id === spaceId &&
            l.source_item_id === input.source_item_id &&
            l.target_type === input.target_type &&
            l.target_id === input.target_id &&
            l.relation === rel &&
            !l.auto_derived,
        );
        if (existing) return existing;
        const link: MirrorLink = {
          id: randomUUID(),
          space_id: spaceId,
          source_item_id: input.source_item_id,
          target_type: input.target_type,
          target_id: input.target_id,
          relation: rel,
          auto_derived: false,
          meta: input.meta ?? {},
          created_at: "2026-12-12 00:00:00",
        };
        mirrorLinks.push(link);
        return link;
      },
      syncAutoMirrorLinks: async (sourceItemId: string, links: Array<{ target_type: MirrorLinkTargetType; target_id: string; relation: string; meta?: Record<string, unknown> }>) => {
        for (let i = mirrorLinks.length - 1; i >= 0; i -= 1) {
          const l = mirrorLinks[i]!;
          if (
            l.space_id === spaceId &&
            l.source_item_id === sourceItemId &&
            l.auto_derived &&
            l.meta?.note !== "auto:wikilink" &&
            l.meta?.source !== "flow_import"
          ) {
            mirrorLinks.splice(i, 1);
          }
        }
        for (const l of links) {
          mirrorLinks.push({
            id: randomUUID(),
            space_id: spaceId,
            source_item_id: sourceItemId,
            target_type: l.target_type,
            target_id: l.target_id,
            relation: l.relation,
            auto_derived: true,
            meta: l.meta ?? {},
            created_at: "2026-12-12 00:00:00",
          });
        }
      },
      syncWikiDocumentBlueprintLinks: async (
        docId: string,
        sourceItemIds: string[],
        opts?: { relation?: string; note?: string },
      ) => {
        const rel = opts?.relation ?? "documented_by";
        const note = opts?.note ?? "auto:wikilink";
        const desired = new Set(sourceItemIds);
        let removed = 0;
        for (let i = mirrorLinks.length - 1; i >= 0; i -= 1) {
          const l = mirrorLinks[i]!;
          if (
            l.space_id === spaceId &&
            l.target_type === "wiki_document" &&
            l.target_id === docId &&
            l.auto_derived &&
            l.meta?.note === note &&
            !desired.has(l.source_item_id)
          ) {
            mirrorLinks.splice(i, 1);
            removed += 1;
          }
        }
        let added = 0;
        for (const srcId of desired) {
          const exists = mirrorLinks.some(
            (l) =>
              l.space_id === spaceId &&
              l.source_item_id === srcId &&
              l.target_type === "wiki_document" &&
              l.target_id === docId &&
              l.relation === rel,
          );
          if (!exists) {
            mirrorLinks.push({
              id: randomUUID(),
              space_id: spaceId,
              source_item_id: srcId,
              target_type: "wiki_document",
              target_id: docId,
              relation: rel,
              auto_derived: true,
              meta: { source: "wikilink", note },
              created_at: "2026-12-12 00:00:00",
            });
            added += 1;
          }
        }
        return { added, removed };
      },
      listMirrorLinksByTarget: async (
        targetType: MirrorLinkTargetType,
        targetId: string,
      ): Promise<ReverseMirrorLinkSummary[]> =>
        mirrorLinks
          .filter((l) => l.space_id === spaceId && l.target_type === targetType && l.target_id === targetId)
          .map((l) => {
            const m = mirrorItems.get(l.source_item_id);
            if (!m || m.deleted_at) return null;
            return {
              link_id: l.id,
              item_id: m.id,
              category: m.category,
              slug: m.slug,
              title: m.title,
              status: m.status,
              relation: l.relation,
              auto_derived: l.auto_derived,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x)),
      deleteMirrorLinksForTarget: async (targetType: MirrorLinkTargetType, targetId: string) => {
        let count = 0;
        for (let i = mirrorLinks.length - 1; i >= 0; i -= 1) {
          const l = mirrorLinks[i]!;
          if (l.space_id === spaceId && l.target_type === targetType && l.target_id === targetId) {
            mirrorLinks.splice(i, 1);
            count += 1;
          }
        }
        return count;
      },
      close: async () => undefined,
    } as unknown as Store;
    return store;
  };

  return {
    store: makeScoped("default"),
    spaces,
    docs,
    wikiFolders,
    refEntries,
    docRefs,
    archiveFolders,
    archiveFiles,
    docArchiveLinks,
    mirrorItems,
    mirrorLinks,
    jobs,
    activityLogs,
  };
}

describe("S3 API & scheduler three-domain synergy", () => {
  const token = "test-admin-token";
  const authHeader = { Authorization: `Bearer ${token}` };

  it("auto-syncs [[blueprint:...]] links on Wiki create/update/batch, preserves manual links, returns reverse mirror_links, and cascades on delete", async () => {
    const ctx = createS3MockStore();
    const orderItem = await ctx.store.createMirrorItem!({
      category: "entities",
      folder_path: "trade",
      slug: "order",
      title: "订单主表",
      payload: { kind: "domain", fields: [] },
    });
    const cfgItem = await ctx.store.createMirrorItem!({
      category: "configs",
      folder_path: "trade",
      slug: "timeout",
      title: "超时配置",
      payload: { format: "json", content: "{}" },
    });

    const app = createApp({
      db: ctx.store,
      token,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      statsCollector: null,
    });

    // Create Wiki doc referencing [[blueprint:entities/order]]
    const createRes = await app.request("/api/v1/documents", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "/wiki/trade/checkout/",
        filename: "order-guide.md",
        title: "订单指南",
        content: "# 订单指南\n\n主实体见 [[blueprint:entities/order]]。",
      }),
    });
    expect(createRes.status).toBe(201);
    const createdDoc = (await createRes.json()) as Document;

    // Reverse lineage returned on GET /documents/:id
    const getRes = await app.request(`/api/v1/documents/${createdDoc.id}`, { headers: authHeader });
    expect(getRes.status).toBe(200);
    const docDetail = (await getRes.json()) as Document & { mirror_links: ReverseMirrorLinkSummary[] };
    expect(docDetail.mirror_links).toHaveLength(1);
    expect(docDetail.mirror_links[0]).toMatchObject({
      item_id: orderItem.id,
      category: "entities",
      slug: "order",
      relation: "documented_by",
      auto_derived: true,
    });

    // Add a manual mirror_link to cfgItem -> must NOT be removed when Wiki updates
    const manualLinkRes = await app.request(`/api/v1/mirror/items/${cfgItem.id}/links`, {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        target_type: "wiki_document",
        target_id: createdDoc.id,
        relation: "manual_ref",
      }),
    });
    expect(manualLinkRes.status).toBe(201);

    // Non-existent target is rejected with 404
    const badLinkRes = await app.request(`/api/v1/mirror/items/${cfgItem.id}/links`, {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        target_type: "wiki_document",
        target_id: "nonexistent-doc-id",
      }),
    });
    expect(badLinkRes.status).toBe(404);

    // Update doc content to remove [[blueprint:entities/order]] -> auto link pruned, manual link preserved
    const putRes = await app.request(`/api/v1/documents/${createdDoc.id}/content`, {
      method: "PUT",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# 订单指南\n\n已移除蓝图引用。" }),
    });
    expect(putRes.status).toBe(200);
    const linksAfterUpdate = await ctx.store.listMirrorLinksByTarget!("wiki_document", createdDoc.id);
    expect(linksAfterUpdate).toHaveLength(1);
    expect(linksAfterUpdate[0]?.item_id).toBe(cfgItem.id);
    expect(linksAfterUpdate[0]?.auto_derived).toBe(false);

    // executeWikiBatch also syncs blueprint links
    await executeWikiBatch(ctx.store, {
      ops: [
        {
          op: "replace",
          id: createdDoc.id,
          content: "# 订单指南\n\n重新引用 [[blueprint:entities/order]]。",
        },
      ],
    });
    const linksAfterBatch = await ctx.store.listMirrorLinksByTarget!("wiki_document", createdDoc.id);
    expect(linksAfterBatch.map((l) => l.item_id).sort()).toEqual([cfgItem.id, orderItem.id].sort());

    // Delete doc cascades mirror_links
    const delRes = await app.request(`/api/v1/documents/${createdDoc.id}`, {
      method: "DELETE",
      headers: authHeader,
    });
    expect(delRes.status).toBe(200);
    expect(await ctx.store.listMirrorLinksByTarget!("wiki_document", createdDoc.id)).toEqual([]);
  });

  it("supports import-spec auto_archive & archive_file_id provenance and protects blueprint-linked archives in sync_scheduler", async () => {
    const ctx = createS3MockStore();
    const app = createApp({
      db: ctx.store,
      token,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      statsCollector: null,
    });

    // Missing archive_file_id -> 404
    const badImport = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        spec: sampleFlowSpec(),
        slug: "checkout",
        archive_file_id: "missing-archive-id",
      }),
    });
    expect(badImport.status).toBe(404);

    // auto_archive: true -> stores blueprint/flows/checkout.spec.json and creates sourced_from link
    const okImport = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        spec: sampleFlowSpec(),
        slug: "checkout",
        auto_archive: true,
      }),
    });
    expect(okImport.status).toBe(201);
    const importBody = (await okImport.json()) as { archive_file_id: string; flow_item: MirrorItem };
    expect(importBody.archive_file_id).toBeTruthy();

    const arcRes = await app.request(`/api/v1/archives/files/${importBody.archive_file_id}`, {
      headers: authHeader,
    });
    expect(arcRes.status).toBe(200);
    const arcDetail = (await arcRes.json()) as ArchiveFile & { mirror_links: ReverseMirrorLinkSummary[] };
    expect(arcDetail.relative_path).toBe("blueprint/flows/checkout.spec.json");
    expect(arcDetail.mirror_links).toHaveLength(1);
    expect(arcDetail.mirror_links[0]).toMatchObject({
      item_id: importBody.flow_item.id,
      relation: "sourced_from",
    });

    // Updating a blueprint-linked archive marks mirror_review_required and logs warn activity
    const syncRes = await scheduleArchiveSync(ctx.store, "", arcDetail, "archive_update", {
      sync: "auto",
      actor: "api",
    });
    expect(syncRes.mirror_review_required).toBe(true);
    expect(syncRes.linked_mirror_items?.[0]?.item_id).toBe(importBody.flow_item.id);
    expect(ctx.activityLogs.some((l) => l.action === "archive_update_mirror_review")).toBe(true);

    // Deleting a blueprint-linked archive soft-protects instead of hard-deleting silently
    const hardDeleteSpy = vi.fn(async () => undefined);
    const delRes = await scheduleArchiveDelete(
      ctx.store,
      { deleteFile: hardDeleteSpy },
      "",
      arcDetail,
      { sync: "auto", actor: "api" },
    );
    expect(delRes.mode).toBe("soft_protected");
    expect(delRes.mirror_review_required).toBe(true);
    expect(hardDeleteSpy).not.toHaveBeenCalled();
  });

  it("uses archive_update on manual re-sync, rewrites document_reference_entries on archive move, and reconciles legacy archives", async () => {
    const ctx = createS3MockStore();
    const doc: Document = {
      id: "doc-trade",
      space_id: "default",
      user_id: "u1",
      filename: "settlement.md",
      title: "结算说明",
      path: "/wiki/trade/settlement/",
      relative_path: "wiki/trade/settlement/settlement.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 100,
      document_number: 1,
      status: "ready",
      page_count: 1,
      content: "# 结算说明\n\n来源：archive:inbox/settlement-spec.md",
      tags: [],
      date: "2026-12-01",
      metadata: "{}",
      error_message: "",
      version: 1,
      parser: "md",
      content_hash: "",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
    };
    ctx.docs.set(doc.id, doc);
    ctx.refEntries.set(doc.id, [
      {
        kind: "source",
        rawText: "archive:inbox/settlement-spec.md",
        targetDocumentId: "",
        annotation: "原始规格",
        position: 0,
        targetTitle: "",
        targetPath: "",
        targetFilename: "",
      },
    ]);

    const syncedFile = await ctx.store.createArchiveFile(
      {
        id: "arc-1",
        folder_path: "inbox",
        filename: "settlement-spec.md",
        relative_path: "inbox/settlement-spec.md",
        media_type: "text/markdown",
        kind: "markdown",
        size: 64,
        sha256: "sha-new",
        ingested_sha256: "sha-old",
        sync_status: "dirty",
        storage_backend: "db",
        storage_key: "",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        created_at: "",
        updated_at: "",
      },
      null,
    );
    const freshFile = await ctx.store.createArchiveFile(
      {
        id: "arc-2",
        folder_path: "uploads",
        filename: "fresh.md",
        relative_path: "uploads/fresh.md",
        media_type: "text/markdown",
        kind: "markdown",
        size: 32,
        sha256: "sha-2",
        sync_status: "untracked",
        storage_backend: "db",
        storage_key: "",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        created_at: "",
        updated_at: "",
      },
      null,
    );
    ctx.docArchiveLinks.push({
      document_id: doc.id,
      archive_file_id: syncedFile.id,
      relation: "ingest_source",
      created_at: "2026-12-01 00:00:00",
    });

    const app = createApp({
      db: ctx.store,
      token,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      statsCollector: null,
    });

    // Manual single re-sync for already synced/linked archive -> input_type = archive_update & sync_status = pending
    const resyncRes = await app.request(`/api/v1/archives/files/${syncedFile.id}/ingest`, {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(resyncRes.status).toBe(201);
    const resyncBody = (await resyncRes.json()) as { job: IngestJob; archive_file: ArchiveFile };
    expect(resyncBody.job.input_type).toBe("archive_update");
    expect(resyncBody.archive_file.sync_status).toBe("pending");

    // Bulk ingest mixes linked/synced -> archive_update and fresh -> upload
    const bulkRes = await app.request("/api/v1/archives/files/bulk-ingest", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [syncedFile.id, freshFile.id] }),
    });
    expect(bulkRes.status).toBe(201);
    const bulkBody = (await bulkRes.json()) as { jobs: IngestJob[] };
    expect(bulkBody.jobs.find((j) => j.archive_file_id === syncedFile.id)?.input_type).toBe("archive_update");
    expect(bulkBody.jobs.find((j) => j.archive_file_id === freshFile.id)?.input_type).toBe("upload");

    // reconcile-plan dry_run proposes moving inbox/settlement-spec.md -> trade/settlement/settlement-spec.md
    const dryRes = await app.request("/api/v1/archives/reconcile-plan", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ dry_run: true }),
    });
    expect(dryRes.status).toBe(200);
    const dryPlan = (await dryRes.json()) as {
      planned_count: number;
      items: Array<{ file_id: string; to_folder: string; to_path: string }>;
      skipped: Array<{ file_id: string; reason: string }>;
    };
    expect(dryPlan.planned_count).toBe(1);
    expect(dryPlan.items[0]).toMatchObject({
      file_id: syncedFile.id,
      to_folder: "trade/settlement",
      to_path: "trade/settlement/settlement-spec.md",
    });
    expect(dryPlan.skipped.some((s) => s.file_id === freshFile.id && s.reason === "no_linked_wiki_domain")).toBe(true);

    // reconcile-plan dry_run=false moves file and rewrites BOTH doc.content and document_reference_entries
    const applyRes = await app.request("/api/v1/archives/reconcile-plan", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ dry_run: false }),
    });
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as { moved_count: number; refreshed_documents: string[] };
    expect(applyBody.moved_count).toBe(1);
    expect(applyBody.refreshed_documents).toContain("wiki/trade/settlement/settlement.md");
    expect((await ctx.store.getArchiveFile(syncedFile.id))?.relative_path).toBe("trade/settlement/settlement-spec.md");
    expect(ctx.docs.get(doc.id)?.content).toContain("archive:trade/settlement/settlement-spec.md");
    expect(ctx.refEntries.get(doc.id)?.[0]?.rawText).toBe("archive:trade/settlement/settlement-spec.md");

    // Direct handleArchiveMoveOrPolicyChange preserves doc_references via rebuildReferences
    const peerDoc: Document = {
      ...doc,
      id: "doc-peer",
      filename: "peer.md",
      title: "Peer",
      relative_path: "wiki/trade/settlement/peer.md",
      content: "# Peer\n\n内容",
    };
    ctx.docs.set(peerDoc.id, peerDoc);
    const beforeMoved = (await ctx.store.getArchiveFile(syncedFile.id))!;
    ctx.docs.get(doc.id)!.content = "# 结算说明\n\n见 [[peer]] 与 archive:trade/settlement/settlement-spec.md";
    const afterMoved = await ctx.store.updateArchiveFileLocation(syncedFile.id, "trade/core", "settlement-spec.md");
    await handleArchiveMoveOrPolicyChange(ctx.store, "", beforeMoved, afterMoved, {
      beforeEffectivePolicy: "manual",
    });
    expect(ctx.docRefs.get(doc.id)?.some((r) => r.target_id === peerDoc.id)).toBe(true);
  });

  it("defaults new spaces to structure_policy_mode=enforce (with report/off override) and warns/downgrades cross-space promote links", async () => {
    const ctx = createS3MockStore();
    const app = createApp({
      db: ctx.store,
      token,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      statsCollector: null,
    });

    // POST /api/v1/spaces defaults to enforce; explicit report & off work
    const defRes = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "team-a", name: "Team A" }),
    });
    expect(defRes.status).toBe(201);
    expect(((await defRes.json()) as Space).structure_policy_mode).toBe("enforce");

    const repRes = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "team-b", name: "Team B", structure_policy_mode: "report" }),
    });
    expect(repRes.status).toBe(201);
    expect(((await repRes.json()) as Space).structure_policy_mode).toBe("report");

    const offRes = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "team-c", name: "Team C", structure_policy_mode: "off" }),
    });
    expect(offRes.status).toBe(201);
    expect(((await offRes.json()) as Space).structure_policy_mode).toBe("legacy");

    // ensurePersonalSpaceForUser defaults to enforce
    const user: UserRecord = {
      id: "u-alice",
      username: "alice",
      display_name: "Alice",
      email: "",
      role: "member",
      status: "active",
      default_space_id: "default",
      allow_promote: false,
      session_version: 1,
      has_password: true,
      last_login_at: null,
      created_at: "",
      updated_at: "",
    };
    const provisioned = await ensurePersonalSpaceForUser(ctx.store, user);
    expect(ctx.spaces.get(provisioned.default_space_id)?.structure_policy_mode).toBe("enforce");

    // Promote preview warns on source-space-only links; apply downgrades & preserves last_verified/review_after
    ctx.docs.set("src-doc", {
      id: "src-doc",
      space_id: "default",
      user_id: "u1",
      filename: "exp.md",
      title: "经验总结",
      path: "/wiki/engineering/",
      relative_path: "wiki/engineering/exp.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 120,
      document_number: 2,
      status: "ready",
      page_count: 1,
      content: [
        "---",
        "title: 经验总结",
        "type: experience",
        "last_verified: 2026-12-01",
        "review_after: 2027-03-01",
        "---",
        "# 经验总结",
        "",
        "详见 [[private/only-here|私有页]]。",
      ].join("\n"),
      tags: ["ops"],
      date: "2026-12-01",
      metadata: "{}",
      error_message: "",
      version: 1,
      parser: "md",
      content_hash: "",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
      page_type: "experience",
      last_verified: "2026-12-01",
      review_after: "2027-03-01",
    });

    const previewRes = await app.request("/api/v1/documents/src-doc/promote", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ target_space_id: "shared-pub", mode: "preview" }),
    });
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      link_warnings: Array<{ target: string }>;
      findings: Array<{ type: string }>;
    };
    expect(previewBody.link_warnings).toHaveLength(1);
    expect(previewBody.link_warnings[0]?.target).toBe("private/only-here");
    expect(previewBody.findings.some((f) => f.type === "cross_space_internal_link")).toBe(true);

    const applyRes = await app.request("/api/v1/documents/src-doc/promote", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        target_space_id: "shared-pub",
        mode: "apply",
        downgrade_unresolved_links: true,
      }),
    });
    expect(applyRes.status).toBe(201);
    const promotedBody = (await applyRes.json()) as {
      document: { id: string; last_verified?: string; review_after?: string };
      link_warnings: unknown[];
    };
    expect(promotedBody.link_warnings).toEqual([]);
    expect(promotedBody.document.last_verified).toBe("2026-12-01");
    expect(promotedBody.document.review_after).toBeUndefined();
    const savedTarget = ctx.docs.get(promotedBody.document.id);
    expect(savedTarget?.content).not.toContain("review_after:");
    expect(savedTarget?.content).toContain("私有页");
    expect(savedTarget?.content).not.toContain("[[private/only-here");
  });
});
