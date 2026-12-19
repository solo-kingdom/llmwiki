---
name: llmwiki-flow-atlas
description: 编写 llmwiki 蓝图 1D 流程全景图（Flow Atlas，`meta.diagramType="flow"`）：左→右阶段泳道、单一服务虚线框、嵌套步骤 flow[] 与三色 uses[]/数据样例、语言无关中文伪代码、去重全量 configs{} 与服务端内置确定性自动布局。适用于单链路端到端请求/数据流与状态机；多维分层分区复杂系统架构请改用 llmwiki-arch-atlas。
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
  lang: zh
---

# llmwiki-flow-atlas（1D 流程全景图规范）

llmwiki 蓝图内置的 **1D 流程全景图（`meta.diagramType: "flow"`）** 编写规范。完全独立自足：Agent 只需产出逻辑拓扑 JSON，由 llmwiki 服务端直接完成确定性自动布局、避障折线路由、碰撞校验与资产拆解（`POST /api/v1/mirror/flows/layout` 与 `import-spec`），无需任何外部脚本。

## 何时选 Flow Atlas vs 架构图

| 选 **`llmwiki-flow-atlas`**（`diagramType: "flow"`） | 选 **`llmwiki-arch-atlas`**（`diagramType: "architecture"`） |
| --- | --- |
| 围绕单一主干的左→右端到端请求流、数据流、状态流转 | 按在线/近线/离线 × 多业务域等正交维度划分的复杂系统全景 |
| 重点展示处理步骤缩进、循环/分支、伪代码与前后数据样例 | 重点展示分层边界、嵌套域容器、控制/数据/底座面与多向回流闭环 |
| 主要落入 `flows`（或线性局部子流水线） | 主要落入 `architecture` |

## 双档模式（`meta.mode`）

- **`standard`（默认，日常出图与评审）**：完整左→右泳道、单一服务虚线框、`spine[]` 与核心实体/配置/枚举；核心或里程碑节点（`milestone: true`）配齐 `plain`、`inputs`/`outputs` 与关键 `flow[]`；仅复杂算法/状态机写 `pseudocode`；普通同服务直连边写 `plain` 或 `desc` 即可；`logicExplainers` 保留 `0~2` 个高价值机制 Tab。
- **`deep`（详尽归档）**：全主线 `process`/`hub` 配齐嵌套 `flow[]`（`depth: 0..3`、三色 `uses[]`、`sample`）、`inputs`/`outputs` 与 `pseudocode`；关键内存中间对象建独立 `entity`（附 `storage[]`/`fields[]`）；补全多 Tab `logicExplainers`。

## 逻辑拓扑契约（免手算像素坐标）

默认省略 `meta.width`/`height`、`lanes[].x/y/w/h`、`nodes[].x/y/w/h` 与 `edges[].points/labelPos`，只声明逻辑结构（`meta.diagramType` 省略时由服务端自动布局默认补齐为 `"flow"`）：

```json
{
  "meta": {
    "title": "订单下单到结算端到端流程",
    "subtitle": "接单校验 · 风控锁库 · 支付扣款 · 入账",
    "diagramType": "flow",
    "mode": "standard"
  },
  "spine": [
    { "title": "❶ 下单校验", "sub": "验参 → 锁库存", "lane": "lane_intake" },
    { "title": "❷ 支付入账", "sub": "扣款 → 记账完成", "lane": "lane_pay" }
  ],
  "lanes": [
    { "id": "lane_intake", "label": "阶段 1 · 下单接入", "shortLabel": "下单" },
    { "id": "lane_pay", "label": "阶段 2 · 支付结算", "shortLabel": "支付" }
  ],
  "services": [
    { "id": "svc_order", "name": "order-service", "nodes": ["OrderApi", "StockCheck"] }
  ],
  "nodes": [
    {
      "id": "OrderApi",
      "entity": "OrderApi",
      "name": "接单入口",
      "subtitle": "POST /orders",
      "kind": "process",
      "lane": "lane_intake",
      "col": 0,
      "tier": "main",
      "milestone": true,
      "plain": "接收用户提交的订单并完成基础参数校验与单号生成。",
      "inputs": "客户端下单请求",
      "outputs": "校验通过的 OrderDraft",
      "flow": [
        { "depth": 0, "tag": "参数校验", "text": "校验商品列表与金额并生成 OrderId" }
      ]
    }
  ],
  "edges": [
    { "id": "e1", "from": "OrderApi", "to": "StockCheck", "label": "OrderDraft", "plain": "传递标准化订单草稿" }
  ],
  "configs": {},
  "concepts": [],
  "logicExplainers": []
}
```

