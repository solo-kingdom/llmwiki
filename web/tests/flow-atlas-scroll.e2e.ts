import { expect, test } from "@playwright/test"

const sampleSpace = {
  id: "personal",
  name: "个人空间",
  description: "Flow scroll regression space",
  kind: "private",
  visibility: "private",
  allow_public: false,
  mirror_enabled: true,
  sort_order: 0,
  role: "admin",
  mounted_space_ids: [],
}

const shortProtoCode = [
  "message SampleContext {",
  "  SupplyInfo supply_info = 1;",
  "  DeviceInfo device_info = 2;",
  "  RequestInfo request_info = 3;",
  "  DemandInfo demand_info = 4;",
  "  ExtraInfo extra_info = 5; // url(14), burl(15), nurl(20)",
  "  AuditInfo audit_info = 6;",
  "  MetricsInfo metrics_info = 7;",
  "}",
].join("\n")

const longProtoCode = [
  "message LargeTrackingPayload {",
  ...Array.from({ length: 44 }, (_, i) => `  string field_${i + 1} = ${i + 1}; // tracking field ${i + 1}`),
  "}",
].join("\n")

const largeJsonConfig = JSON.stringify(
  Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [
      `rule_group_${String(i + 1).padStart(2, "0")}`,
      { enabled: i % 2 === 0, timeoutMs: 100 + i * 10, endpoint: `https://example.invalid/v1/step-${i + 1}` },
    ]),
  ),
  null,
  2,
)

const longPlainText = Array.from(
  { length: 12 },
  (_, i) => `第 ${i + 1} 段说明：用于确保悬浮概述卡的 .fa-mini-body 产生真实纵向溢出以验证滚轮不劫持画布缩放。`,
).join(" ")

