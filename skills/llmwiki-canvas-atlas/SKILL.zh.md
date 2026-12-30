---
name: llmwiki-canvas-atlas
description: 编写与维护 llmwiki 蓝图「画布（Canvas）」（category="canvas"）：将单项目或多项目完整业务逻辑拆解为可复用独立模块实体，实体间支持跨画布引用（card）与递归嵌套（nested）、业务逻辑结构化展示、动态面包屑下钻与免手算坐标批量声明式导入。适用于把一个或多个项目的完整业务逻辑梳理出来供人探索与遨游。
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
  lang: zh
---

# llmwiki-canvas-atlas（自由画布与可嵌套模块规范）

「画布（`canvas`）」是 llmwiki 蓝图排在首位的核心维度，用于把**一个或多个项目的完整业务逻辑**拆解为独立模块实体，并在可嵌套的自由画布中串联成供人沉浸式**探索与遨游**的活地图。

## 与其他蓝图范式的分工

| 目标形态 | 推荐维度 / 范式 | 特点 |
| --- | --- | --- |
| 梳理单/多项目完整业务逻辑，模块作为独立实体可被多处复用、引用与递归嵌套，供人自由探索/下钻/遨游 | **`canvas`（画布，本规范）** | 每个模块是独立实体且自带自由画布；支持「引用卡片 ↔ 嵌套容器」一键切换、动态路径栈下钻与多项目目录分组 |
| 多维正交系统全景（在线/近线/离线 × 业务域） | `architecture`（`llmwiki-arch-atlas`） | 2D 分层与嵌套分区静态拓扑 |
| 单链路端到端请求/数据执行步骤与伪代码 | `flows`（`llmwiki-flow-atlas`） | 1D 阶段泳道 + 单服务虚线框 |
| 多源输入 × 多环节配置/枚举对照宽表 | `flows`（`llmwiki-matrix-atlas`） | 冻结首列宽表 + 转换桥弹窗 |

## 核心建模原则

1. **一模块一实体（Single Source of Truth）**：
   - 每个 `canvas` 条目就是一个独立业务模块实体（`moduleKind`：`project` | `domain` | `capability` | `service` | `process` | `rule` | `data` | `external`）。
   - 原子模块可以不画 `canvas.nodes`，仅填 `logic`（业务综述、触发条件、输入输出、规则清单 `rules[]`、嵌套步骤 `steps[]`、中文伪代码与约束）；复合模块则在 `canvas` 中摆放并串联其他模块实体。
   - 修改源模块一次，所有引用或嵌套它的画布立即同步生效。
2. **默认折叠标题条、便签归属逻辑块/全局工具栏、自由非方形形态（`variant`：`pill` | `card` | `panel` | `note`）与原位分支探索**：
   - **逻辑块默认折叠仅留标题**：探索态下可折叠逻辑块（`panel` / `card`）默认折叠为 `h ≈ 38–40px` 的修长单行标题条（显式写 `defaultCollapsed: false` 可默认展开）；点击折叠箭头原地自然展开摘要。
   - **便签依附逻辑块或全局工具栏（探索态不脱离悬浮）**：在 `note` 节点上声明 `attachedToNodeId`（或用单条边连到某逻辑块，或在逻辑块上写 `localNote`），探索态即在该逻辑块上显示琥珀色便签图标，点击居中弹窗查看；子画布内未单连子节点的便签自动归属到父模块块；根画布未归属逻辑块的全局便签收敛至右上角工具栏「便签 N」按钮弹窗阅读（编辑态仍可在画布或详情弹窗中新建/指定归属/编辑）。
   - **子画布原位展开与多下游分支折叠（不跳转路由）**：点击含子画布模块的展开控件，按需拉取 `GET /api/v1/mirror/items/:id?resolve=1&depth=1` 并在当前画布右侧淡色归属底框内展开逻辑子节点与连线（自动推开右侧邻居、支持逐层继续展开与一键收起）；凡下游分支 `≥ 2` 且可收拢独占下游节点的逻辑块，右缘均提供 `−`/`+N` 导图分支折叠钮，折叠时**绝不移除仍可见逻辑块之间的直连线**，并将藏入折叠分支的跨边界关联自动汇聚为虚线关联线挂在宿主节点上。右向多分叉合干出线、汇聚入边错位防箭头叠压、跨底框/障碍物连线自动按并行轨道圆角绕行；独立页面打开仅保留在预览卡/详情弹窗中作为次要入口。
   - **自然非方形默认尺寸**：导图瘦条与 `mirror_item`/`wiki_document` 引用芯片（`216×38`）、横向摘要卡（`228×72`）、横向便签（`264×96`）、宽幅子画布容器（`252×120 ~ 276×168`）；服务端写前强拦截循环嵌套（`CANVAS_NESTING_CYCLE`）。
   - 节点尺寸支持收紧至 `w ≥ 96, h ≥ 32`；`canvas.layoutMode` 支持 `"hybrid"`（默认混合）、`"mindmap"`（思维导图）或 `"free"`；单击元素在右下角浮出简洁预览卡，再点击弹窗查看/编辑完整业务逻辑。
