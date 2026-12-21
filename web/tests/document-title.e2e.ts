import { expect, test } from "@playwright/test"

const personalSpace = {
  id: "personal",
  name: "个人空间",
  description: "Personal test space",
  kind: "private",
  visibility: "private",
  allow_public: false,
  mirror_enabled: true,
  sort_order: 0,
  role: "admin",
  mounted_space_ids: [],
}

const workSpace = {
  id: "work",
  name: "工作空间",
  description: "Work test space",
  kind: "private",
  visibility: "private",
  allow_public: false,
  mirror_enabled: true,
  sort_order: 1,
  role: "admin",
  mounted_space_ids: [],
}

const wikiDocs = [
  {
    id: "doc-alpha",
    space_id: "personal",
    title: "Redis 缓存雪崩排查",
    filename: "redis-cache.md",
    relative_path: "ops/redis-cache.md",
    folder_path: "ops",
    page_type: "experience",
    tags: ["redis"],
    updated_at: "2026-12-10T00:00:00Z",
    created_at: "2026-12-10T00:00:00Z",
    version: 1,
    content: "# Redis 缓存雪崩排查\n\n详细排查记录。",
  },
  {
    id: "doc-beta",
    space_id: "personal",
    title: "PostgreSQL 索引调优指南",
    filename: "pg-index.md",
    relative_path: "ops/pg-index.md",
    folder_path: "ops",
    page_type: "concept",
    tags: ["postgres"],
    updated_at: "2026-12-10T00:00:00Z",
    created_at: "2026-12-10T00:00:00Z",
    version: 1,
    content: "# PostgreSQL 索引调优指南\n\n索引优化要点。",
  },
]

const wikiFolders = [
  {
    path: "ops",
    display_name: "运维与排障",
    description: "线上运维与排障手册",
    sort_order: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    direct_count: 2,
    total_count: 2,
  },
]