const mockFlowItem = {
  id: "flow-scroll-fixture",
  space_id: "personal",
  category: "flows",
  folder_path: "core",
  slug: "sample-tracking-pipe",
  title: "SampleTrackingPipe",
  plain: "测试流程",
  summary: "",
  tags: [],
  markdown_body: "",
  version: 1,
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
  payload: {
    spec: {
      meta: { title: "SampleTrackingPipe", subtitle: "测试 4 步追踪管线", width: 1200, height: 600 },
      spine: [{ title: "阶段一 · 在线追踪", sub: "深色标签对比度回归", lane: "lane1" }],
      lanes: [
        {
          id: "lane1",
          label: "在线追踪",
          shortLabel: "在线追踪",
          bg: "#eff6ff",
          badgeBg: "#1d4ed8",
          badgeFg: "#ffffff",
          x: 20,
          y: 80,
          w: 620,
          h: 480,
        },
        { id: "lane2", label: "下游落库", shortLabel: "下游落库", x: 680, y: 80, w: 460, h: 480 },
      ],
      services: [
        {
          id: "svc_track",
          name: "tracking-service",
          tag: "Go · 在线追踪",
          nodes: ["n1"],
        },
      ],
      nodes: [
        {
          id: "c1",
          lane: "lane1",
          kind: "process",
          entity: "PipelineGroup",
          name: "可折叠容器组",
          container: true,
          x: 70,
          y: 110,
          w: 360,
          h: 220,
        },
        {
          id: "n1",
          lane: "lane1",
          parent: "c1",
          kind: "process",
          entity: "SampleTrackingPipe",
          name: "供给侧 4 步追踪管线",
          plain: longPlainText,
          desc: "完整节点描述用于验证双栏详情页和悬浮概述卡的垂直滚动。",
          inputs: "竞价上下文 SampleContext 与曝光回传请求",
          outputs: "标准化 ImpressionLog 与计费事件",
          source: "engine/pipeline/sample_tracking_pipe.go:1-240",
          x: 120,
          y: 160,
          w: 220,
          h: 88,
          configRefs: ["cfg_main", "cfg_backup"],
          flow: [
            {
              text: "步骤 1：还原上下文并校验超长无空格串 LONG_PACKED_MACRO_IDENTIFIER_WITHOUT_SPACES_0123456789ABCDEF 写出计费与曝光日志",
              uses: [
                { kind: "entity", ref: "e1", op: "读取", note: "PACKED_NOTE_IDENTIFIER_WITHOUT_SPACES_0123456789ABCDEF" },
                { kind: "entity", ref: "e2", op: "写入" },
                { kind: "entity", ref: "e3", op: "写入" },
                { kind: "entity", ref: "e4", op: "写入" },
                { kind: "config", ref: "cfg_main", op: "读取" },
                { kind: "config", ref: "cfg_backup", op: "读取" },
              ],
            },
          ],
          pseudocode: longProtoCode,
          code: longProtoCode,
        },
        {
          id: "n2",
          lane: "lane2",
          kind: "entity",
          entity: "TrackingStore",
          name: "落库存储",
          plain: "阶段 2 存储节点",
          x: 760,
          y: 180,
          w: 200,
          h: 80,
        },
      ],
      edges: [
        {
          id: "e_n1_n2",
          from: "n1",
          to: "n2",
          label: "落库日志",
          plain: "将清洗后的追踪日志写入下游存储",
        },
      ],
      concepts: [
        {
          id: "e1",
          cat: "entity",
          name: "SampleContext",
          alias: "sample_context",
          plain: "竞价阶段打包的上下文快照，默认保留 3 小时供追踪阶段还原现场。",
          source: "proto/sample_context.proto:9-241",
          code: shortProtoCode,
          nodes: ["n1"],
        },
        {
          id: "e2",
          cat: "entity",
          name: "LargeTrackingPayload",
          alias: "large_tracking_payload",
          plain: "包含大量字段的扩展实体，用于验证超过 max-height 的源码定义块可独立垂直滚动。",
          source: "proto/large_tracking_payload.proto:1-200",
          code: longProtoCode,
          nodes: ["n1"],
        },
        {
          id: "e3",
          cat: "entity",
          name: "ImpressionLog",
          alias: "impression_log",
          plain: "广告曝光业务日志，用于撑高实体列表并验证外层卡片列表垂直滚动。",
          nodes: ["n1"],
        },
        {
          id: "e4",
          cat: "entity",
          name: "ClickLog",
          alias: "click_log",
          plain: "广告点击业务日志，滚动到底部后整张卡片应完整可见不被裁切。",
          nodes: ["n1"],
        },
      ],
      configs: {
        cfg_main: {
          title: "tracking_rules.json",
          source: "configs/tracking_rules.json",
          content: largeJsonConfig,
        },
        cfg_backup: {
          title: "tracking_fallback.proto",
          source: "configs/tracking_fallback.proto",
          content: longProtoCode,
        },
      },
      logicExplainers: [
        {
          id: "exp1",
          tab: "追踪机制拆解",
          tldr: "核心机制白话总结，验证核心逻辑解读弹窗的垂直滚动与超长无空格串 LOGIC_TLDR_PACKED_TOKEN_WITHOUT_SPACES_0123456789ABCDEF 不横向溢出。",
          demos: [
            {
              title: "样例 1：完整载荷结构",
              code: longProtoCode,
              foldableConfigs: [{ configRef: "cfg_backup", open: true }],
            },
            {
              title: "样例 2：二级回退载荷",
              code: longProtoCode,
            },
          ],
        },
      ],
    },
  },
  references: { outgoing: [], incoming: [] },
}

