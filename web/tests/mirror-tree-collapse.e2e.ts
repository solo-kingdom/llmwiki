import { expect, test } from "@playwright/test"

const sampleSpace = {
  id: "personal",
  name: "个人空间",
  description: "Mirror tree collapse test space",
  kind: "private",
  visibility: "private",
  allow_public: false,
  mirror_enabled: true,
  sort_order: 0,
  role: "admin",
  mounted_space_ids: [],
}

const treeItems = [
  {
    id: "arch-root",
    space_id: "personal",
    category: "architecture",
    folder_path: "",
    slug: "system-overview",
    title: "系统总架构",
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
    id: "arch-sub",
    space_id: "personal",
    category: "architecture",
    folder_path: "",
    slug: "core-subsystem",
    title: "核心子系统",
    subtitle: "",
    plain: "子系统架构",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "",
    tags: [],
    parent_flow_id: "arch-root",
    sort_order: 1,
    version: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "arch-leaf",
    space_id: "personal",
    category: "architecture",
    folder_path: "",
    slug: "trade-module",
    title: "交易模块",
    subtitle: "",
    plain: "叶子模块",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "",
    tags: [],
    parent_flow_id: "arch-sub",
    sort_order: 1,
    version: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "flow-root",
    space_id: "personal",
    category: "flows",
    folder_path: "",
    slug: "main-flow",
    title: "主链路流程",
    subtitle: "",
    plain: "顶层流程",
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
    id: "flow-child",
    space_id: "personal",
    category: "flows",
    folder_path: "",
    slug: "child-flow",
    title: "子链路流程",
    subtitle: "",
    plain: "子流程",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "",
    tags: [],
    parent_flow_id: "flow-root",
    sort_order: 1,
    version: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "ent-order",
    space_id: "personal",
    category: "entities",
    folder_path: "core/order",
    slug: "order-entity",
    title: "订单实体",
    subtitle: "",
    plain: "订单模型",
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

const treeFolders = [
  {
    id: "f-core",
    space_id: "personal",
    category: "entities",
    path: "core",
    display_name: "核心域",
    description: "",
    sort_order: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "f-core-order",
    space_id: "personal",
    category: "entities",
    path: "core/order",
    display_name: "订单子域",
    description: "",
    sort_order: 1,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
  {
    id: "f-empty",
    space_id: "personal",
    category: "entities",
    path: "empty-domain",
    display_name: "空目录",
    description: "",
    sort_order: 2,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  },
]

function buildItemDetail(id: string) {
  const base = treeItems.find((item) => item.id === id) ?? treeItems[0]!
  return {
    ...base,
    markdown_body: "",
    payload:
      base.category === "architecture" || base.category === "flows"
        ? {
            spec: {
              meta: { title: base.title, width: 960, height: 420 },
              lanes: [],
              services: [],
              nodes: [],
              edges: [],
              concepts: [],
            },
          }
        : { kind: "domain", primaryKey: "id", lifecycle: "", schemaCode: "", storage: [], fields: [] },
    references: { outgoing: [], incoming: [] },
  }
}

test.describe("Mirror sidebar tree collapse", () => {
  test("supports collapsing nested atlas nodes and registry folders with children", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })

    await page.route("**/api/v1/**", async (route) => {
      const url = route.request().url()
      if (url.includes("/auth/me")) {
        return route.fulfill({
          json: {
            auth_required: false,
            authenticated: true,
            auth_kind: "none",
            is_global_admin: true,
            default_space_id: "personal",
            user: { id: "u1", username: "admin", display_name: "管理员", role: "admin" },
            visible_spaces: [sampleSpace],
            role_by_space: { personal: "admin" },
          },
        })
      }
      if (url.includes("/spaces/") && url.includes("/rules")) {
        return route.fulfill({
          json: {
            space_id: "personal",
            write_policies: {
              structure_policy_mode: "enforce",
              ingest_review_mode: "off",
              open_auto_folder_domains: [],
            },
          },
        })
      }
      if (url.includes("/spaces")) {
        return route.fulfill({ json: { spaces: [sampleSpace], items: [sampleSpace] } })
      }
      if (url.includes("/workspace")) {
        return route.fulfill({ json: { id: "ws1", name: "E2E", mirror_enabled: true } })
      }
      if (url.includes("/mirror/tree")) {
        return route.fulfill({
          json: {
            space_id: "personal",
            folders: treeFolders,
            items: treeItems,
          },
        })
      }
      if (url.includes("/mirror/overview")) {
        return route.fulfill({
          json: {
            space_id: "personal",
            total_items: treeItems.length,
            verified_items: treeItems.length,
            categories: [],
            top_architectures: [],
            top_flows: [],
            recent_items: [],
            fixed_categories: [],
          },
        })
      }
      const itemMatch = url.match(/\/mirror\/items\/([^/?]+)/)
      if (itemMatch) {
        return route.fulfill({ json: buildItemDetail(decodeURIComponent(itemMatch[1]!)) })
      }
      return route.fulfill({ json: {} })
    })

    await page.goto("/mirror", { waitUntil: "networkidle" })

    const tree = page.getByRole("list", { name: "蓝图目录树" })
    await expect(tree).toBeVisible()

    const nodeRow = (label: string) => tree.locator("li > button", { hasText: label })
    const toggleBtn = (label: string) => tree.getByRole("button", { name: label, exact: true })

    // 1. Multi-level architecture nodes are expanded initially; parents have collapse buttons, leaf does not
    await expect(nodeRow("系统总架构")).toBeVisible()
    await expect(nodeRow("核心子系统")).toBeVisible()
    await expect(nodeRow("交易模块")).toBeVisible()
    await expect(toggleBtn("折叠 系统总架构")).toHaveAttribute("aria-expanded", "true")
    await expect(toggleBtn("折叠 核心子系统")).toHaveAttribute("aria-expanded", "true")
    await expect(tree.getByRole("button", { name: /^(?:折叠|展开) 交易模块$/ })).toHaveCount(0)

    // 2. Collapse mid-level node without triggering navigation
    await toggleBtn("折叠 核心子系统").click()
    await expect(page).toHaveURL(/\/mirror(?:\?|$)/)
    await expect(nodeRow("交易模块")).toHaveCount(0)
    await expect(toggleBtn("展开 核心子系统")).toHaveAttribute("aria-expanded", "false")

    // 3. Collapse root node hides its entire subtree; expanding root preserves child's collapsed state
    await toggleBtn("折叠 系统总架构").click()
    await expect(nodeRow("核心子系统")).toHaveCount(0)
    await expect(nodeRow("交易模块")).toHaveCount(0)

    await toggleBtn("展开 系统总架构").click()
    await expect(nodeRow("核心子系统")).toBeVisible()
    await expect(nodeRow("交易模块")).toHaveCount(0)

    await toggleBtn("展开 核心子系统").click()
    await expect(nodeRow("交易模块")).toBeVisible()

    // 4. Flow node collapse & click body still navigates
    await expect(nodeRow("子链路流程")).toBeVisible()
    await toggleBtn("折叠 主链路流程").click()
    await expect(nodeRow("子链路流程")).toHaveCount(0)

    await nodeRow("主链路流程").click()
    await expect(page).toHaveURL(/\/mirror\/item\/flow-root(?:\?|$)/)
    await expect(nodeRow("子链路流程")).toHaveCount(0)

    // 5. Navigating directly to a nested child auto-expands its collapsed ancestor, and re-collapsing works on the same route
    await page.goto("/mirror/item/flow-child", { waitUntil: "networkidle" })
    await expect(nodeRow("子链路流程")).toBeVisible()
    await expect(toggleBtn("折叠 主链路流程")).toHaveAttribute("aria-expanded", "true")

    await toggleBtn("折叠 主链路流程").click()
    await expect(nodeRow("子链路流程")).toHaveCount(0)
    await expect(toggleBtn("展开 主链路流程")).toHaveAttribute("aria-expanded", "false")

    // 6. Nested registry folders expand/collapse and empty folder/category omit toggle buttons
    await expect(tree.getByRole("button", { name: /^(?:折叠|展开) 枚举$/ })).toHaveCount(0)
    await expect(nodeRow("核心域")).toBeVisible()
    await expect(nodeRow("订单子域")).toHaveCount(0)
    await nodeRow("核心域").click()
    await expect(nodeRow("订单子域")).toBeVisible()
    await nodeRow("订单子域").click()
    await expect(nodeRow("订单实体")).toBeVisible()
    await nodeRow("订单子域").click()
    await expect(nodeRow("订单实体")).toHaveCount(0)
    await expect(tree.locator("li > div", { hasText: "空目录" })).toBeVisible()
    await expect(tree.locator("li > div", { hasText: "空目录" }).locator("svg.lucide-chevron-right, svg.lucide-chevron-down")).toHaveCount(0)
  })
})