### 核心建模红线

1. **逻辑定位、阶段详情与单一服务框**：
   - `lanes[]` 按左→右执行阶段顺序排列，并可补充阶段级详情字段（`stageCode`、`subtitle`、`plain`、`inputs`、`outputs`、`source`、`flow[]` 含可选 `nodeRef` 指向节点 `id`、`pseudocode`、`details[]`），自动渲染可点击泳道角标（带 `i` 标识）、顶部 `spine` 右侧 `详情 ↗` 按钮、阶段概述卡与 4-Tab 阶段详情弹窗；`nodes[]` 声明 `lane`、可选 `col`（省略按拓扑自动推导）、`tier`（`"config"` 上方配置位 / `"main"` 主干中轴 / `"aux"` 下方旁路）、`order` 与可选父容器 `parent`。
   - 每个 `services[]` 必须对应**单一真实部署服务/进程**（禁止用 `/` 或 `+` 把多个独立服务混在同一框内）；同一服务跨多阶段出现时保持同色系。
2. **结构化 `flow[]` 与标准伪代码**：
   - 存在循环、迭代器或分支时必须用结构化对象 `{ depth: 0..3, tag, text, uses[], sample }`；禁止跨级跳层（如 `0 → 2`）与无语义 `Step1` 编号。
   - 迭代器本身即循环头（如 `遍历 []OrderItem`），循环体缩进 `depth + 1`，不在循环体内重复写「在迭代器回调内」。
   - `uses[]` 按 `op` 自动三色渲染（产出/写=绿，读/过滤/校验=蓝，映射/排序/加权=橙）；其中 `kind: "config"` 的 `ref` **必须命中顶层 `configs{}` 键**（不可指向 `concepts[cat="config"]` 的 ID），并填写 `note` 说明用途。
   - `flow[].text` 与 `uses[].note` 中避免 `≥44` 字符的连续无空格非 CJK 宏串（URL 与纯文件路径除外），以防详情弹窗横向溢出；`sample.blocks[].code` 同样禁止明文密钥。
   - `pseudocode` 使用语言无关的标准中文伪代码（`←`、`如果…则…结束如果`、`对于…执行…结束对于`），去除 Go/Python/Java 语法噪音。
3. **概念归一化、配置去重与脱敏**：
   - 概念名按真实数据结构归一化（Map 用 `*Map`/`*Index`、集合用 `*Set`、缓存用 `*Cache`），原代码标识符 1:1 记入 `alias`，文件路径放 `source`；标量 ID 与内存 Map 拆为独立概念，保证符号 0 冲突。
   - 真实全量配置收拢至顶层 `configs{}`（记 `source`/`verifiedAt`），禁止 `...` 省略行、`example.com` 或 `TODO` 占位；所有密码、Token、私钥必须脱敏为 `<redacted>`；停用或现网 0 条配置显式注明，跨枚举重号在 `plain` 注明；`spine[]` 未显式指定 `fg` 时渲染期自动按 WCAG 对比度回退可读深色。
   - 连线仅在跨阶段、分支或核心转换处贴短标签（≤40%）；关键节点挂 `drillDownFlowId` 或同空间 `drillDownFlowSlug` 实现点击下钻（支持导入期与 `?resolve=1` 水合期解析）。

## 服务端自动布局、校验与导入工作流

1. **预览布局与校验（只读无副作用）**：
   - HTTP：`POST /api/v1/mirror/flows/layout` 传 `{ "category": "flows", "spec": <逻辑JSON> }`
   - MCP：`mirror_layout_spec`
   - 核对返回 `validation.errors` 为空、无高危告警后进入导入。
2. **预览并导入蓝图**：
   - 写前先查 `GET /api/v1/spaces/<id>/rules` 与 `GET /api/v1/mirror/tree` 确认字典归属目录 `folder_path`；
   - 调用 `POST /api/v1/mirror/flows/import-spec`（或 MCP `mirror_import_flow_spec`），缺失坐标时服务端默认自动运行 `auto_layout`（传 `force_layout: true` 可强制重排）；先 `dry_run: true` 预览资产拆解与校验结果，无误后 `dry_run: false` 落库。