const mirrorItems = [
  {
    id: "arch-main",
    space_id: "personal",
    category: "architecture",
    folder_path: "",
    slug: "core-arch",
    title: "核心交易总架构",
    subtitle: "",
    plain: "整体架构",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "",
    tags: [],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "flow-bid",
    space_id: "personal",
    category: "flows",
    folder_path: "",
    slug: "bid-flow",
    title: "全链路出价流程",
    subtitle: "",
    plain: "主流程",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "",
    tags: [],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
]

const archiveFiles = [
  {
    id: "arc-1",
    space_id: "personal",
    folder_path: "meetings",
    filename: "arch-review.md",
    title: "架构评审纪要",
    relative_path: "meetings/arch-review.md",
    kind: "markdown",
    media_type: "text/markdown",
    size: 128,
    sha256: "abc123",
    storage_backend: "db",
    storage_key: "arc-1",
    origin: "upload",
    source_ref: "",
    ingest_job_id: "",
    tags: [],
    wiki_documents: [],
    mirror_links: [],
    sync_status: "synced",
    sync_policy: "auto",
    effective_sync_policy: "auto",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
]

const archiveFolders = [
  {
    path: "meetings",
    display_name: "会议纪要",
    sort_order: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
]

async function installMockApi(page: import("@playwright/test").Page, spaces: (typeof personalSpace)[]) {
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const p = url.pathname

    if (p.endsWith("/auth/me")) {
      return route.fulfill({
        json: {
          auth_required: false,
          authenticated: true,
          auth_kind: "none",
          is_global_admin: true,
          default_space_id: spaces[0]!.id,
          user: { id: "u1", username: "admin", display_name: "管理员", role: "admin" },
          visible_spaces: spaces,
          role_by_space: Object.fromEntries(spaces.map((s) => [s.id, "admin"])),
        },
      })
    }
    if (p.endsWith("/settings")) {
      return route.fulfill({
        json: {
          ui_language: "zh",
          doc_language: "zh",
          structure_policy_mode: "report",
          ingest_review_mode: "auto",
          archive_default_sync_policy: "auto",
          public_wiki_enabled: false,
          providers: [],
        },
      })
    }
    if (p.endsWith("/dashboard")) {
      return route.fulfill({
        json: {
          scope: "all",
          window_days: 7,
          summary: {
            wiki_active: 2,
            wiki_archived: 0,
            wiki_draft: 0,
            wiki_validated: 2,
            wiki_deprecated: 0,
            review_overdue: 0,
            archive_files: 1,
            recent_created_pages: 2,
            recent_updated_pages: 2,
            recent_changes: 2,
            jobs_running: 0,
            jobs_failed: 0,
            reviews_pending: 0,
            last_updated: "2026-12-10T00:00:00Z",
          },
          spaces: [],
          page_types: {},
          daily_activity: [],
          recent_created: [],
          recent_updated: [],
          recent_changes: [],
          recent_jobs: [],
          recent_archives: [],
          overdue_pages: [],
        },
      })
    }
    if (p.endsWith("/api/v1/tree")) {
      return route.fulfill({ json: { folders: wikiFolders, documents: wikiDocs } })
    }
    if (p.endsWith("/folders/overview")) {
      const folderPath = url.searchParams.get("path")
      if (folderPath) {
        return route.fulfill({
          json: {
            kind: "folder",
            doc_language: "zh",
            folder: wikiFolders[0],
            ancestors: [{ path: "ops", display_name: "运维与排障" }],
            child_folders: [],
            groups: [],
            direct_count: 2,
            total_count: 2,
          },
        })
      }
      return route.fulfill({
        json: {
          total_pages: 2,
          total_folders: 1,
          domains: [],
          page_types: [],
          recent_documents: wikiDocs,
        },
      })
    }
    if (p.includes("/graph/backlinks/") || p.includes("/graph/forward/")) {
      return route.fulfill({ json: [] })
    }
    if (p.endsWith("/pages/history")) {
      return route.fulfill({ json: { revisions: [] } })
    }
    if (p.includes("/documents/")) {
      const docId = p.split("/documents/")[1] ?? ""
      const doc = wikiDocs.find((d) => d.id === docId)
      if (!doc) return route.fulfill({ status: 404, json: { error: "not found" } })
      return route.fulfill({ json: doc })
    }
    if (p.endsWith("/documents")) {
      return route.fulfill({ json: wikiDocs })
    }
    if (p.endsWith("/history")) {
      return route.fulfill({ json: { items: [], total: 0 } })
    }
    if (p.endsWith("/mirror/tree")) {
      return route.fulfill({ json: { items: mirrorItems, folders: [] } })
    }
    if (p.endsWith("/mirror/overview")) {
      return route.fulfill({
        json: {
          counts_by_category: { architecture: 1, flows: 1, entities: 0, enums: 0, configs: 0, data: 0, interfaces: 0 },
          total_items: 2,
          verified_items: 2,
          recent_items: mirrorItems,
        },
      })
    }
    if (p.includes("/mirror/items/")) {
      const itemId = p.split("/mirror/items/")[1] ?? ""
      const item = mirrorItems.find((i) => i.id === itemId) ?? mirrorItems[0]!
      return route.fulfill({
        json: {
          ...item,
          markdown_body: "",
          payload: {
            spec: {
              meta: { title: item.title, width: 960, height: 420 },
              lanes: [],
              services: [],
              nodes: [],
              edges: [],
              concepts: [],
            },
          },
          breadcrumbs: [{ id: item.id, title: item.title }],
          child_flows: [],
          references: { outgoing: [], incoming: [] },
        },
      })
    }
    if (p.endsWith("/archives/tree")) {
      return route.fulfill({ json: { folders: archiveFolders, files: archiveFiles } })
    }
    if (p.endsWith("/archives/files/arc-1/raw")) {
      return route.fulfill({ status: 200, contentType: "text/plain", body: "# 架构评审纪要\n\n结论摘要。" })
    }
    if (p.endsWith("/archives/files/arc-1")) {
      return route.fulfill({ json: archiveFiles[0] })
    }
    if (p.endsWith("/ingest/sessions/sess-1/messages")) {
      return route.fulfill({ json: { messages: [] } })
    }
    if (p.endsWith("/ingest/sessions/sess-1/references")) {
      return route.fulfill({ json: { references: [] } })
    }
    if (p.endsWith("/ingest/sessions/sess-1")) {
      return route.fulfill({
        json: {
          session: {
            id: "sess-1",
            space_id: "personal",
            title: "排查数据库连接池耗尽",
            mode: "qa",
            status: "active",
            created_at: "2026-12-10T00:00:00Z",
            updated_at: "2026-12-10T00:00:00Z",
          },
          archive_job: null,
        },
      })
    }
    if (p.endsWith("/ingest/sessions")) {
      return route.fulfill({
        json: {
          sessions: [
            {
              id: "sess-1",
              space_id: "personal",
              title: "排查数据库连接池耗尽",
              mode: "qa",
              status: "active",
              created_at: "2026-12-10T00:00:00Z",
              updated_at: "2026-12-10T00:00:00Z",
            },
          ],
        },
      })
    }
    if (p.endsWith("/spaces")) {
      return route.fulfill({ json: spaces })
    }
    if (p.includes("/spaces/") && p.endsWith("/rules")) {
      return route.fulfill({
        json: {
          space_id: spaces[0]!.id,
          space_name: spaces[0]!.name,
          purpose: "",
          rules: "",
          rules_supplement: "",
          system_contract_summary: "",
          global_rules: "",
          has_global_rules: false,
          is_custom_rules: false,
          write_policies: {
            effective_doc_language: "zh",
            structure_policy_mode: "report",
            effective_ingest_review_mode: "auto",
            archive_default_sync_policy: "auto",
            mirror_enabled: true,
          },
        },
      })
    }
    return route.fulfill({ json: { items: [] } })
  })
}

test.describe("Dynamic document.title across routes", () => {
  test("updates browser tab title when navigating across documents, mirror, archives, chat, settings, help, and 404", async ({
    page,
  }) => {
    await installMockApi(page, [personalSpace])

    await page.goto("/")
    await expect(page).toHaveTitle("看板 · 知林")

    await page.goto("/wiki")
    await expect(page).toHaveTitle("知识总览 · 知林")

    await page.goto("/wiki/doc-alpha")
    await expect(page).toHaveTitle("Redis 缓存雪崩排查 · 知识 · 知林")

    // Click another document directly in the sidebar tree to verify live title switching
    await page.getByRole("link", { name: "PostgreSQL 索引调优指南" }).click()
    await expect(page).toHaveTitle("PostgreSQL 索引调优指南 · 知识 · 知林")

    await page.goto("/wiki/folder/ops")
    await expect(page).toHaveTitle("运维与排障 · 知识 · 知林")

    await page.goto("/mirror")
    await expect(page).toHaveTitle("蓝图总览 · 知林")

    await page.goto("/mirror/architecture")
    await expect(page).toHaveTitle("架构 · 蓝图 · 知林")

    await page.goto("/mirror/item/arch-main")
    await expect(page).toHaveTitle("核心交易总架构 · 蓝图 · 知林")

    await page.getByRole("button", { name: "全链路出价流程" }).click()
    await expect(page).toHaveTitle("全链路出价流程 · 蓝图 · 知林")

    await page.goto("/archives/arc-1")
    await expect(page).toHaveTitle("架构评审纪要 · 档案 · 知林")

    await page.goto("/archives/folder/meetings")
    await expect(page).toHaveTitle("会议纪要 · 档案 · 知林")

    await page.goto("/chat/sess-1")
    await expect(page).toHaveTitle("排查数据库连接池耗尽 · 对话 · 知林")

    await page.goto("/settings/models")
    await expect(page).toHaveTitle("模型与 Harness · 设置 · 知林")

    await page.goto("/help/start")
    await expect(page).toHaveTitle(/· 帮助 · 知林$/)

    await page.goto("/no-such-route-xyz")
    await expect(page).toHaveTitle("页面不存在 · 知林")
  })

  test("includes active space name on space-scoped routes when multiple spaces exist", async ({ page }) => {
    await installMockApi(page, [personalSpace, workSpace])

    await page.goto("/wiki/doc-alpha?space=personal")
    await expect(page).toHaveTitle("Redis 缓存雪崩排查 · 知识 · 个人空间 · 知林")

    await page.goto("/mirror/item/flow-bid?space=personal")
    await expect(page).toHaveTitle("全链路出价流程 · 蓝图 · 个人空间 · 知林")

    // Global settings route does not append space name
    await page.goto("/settings/models")
    await expect(page).toHaveTitle("模型与 Harness · 设置 · 知林")
  })
})
