import fs from "node:fs"
import path from "node:path"
import { expect, test } from "@playwright/test"

const sampleSpace = {
  id: "personal",
  name: "Personal Space",
  description: "Wide Matrix E2E regression space",
  kind: "private",
  visibility: "private",
  allow_public: false,
  mirror_enabled: true,
  sort_order: 0,
  role: "admin",
  mounted_space_ids: [],
}

const routingRulesJson = JSON.stringify(
  [
    {
      skuType: "physical_std",
      warehousePool: ["WH-EAST", "WH-WEST"],
      carrierMode: "parcel",
      slaHours: 48,
      requiresPacking: true,
    },
    {
      skuType: "cold_chain",
      warehousePool: ["WH-COLD-01"],
      carrierMode: "reefer",
      slaHours: 12,
      requiresPacking: true,
      tempRangeC: "2..8",
    },
    {
      skuType: "digital_key",
      warehousePool: [],
      carrierMode: "email_webhook",
      slaHours: 1,
      requiresPacking: false,
    },
  ],
  null,
  2,
)

const carrierPolicyJson = JSON.stringify(
  {
    parcel: { defaultCarrier: "CARRIER_FAST", maxWeightKg: 30, insuranceThresholdUsd: 200 },
    reefer: { defaultCarrier: "CARRIER_COLD", maxWeightKg: 15, dryIceRequired: true },
    email_webhook: { defaultCarrier: "NOTIFY_SMTP", retryCount: 3 },
  },
  null,
  2,
)

const taxRulesText = [
  "TAX_STANDARD_GOODS=0.08",
  "TAX_COLD_CHAIN_FOOD=0.04",
  "TAX_DIGITAL_SERVICE=0.06",
  "TAX_DISCONTINUED_SKU=BLOCKED",
].join("\n")

