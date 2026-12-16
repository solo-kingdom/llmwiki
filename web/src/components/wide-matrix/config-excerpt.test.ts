import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { FlowAtlasSpec } from "@/types"
import {
  cleanPoolTokens,
  computeLinkageHighlight,
  excelColLetter,
  extractMatrixConfigExcerpt,
  formatConfigContent,
  parsePoolTokens,
} from "./config-excerpt"
import { WideMatrixViewer } from "./wide-matrix-viewer"

const SAMPLE_MATRIX_SPEC: FlowAtlasSpec = {
  meta: {
    title: "Order Fulfillment Logical Wide Matrix",
    subtitle: "Intake -> Routing -> Settlement",
    diagramType: "matrix",
    mode: "standard",
    width: 1680,
    height: 720,
  },
  configs: {
    routing_rules: {
      title: "Warehouse Routing Rules",
      source: "config/routing_rules.json",
      format: "json",
      content: JSON.stringify([
        { id: 1, channel: "web", warehouse: "WH-EAST" },
        { id: 121, channel: "wholesale", warehouse: "WH-BULK" },
      ]),
      note: "Maps order channel to warehouse",
    },
    settlement_policy: {
      title: "Settlement Policy",
      source: "config/settlement.txt",
      format: "text",
      content: "# Physical\nphysical\tT+7\tauto\n# Digital\ndigital\tT+1\tinstant",
    },
  },
  lanes: [],
  services: [],
  nodes: [],
  edges: [],
  concepts: [
    { id: "c_order", cat: "entity", name: "OrderDraft", plain: "Normalized customer order", nodes: [], desc: "" },
  ],
  matrix: {
    mergeCols: [0],
    columns: [
      {
        id: "col_ch",
        num: "1",
        title: "Order Channel",
        entity: "OrderDraft",
        phase: "Intake",
        phaseTone: "indigo",
        configKeys: ["routing_rules"],
      },
      { id: "col_wh", num: "2", title: "Warehouse", entity: "FulfillmentPlan", phase: "Fulfillment", phaseTone: "emerald" },
      { id: "col_set", num: "3", title: "Settlement", entity: "LedgerEntry", phase: "Finance", phaseTone: "rose" },
    ],
    bridges: [
      {
        id: "br_route",
        afterCol: 0,
        short: "routing",
        hopTag: "1->2",
        fromLabel: "OrderDraft",
        toLabel: "FulfillmentPlan",
        title: "Channel to Warehouse Routing",
        rules: ["Lookup channel in routing_rules.json"],
        configKeys: ["routing_rules"],
      },
      {
        id: "br_settle",
        afterCol: 1,
        short: "settle",
        hopTag: "2->3",
        fromLabel: "FulfillmentPlan",
        toLabel: "LedgerEntry",
        title: "Settlement Ledger Posting",
        rules: ["Apply T+7 or T+1 settlement cadence"],
        configKeys: ["settlement_policy"],
      },
    ],
    rows: [
      {
        id: "r_web_phys",
        group: "Physical",
        mergeKey: "web",
        cells: ["Web Storefront", "WH-EAST {{pool:skus}}", "T+7 Ledger"],
        bridgeNotes: { br_route: "Web storefront routes to WH-EAST." },
        pools: {
          skus: {
            label: "2 SKUs",
            title: "Eligible SKUs",
            headers: ["SKU", "Type"],
            rows: [
              ["SKU-001", "Physical"],
              ["SKU-002", "Bundle"],
            ],
          },
        },
        configMatchers: { routing_rules: ["1"], settlement_policy: ["physical"] },
      },
      {
        id: "r_web_dig",
        group: "Digital",
        mergeKey: "web",
        cells: ["Web Storefront", "Instant Delivery", "T+1 Ledger"],
        configMatchers: { settlement_policy: ["digital"] },
      },
    ],
    steps: [
      {
        id: "st_1",
        phase: "Intake",
        step: "1. Order Intake",
        entities: "Client -> OrderDraft",
        vars: "orderId",
        enumRefs: [{ id: "eg_ch", label: "ChannelEnum (2)" }],
        configKeys: ["routing_rules"],
        coupling: "Must align with fulfillment routing",
        sop: "Add new channel in routing_rules.json",
        refactor: "Keep core",
      },
    ],
    enumGroups: [
      {
        id: "eg_ch",
        step: "1. Order Intake",
        title: "ChannelEnum",
        headers: ["Code", "Name"],
        rows: [
          ["web", "Web Storefront"],
          ["app", "Mobile App"],
        ],
      },
    ],
    linkage: {
      columns: [
        {
          id: "lc_ch",
          title: "Channel",
          entity: "OrderDraft",
          configKeys: ["routing_rules"],
          items: [
            { id: "li_web", label: "web", configKeys: ["routing_rules"], matchTokens: ["web"] },
            { id: "li_bulk", label: "wholesale" },
          ],
        },
        {
          id: "lc_wh",
          title: "Warehouse",
          entity: "FulfillmentPlan",
          items: [
            { id: "li_east", label: "WH-EAST" },
            { id: "li_pack", label: "GiftWrap" },
            { id: "li_bulk_wh", label: "WH-BULK" },
          ],
        },
      ],
      links: [
        { from: "li_web", to: "li_east", role: "primary" },
        { from: "li_east", to: "li_pack", role: "companion" },
        { from: "li_pack", to: "li_bulk_wh", role: "primary" },
      ],
    },
    governance: {
      configMeta: {
        routing_rules: { disposition: "core", target: "Core Routing", reason: "Runtime warehouse dispatch" },
      },
      driftNotes: [{ severity: "warn", title: "Sample Drift", detail: "Check unused channel keys" }],
    },
  },
}