test.describe("Flow Atlas modal cards, source code blocks, and mini-card vertical scrolling", () => {
  test("scrolls entity cards, nested code blocks, JSON tree, logic modal, and mini-card without clipping", async ({
    page,
  }) => {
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
            folders: [],
            items: [
              {
                id: "flow-scroll-fixture",
                category: "flows",
                folder_path: "core",
                slug: "sample-tracking-pipe",
                title: "SampleTrackingPipe",
                plain: "测试流程",
                updated_at: "2026-12-10T00:00:00Z",
              },
            ],
          },
        })
      }
      if (url.includes("/mirror/overview")) {
        return route.fulfill({
          json: {
            space_id: "personal",
            total_items: 1,
            verified_items: 1,
            categories: [],
            top_flows: [],
            recent_items: [],
            fixed_categories: [],
          },
        })
      }
      if (url.includes("/mirror/items/flow-scroll-fixture")) {
        return route.fulfill({ json: mockFlowItem })
      }
      return route.fulfill({ json: {} })
    })

    await page.goto("/mirror/item/flow-scroll-fixture", { waitUntil: "networkidle" })
    const node = page.locator('.fa-node-group[data-node-id="n1"]')
    await expect(node).toBeVisible()

    // 0. Spine capsule on light lane bg with dark badgeBg + white badgeFg must fall back to readable dark text
    const spineTitleFill = await page
      .locator(".fa-spine-title")
      .first()
      .evaluate((el) => window.getComputedStyle(el).fill)
    expect(spineTitleFill).not.toBe("rgb(255, 255, 255)")

    // 0b. Every visible node renders an explicit "详情" button; clicking opens stage, IO, entities & configs
    for (const nid of ["c1", "n1", "n2"]) {
      const btn = page.locator(`[data-fa-node-detail-btn="${nid}"]`)
      await expect(btn).toBeVisible()
      await expect(btn).toContainText("详情")
    }

    // Click n2's detail button (no quickConfigs/quickEntities/explicit IO): still opens stage + upstream IO
    await page.locator('[data-fa-node-detail-btn="n2"]').click()
    await expect(page.locator(".fa-dialog-detail")).toBeVisible()
    await expect(page.locator('[data-fa-stage-meta="1"]')).toContainText("下游落库")
    await expect(page.locator('[data-fa-io-kind="inputs"]')).toContainText("SampleTrackingPipe")
    await expect(page.locator('[data-fa-io-kind="outputs"]')).toContainText("暂无声明输出")
    await page.keyboard.press("Escape")
    await expect(page.locator(".fa-dialog-detail")).toHaveCount(0)

    // 1. Open n1 detail modal via its "详情" button, verify stage/service/IO/entities/configs, then switch to 实体与存储 tab
    await page.locator('[data-fa-node-detail-btn="n1"]').click()
    await expect(page.locator(".fa-dialog-detail")).toBeVisible()
    await expect(page.locator('[data-fa-stage-meta="1"]')).toContainText("在线追踪")
    await expect(page.locator('[data-fa-stage-meta="1"]')).toContainText("tracking-service")
    await expect(page.locator('[data-fa-io-kind="inputs"]')).toContainText("SampleContext")
    await expect(page.locator('[data-fa-io-kind="outputs"]')).toContainText("ImpressionLog")
    await expect(page.locator('[data-fa-io-kind="outputs"]')).toContainText("TrackingStore")
    await expect(page.locator(".fa-dialog-detail .fa-modal-col-right")).toContainText("tracking_rules.json")
    await expect(page.locator(".fa-dialog-detail .fa-modal-col-right")).toContainText("SampleContext")
    await page.getByRole("tab", { name: /实体与存储/ }).click()

    const scroller = page.locator(".fa-dialog-detail .fa-modal-scroll")
    await expect(scroller).toBeVisible()

    const entityMetrics = await scroller.evaluate((el) => {
      const cards = Array.from(el.querySelectorAll<HTMLElement>(".fa-fold-card"))
      const pres = Array.from(el.querySelectorAll<HTMLElement>("pre.fa-code-block"))
      return {
        scrollerCanScroll: el.scrollHeight > el.clientHeight + 20,
        clippedCards: cards.filter((c) => c.scrollHeight > c.clientHeight + 1).length,
        shortPreClipped: pres[0] ? pres[0].scrollHeight > pres[0].clientHeight + 1 : true,
        longPreCanScroll: pres[1] ? pres[1].scrollHeight > pres[1].clientHeight + 20 : false,
      }
    })
    expect(entityMetrics.scrollerCanScroll).toBe(true)
    expect(entityMetrics.clippedCards).toBe(0)
    expect(entityMetrics.shortPreClipped).toBe(false)
    expect(entityMetrics.longPreCanScroll).toBe(true)

    // Wheel scroll outer card list
    const scrollerBox = (await scroller.boundingBox())!
    await page.mouse.move(scrollerBox.x + 24, scrollerBox.y + 24)
    await page.mouse.wheel(0, 420)
    await expect
      .poll(async () => scroller.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0)

    // Wheel scroll long source code block directly
    const longPre = scroller.locator("pre.fa-code-block").nth(1)
    await longPre.scrollIntoViewIfNeeded()
    const longPreBox = (await longPre.boundingBox())!
    await page.mouse.move(longPreBox.x + 40, longPreBox.y + 40)
    await page.mouse.wheel(0, 220)
    await expect
      .poll(async () => longPre.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0)

    // 2. Switch to 配置 tab and verify JSON tree + raw code cards are not clipped and scroll
    await page.getByRole("tab", { name: /配置/ }).click()
    const cfgMetrics = await scroller.evaluate((el) => {
      const cards = Array.from(el.querySelectorAll<HTMLElement>(".fa-fold-card"))
      const jsonTree = el.querySelector<HTMLElement>(".fa-json-tree")
      return {
        scrollerCanScroll: el.scrollHeight > el.clientHeight + 20,
        clippedCards: cards.filter((c) => c.scrollHeight > c.clientHeight + 1).length,
        jsonTreeCanScroll: jsonTree ? jsonTree.scrollHeight > jsonTree.clientHeight + 20 : false,
      }
    })
    expect(cfgMetrics.scrollerCanScroll).toBe(true)
    expect(cfgMetrics.clippedCards).toBe(0)
    expect(cfgMetrics.jsonTreeCanScroll).toBe(true)

    const jsonTree = scroller.locator(".fa-json-tree").first()
    const jsonTreeBox = (await jsonTree.boundingBox())!
    await page.mouse.move(jsonTreeBox.x + 40, jsonTreeBox.y + 40)
    await page.mouse.wheel(0, 180)
    await expect
      .poll(async () => jsonTree.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0)

    // 3. Switch to 详情 tab -> 伪代码 and verify two-column modal scroll
    await page.getByRole("tab", { name: /详情/ }).click()
    const detailStepOverflow = await page.locator(".fa-dialog-detail .fa-modal-col-left").evaluate((el) => ({
      horizontalOverflow: el.scrollWidth > el.clientWidth + 4,
    }))
    expect(detailStepOverflow.horizontalOverflow).toBe(false)
    await page.getByRole("tab", { name: "伪代码" }).click()
    const leftCol = page.locator(".fa-dialog-detail .fa-modal-col-left")
    const leftMetrics = await leftCol.evaluate((el) => ({
      canScroll: el.scrollHeight > el.clientHeight + 20,
      horizontalOverflow: el.scrollWidth > el.clientWidth + 4,
      clippedCards: Array.from(el.querySelectorAll<HTMLElement>(".fa-fold-card")).filter(
        (c) => c.scrollHeight > c.clientHeight + 1,
      ).length,
    }))
    expect(leftMetrics.canScroll).toBe(true)
    expect(leftMetrics.horizontalOverflow).toBe(false)
    expect(leftMetrics.clippedCards).toBe(0)

    // Close detail modal
    await page.keyboard.press("Escape")
    await expect(page.locator(".fa-dialog-detail")).toHaveCount(0)

    // 4. Open Core Logic Explainer modal and verify .fa-logic-body scrolls without clipping or horizontal overflow
    await page.getByRole("button", { name: /核心逻辑解读/ }).click()
    const logicBody = page.locator(".fa-dialog-logic .fa-logic-body")
    await expect(logicBody).toBeVisible()
    const logicMetrics = await logicBody.evaluate((el) => ({
      canScroll: el.scrollHeight > el.clientHeight + 20,
      horizontalOverflow: el.scrollWidth > el.clientWidth + 4,
      clippedCards: Array.from(el.querySelectorAll<HTMLElement>(".fa-fold-card")).filter(
        (c) => c.scrollHeight > c.clientHeight + 1,
      ).length,
    }))
    expect(logicMetrics.canScroll).toBe(true)
    expect(logicMetrics.horizontalOverflow).toBe(false)
    expect(logicMetrics.clippedCards).toBe(0)
    const logicBox = (await logicBody.boundingBox())!
    await page.mouse.move(logicBox.x + 30, logicBox.y + 30)
    await page.mouse.wheel(0, 300)
    await expect
      .poll(async () => logicBody.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0)

    await page.keyboard.press("Escape")
    await expect(page.locator(".fa-dialog-logic")).toHaveCount(0)

    // 5. Click node to open .fa-mini-card and verify wheel over .fa-mini-body does NOT zoom the SVG canvas
    await node.click()
    const miniBody = page.locator(".fa-mini-card .fa-mini-body")
    await expect(miniBody).toBeVisible()
    const zoomBefore = (await page.locator(".fa-zoom-val").textContent())?.trim()
    const miniBox = (await miniBody.boundingBox())!
    await page.mouse.move(miniBox.x + 40, miniBox.y + 20)
    await page.mouse.wheel(0, 200)
    await page.waitForTimeout(150)
    const zoomAfter = (await page.locator(".fa-zoom-val").textContent())?.trim()
    expect(zoomAfter).toBe(zoomBefore)

    // 6. Minimap is hidden by default, anchored bottom-right when toggled, and clears mini-card
    const minimap = page.locator(".fa-minimap")
    await expect(minimap).toHaveCount(0)

    // Close mini-card first, open minimap and check bottom-right placement
    await page.keyboard.press("Escape")
    await expect(page.locator(".fa-mini-card")).toHaveCount(0)

    await page.getByRole("button", { name: "展开小地图" }).click()
    await expect(minimap).toBeVisible()
    const viewportBox = (await page.locator(".fa-viewport").boundingBox())!
    const minimapBox = (await minimap.boundingBox())!
    expect(minimapBox.x).toBeGreaterThan(viewportBox.x + viewportBox.width / 2)
    expect(viewportBox.x + viewportBox.width - (minimapBox.x + minimapBox.width)).toBeLessThan(32)
    expect(minimapBox.y).toBeGreaterThan(viewportBox.y + viewportBox.height / 2)

    // Open mini-card while minimap is open: minimap shifts left and does not overlap mini-card
    await node.click()
    await expect(page.locator(".fa-mini-card")).toBeVisible()
    await expect
      .poll(async () => {
        const mm = await minimap.boundingBox()
        const mc = await page.locator(".fa-mini-card").boundingBox()
        if (!mm || !mc) return false
        return mm.x + mm.width <= mc.x + 2
      })
      .toBe(true)

    // Collapse minimap back and close mini-card
    await page.getByRole("button", { name: "收起小地图" }).first().click()
    await expect(minimap).toHaveCount(0)
    await page.keyboard.press("Escape")

    // 7. Drag canvas then click stopPropagation container collapse button & bottom focus-lane button
    const world = page.locator('[data-fa-world="1"]')
    const transformBeforeDrag = await world.getAttribute("transform")
    await page.mouse.move(viewportBox.x + viewportBox.width * 0.5, viewportBox.y + viewportBox.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(viewportBox.x + viewportBox.width * 0.5 - 140, viewportBox.y + viewportBox.height * 0.5 - 60, {
      steps: 6,
    })
    await page.mouse.up()
    await page.waitForTimeout(60)
    const transformAfterDrag = await world.getAttribute("transform")
    expect(transformAfterDrag).not.toBe(transformBeforeDrag)

    // Container collapse button stops pointerdown propagation; must still work right after canvas drag
    const containerCollapseBtn = page.locator('.fa-node-group[data-node-id="c1"] .fa-collapse-btn')
    await expect(containerCollapseBtn).toBeVisible()
    await containerCollapseBtn.click()
    await expect(node).toHaveCount(0)
    // Click again to expand back
    await containerCollapseBtn.click()
    await expect(node).toBeVisible()

    // Bottom focus-lane button must still refocus canvas right after drag
    await page.locator(".fa-hud-lanes button", { hasText: "下游落库" }).click()
    await expect
      .poll(async () => world.getAttribute("transform"))
      .not.toBe(transformAfterDrag)
  })
})