const mockMatrixItem = {
  id: "matrix-e2e-fixture",
  space_id: "personal",
  category: "flows",
  folder_path: "fulfillment",
  slug: "order-fulfillment-wide-matrix",
  title: "Order Fulfillment E2E Wide Matrix",
  plain: "Left-to-right SKU to Invoice fulfillment matrix",
  summary: "Generic e-commerce fulfillment wide matrix fixture for Playwright E2E",
  tags: ["matrix", "fulfillment"],
  markdown_body: "",
  version: 1,
  created_at: "2026-12-16T00:00:00Z",
  updated_at: "2026-12-16T00:00:00Z",
  payload: {
    spec: {
      meta: {
        title: "Order Fulfillment E2E Wide Matrix",
        subtitle: "SKU Catalog -> Cart -> Order -> Allocation -> Dispatch -> Invoice",
        diagramType: "matrix",
        width: 1400,
        height: 760,
      },
      lanes: [],
      services: [],
      nodes: [],
      edges: [],
      concepts: [
        {
          id: "sku_item",
          cat: "entity",
          name: "SkuCatalogItem",
          alias: "sku_catalog",
          plain: "Canonical product catalog unit determining storage and fulfillment routing.",
          source: "catalog/models/sku.ts:1-60",
          nodes: [],
        },
        {
          id: "order_record",
          cat: "entity",
          name: "OrderRecord",
          alias: "orders",
          plain: "Customer order aggregate persisted after checkout authorization.",
          source: "order/models/order.ts:1-85",
          nodes: [],
        },
      ],
      configs: {
        routing_rules: {
          title: "Warehouse & Channel Routing Rules",
          source: "config/fulfillment/routing_rules.json",
          format: "json",
          content: routingRulesJson,
        },
        carrier_policy: {
          title: "Carrier Dispatch Policy",
          source: "config/shipping/carrier_policy.json",
          format: "json",
          content: carrierPolicyJson,
        },
        tax_rules: {
          title: "Tax & Invoicing Rate Matrix",
          source: "config/billing/tax_rules.env",
          format: "text",
          content: taxRulesText,
        },
      },
      matrix: {
        mergeCols: [0],
        mergeBridges: [0],
        columns: [
          {
            id: "col_sku",
            num: "①",
            title: "SKU Type",
            entity: "SkuCatalogItem",
            sub: "sku_type",
            phase: "Catalog",
            phaseTone: "slate",
            width: 176,
            freeze: true,
          },
          {
            id: "col_cart",
            num: "②",
            title: "Cart Bucket",
            entity: "CartLineGroup",
            sub: "bucket_kind",
            phase: "Checkout",
            phaseTone: "indigo",
            width: 170,
          },
          {
            id: "col_order",
            num: "③",
            title: "Order Type",
            entity: "OrderRecord",
            sub: "order_kind",
            phase: "Checkout",
            phaseTone: "indigo",
            width: 176,
            configKeys: ["routing_rules"],
          },
          {
            id: "col_alloc",
            num: "④",
            title: "Warehouse Allocation",
            entity: "AllocationTicket",
            sub: "wh_pool",
            phase: "Fulfillment",
            phaseTone: "teal",
            width: 196,
            configKeys: ["routing_rules"],
          },
          {
            id: "col_ship",
            num: "⑤",
            title: "Carrier Dispatch",
            entity: "ShipmentParcel",
            sub: "carrier_mode",
            phase: "Fulfillment",
            phaseTone: "emerald",
            width: 196,
            configKeys: ["carrier_policy"],
          },
          {
            id: "col_notify",
            num: "⑥",
            title: "Delivery Channel",
            entity: "DeliveryReceipt",
            sub: "channel",
            phase: "Delivery",
            phaseTone: "amber",
            width: 176,
          },
          {
            id: "col_invoice",
            num: "⑦",
            title: "Tax & Invoice",
            entity: "InvoiceLedger",
            sub: "tax_code",
            phase: "Billing",
            phaseTone: "rose",
            width: 186,
            configKeys: ["tax_rules"],
          },
        ],
        bridges: [
          {
            id: "b_sku_cart",
            afterCol: 0,
            short: "分组",
            hopTag: "①→②",
            fromLabel: "SkuCatalogItem",
            toLabel: "CartLineGroup",
            title: "SKU 入车分桶",
            rules: ["按温控与交付形态拆分为普通包裹桶、冷链桶或虚拟交付桶", "下架 SKU 在加购前直接拦截"],
            configKeys: ["routing_rules"],
          },
          {
            id: "b_cart_order",
            afterCol: 1,
            short: "拆单",
            hopTag: "②→③",
            fromLabel: "CartLineGroup",
            toLabel: "OrderRecord",
            title: "购物车拆单落库",
            rules: ["不同温控桶独立拆单以隔离 SLA 与运费计算"],
            configKeys: ["routing_rules"],
          },
          {
            id: "b_order_alloc",
            afterCol: 2,
            short: "分仓",
            hopTag: "③→④",
            fromLabel: "OrderRecord",
            toLabel: "AllocationTicket",
            title: "库存预占与分仓路由",
            rules: ["按 skuType 查 routing_rules.json 选仓库池", "虚拟商品跳过库存预占直接进入发码"],
            configKeys: ["routing_rules"],
          },
          {
            id: "b_alloc_ship",
            afterCol: 3,
            short: "选运",
            hopTag: "④→⑤",
            fromLabel: "AllocationTicket",
            toLabel: "ShipmentParcel",
            title: "承运商与包材匹配",
            rules: ["依据 carrierMode 读取 carrier_policy.json 限重与温控包材规则"],
            configKeys: ["carrier_policy"],
          },
          {
            id: "b_ship_notify",
            afterCol: 4,
            short: "履约",
            hopTag: "⑤→⑥",
            fromLabel: "ShipmentParcel",
            toLabel: "DeliveryReceipt",
            title: "签收 / 异步回执",
            rules: ["实体签收触发物流回调；虚拟密钥通过 SMTP/Webhook 即时投递"],
            configKeys: [],
          },
          {
            id: "b_notify_inv",
            afterCol: 5,
            short: "计税",
            hopTag: "⑥→⑦",
            fromLabel: "DeliveryReceipt",
            toLabel: "InvoiceLedger",
            title: "税率匹配与开票入账",
            rules: ["按商品税码映射 tax_rules.env 并锁定开票税率"],
            configKeys: ["tax_rules"],
          },
        ],
        rows: [
          {
            id: "row_std_express",
            group: "实体履约",
            mergeKey: "grp_std",
            cells: [
              "physical_std\n标准实体商品",
              "bucket_parcel\n普通包裹桶",
              "ORD_STD_EXPRESS\n加急快递单",
              "WH-EAST / WH-WEST\n常规多仓 {{pool:wh_pool_std}}",
              "CARRIER_FAST\n标准次日达 (≤30kg)",
              "POD 签收单\n48h SLA",
              "TAX_STANDARD_GOODS\n8% 增值税发票",
            ],
            bridgeNotes: {
              b_order_alloc: "标准实体加急单优先命中就近 WH-EAST，缺货时降级 WH-WEST。",
              b_alloc_ship: "单箱超 30kg 自动拆箱，货值 > $200 强制保价。",
            },
            configMatchers: {
              routing_rules: ["physical_std"],
              carrier_policy: ["parcel"],
              tax_rules: ["TAX_STANDARD_GOODS"],
            },
            pools: {
              wh_pool_std: {
                label: "2 个常规仓",
                title: "标准实体商品可用仓库池",
                headers: ["仓库编号", "大区", "日吞吐上限", "状态"],
                rows: [
                  ["WH-EAST", "华东", "120,000 单/日", "🟢 正常"],
                  ["WH-WEST", "华西", "80,000 单/日", "🟢 正常"],
                ],
              },
            },
          },
          {
            id: "row_std_econ",
            group: "实体履约",
            mergeKey: "grp_std",
            cells: [
              "physical_std\n标准实体商品",
              "bucket_parcel\n普通包裹桶",
              "ORD_STD_ECON\n经济陆运单",
              "WH-WEST\n集货经济仓",
              "CARRIER_FAST\n经济陆运 (≤30kg)",
              "POD 签收单\n72h SLA",
              "TAX_STANDARD_GOODS\n8% 增值税发票",
            ],
            configMatchers: {
              routing_rules: ["physical_std"],
              carrier_policy: ["parcel"],
              tax_rules: ["TAX_STANDARD_GOODS"],
            },
          },
          {
            id: "row_cold",
            group: "冷链履约",
            cells: [
              "cold_chain\n生鲜冷链商品",
              "bucket_cold\n冷链温控桶",
              "ORD_COLD_12H\n12h 生鲜急送单",
              "WH-COLD-01\n2~8°C 冷库",
              "CARRIER_COLD\n冷链专车 (配干冰)",
              "温控签名回执\n12h SLA",
              "TAX_COLD_CHAIN_FOOD\n4% 农产品优惠税",
            ],
            bridgeNotes: {
              b_alloc_ship: "冷链单强制校验 dryIceRequired=true 且单箱 ≤15kg。",
            },
            configMatchers: {
              routing_rules: ["cold_chain"],
              carrier_policy: ["reefer"],
              tax_rules: ["TAX_COLD_CHAIN_FOOD"],
            },
          },
          {
            id: "row_digital",
            group: "虚拟履约",
            cells: [
              "digital_key\n虚拟激活码",
              "bucket_digital\n虚拟即时桶",
              "ORD_DIGITAL\n免物流虚拟单",
              "- (跳过分仓)",
              "NOTIFY_SMTP\n邮件/Webhook 投递",
              "异步回执 200\n1h SLA",
              "TAX_DIGITAL_SERVICE\n6% 数字服务税",
            ],
            configMatchers: {
              routing_rules: ["digital_key"],
              carrier_policy: ["email_webhook"],
              tax_rules: ["TAX_DIGITAL_SERVICE"],
            },
          },
          {
            id: "row_dead_sku",
            group: "阻断/僵尸",
            isDead: true,
            cells: [
              "discontinued_sku\n已下架历史 SKU",
              "✕ 加购入口阻断",
              "-",
              "-",
              "-",
              "-",
              "TAX_DISCONTINUED_SKU (BLOCKED)",
            ],
            bridgeNotes: {
              b_sku_cart: "该 SKU 已进入历史冻结名单，前端和网关双层拦截不允许下单。",
            },
            configMatchers: {
              tax_rules: ["TAX_DISCONTINUED_SKU"],
            },
          },
        ],
        steps: [
          {
            id: "st_alloc",
            phase: "Fulfillment",
            phaseTone: "teal",
            step: "④ 库存预占与分仓",
            entities: "OrderRecord → AllocationTicket",
            vars: "skuType, warehousePool",
            enumRefs: [{ id: "enum_wh", label: "3 个仓库池" }],
            configKeys: ["routing_rules"],
            coupling: "与 carrier_policy.json 通过 carrierMode 弱耦合",
            sop: "新增商品形态需同步配置 warehousePool 与 carrierMode",
            refactor: "内核保留：统一为单一路由规则表",
          },
          {
            id: "st_ship",
            phase: "Fulfillment",
            phaseTone: "emerald",
            step: "⑤ 承运商匹配",
            entities: "AllocationTicket → ShipmentParcel",
            vars: "carrierMode, maxWeightKg",
            enumRefs: [{ id: "enum_carrier", label: "3 类运力" }],
            configKeys: ["carrier_policy"],
            coupling: "依赖上一步产出的 carrierMode 字符串",
            sop: "下线承运商前须先切流 routing_rules.json",
            refactor: "合并收敛：并入统一 FulfillmentProfile",
          },
        ],
        enumGroups: [
          {
            id: "enum_wh",
            step: "④ 分仓",
            title: "仓库池枚举清单",
            headers: ["仓库 ID", "类型", "温控要求", "说明"],
            rows: [
              ["WH-EAST", "常规仓", "常温", "华东主力仓"],
              ["WH-WEST", "常规仓", "常温", "华西/经济仓"],
              ["WH-COLD-01", "冷库", "2~8°C", "生鲜专仓"],
            ],
          },
          {
            id: "enum_carrier",
            step: "⑤ 选运",
            title: "承运模式清单",
            headers: ["carrierMode", "默认承运商", "限重", "说明"],
            rows: [
              ["parcel", "CARRIER_FAST", "30kg", "标准快递"],
              ["reefer", "CARRIER_COLD", "15kg", "干冰冷链"],
              ["email_webhook", "NOTIFY_SMTP", "-", "虚拟直发"],
            ],
          },
        ],
        linkage: {
          columns: [
            {
              id: "lk_sku",
              num: "①",
              title: "SKU 形态",
              entity: "SkuCatalogItem",
              field: "sku_type",
              accent: "#475569",
              configKeys: ["routing_rules"],
              items: [
                { id: "sku_std", label: "physical_std", matchTokens: ["physical_std"] },
                { id: "sku_cold", label: "cold_chain", matchTokens: ["cold_chain"] },
                { id: "sku_dig", label: "digital_key", matchTokens: ["digital_key"] },
              ],
            },
            {
              id: "lk_pack",
              num: "②",
              title: "包材/温控",
              entity: "PackingProfile",
              field: "pack_mode",
              accent: "#0d9488",
              configKeys: ["carrier_policy"],
              items: [
                { id: "pack_box", label: "标准纸箱", matchTokens: ["parcel"] },
                { id: "pack_ice", label: "保温箱 + 干冰", matchTokens: ["reefer"] },
                { id: "pack_none", label: "无需包装", matchTokens: ["email_webhook"] },
              ],
            },
            {
              id: "lk_carrier",
              num: "③",
              title: "承运通道",
              entity: "CarrierChannel",
              field: "carrier_code",
              accent: "#059669",
              configKeys: ["carrier_policy"],
              items: [
                { id: "car_fast", label: "CARRIER_FAST", matchTokens: ["parcel"] },
                { id: "car_cold", label: "CARRIER_COLD", matchTokens: ["reefer"] },
                { id: "car_smtp", label: "NOTIFY_SMTP", matchTokens: ["email_webhook"] },
              ],
            },
            {
              id: "lk_tax",
              num: "④",
              title: "开票税码",
              entity: "TaxLedger",
              field: "tax_code",
              accent: "#e11d48",
              configKeys: ["tax_rules"],
              items: [
                { id: "tax_std", label: "TAX_STANDARD_GOODS", matchTokens: ["TAX_STANDARD_GOODS"] },
                { id: "tax_cold", label: "TAX_COLD_CHAIN_FOOD", matchTokens: ["TAX_COLD_CHAIN_FOOD"] },
                { id: "tax_dig", label: "TAX_DIGITAL_SERVICE", matchTokens: ["TAX_DIGITAL_SERVICE"] },
              ],
            },
          ],
          links: [
            { from: "sku_std", to: "pack_box", role: "primary" },
            { from: "pack_box", to: "car_fast", role: "primary" },
            { from: "car_fast", to: "tax_std", role: "primary" },
            { from: "sku_cold", to: "pack_ice", role: "primary" },
            { from: "pack_ice", to: "car_cold", role: "primary" },
            { from: "car_cold", to: "tax_cold", role: "primary" },
            // Companion edge: standard SKU can optionally bundle a cold ice-pack companion,
            // MUST NOT cascade from pack_ice -> car_cold -> tax_cold!
            { from: "sku_std", to: "pack_ice", role: "companion" },
            // Global requirement edge: digital receipts always attach tax_dig
            { from: "sku_std", to: "tax_dig", role: "global_req" },
            { from: "sku_dig", to: "pack_none", role: "primary" },
            { from: "pack_none", to: "car_smtp", role: "primary" },
            { from: "car_smtp", to: "tax_dig", role: "primary" },
          ],
        },
        governance: {
          configMeta: {
            routing_rules: {
              step: "③→④ 分仓",
              cluster: "履约路由簇",
              disposition: "core",
              target: "保留为统一 FulfillmentProfile SSOT",
              reason: "决定仓配拓扑的核心单一事实源",
            },
            carrier_policy: {
              step: "④→⑤ 选运",
              cluster: "履约路由簇",
              disposition: "consolidate",
              target: "合并进 FulfillmentProfile",
              reason: "目前通过 carrierMode 隐式关联，存在漂移风险",
            },
            tax_rules: {
              step: "⑥→⑦ 计税",
              cluster: "财务计税",
              disposition: "retire",
              target: "迁移至统一计税微服务",
              drift: "TAX_DISCONTINUED_SKU 仍滞留在配置表",
              reason: "静态 env 文件缺少审批审计",
            },
          },
          driftNotes: [
            {
              severity: "warn",
              title: "历史下架税码滞留",
              detail: "tax_rules.env 中 TAX_DISCONTINUED_SKU 对应的 SKU 已在网关层阻断，可安排下线清理。",
            },
          ],
          couplingClusters: [
            {
              id: "cl_route",
              severity: "HIGH",
              title: "分仓与承运模式字符串隐式耦合",
              pain: "新增商品类型时必须同时修改 routing_rules.json 与 carrier_policy.json 里的 carrierMode。",
              target: "合并为单一强类型 FulfillmentProfile schema。",
              configKeys: ["routing_rules", "carrier_policy"],
            },
          ],
          playbooks: [
            {
              id: "pb_new_sku",
              title: "上新商品履约形态 SOP",
              steps: [
                { step: "1. 路由登记", action: "在 routing_rules.json 增加 skuType 与 warehousePool" },
                {
                  step: "2. 运力匹配",
                  action: "在 carrier_policy.json 补齐 carrierMode 限重与包材规则",
                  pitfall: "漏配会导致打包服务回退默认限重报错",
                },
                { step: "3. 税码校验", action: "在 tax_rules.env 登记税率并通过沙盒验单" },
              ],
            },
          ],
          refactorSummary: {
            before: "3 份分散配置",
            after: "1 份强类型 Profile + 独立计税服务",
            coreDomains: [
              { name: "FulfillmentProfile", desc: "统一承载 SKU 形态 → 仓池 → 运力限重的声明式契约" },
            ],
            quickWins: ["清理 tax_rules.env 里的 TAX_DISCONTINUED_SKU 死条目"],
          },
        },
      },
    },
  },
  references: { outgoing: [], incoming: [] },
}

