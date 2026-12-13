---
name: llmwiki-arch-atlas
description: 编写 llmwiki 蓝图 2D 分层与嵌套分区复杂架构图（Architecture Atlas，`meta.diagramType="architecture"`）：横向运行态分层（在线/近线/离线）、层内多业务域嵌套分区、跨层控制面侧栏、底部通栏基础设施底座、同步/异步/双向/回流语义连线及 L1 流程下钻。适用于多维复杂系统拓扑；单链路端到端执行流请改用 llmwiki-flow-atlas。
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
  lang: zh
---

# llmwiki-arch-atlas（2D 复杂架构图规范）

llmwiki 蓝图内置的 **2D 分层嵌套架构图（`meta.diagramType: "architecture"`）** 编写规范。专为可按**正交多维度**切分的复杂系统全景而设计（例如：**在线层 / 近线实时层 / 离线数仓与 ML 层** 横向堆叠 × **接入网关 / 核心引擎 / 追踪归因 / 数仓 BI / MLOps** 纵向域分区 + **左侧跨层控制面** + **底部通栏基础设施底座**），避免把复杂系统硬拉成超宽 1D 流程长条。

## 何时选 2D 架构图 vs Flow Atlas

| 判定信号 | 选 **`llmwiki-arch-atlas`**（`diagramType: "architecture"`） | 选 **`llmwiki-flow-atlas`**（`diagramType: "flow"`） |
| --- | --- | --- |
| 主结构 | 2D 分层（在/近/离线、控制/数据/底座）× 嵌套业务域分区 | 1D 单一时间/因果主干，左→右顺序推进 |
| 交互形态 | 多入口、双向 RPC、跨层反馈/同步闭环、横跨全宽底座 | 以单向步骤变形、循环/分支与数据流为主 |
| 详情重心 | 子系统边界、职责、契约、宏观闭环与下钻到 L1 流程 | 嵌套步骤 `flow[]`、伪代码、三色 `uses[]` 与数据样例 |
| 目标画幅 | 紧凑沙盘比例（目标 `1.3:1 ~ 2.2:1`） | 左→右水平带状全景 |

## 2D 空间建模原语（免手算像素坐标）

默认省略所有像素坐标（`meta.width`/`height`、`lanes[].x/y/w/h`、`nodes[].x/y/w/h`、`edges[].points/labelPos`）。llmwiki 服务端内置 2D 架构布局引擎会自动完成：水平层等宽对齐、嵌套域分区自底向上包络、四边端口均分、层间/域间避障正交走廊与外侧回流通道。

### 1. 区域框（`lanes[]`）— 层次带、嵌套域与底座栏

| 字段 | 含义与用法 |
| --- | --- |
| `role` | `"layer"`（横向层次带，自上而下堆叠）、`"zone"`（层内业务域卡片或跨层纵向侧栏）、`"infra"`（底部通栏基础设施与可观测底座） |
| `parent` | 可选，指向外层 `layer` 或父 `zone` 的 `id`（支持多层嵌套；严禁成环或悬空） |
| `band` | 可选，顶层纵向行号（`0` 最顶层，`1` 第二层，依此类推） |
| `col` | 可选，同层内的横向列号（`0, 1, 2...` 自左向右） |
| `colSpan` / `rowSpan` | 可选，跨列/跨层跨度（如左侧控制面 `band: 0, col: 0, rowSpan: 2` 纵跨在线层与近线层） |
| `direction` | `"horizontal"` \| `"vertical"` \| `"grid"`（控制区域内子分区或叶子节点的排布方向） |
| `gridCols` | 可选，区域内叶子节点自动网格的最大列数 |
| `subtitle` | 可选，展示在区域标题胶囊右侧的简短延迟/职责副标（如 `"毫秒级实时交易"`、`"秒级流计算与控量"`） |

### 2. 组件节点（`nodes[]`）

