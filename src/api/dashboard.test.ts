import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, Document, IngestJob, IngestReview, WikiFolderWithCounts } from "../store/types.js";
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
    publicWiki: true,
    noMcp: true,
    mcpAllowWrite: false,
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
});