async function captureIfRequested(page: import("@playwright/test").Page, name: string): Promise<void> {
  const dir = process.env["WM_SCREENSHOT_DIR"]
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false })
}

test.describe("Wide Matrix Atlas Viewer (diagramType=matrix)", () => {
  test("renders frozen-column wide table, bridge excerpt modal, pool modal, anti-cascade linkage, and dark mode", async ({
    page,
  }) => {
    const errors: string[] = []
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`))
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`)
    })

    await page.setViewportSize({ width: 1440, height: 900 })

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
            user: { id: "u1", username: "admin", display_name: "Admin", role: "admin" },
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
                id: "matrix-e2e-fixture",
                category: "flows",
                folder_path: "fulfillment",
                slug: "order-fulfillment-wide-matrix",
                title: "Order Fulfillment E2E Wide Matrix",
                plain: "Left-to-right SKU to Invoice fulfillment matrix",
                updated_at: "2026-12-16T00:00:00Z",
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
      if (url.includes("/mirror/items/matrix-e2e-fixture")) {
        return route.fulfill({ json: mockMatrixItem })
      }
      return route.fulfill({ json: {} })
    })

    await page.goto("/mirror/item/matrix-e2e-fixture", { waitUntil: "networkidle" })

    // 1. Dispatches WideMatrixViewer (and NOT FlowAtlas SVG)
    const viewer = page.getByTestId("wide-matrix-viewer")
    await expect(viewer).toBeVisible()
    await expect(page.locator(".fa-node-group")).toHaveCount(0)
    await expect(page.getByTestId("wm-flow-table")).toBeVisible()
    await captureIfRequested(page, "01-light-flow-wide-table")

    // 2. Verify frozen Column A remains pinned during horizontal scroll
    const scroller = page.getByTestId("wm-scroll")
    const freezeCell = page.locator("tbody td.wm-freeze-col").first()
    const boxBefore = (await freezeCell.boundingBox())!
    const scrolled = await scroller.evaluate((el) => {
      el.scrollLeft = 520
      return el.scrollLeft
    })
    expect(scrolled).toBeGreaterThan(200)
    const boxAfter = (await freezeCell.boundingBox())!
    expect(Math.abs(boxAfter.x - boxBefore.x)).toBeLessThanOrEqual(2)
    await captureIfRequested(page, "02-light-flow-scrolled-frozen-col-a")

    // Scroll back left
    await scroller.evaluate((el) => {
      el.scrollLeft = 0
    })

    // 3. Click row-specific ⇄ bridge button -> modal shows conversion strip + row note + emerald surgical config excerpt
    await page.locator('[data-wm-bridge-row="b_order_alloc:row_std_express"]').click()
    const modal = page.getByTestId("wm-modal")
    await expect(modal).toBeVisible()
    await expect(modal).toContainText("本行特殊转换说明")
    await expect(modal).toContainText("优先命中就近 WH-EAST")
    await expect(modal).toContainText("physical_std")
    await expect(modal).toContainText("命中配置片段")
    await captureIfRequested(page, "03-light-bridge-modal-excerpt")

    // Close modal via Escape
    await page.keyboard.press("Escape")
    await expect(modal).toHaveCount(0)

    // 4. Click inline {{pool:...}} chip -> pool modal renders rows
    await page.locator(".wm-pool-chip").first().click()
    await expect(modal).toBeVisible()
    await expect(modal).toContainText("标准实体商品可用仓库池")
    await expect(modal).toContainText("WH-EAST")
    await page.keyboard.press("Escape")
    await expect(modal).toHaveCount(0)

    // 5. Group filter pills work cleanly
    await page.locator('[data-wm-group="冷链履约"]').click()
    await expect(page.locator('[data-testid="wm-flow-table"] tbody tr')).toHaveCount(1)
    await page.locator('[data-wm-group="all"]').click()
    await expect(page.locator('[data-testid="wm-flow-table"] tbody tr')).toHaveCount(5)

    // 6. Switch to 极简联动表 and verify anti-cascade highlight (solid primary + dashed companion, NO cascade through companion)
    await page.locator('[data-wm-tab="linkage"]').click()
    await expect(page.getByTestId("wm-linkage-table")).toBeVisible()
    await page.locator('[data-wm-link-item="sku_std"]').click()
    await expect(page.locator('[data-wm-link-item="sku_std"]')).toHaveClass(/is-focus/)
    await expect(page.locator('[data-wm-link-item="pack_box"]')).toHaveClass(/is-primary/)
    await expect(page.locator('[data-wm-link-item="car_fast"]')).toHaveClass(/is-primary/)
    await expect(page.locator('[data-wm-link-item="tax_std"]')).toHaveClass(/is-primary/)
    await expect(page.locator('[data-wm-link-item="pack_ice"]')).toHaveClass(/is-companion/)
    await expect(page.locator('[data-wm-link-item="tax_dig"]')).toHaveClass(/is-global/)
    // Anti-cascade assertion: pack_ice is companion, so its downstream car_cold & tax_cold MUST NOT be hit!
    // Default "仅看命中" hides non-hit items cleanly:
    await expect(page.locator('[data-wm-link-item="car_cold"]')).toHaveCount(0)
    await expect(page.locator('[data-wm-link-item="tax_cold"]')).toHaveCount(0)
    // Toggle off "仅看命中" -> non-hit items appear dimmed (is-dim), still not cascaded
    await page.getByRole("button", { name: "仅看命中" }).click()
    await expect(page.locator('[data-wm-link-item="car_cold"]')).toHaveClass(/is-dim/)
    await expect(page.locator('[data-wm-link-item="tax_cold"]')).toHaveClass(/is-dim/)
    await captureIfRequested(page, "04-light-linkage-anti-cascade")

    // 7. Switch across Steps, Configs, Enums, Governance tabs
    await page.locator('[data-wm-tab="steps"]').click()
    await expect(page.getByTestId("wm-steps-table")).toBeVisible()
    await page.locator('[data-wm-tab="configs"]').click()
    await expect(page.getByTestId("wm-configs-table")).toBeVisible()
    await page.locator('[data-wm-tab="enums"]').click()
    await expect(page.getByTestId("wm-enums-table")).toBeVisible()
    await page.locator('[data-wm-tab="governance"]').click()
    await expect(page.getByTestId("wm-governance-view")).toBeVisible()
    await captureIfRequested(page, "05-light-governance")

    // 8. Toggle dark mode and verify flow wide table + bridge modal readability
    await page.locator('[data-wm-tab="flow"]').click()
    await page.evaluate(() => document.documentElement.classList.add("dark"))
    await page.waitForTimeout(100)
    await captureIfRequested(page, "06-dark-flow-wide-table")
    await page.locator('[data-wm-bridge-row="b_order_alloc:row_std_express"]').click()
    await expect(modal).toBeVisible()
    await captureIfRequested(page, "07-dark-bridge-modal")
    await page.keyboard.press("Escape")

    expect(errors).toEqual([])
  })
})
