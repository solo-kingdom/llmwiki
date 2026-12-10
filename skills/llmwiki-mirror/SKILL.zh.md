---
name: llmwiki-mirror
description: 操作 llmwiki「蓝图」（Mirror）结构化系统域（1 空间 = 1 蓝图）：围绕 2 类 Flow Atlas 交互图谱（架构、流程）与 5 类强结构化字典（实体、枚举、配置、数据、接口）维护系统现行态规格，支持整体/局部架构与流程层级下钻、一键导入 flow-spec.json、向量混合检索与 Chat 对话联动。
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-mirror（系统蓝图）

「蓝图」是 llmwiki 中面向大型系统的**现行态（As-Is）交互图谱与结构化字典工作台**。采用 **1 Space = 1 蓝图** 模型（空间开启 `mirror_enabled: true` 即可使用，通过新建空间管理多个系统）。

## 与知识库（Wiki）的硬边界

- **蓝图**：只存**现行态系统图谱与强结构化字典**——交互式 Flow Atlas 图谱（`architecture` 整体/局部架构、`flows` 业务流程）以及可被画布实时水合、机器查表的结构化字典（`entities`/`enums`/`configs`/`data`/`interfaces`）。`markdown_body` 仅写简短备注，不堆砌长文。
- **Wiki**：承接**叙事、演进与经验**——术语/ID 规范解读、业务规则长文分析、ADR、排障复盘、踩坑经验与调研对比；通过 `POST /api/v1/mirror/items/:id/links`（`target_type: "wiki_document"`）与蓝图图谱/字典双向互链。
- 蓝图资产已自动接入后台向量补算（`mirror_embeddings`）、全站混合检索（`GET /api/v1/search?scope=mirror|all`）与 `Chat` 对话上下文（自动预召回 + `mirror_read` 只读工具），无需为检索/问答把内容双写进 Wiki。

## 固定 7 大维度（2 图谱 + 5 字典）

| 分组 | category | 中文名 | 职责边界 |
| --- | --- | --- | --- |
| 交互图谱 | `architecture` | 架构 | **Flow Atlas 画布 + 层级树**：整体系统架构 → 局部子域/服务架构下钻，节点可下钻局部架构或跳转业务流程/字典 |
| 交互图谱 | `flows` | 流程 | **Flow Atlas 画布 + 层级树**：端到端业务/数据流 → 子流程下钻，支持步骤三色 `uses[]`、伪代码、数据样例与核心逻辑解读 |
| 结构化字典 | `entities` | 实体 | 核心业务对象、Proto/Struct 领域模型、多级存储位置（`storage[]`）与字段表（`fields[]`） |
| 结构化字典 | `enums` | 枚举 | 状态码、类型码、常量字典与跨枚举重号警示 |
| 结构化字典 | `configs` | 配置 | 动态规则、配置表、词表、开关/阈值与真实全量配置正文（>16 行 JSON 自动折叠树快搜） |
| 结构化字典 | `data` | 数据 | 物理存储库表、字段血缘账本、真实样本与组合矩阵 |
| 结构化字典 | `interfaces` | 接口 | 外部协议与内部 RPC / HTTP / MQ 接口契约 |

## 推荐工作流

1. 确认目标空间已开启蓝图：`PATCH /api/v1/spaces/:id` 传 `{"mirror_enabled": true}`。
2. 已有 `flow-spec.json` 时优先调用 `POST /api/v1/mirror/flows/import-spec`（先传 `dry_run: true` 预览）：
   - 传 `target_category: "architecture"` 导入整体/局部架构图谱，传 `"flows"`（默认）导入业务流程图谱；
   - 自动校验（含明文凭据拦截与通用质量告警）、去重拆解 `configs`/`entities`/`enums`/`data`/`interfaces` 字典并回填 `refItemId`（`services[]` 与 `id`/`transform` 概念保留在图谱内，不生成碎片文档）。
3. 层级架构与层级流程均通过 `parent_flow_id` 组织 L0 → L1 → L2 树，并在节点填写 `drillDownFlowId` 实现画布内点击下钻（支持架构→局部架构、架构→业务流程、流程→子流程）。
4. 读取图谱带 `?resolve=1` 可一次获得最新水合资产（含实体 `storage[]`/`fields[]`）、祖先面包屑、子图谱列表与双向引用。
5. 语义/混合检索走 `GET /api/v1/mirror/search?q=...&mode=hybrid` 或 `GET /api/v1/search?q=...&scope=mirror|all&mode=hybrid`。