3. **多项目目录分组（`folder_path`）**：
   - 先调 `GET /api/v1/mirror/tree?category=canvas` 查看已有分组目录。
   - 多项目场景下建议按项目/域建立 `mirror_folders`（如 `shop-core`、`shop-core/trade`、`risk-platform`），顶层「多项目全景入口」画布可直接留空 `folder_path: ""` 挂在「画布」根目录首位，串联多个项目。
4. **连线携带业务语义**：
   - 每条连线尽量标注 `edgeKind`（`flow` | `sync` | `async` | `data` | `control` | `fallback`）、简短 `label`、分支条件 `condition`、一句话流转说明 `plain` 与数据契约 `dataContract`，供人在探索态点击连线直接看清上下游业务契约。

## 批量声明式导入工作流（免手算坐标）

梳理一个或多个项目时，优先使用 `POST /api/v1/mirror/canvas/import`（或 MCP `mirror_import_canvas`），**省略节点和分组的像素坐标**（由服务端自动按拓扑分层、嵌套容器自适应尺寸与 12px 网格排布），通过 `targetSlug` 声明模块间前向/相互引用与嵌套：

```json
{
  "folder_path": "commerce",
  "status": "verified",
  "conflict_strategy": "update",
  "dry_run": true,
  "auto_layout": true,
  "modules": [
    {
      "slug": "order-fulfillment",
      "title": "订单履约全景",
      "subtitle": "下单 → 风控 → 支付 → 履约",
      "plain": "串联电商从接单到支付清算与发货的完整核心业务闭环。",
      "folder_path": "",
      "payload": {
        "moduleKind": "project",
        "tone": "indigo",
        "logic": {
          "summary": "承接用户下单事件，协调风控校验、支付扣款与履约调度。",
          "triggers": ["用户提交订单"],
          "inputs": "CartSnapshot + UserContext",
          "outputs": "FulfilledOrder"
        },
        "canvas": {
          "defaultExpandDepth": 1,
          "groups": [
            { "id": "g_trade", "title": "核心交易域", "tone": "indigo" }
          ],
          "nodes": [
            { "id": "n_pay", "nodeType": "module", "targetSlug": "payment-core", "displayMode": "nested", "parentGroupId": "g_trade", "roleLabel": "交易收单" },
            { "id": "n_risk", "nodeType": "module", "targetSlug": "risk-engine", "displayMode": "card", "parentGroupId": "g_trade", "roleLabel": "下单前风控" }
          ],
          "edges": [
            { "id": "e1", "from": "n_risk", "to": "n_pay", "edgeKind": "control", "label": "风控放行", "condition": "decision == PASS", "plain": "校验通过后进入收单扣款" }
          ]
        }
      }
    },
    {
      "slug": "payment-core",
      "title": "支付清算核心",
      "plain": "负责渠道路由、扣款确认与账务入账。",
      "payload": {
        "moduleKind": "domain",
        "tone": "teal",
        "logic": {
          "rules": [
            { "id": "r1", "title": "幂等防重扣", "condition": "order_id 已存在支付单", "action": "直接返回既有支付状态", "severity": "guard" }
          ]
        },
        "canvas": {
          "nodes": [
            { "id": "n_router", "nodeType": "module", "targetSlug": "channel-router", "displayMode": "card" }
          ],
          "edges": []
        }
      }
    },
    {
      "slug": "channel-router",
      "title": "支付渠道路由",
      "plain": "按费率与成功率选择最优收单通道。",
      "payload": {
        "moduleKind": "capability",
        "tone": "sky",
        "logic": {
          "inputs": "PaymentRequest",
          "outputs": "ChannelSelection",
          "rules": [
            { "id": "r1", "title": "通道熔断降级", "condition": "近 1 分钟失败率 > 15%", "action": "切换至备用收单通道", "severity": "edge" }
          ]
        }
      }
    },
    {
      "slug": "risk-engine",
      "title": "共享风控引擎",
      "plain": "跨下单、退款、提现复用的统一风险决策模块。",
      "payload": {
        "moduleKind": "rule",
        "tone": "amber",
        "logic": {
          "rules": [
            { "id": "r1", "title": "大额复核", "condition": "amount > 50000", "action": "转人工复核队列", "severity": "guard" }
          ]
        }
      }
    }
  ]
}
```

