---
name: llmwiki-matrix-atlas
description: 编写 llmwiki 蓝图「宽表矩阵图谱」（Wide Matrix Atlas，`meta.diagramType="matrix"`）：最左冻结多行源对象并纵向合并、从左到右拉通实体列、列间收敛为可点击 ⇄ 转换桥弹窗（规则 + 按行切片命中配置片段 + 完整原文）、行内可点 ID/枚举池、环节与枚举字典附表，以及可选跨列联动表与 PM 治理视图（漂移/耦合/SOP/重构）。适用于多输入形态 × 多实体 × 多配置 × 多枚举需要从左到右一眼看清端到端映射的场景；单主干步骤伪代码流程用 llmwiki-flow-atlas，2D 多维分层系统架构用 llmwiki-arch-atlas。
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
  lang: zh
---

# llmwiki-matrix-atlas（逻辑宽表矩阵图谱规范）

llmwiki 蓝图内置的 **逻辑宽表矩阵图谱（`meta.diagramType: "matrix"`）** 编写规范。完全独立自足：Agent 只需产出结构化逻辑 JSON，由 llmwiki 服务端完成结构校验、凭据脱敏检查、5 类字典自动拆解与实时水合（`refItemId`），并在 Web 端原生渲染为多工作表交互式电子表格工作台，**无需任何外部脚本或静态 HTML 生成器**。

## 何时选 Matrix Atlas vs Flow / Architecture Atlas

| 选 **`llmwiki-matrix-atlas`**（`"matrix"`） | 选 **`llmwiki-flow-atlas`**（`"flow"`） | 选 **`llmwiki-arch-atlas`**（`"architecture"`） |
| --- | --- | --- |
| 存在多种源输入形态 × 多环节实体 × 大量配置/枚举/模板池，读者需要**从左到右按行一眼拉通**映射关系、转换规则与配置耦合 | 单主干请求链、数据流水线或状态机，重点表达嵌套步骤 `flow[]`、循环分支、中文伪代码与输入输出样例 | 按运行态分层（在线/近线/离线）× 业务域等正交维度划分的复杂系统全景、服务边界与多向回流闭环 |
| 主视图是**冻结首列的左→右逻辑宽表 + 列间 `⇄` 转换桥弹窗**，配套环节总表、配置/枚举附表与可选联动/治理视图 | 主视图是 1D 泳道流程画布 | 主视图是 2D 分层嵌套沙盘画布 |

## 建模方法论与防踩坑红线

编写 JSON 前按以下五步闭环采证与建模：

1. **锁定最左源对象轴（一种输入类型一组行）**：
   - Column 0（默认 `freeze: true` 冻结在左侧）按真实上游输入类型分行（如素材格式、订单渠道、支付方式），向右按业务分支展开，同源多行用 `mergeKey` + `mergeCols` 自动纵向合并。
   - 并行旁路（如异步转码/裂变并在下游汇合）显式保留在对应位置，并通过下游桥的 `fromCol` 指明真实上游输入列；现网无引用的僵尸/废弃路径显式标 `isDead: true` 暴露出来，不悄悄隐藏。
2. **列头只放领域实体，严禁代码临时变量污染**：
   - `matrix.columns[]` 只放持久化实体、物理表或跨服务协议契约（如 `OrderDraft`、`FulfillmentPlan`、`LedgerEntry`）。进程内临时结构（如 `ValidMap`、`SortedBucket`）下沉到 `bridges[].rules` 或 `steps[].vars`，不放在实体列头。
3. **单元格极简可读，转换关系与大 ID 池全部收敛到弹窗**：
   - 单元格只放实体值、关键枚举与状态（≤3 短行），禁止手造模糊假标签（必须对照源码或配置真实枚举值）。
   - 所有跨环节转换公式、拼接键、过滤门禁与配置依赖收敛到列间 `bridges[]`（`afterCol: i`），用户点击 `⇄` 图标即可弹出「输入→产出对比卡 + 本行特例 `bridgeNotes` + 转换规则 + 按 `configMatchers` 精准切片的配置片段 + 100% 完整原文」。
   - 行内较长的模板/SKU/ID 列表收入 `row.pools{}`，在单元格用 `{{pool:<poolId>}}` 渲染为可点击芯片，既不撑爆单元格又不丢明细。
4. **全量配置顶层去重与强制脱敏**：
   - 所有配置统一收拢在顶层 `configs{}`（写清 `source`、`verifiedAt`、`format` 与完整 `content`）；密码、Token、API Key 与含认证段连接串必须替换为 `<redacted>`（服务端 `SECRET_LEAK` 强拦截）。
   - 每份 `configs{}` 都须至少挂到某一列、转换桥、环节或联动项，避免出现 `MATRIX_ORPHAN_CONFIG` 孤儿告警。
5. **按读者需求按需补充附表与治理视图**：
   - `steps[]` + `enumGroups[]`：产品经理/研发视角的逐环节总表（实体、变量 ID、可点击枚举/配置芯片、耦合点、上新下线要点、重构判定）。
   - `linkage`：跨列极简联动表——直接上下游标 `role: "primary"`（实线传递），同组合异类搭档标 `"companion"`、全局共享资产标 `"global_req"`（虚线单跳不外扩，杜绝跨分支误亮）。
   - `governance`：跨表漂移诊断（`driftNotes`）、隐式耦合簇（`couplingClusters`）、上新/倒序下线剧本（`playbooks`）与重构精简蓝图（`refactorSummary`）。

## 逻辑宽表 Spec 契约

省略全部 SVG 像素坐标（`lanes`/`nodes`/`edges` 保持空数组 `[]`），设置 `meta.diagramType: "matrix"` 并填写 `matrix`：