- `lane` 填写最内层直接归属的 `zone` 或 `layer` ID。
- 可选 `row`、`col`、`colSpan` 控制节点在分区网格中的精确行列位置。
- `kind`：`"process"`（服务/引擎）\| `"hub"`（共享存储/消息总线/中枢）\| `"entity"`（外部入口/产物）\| `"config"`（配置源）。
- 可选 `archRole`：`"entry"` \| `"service"` \| `"engine"` \| `"storage"` \| `"bus"` \| `"control"` \| `"external"` \| `"infra"`。
- `milestone: true`：突出核心枢纽节点（架构模式下**不会**触发 `MAINLINE_PROCESS_MISSING_FLOW` 步骤缺失告警）。
- `drillDownFlowId` / `drillDownFlowSlug`：把 L0 架构模块直接绑定到同空间的 L1 业务流程或 L1 局部架构（`drillDownFlowSlug` 支持导入期与 `?resolve=1` 水合期懒解析），实现画布内一键下钻！

### 3. 语义连线（`edges[]`）

- `edgeKind`：
  - `"sync"`：同步 RPC / HTTP 热路径（实线）
  - `"async"`：异步日志采集 / 事件上报（虚线）
  - `"data"`：流式或批量数仓管道传输（实线）
  - `"control"`：控制面规则/配置/快照下发
  - `"feedback"`：跨层反馈与模型/控量回流（虚线，布局器优先走外侧回流走廊，前端顶栏提供「回流线」一键显隐去噪！）
- `bidirectional: true`：渲染双向箭头（适用于请求-响应或读写耦合）。
- 连线标签保持克制（≤40% 贴标），把详细转换说明放入 `plain` / `desc` 弹窗。

## 逻辑 Spec 示例

```json
{
  "meta": {
    "title": "平台系统全景架构图",
    "subtitle": "控制面 · 在线 / 近线 / 离线三层 · 多云底座",
    "diagramType": "architecture",
    "mode": "standard"
  },
  "lanes": [
    { "id": "zone_ctrl", "label": "控制面与真源", "shortLabel": "控制面", "role": "zone", "band": 0, "col": 0, "rowSpan": 2, "direction": "vertical" },
    { "id": "layer_online", "label": "在线交易层", "shortLabel": "在线层", "subtitle": "毫秒级低延迟热路径", "role": "layer", "band": 0, "col": 1 },
    { "id": "zone_ingress", "label": "接入与网关域", "shortLabel": "接入域", "role": "zone", "parent": "layer_online", "col": 0 },
    { "id": "zone_engine", "label": "核心决策引擎域", "shortLabel": "引擎域", "role": "zone", "parent": "layer_online", "col": 1 },
    { "id": "layer_nearline", "label": "近线实时流层", "shortLabel": "近线层", "subtitle": "秒级控量与实时特征", "role": "layer", "band": 1, "col": 1 },
    { "id": "layer_offline", "label": "离线数仓与 ML 层", "shortLabel": "离线层", "subtitle": "小时/天级数仓与训练", "role": "layer", "band": 2 },
    { "id": "layer_infra", "label": "多云 K8s · 服务治理 · 监控底座", "shortLabel": "云底座", "role": "infra" }
  ],
  "services": [],
  "nodes": [
    { "id": "AdminUI", "entity": "AdminUI", "name": "运营管理后台", "subtitle": "规则与投放配置", "kind": "process", "archRole": "control", "lane": "zone_ctrl", "row": 0, "plain": "管理业务对象、策略开关与渠道规则。" },
    { "id": "ConfigHub", "entity": "ConfigHub", "name": "离在线同步枢纽", "subtitle": "60s 增量快照", "kind": "hub", "archRole": "storage", "lane": "zone_ctrl", "row": 1, "plain": "将配置与业务物化快照同步至在线引擎内存。" },
    { "id": "Gateway", "entity": "Gateway", "name": "流量接入网关", "subtitle": "协议归一与增强", "kind": "process", "archRole": "entry", "lane": "zone_ingress", "milestone": true, "plain": "承接外部流量并补全请求上下文。" },
    { "id": "DecisionSvc", "entity": "DecisionSvc", "name": "核心决策引擎", "subtitle": "召回 · 精排 · 计价", "kind": "process", "archRole": "engine", "lane": "zone_engine", "milestone": true, "plain": "执行候选召回与在线模型推理打分。", "drillDownFlowId": "<可选 L1 流程 ID>" },
    { "id": "StreamEtl", "entity": "StreamEtl", "name": "Flink 实时计算", "subtitle": "10s 控量 · 实时特征", "kind": "process", "archRole": "engine", "lane": "layer_nearline", "plain": "聚合实时消耗并回写在线特征与频控。" },
    { "id": "BatchDw", "entity": "BatchDw", "name": "离线数仓与训练", "subtitle": "数仓 · BI · 训练", "kind": "process", "archRole": "storage", "lane": "layer_offline", "plain": "构建权威分析表并产出每日训练模型。" },
    { "id": "ClusterInfra", "entity": "ClusterInfra", "name": "容器与监控底座", "subtitle": "GitOps · 指标告警", "kind": "hub", "archRole": "infra", "lane": "layer_infra", "plain": "承载多云工作负载与统一监控告警。" }
  ],
  "edges": [
    { "id": "e1", "from": "AdminUI", "to": "ConfigHub", "edgeKind": "control", "plain": "写入业务规则" },
    { "id": "e2", "from": "ConfigHub", "to": "DecisionSvc", "label": "60s 同步", "dashed": true, "edgeKind": "control", "plain": "同步在线内存索引" },
    { "id": "e3", "from": "Gateway", "to": "DecisionSvc", "label": "RPC", "bidirectional": true, "edgeKind": "sync", "plain": "低延迟同步调用" },
    { "id": "e4", "from": "Gateway", "to": "StreamEtl", "edgeKind": "async", "plain": "异步流式日志采集" },
    { "id": "e5", "from": "StreamEtl", "to": "BatchDw", "edgeKind": "data", "plain": "日志落仓供离线加工" },
    { "id": "e6", "from": "BatchDw", "to": "DecisionSvc", "label": "模型热切", "dashed": true, "edgeKind": "feedback", "plain": "离线模型跨云热分发至在线推理" }
  ],
  "concepts": [],
  "logicExplainers": []
}
```