describe("Wide Matrix config excerpt, tokens, and linkage helpers", () => {
  it("extracts boundary-aware JSON array snippets, JSON object keys, and text lines", () => {
    const jsonRaw = SAMPLE_MATRIX_SPEC.configs!.routing_rules!.content
    const ex = extractMatrixConfigExcerpt(jsonRaw, "json", ["1"])
    expect(ex).not.toBeNull()
    expect(ex!.matchCount).toBe(1)
    expect(ex!.excerpt).toContain("WH-EAST")
    expect(ex!.excerpt).not.toContain("WH-BULK")

    const objEx = extractMatrixConfigExcerpt(
      JSON.stringify({ alpha: { enabled: true }, beta: { enabled: false } }),
      "json",
      ["beta"],
    )
    expect(objEx?.matchCount).toBe(1)
    expect(objEx?.excerpt).toContain("beta")
    expect(objEx?.excerpt).not.toContain("alpha")

    const txtRaw = SAMPLE_MATRIX_SPEC.configs!.settlement_policy!.content
    const exTxt = extractMatrixConfigExcerpt(txtRaw, "text", ["digital"])
    expect(exTxt).not.toBeNull()
    expect(exTxt!.excerpt).toContain("# Digital")
    expect(exTxt!.excerpt).toContain("T+1")

    expect(formatConfigContent('{"a":1}', "json")).toContain('\n  "a": 1\n')
    expect(excelColLetter(0)).toBe("A")
    expect(excelColLetter(25)).toBe("Z")
    expect(excelColLetter(26)).toBe("AA")
  })

  it("parses and cleans inline pool tokens cleanly", () => {
    const segs = parsePoolTokens("WH-EAST {{pool:skus}} -> ok")
    expect(segs).toEqual([
      { kind: "text", text: "WH-EAST " },
      { kind: "pool", poolId: "skus" },
      { kind: "text", text: " -> ok" },
    ])
    expect(cleanPoolTokens("WH-EAST {{pool:skus}}", SAMPLE_MATRIX_SPEC.matrix!.rows[0]!.pools)).toBe("WH-EAST 2 SKUs")
  })

  it("propagates primary links without cascading through companion items", () => {
    const hl = computeLinkageHighlight(SAMPLE_MATRIX_SPEC.matrix!.linkage!, "li_web")
    expect(hl.roles.get("li_web")).toBe("focus")
    expect(hl.roles.get("li_east")).toBe("primary")
    expect(hl.roles.get("li_pack")).toBe("companion")
    expect(hl.roles.has("li_bulk_wh")).toBe(false)
    expect(hl.hitConfigKeys.has("routing_rules")).toBe(true)
  })
})

describe("WideMatrixViewer SSR render", () => {
  it("renders frozen flow table, bridge columns, pool chips, and bottom Excel sheet tabs", () => {
    const html = renderToStaticMarkup(React.createElement(WideMatrixViewer, { spec: SAMPLE_MATRIX_SPEC }))
    expect(html).toContain('data-testid="wm-flow-table"')
    expect(html).toContain("wm-freeze-col")
    expect(html).toContain("Web Storefront")
    expect(html).toContain("2 SKUs ↗")
    expect(html).toContain('data-wm-bridge-row="br_route:r_web_phys"')
    expect(html).toContain('data-wm-tab="flow"')
    expect(html).toContain('data-wm-tab="steps"')
    expect(html).toContain('data-wm-tab="linkage"')
    expect(html).toContain('data-wm-tab="configs"')
    expect(html).toContain('data-wm-tab="enums"')
    expect(html).toContain('data-wm-tab="governance"')
  })
})