```json
{
  "meta": {
    "title": "订单履约端到端逻辑宽表",
    "subtitle": "渠道下单 · 仓库路由 · 财务清分",
    "diagramType": "matrix",
    "mode": "standard"
  },
  "configs": {
    "routing_rules": {
      "title": "分仓路由规则",
      "source": "config/routing_rules.json",
      "verifiedAt": "2026-01-15",
      "format": "json",
      "content": "[{\"channel\":\"web\",\"warehouse\":\"WH-EAST\"},{\"channel\":\"app\",\"warehouse\":\"WH-WEST\"}]",
      "note": "按渠道路由至对应履约仓"
    }
  },
  "concepts": [
    { "id": "ent_order", "cat": "entity", "name": "OrderDraft", "plain": "下单校验后的标准订单草稿" }
  ],
  "matrix": {
    "mergeCols": [0],
    "columns": [
      { "id": "col_in", "num": "①", "title": "下单渠道", "entity": "OrderDraft", "phase": "接单", "phaseTone": "indigo", "width": 170 },
      { "id": "col_wh", "num": "②", "title": "履约分仓", "entity": "FulfillmentPlan", "phase": "履约", "phaseTone": "emerald", "width": 180 },
      { "id": "col_set", "num": "③", "title": "清分入账", "entity": "LedgerEntry", "phase": "结算", "phaseTone": "rose", "width": 160 }
    ],
    "bridges": [
      {
        "id": "br_route",
        "afterCol": 0,
        "short": "路由",
        "hopTag": "①→②",
        "fromLabel": "① OrderDraft",
        "toLabel": "② FulfillmentPlan",
        "title": "渠道分仓路由与锁库存",
        "rules": ["按 routing_rules.json 匹配渠道并锁定对应仓库存"],
        "configKeys": ["routing_rules"]
      },
      {
        "id": "br_settle",
        "afterCol": 1,
        "short": "清分",
        "hopTag": "②→③",
        "fromLabel": "② FulfillmentPlan",
        "toLabel": "③ LedgerEntry",
        "title": "清分账期生成",
        "rules": ["实物单走 T+7 账期，虚拟单走 T+1 实时清分"],
        "configKeys": []
      }
    ],
    "rows": [
      {
        "id": "row_web_physical",
        "group": "实物商品",
        "mergeKey": "web",
        "cells": ["Web 商城", "WH-EAST 华东仓 {{pool:skus}}", "T+7 账期入账"],
        "bridgeNotes": { "br_route": "Web 实物订单固定路由至华东仓。" },
        "pools": {
          "skus": {
            "label": "2 个 SKU",
            "title": "可用实物 SKU 明细",
            "headers": ["SKU", "类目"],
            "rows": [["SKU-101", "硬件"], ["SKU-102", "配件"]]
          }
        },
        "configMatchers": { "routing_rules": ["web"] }
      },
      {
        "id": "row_fax_legacy",
        "group": "已废弃",
        "isDead": true,
        "cells": ["🔴 传真下单（僵尸入口）", "-", "-"]
      }
    ]
  }
}
```

### 核心字段速查

- `matrix.columns[]`：`id`、`num?`、`title`、`entity`、`sub?`、`phase?`、`phaseTone?`（`slate|indigo|teal|emerald|amber|rose`）、`width?`、`freeze?`（首列默认 `true`）、`configKeys?`、`refItemId?` / `drillDownFlowSlug?`（实时蓝图字典跳转与下钻）。
- `matrix.bridges[]`：`id`、`afterCol`（`0..columns.length-2`）、`short`、`hopTag?`、`fromCol?`（并行分支时指定真实上游列索引）、`fromLabel`、`toLabel`、`title`、`rules[]`、`configKeys[]`。
- `matrix.rows[]`：`id`、`group`（筛选胶囊）、`mergeKey?`（在 `mergeCols`/`mergeBridges` 自动纵向合并）、`isDead?`、`stopAfterBridge?`、`cells[]`（长度须严格等于 `columns.length`，支持 `{{pool:<poolId>}}`）、`bridgeNotes?`、`pools?`、`configMatchers?`（`configKey -> string[]` 关键词数组，弹窗自动按行切片 JSON/文本配置）。
- 可选扩展视图：`matrix.steps[]`、`matrix.enumGroups[]`、`matrix.linkage`（`columns[]` + `links[]`）、`matrix.governance`（`configMeta`、`driftNotes`、`couplingClusters`、`playbooks`、`refactorSummary`）。

## 服务端校验与导入工作流

1. **只读校验 Spec**：
   - HTTP：`POST /api/v1/mirror/flows/validate` 传 `{ "category": "flows", "spec": <逻辑宽表 JSON> }`（或调用 `POST /api/v1/mirror/flows/layout`）。
   - 核对 `valid === true`、`diagramType === "matrix"`、0 错误（自动检查单元格列数对齐、桥索引越界、悬空配置/池/枚举/联动引用及 `SECRET_LEAK` 脱敏）且无孤儿配置告警。
2. **Dry-Run 预览并导入蓝图**：
   - 写前先查 `GET /api/v1/spaces/<id>/rules` 与 `GET /api/v1/mirror/tree` 确认字典目录 `folder_path`；
   - 调用 `POST /api/v1/mirror/flows/import-spec`（或 MCP `mirror_import_flow_spec`），传 `target_category: "flows"`（或 `"architecture"`）与 `dry_run: true`，核对配置/实体复用与新建计划无误后改 `dry_run: false` 落库；
   - 通过 `parent_flow_slug`、`drillDownFlowSlug`、`documented_by` 或 `POST /api/v1/mirror/items/:id/links` 与相关流程图、架构图及 Wiki 页面建立双向互链。