## 架构图质量准则

1. **真实分层分区，拒绝细长带**：至少使用 2 个水平分层或嵌套域分区；画布长宽比控制在 `1.3:1 ~ 2.2:1`（超过 `3.2:1` 时校验器会提示 `ARCH_ASPECT_TOO_WIDE`）。
2. **叙事放 Wiki、步骤放 Flows**：架构图节点配 1~2 句直白 `plain`、真实 `source` 与 `drillDownFlowId`，不要在 L0 全景图节点里塞进大段伪代码。
3. **用 `logicExplainers[]` 讲透宏观机制**：推荐放 `1~2` 个 Tab 解释跨层闭环（如毫秒交易 / 秒级控量 / 小时结算 / 天级模型进化）或新旧架构边界对照。
4. **严格脱敏**：配置或代码块内所有密钥、密码、Token 必须替换为 `<redacted>`。

## 服务端自动布局、校验与导入工作流

1. **预览 2D 布局与校验（只读）**：
   - HTTP：`POST /api/v1/mirror/flows/layout` 传 `{ "category": "architecture", "spec": <逻辑JSON> }`
   - MCP：`mirror_layout_spec`
   - 核对 `validation.valid === true`、`validation.diagramType === "architecture"`、0 错误且长宽比合理。
2. **预览并导入蓝图「架构」**：
   - 写前先调 `GET /api/v1/spaces/<id>/rules` 与 `GET /api/v1/mirror/tree` 确认字典目录 `folder_path`；
   - 调用 `POST /api/v1/mirror/flows/import-spec`（或 MCP `mirror_import_flow_spec`），传 `target_category: "architecture"`（缺失坐标时默认自动运行 2D 布局），先 `dry_run: true` 预览，确认后 `dry_run: false` 落库；
   - 最后通过 `POST /api/v1/mirror/items/:id/links` 关联对应 Wiki 架构叙事文档。
