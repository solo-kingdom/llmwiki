import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, Document, GraphEdge, IngestJob, IngestReview, MirrorItemSummary, Space, WikiFolderWithCounts } from "../store/types.js";
import { hashApiKey } from "./api_keys.js";
import type { DashboardResponse } from "./dashboard.js";

function makeDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: "doc-1",
    user_id: "",
    filename: "page.md",
    title: "Page 1",
    path: "/wiki/concepts/page.md",
    relative_path: "wiki/concepts/page.md",
    source_kind: "wiki",
    file_type: "markdown",
    file_size: 100,
    document_number: 1,
    status: "ready",
    page_count: 1,
    content: "",
    tags: [],
    date: "",
    metadata: "",
    error_message: "",
    version: 1,
    parser: "",
    content_hash: "",
    stale_since: "",
    highlights: "",
    created_at: "2026-11-30T10:00:00.000Z",
    updated_at: "2026-11-30T10:00:00.000Z",
    page_type: "concept",
    page_status: "validated",
    confidence: "high",
    review_after: "",
    archived_at: "",
    ...overrides,
  };
}

function makeApp(db: Partial<Store>) {
  return createApp({
    db: db as Store,
    token: "",
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });
}

describe("GET /api/v1/dashboard", () => {
  it("aggregates active stats, filters system/archived pages, and sorts created/updated/overdue", async () => {
    const now = new Date();
    const todayIso = now.toISOString();
    const yesterdayIso = new Date(now.getTime() - 86_400_000).toISOString();
    const twoDaysAgoIso = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    const oldIso = new Date(now.getTime() - 40 * 86_400_000).toISOString();

    const docs: Document[] = [
      makeDoc({
        id: "newest-created",
        title: "最新新建页",
        relative_path: "wiki/concepts/newest.md",
        page_type: "concept",
        page_status: "draft",
        created_at: todayIso,
        updated_at: twoDaysAgoIso,
        review_after: "2020-01-02",
      }),
      makeDoc({
        id: "newest-updated",
        title: "最新更新页",
        relative_path: "wiki/experiences/updated.md",
        page_type: "experience",
        page_status: "validated",
        created_at: oldIso,
        updated_at: todayIso,
        review_after: "2020-01-01",
      }),
      makeDoc({
        id: "archived-doc",
        title: "已归档页",
        relative_path: "wiki/concepts/archived.md",
        archived_at: yesterdayIso,
        created_at: todayIso,
        updated_at: todayIso,
      }),
      makeDoc({
        id: "system-doc",
        title: "模板页",
        relative_path: "wiki/templates/tpl.md",
        created_at: todayIso,
        updated_at: todayIso,
      }),
      makeDoc({
        id: "source-doc",
        source_kind: "source",
        title: "原始来源",
        relative_path: "raw/source.md",
        created_at: todayIso,
        updated_at: todayIso,
      }),
    ];

    const archives: ArchiveFile[] = [
      {
        id: "arch-1",
        folder_path: "notes",
        filename: "spec.pdf",
        title: "架构规范",
        relative_path: "notes/spec.pdf",
        media_type: "application/pdf",
        kind: "pdf",
        size: 2048,
        sha256: "abc",
        storage_backend: "local",
        storage_key: "k1",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        created_at: yesterdayIso,
        updated_at: todayIso,
      },
    ];

    const jobs: IngestJob[] = [
      {
        id: "job-1",
        parent_job_id: "",
        input_type: "text",
        source_path: "notes/a.md",
        source_ref: "",
        status: "running",
        retries: 0,
        max_retries: 3,
        error: "",
        error_code: "",
        error_message: "",
        missing_dependency: "",
        remediation: "",
        result_summary: "",
        created_at: todayIso,
        updated_at: todayIso,
      },
    ];

    const reviews: IngestReview[] = [
      {
        id: "rev-1",
        session_id: "sess-1",
        job_id: "job-1",
        status: "ready_for_review",
        summary: "待确认",
        plan_json: "{}",
        error_message: "",
        created_at: todayIso,
        updated_at: todayIso,
      },
    ];

    const folders: WikiFolderWithCounts[] = [
      {
        path: "concepts",
        display_name: "概念库",
        description: "",
        sort_order: 0,
        created_at: todayIso,
        updated_at: todayIso,
        direct_count: 1,
        total_count: 1,
      },
    ];

    const app = makeApp({
      listDocumentsFiltered: async () => docs,
      listArchiveFiles: async () => archives,
      listChangeSets: async (filter) => ({
        changes: filter.from
          ? []
          : [
              {
                id: "cs-1",
                kind: "ingest",
                job_id: "job-1",
                review_id: "",
                source_blob_id: "",
                archive_file_id: "",
                source_filename: "a.md",
                normalized_content: "",
                summary: "新增概念页",
                rollback_of: "",
                created_at: todayIso,
                page_count: 2,
              },
            ],
        total: filter.from ? 3 : 10,
        limit: filter.limit,
        offset: filter.offset,
        has_more: false,
        counts: { ingest: 3, review_apply: 0, rollback: 0, manual: 0, delete: 0, import: 0 },
      }),
      listIngestJobs: async () => ({
        jobs,
        total: 1,
        counts: { queued: 1, running: 1, succeeded: 4, failed: 2, cancelled: 0 },
      }),
      listIngestReviews: async () => reviews,
      listFolders: async () => folders,
    });

    const res = await app.request("/api/v1/dashboard?days=7&limit=5");
    expect(res.status).toBe(200);
    const body = (await res.json()) as DashboardResponse;

    expect(body.window_days).toBe(7);
    expect(body.summary).toMatchObject({
      wiki_active: 2,
      wiki_archived: 1,
      wiki_draft: 1,
      wiki_validated: 1,
      wiki_deprecated: 0,
      review_overdue: 2,
      archive_files: 1,
      recent_created_pages: 1,
      recent_updated_pages: 2,
      recent_changes: 3,
      jobs_running: 2,
      jobs_failed: 2,
      reviews_pending: 1,
    });
    expect(body.page_types.concept).toBe(1);
    expect(body.page_types.experience).toBe(1);
    expect(body.daily_activity).toHaveLength(7);
    expect(body.daily_activity.at(-1)?.created).toBe(1);
    expect(body.daily_activity.at(-1)?.updated).toBe(1);

    expect(body.recent_created.map((p) => p.id)).toEqual(["newest-created", "newest-updated"]);
    expect(body.recent_updated.map((p) => p.id)).toEqual(["newest-updated", "newest-created"]);
    expect(body.overdue_pages.map((p) => p.id)).toEqual(["newest-updated", "newest-created"]);
    expect(body.recent_changes).toHaveLength(1);
    expect(body.recent_jobs).toHaveLength(1);
    expect(body.recent_archives).toHaveLength(1);
    expect(body.folder_names).toEqual({ concepts: "概念库" });
  });

  it("clamps limit and days and handles empty minimal store", async () => {
    const app = makeApp({
      listDocumentsFiltered: async () => [],
    });

    const resZero = await app.request("/api/v1/dashboard?limit=0&days=0");
    expect(resZero.status).toBe(200);
    const bodyZero = (await resZero.json()) as DashboardResponse;
    expect(bodyZero.window_days).toBe(1);
    expect(bodyZero.daily_activity).toHaveLength(1);
    expect(bodyZero.summary.wiki_active).toBe(0);

    const resMax = await app.request("/api/v1/dashboard?limit=999&days=999");
    expect(resMax.status).toBe(200);
    const bodyMax = (await resMax.json()) as DashboardResponse;
    expect(bodyMax.window_days).toBe(90);
    expect(bodyMax.daily_activity).toHaveLength(90);
  });

  it("aggregates visible space overviews, reuses current space stats, and filters by space permission", async () => {
    const now = new Date();
    const todayIso = now.toISOString();
    const oldIso = new Date(now.getTime() - 40 * 86_400_000).toISOString();

    const makeSpace = (id: string, name: string, kind: "private" | "shared", sortOrder: number): Space => ({
      id,
      name,
      description: `${name} 描述`,
      kind,
      visibility: "private",
      allow_public: false,
      owner_user_id: null,
      purpose: "",
      rules: "",
      prompts_step_appends: "",
      rules_supplement: "",
      structure_policy_mode: "",
      storage_config: {},
      redaction_terms: [],
      notify_policy: "full",
      sort_order: sortOrder,
      archived_at: "",
      created_at: oldIso,
      updated_at: oldIso,
    });

    const spaces: Space[] = [
      makeSpace("default", "个人空间", "private", 1),
      makeSpace("work", "工作空间", "private", 2),
      makeSpace("common", "通用开发", "shared", 3),
    ];

    const docsBySpace: Record<string, Document[]> = {
      default: [
        makeDoc({ id: "def-1", created_at: todayIso, updated_at: todayIso, review_after: "2020-01-01" }),
        makeDoc({ id: "def-tpl", relative_path: "wiki/templates/t.md", created_at: todayIso, updated_at: todayIso }),
      ],
      work: [
        makeDoc({ id: "work-1", created_at: todayIso, updated_at: todayIso }),
        makeDoc({ id: "work-2", created_at: oldIso, updated_at: todayIso }),
      ],
      common: [
        makeDoc({ id: "com-1", created_at: oldIso, updated_at: oldIso }),
      ],
    };

    const archivesBySpace: Record<string, ArchiveFile[]> = {
      default: [],
      work: [
        {
          id: "arch-w1",
          folder_path: "",
          filename: "w.pdf",
          title: "W",
          relative_path: "w.pdf",
          media_type: "application/pdf",
          kind: "pdf",
          size: 128,
          sha256: "h1",
          storage_backend: "local",
          storage_key: "k1",
          origin: "upload",
          source_ref: "",
          ingest_job_id: "",
          created_at: todayIso,
          updated_at: todayIso,
        },
      ],
      common: [],
    };

    const jobsCountsBySpace: Record<string, Record<string, number>> = {
      default: { queued: 0, running: 1, succeeded: 0, failed: 0, cancelled: 0 },
      work: { queued: 1, running: 1, succeeded: 0, failed: 2, cancelled: 0 },
      common: { queued: 0, running: 0, succeeded: 3, failed: 0, cancelled: 0 },
    };

    const reviewsBySpace: Record<string, IngestReview[]> = {
      default: [],
      work: [
        {
          id: "rev-w1",
          session_id: "s1",
          job_id: "j1",
          status: "ready_for_review",
          summary: "待审",
          plan_json: "{}",
          error_message: "",
          created_at: todayIso,
          updated_at: todayIso,
        },
      ],
      common: [],
    };

    const scopedKeyRaw = "llmwiki_sk_test_dashboard_scoped_key_001";
    const scopedKeyHash = hashApiKey(scopedKeyRaw);

    const forSpaceCalls: string[] = [];
    const buildSpaceStore = (sid: string): Store =>
      ({
        spaceId: sid,
        listSpaces: async () => spaces,
        listDocumentsFiltered: async () => docsBySpace[sid] ?? [],
        listArchiveFiles: async () => archivesBySpace[sid] ?? [],
        listIngestJobs: async () => ({
          jobs: [],
          total: 0,
          counts: jobsCountsBySpace[sid] ?? { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
        }),
        listIngestReviews: async () => reviewsBySpace[sid] ?? [],
        findApiKeyByHash: async (hash: string) =>
          hash === scopedKeyHash
            ? {
                id: "key-work",
                name: "Work Key",
                prefix: "test",
                key_hash: scopedKeyHash,
                role: "rw",
                scopes: { spaces: { work: "rw", common: "r" } },
                default_space_id: "work",
                created_at: oldIso,
                last_used_at: null,
              }
            : null,
        touchApiKey: async () => undefined,
        forSpace: (nextId: string) => {
          forSpaceCalls.push(nextId);
          return buildSpaceStore(nextId);
        },
      }) as unknown as Store;

    const rootStore = buildSpaceStore("default");

    // 1. Admin / anonymous publicWiki mode: sees all 3 spaces, skips re-querying current space ("default")
    const adminApp = makeApp(rootStore);
    const adminRes = await adminApp.request("/api/v1/dashboard?days=7");
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as DashboardResponse;

    expect(adminBody.space_id).toBe("default");
    expect(adminBody.spaces.map((s) => s.id)).toEqual(["default", "work", "common"]);
    expect(adminBody.spaces[0]).toMatchObject({
      id: "default",
      name: "个人空间",
      kind: "private",
      role: "admin",
      wiki_active: 1,
      review_overdue: 1,
      jobs_running: 1,
    });
    expect(adminBody.spaces[1]).toMatchObject({
      id: "work",
      name: "工作空间",
      wiki_active: 2,
      archive_files: 1,
      recent_created_pages: 1,
      recent_updated_pages: 2,
      jobs_running: 2,
      jobs_failed: 2,
      reviews_pending: 1,
    });
    expect(adminBody.spaces[2]).toMatchObject({
      id: "common",
      kind: "shared",
      wiki_active: 1,
      archive_files: 0,
    });
    // withRequestSpace calls forSpace("default") once; overview must reuse current space without calling forSpace("default") again
    expect(forSpaceCalls.filter((id) => id === "default")).toHaveLength(1);
    expect(forSpaceCalls.filter((id) => id === "work")).toHaveLength(1);
    expect(forSpaceCalls.filter((id) => id === "common")).toHaveLength(1);

    // 2. Scoped API key: only sees "work" (rw) and "common" (r), never "default"
    const scopedApp = createApp({
      db: rootStore,
      token: "admin-secret-token-for-test",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });
    const scopedRes = await scopedApp.request("/api/v1/dashboard?days=7", {
      headers: { Authorization: `Bearer ${scopedKeyRaw}` },
    });
    expect(scopedRes.status).toBe(200);
    const scopedBody = (await scopedRes.json()) as DashboardResponse;
    expect(scopedBody.space_id).toBe("work");
    expect(scopedBody.spaces.map((s) => ({ id: s.id, role: s.role }))).toEqual([
      { id: "work", role: "rw" },
      { id: "common", role: "r" },
    ]);
    vi.restoreAllMocks();
  });

  it("computes mirror_summary, health indicators (orphans/overdue/dirty archives), and 90-day heatmap", async () => {
    const now = new Date();
    const todayIso = now.toISOString();
    const thirtyDaysAgoIso = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    const twoDaysAgoIso = new Date(now.getTime() - 2 * 86_400_000).toISOString();

    const docs: Document[] = [
      makeDoc({
        id: "doc-a",
        relative_path: "wiki/concepts/a.md",
        page_status: "validated",
        created_at: todayIso,
        updated_at: todayIso,
      }),
      makeDoc({
        id: "doc-b",
        relative_path: "wiki/concepts/b.md",
        page_status: "draft",
        created_at: thirtyDaysAgoIso,
        updated_at: twoDaysAgoIso,
        review_after: "2020-01-01",
      }),
      makeDoc({
        id: "doc-orphan",
        relative_path: "wiki/experiences/orphan.md",
        page_type: "experience",
        page_status: "deprecated",
        created_at: thirtyDaysAgoIso,
        updated_at: thirtyDaysAgoIso,
      }),
    ];

    const archives: ArchiveFile[] = [
      {
        id: "arch-dirty",
        folder_path: "notes",
        filename: "dirty.md",
        title: "Dirty Archive",
        relative_path: "notes/dirty.md",
        media_type: "text/markdown",
        kind: "markdown",
        size: 120,
        sha256: "h1",
        storage_backend: "local",
        storage_key: "k1",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        sync_status: "dirty",
        created_at: todayIso,
        updated_at: todayIso,
      },
      {
        id: "arch-untracked",
        folder_path: "notes",
        filename: "raw.pdf",
        title: "Untracked PDF",
        relative_path: "notes/raw.pdf",
        media_type: "application/pdf",
        kind: "pdf",
        size: 512,
        sha256: "h2",
        storage_backend: "local",
        storage_key: "k2",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        sync_status: "untracked",
        created_at: todayIso,
        updated_at: todayIso,
      },
    ];

    const mirrorSpace: Space = {
      id: "default",
      name: "Default",
      description: "",
      kind: "private",
      visibility: "private",
      allow_public: false,
      mirror_enabled: true,
      sort_order: 0,
      created_at: thirtyDaysAgoIso,
      updated_at: todayIso,
    };

    const app = makeApp({
      getSpace: async () => mirrorSpace,
      listSpaces: async () => [mirrorSpace],
      listDocumentsFiltered: async () => docs,
      listArchiveFiles: async () => archives,
      listWikiGraphEdges: async () => [
        { source: "wiki/concepts/a.md", target: "wiki/concepts/b.md", type: "links_to" },
      ],
      listMirrorItems: async () => [
        {
          id: "m1",
          space_id: "default",
          category: "flows",
          folder_path: "",
          slug: "f1",
          title: "Flow 1",
          subtitle: "",
          plain: "",
          aliases: [],
          source_ref: "",
          status: "verified",
          verified_at: todayIso,
          tags: [],
          parent_flow_id: null,
          updated_at: todayIso,
          created_at: todayIso,
        },
        {
          id: "m2",
          space_id: "default",
          category: "entities",
          folder_path: "",
          slug: "e1",
          title: "Entity 1",
          subtitle: "",
          plain: "",
          aliases: [],
          source_ref: "",
          status: "draft",
          verified_at: "",
          tags: [],
          parent_flow_id: null,
          updated_at: todayIso,
          created_at: todayIso,
        },
        {
          id: "m3",
          space_id: "default",
          category: "enums",
          folder_path: "",
          slug: "en1",
          title: "Enum 1",
          subtitle: "",
          plain: "",
          aliases: [],
          source_ref: "",
          status: "deprecated",
          verified_at: "",
          tags: [],
          parent_flow_id: null,
          updated_at: todayIso,
          created_at: todayIso,
        },
      ],
      listChangeSets: async (filter) => ({
        changes: [],
        total: 0,
        limit: filter.limit,
        offset: filter.offset,
        has_more: false,
        counts: { ingest: 0, review_apply: 0, rollback: 0, manual: 0, delete: 0, import: 0 },
      }),
      listIngestJobs: async () => ({
        jobs: [],
        total: 0,
        counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
      }),
      listIngestReviews: async () => [],
      listFolders: async () => [],
    });

    const res = await app.request("/api/v1/dashboard?days=7");
    expect(res.status).toBe(200);
    const body = (await res.json()) as DashboardResponse;

    expect(body.summary.wiki_deprecated).toBe(1);
    expect(body.mirror_summary).toMatchObject({
      enabled: true,
      total_items: 3,
      verified: 1,
      draft: 1,
      deprecated: 1,
    });
    expect(body.mirror_summary.by_category).toMatchObject({
      flows: 1,
      entities: 1,
      enums: 1,
      architecture: 0,
    });

    expect(body.health).toEqual({
      verified_ratio: 0.3333,
      overdue_count: 1,
      orphan_count: 1,
      dirty_archive_count: 1,
      untracked_archive_count: 1,
    });

    expect(body.heatmap_90d).toHaveLength(90);
    const todayPoint = body.heatmap_90d.at(-1)!;
    expect(todayPoint.created).toBe(1);
    expect(todayPoint.updated).toBe(1);
    expect(todayPoint.total).toBe(2);
    // 30 days ago falls inside the 90-day heatmap even when days=7
    const totalHeatmapCreated = body.heatmap_90d.reduce((acc, p) => acc + p.created, 0);
    expect(totalHeatmapCreated).toBe(3);
  });

  it("aggregates all visible spaces when scope=all with merged lists, space metadata, health, and mirror", async () => {
    const now = new Date();
    const todayIso = now.toISOString();
    const yesterdayIso = new Date(now.getTime() - 86_400_000).toISOString();
    const oldIso = new Date(now.getTime() - 40 * 86_400_000).toISOString();

    const makeSpace = (
      id: string,
      name: string,
      kind: "private" | "shared",
      sortOrder: number,
      mirrorEnabled = false,
    ): Space => ({
      id,
      name,
      description: `${name} 描述`,
      kind,
      visibility: "private",
      allow_public: false,
      mirror_enabled: mirrorEnabled,
      sort_order: sortOrder,
      created_at: oldIso,
      updated_at: oldIso,
    });

    const spaces: Space[] = [
      makeSpace("default", "个人空间", "private", 1, false),
      makeSpace("work", "工作空间", "private", 2, true),
      makeSpace("common", "通用开发", "shared", 3, false),
    ];

    const docsBySpace: Record<string, Document[]> = {
      default: [
        makeDoc({
          id: "def-1",
          title: "个人概念",
          relative_path: "wiki/concepts/def-1.md",
          page_type: "concept",
          page_status: "validated",
          created_at: yesterdayIso,
          updated_at: yesterdayIso,
          review_after: "2020-01-03",
        }),
        makeDoc({
          id: "def-arch",
          title: "个人归档页",
          relative_path: "wiki/concepts/def-arch.md",
          archived_at: yesterdayIso,
        }),
      ],
      work: [
        makeDoc({
          id: "work-1",
          title: "工作经验",
          relative_path: "wiki/experiences/work-1.md",
          page_type: "experience",
          page_status: "draft",
          created_at: todayIso,
          updated_at: todayIso,
          review_after: "2020-01-01",
        }),
        makeDoc({
          id: "work-2",
          title: "工作实体",
          relative_path: "wiki/entities/work-2.md",
          page_type: "entity",
          page_status: "validated",
          created_at: oldIso,
          updated_at: yesterdayIso,
        }),
      ],
      common: [
        makeDoc({
          id: "com-1",
          title: "共享规范",
          relative_path: "wiki/concepts/com-1.md",
          page_type: "concept",
          page_status: "deprecated",
          created_at: oldIso,
          updated_at: todayIso,
        }),
      ],
    };

    const archivesBySpace: Record<string, ArchiveFile[]> = {
      default: [],
      work: [
        {
          id: "arch-w1",
          folder_path: "specs",
          filename: "w.pdf",
          title: "工作 PDF",
          relative_path: "specs/w.pdf",
          media_type: "application/pdf",
          kind: "pdf",
          size: 128,
          sha256: "h1",
          storage_backend: "local",
          storage_key: "k1",
          origin: "upload",
          source_ref: "",
          ingest_job_id: "",
          sync_status: "dirty",
          created_at: yesterdayIso,
          updated_at: yesterdayIso,
        },
      ],
      common: [
        {
          id: "arch-c1",
          folder_path: "",
          filename: "c.md",
          title: "共享档案",
          relative_path: "c.md",
          media_type: "text/markdown",
          kind: "markdown",
          size: 64,
          sha256: "h2",
          storage_backend: "local",
          storage_key: "k2",
          origin: "upload",
          source_ref: "",
          ingest_job_id: "",
          sync_status: "untracked",
          created_at: todayIso,
          updated_at: todayIso,
        },
      ],
    };

    const edgesBySpace: Record<string, GraphEdge[]> = {
      default: [],
      work: [{ source: "wiki/experiences/work-1.md", target: "wiki/entities/work-2.md", type: "links_to" }],
      common: [{ source: "wiki/concepts/com-1.md", target: "wiki/concepts/other.md", type: "links_to" }],
    };

    const mirrorBySpace: Record<string, MirrorItemSummary[]> = {
      default: [],
      work: [
        {
          id: "m-w1",
          space_id: "work",
          category: "flows",
          folder_path: "",
          slug: "f1",
          title: "Flow 1",
          subtitle: "",
          plain: "",
          aliases: [],
          source_ref: "",
          status: "verified",
          verified_at: todayIso,
          tags: [],
          parent_flow_id: null,
          updated_at: todayIso,
          created_at: todayIso,
        },
      ],
      common: [],
    };

    const reviewsBySpace: Record<string, IngestReview[]> = {
      default: [
        {
          id: "rev-d1",
          session_id: "sd1",
          archive_source_path: "notes/default.md",
          status: "ready_for_review",
          current_plan_version: 1,
          approved_plan_version: 0,
          deep_organize: false,
          review_mode: "manual",
          created_at: yesterdayIso,
          updated_at: yesterdayIso,
        },
      ],
      work: [
        {
          id: "rev-w1",
          session_id: "sw1",
          archive_source_path: "specs/work.md",
          status: "ready_for_review",
          current_plan_version: 1,
          approved_plan_version: 0,
          deep_organize: false,
          review_mode: "auto",
          trigger_reason: "高影响变更",
          created_at: todayIso,
          updated_at: todayIso,
        },
      ],
      common: [],
    };

    const foldersBySpace: Record<string, WikiFolderWithCounts[]> = {
      default: [
        {
          path: "concepts",
          display_name: "个人概念目录",
          description: "",
          sort_order: 0,
          created_at: oldIso,
          updated_at: oldIso,
          direct_count: 1,
          total_count: 1,
        },
      ],
      work: [
        {
          path: "experiences",
          display_name: "工作踩坑",
          description: "",
          sort_order: 0,
          created_at: oldIso,
          updated_at: oldIso,
          direct_count: 1,
          total_count: 1,
        },
      ],
      common: [],
    };

    const buildSpaceStore = (sid: string): Store =>
      ({
        spaceId: sid,
        listSpaces: async () => spaces,
        listDocumentsFiltered: async () => docsBySpace[sid] ?? [],
        listArchiveFiles: async () => archivesBySpace[sid] ?? [],
        listWikiGraphEdges: async () => edgesBySpace[sid] ?? [],
        listMirrorItems: async () => mirrorBySpace[sid] ?? [],
        listFolders: async () => foldersBySpace[sid] ?? [],
        listChangeSets: async (filter) => ({
          changes:
            filter.from || sid === "common"
              ? []
              : [
                  {
                    id: `cs-${sid}`,
                    kind: "ingest",
                    job_id: `job-${sid}`,
                    review_id: "",
                    source_blob_id: "",
                    archive_file_id: "",
                    source_filename: `${sid}.md`,
                    normalized_content: "",
                    summary: `${sid} 变更`,
                    rollback_of: "",
                    created_at: sid === "work" ? todayIso : yesterdayIso,
                    page_count: 1,
                  },
                ],
          total: sid === "work" ? 2 : sid === "default" ? 1 : 0,
          limit: filter.limit,
          offset: filter.offset,
          has_more: false,
          counts: { ingest: 1, review_apply: 0, rollback: 0, manual: 0, delete: 0, import: 0, promote: 0 },
        }),
        listIngestJobs: async () => ({
          jobs:
            sid === "work"
              ? [
                  {
                    id: "job-w1",
                    parent_job_id: "",
                    input_type: "text",
                    source_path: "specs/work.md",
                    source_ref: "",
                    status: "running",
                    retries: 0,
                    max_retries: 3,
                    error: "",
                    error_code: "",
                    error_message: "",
                    missing_dependency: "",
                    remediation: "",
                    result_summary: "",
                    created_at: todayIso,
                    updated_at: todayIso,
                  },
                ]
              : [],
          total: sid === "work" ? 1 : 0,
          counts:
            sid === "work"
              ? { queued: 0, running: 1, succeeded: 0, failed: 1, cancelled: 0 }
              : { queued: 0, running: 0, succeeded: 1, failed: 0, cancelled: 0 },
        }),
        listIngestReviews: async () => reviewsBySpace[sid] ?? [],
        forSpace: (nextId: string) => buildSpaceStore(nextId),
      }) as unknown as Store;

    const app = makeApp(buildSpaceStore("default"));
    const res = await app.request("/api/v1/dashboard?scope=all&days=7&limit=2");
    expect(res.status).toBe(200);
    const body = (await res.json()) as DashboardResponse;

    expect(body.scope).toBe("all");
    expect(body.space_id).toBe("");
    expect(body.spaces.map((s) => s.id)).toEqual(["default", "work", "common"]);
    expect(body.summary).toMatchObject({
      wiki_active: 4,
      wiki_archived: 1,
      wiki_draft: 1,
      wiki_validated: 2,
      wiki_deprecated: 1,
      review_overdue: 2,
      archive_files: 2,
      recent_created_pages: 2,
      recent_updated_pages: 4,
      recent_changes: 3,
      jobs_running: 1,
      jobs_failed: 1,
      reviews_pending: 2,
    });
    expect(body.page_types).toMatchObject({
      concept: 2,
      experience: 1,
      entity: 1,
    });
    expect(body.mirror_summary).toMatchObject({
      enabled: true,
      total_items: 1,
      verified: 1,
      draft: 0,
      deprecated: 0,
    });
    expect(body.health).toEqual({
      verified_ratio: 0.5,
      overdue_count: 2,
      orphan_count: 1,
      dirty_archive_count: 1,
      untracked_archive_count: 1,
    });
    expect(body.recent_created.map((p) => ({ id: p.id, space_id: p.space_id, space_name: p.space_name }))).toEqual([
      { id: "work-1", space_id: "work", space_name: "工作空间" },
      { id: "def-1", space_id: "default", space_name: "个人空间" },
    ]);
    expect(body.recent_updated.map((p) => p.id)).toEqual(["work-1", "com-1"]);
    expect(body.overdue_pages.map((p) => p.id)).toEqual(["work-1", "def-1"]);
    expect(body.recent_changes.map((c) => ({ id: c.id, space_id: c.space_id }))).toEqual([
      { id: "cs-work", space_id: "work" },
      { id: "cs-default", space_id: "default" },
    ]);
    expect(body.recent_jobs.map((j) => ({ id: j.id, space_id: j.space_id }))).toEqual([
      { id: "job-w1", space_id: "work" },
    ]);
    expect(body.recent_archives.map((a) => ({ id: a.id, space_id: a.space_id }))).toEqual([
      { id: "arch-c1", space_id: "common" },
      { id: "arch-w1", space_id: "work" },
    ]);
    expect(body.recent_reviews?.map((r) => ({ id: r.id, space_id: r.space_id, space_name: r.space_name }))).toEqual([
      { id: "rev-w1", space_id: "work", space_name: "工作空间" },
      { id: "rev-d1", space_id: "default", space_name: "个人空间" },
    ]);
    expect(body.folder_names_by_space).toEqual({
      default: { concepts: "个人概念目录" },
      work: { experiences: "工作踩坑" },
      common: {},
    });
  });

  it("isolates scope=all dashboard to spaces readable by scoped API key even without default space access", async () => {
    const nowIso = new Date().toISOString();
    const makeSpace = (id: string, name: string, kind: "private" | "shared", sortOrder: number): Space => ({
      id,
      name,
      description: "",
      kind,
      visibility: "private",
      allow_public: false,
      sort_order: sortOrder,
      created_at: nowIso,
      updated_at: nowIso,
    });
    const spaces = [
      makeSpace("default", "个人空间", "private", 1),
      makeSpace("work", "工作空间", "private", 2),
      makeSpace("common", "通用开发", "shared", 3),
    ];
    const docsBySpace: Record<string, Document[]> = {
      default: [makeDoc({ id: "secret-def", title: "Private Default", created_at: nowIso, updated_at: nowIso })],
      work: [makeDoc({ id: "work-1", title: "Work Page", created_at: nowIso, updated_at: nowIso })],
      common: [makeDoc({ id: "com-1", title: "Common Page", created_at: nowIso, updated_at: nowIso })],
    };

    const scopedKeyRaw = "llmwiki_sk_test_dashboard_scope_all_002";
    const scopedKeyHash = hashApiKey(scopedKeyRaw);

    const buildSpaceStore = (sid: string): Store =>
      ({
        spaceId: sid,
        listSpaces: async () => spaces,
        listDocumentsFiltered: async () => docsBySpace[sid] ?? [],
        listArchiveFiles: async () => [],
        listIngestJobs: async () => ({
          jobs: [],
          total: 0,
          counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
        }),
        listIngestReviews: async () => [],
        findApiKeyByHash: async (hash: string) =>
          hash === scopedKeyHash
            ? {
                id: "key-work-only",
                name: "Work + Common Key",
                prefix: "test",
                key_hash: scopedKeyHash,
                role: "rw",
                scopes: { spaces: { work: "rw", common: "r" } },
                default_space_id: "work",
                created_at: nowIso,
                last_used_at: null,
              }
            : null,
        touchApiKey: async () => undefined,
        forSpace: (nextId: string) => buildSpaceStore(nextId),
      }) as unknown as Store;

    const app = createApp({
      db: buildSpaceStore("default"),
      token: "admin-secret-token-for-test",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    // Even if caller sends an unauthorized X-LLMWiki-Space header, scope=all returns 200 and only aggregates authorized spaces
    const res = await app.request("/api/v1/dashboard?scope=all&days=7", {
      headers: {
        Authorization: `Bearer ${scopedKeyRaw}`,
        "X-LLMWiki-Space": "default",
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as DashboardResponse;
    expect(body.scope).toBe("all");
    expect(body.spaces.map((s) => s.id)).toEqual(["work", "common"]);
    expect(body.summary.wiki_active).toBe(2);
    expect(body.recent_created.map((p) => p.id)).not.toContain("secret-def");
  });
});