### 推荐执行步骤

1. 先调 `GET /api/v1/spaces/<id>/rules` 与 `GET /api/v1/mirror/tree?category=canvas` 查看已有分组与模块，缺项目分组先用 `POST /api/v1/mirror/folders`（`category: "canvas"`）补建。
2. 如需单画布排布预览，调用只读接口 `POST /api/v1/mirror/canvas/layout`（或 MCP `mirror_layout_canvas`）。
3. 调用 `POST /api/v1/mirror/canvas/import`（或 MCP `mirror_import_canvas`），先传 `dry_run: true` 检查 Schema、目录策略与全图循环嵌套；确认 `valid: true` 后改 `dry_run: false` 落库。
4. 读取完整递归水合视图走 `GET /api/v1/mirror/items/:id?resolve=1&depth=2`（或 MCP `mirror_read` 传 `resolve: true, depth: 2`）；在 Wiki 中通过 `[[blueprint:canvas/<slug>]]` 引用模块；批改后跑 `GET /api/v1/lint` 核验无悬空引用与嵌套环。

## 公开 Schema 字段与校验约束

- **`CanvasModulePayload`**：`moduleKind`（`project` | `domain` | `capability` | `service` | `process` | `rule` | `data` | `external`）、`tone`（`indigo` | `violet` | `sky` | `teal` | `emerald` | `amber` | `orange` | `rose` | `slate`）、`icon`、`owner`、`metrics`（`Record<string, string>`）、`logic`、`canvas`。
- **`CanvasModuleLogic`（`logic`）**：`summary`、`triggers`、`inputs`、`outputs`、`rules`（每项含 `id`、`title`、`condition`、`action`、`tag`、`severity`：`normal` | `key` | `edge` | `guard`）、`steps`、`pseudocode`、`notes`。
- **`CanvasBody`（`canvas`）**：`gridSize`（整数 `4..48`，默认 `12`）、`defaultExpandDepth`（整数 `1..3`，默认 `1`）、`layoutMode`（`hybrid` | `mindmap` | `free`）、`groups`、`nodes`、`edges`。
- **`CanvasGroup`（`canvas.groups[]`）**：`id`、`title`、`subtitle`、`tone`、`x`、`y`、`w`（`120..8000`）、`h`（`80..6000`）。
- **`CanvasNode`（`canvas.nodes[]`）**：`id`、`nodeType`（`module` | `mirror_item` | `wiki_document` | `note`）、`targetId`、`targetCategory`、`targetSlug`、`displayMode`（`card` | `nested`）、`variant`（`pill` | `card` | `panel` | `note`）、`defaultCollapsed`、`x`、`y`、`w`（`96..4000`）、`h`（`32..3000`）、`parentGroupId`、`attachedToNodeId`、`roleLabel`、`localNote`、`title`、`body`、`tone`。
- **`CanvasEdge`（`canvas.edges[]`）**：`id`、`from`、`to`、`fromPort`（`auto` | `top` | `right` | `bottom` | `left`）、`toPort`（`auto` | `top` | `right` | `bottom` | `left`）、`label`、`edgeKind`（`flow` | `sync` | `async` | `data` | `control` | `fallback`）、`dashed`、`bidirectional`、`condition`、`plain`、`desc`、`dataContract`、`steps`。
- **校验上限与下钻（drilldown）约束**：单画布最多 `200` 个节点（`MAX_CANVAS_NODES`）、`500` 条连线（`MAX_CANVAS_EDGES`）、`50` 个分组（`MAX_CANVAS_GROUPS`）；强拦截循环嵌套（`CANVAS_NESTING_CYCLE`）与自引用（`CANVAS_SELF_REFERENCE`）；下钻按 `GET /api/v1/mirror/items/:id?resolve=1&depth=1..3` 递归水合，禁止明文密钥。
