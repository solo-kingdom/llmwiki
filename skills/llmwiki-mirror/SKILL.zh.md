---
name: llmwiki-mirror
description: 操作 llmwiki「蓝图」（Mirror）结构化系统域（1 空间 = 1 蓝图）：围绕首位自由画布模块维度（canvas，独立可引用/可嵌套模块实体与多项目探索遨游）、2 类交互图谱（architecture、flows，支持 2D 架构、1D 流程与 Wide Matrix 宽表）与 5 类强结构化字典（entities、enums、configs、data、interfaces）维护系统现行态规格，内置服务端确定性自动布局与校验、批量声明式导入、递归下钻、向量混合检索与 Chat 对话联动。
license: MIT
metadata:
  author: llmwiki
  version: "4.0"
  lang: zh
---

# llmwiki-mirror（系统蓝图）

「蓝图」是 llmwiki 中面向大型系统的**现行态（As-Is）交互图谱与结构化字典工作台**。采用 **1 Space = 1 蓝图** 模型（空间开启 `mirror_enabled: true` 即可使用，通过新建空间管理多个系统）。关闭 `mirror_enabled` 时，服务端会拦截所有 HTTP（`403`）与 MCP 蓝图写操作，并跳过 Chat 蓝图上下文注入，只读查询仍保留可用。

## 与知识库（Wiki）的硬边界

- **蓝图**：只存**现行态系统图谱与强结构化字典**——交互式图谱（`architecture` 整体/局部架构、`flows` 业务/数据流程）以及可被画布实时水合、机器查表的结构化字典（`entities`/`enums`/`configs`/`data`/`interfaces`）。`markdown_body` 仅写简短备注，不堆砌长文。
- **Wiki**：承接**叙事、演进与经验**——术语/ID 规范解读、业务规则长文分析、架构设计方案/ADR、单服务介绍、排障复盘、踩坑经验与调研对比。已在蓝图登记的实体字段、枚举、配置、数据与接口**严禁整表抄录进 Wiki**，请直接在 Wiki 正文写 `[[blueprint:<category>/<slug>]]`（或 `[[blueprint:<category>/<slug>|别名]]`）引用：Wiki 创建/更新/批量写入时会自动同步 `mirror_links`（保留人工关联，移除链接或删页自动级联清理），读取 Wiki 页面时同时返回反向 `mirror_links[]`；也可通过 `POST /api/v1/mirror/items/:id/links`（`target_type: "wiki_document"`）显式维护双向互链。
- 蓝图资产已自动接入后台向量补算（`mirror_embeddings`）、全站混合检索（`GET /api/v1/search?scope=mirror|all`）与 `Chat` 对话上下文（自动预召回 + `mirror_read` 只读工具），无需为检索/问答把内容双写进 Wiki。

## 写入 `architecture` 前的语义准入判断门

向 `architecture` 写入前，**先判断内容本质是否确实应该用架构图表达**，不要把任何带“架构”二字的文档或服务卡直接塞进 `architecture`：

| 内容形态 | 是否进 `architecture` | 正确落点 |
| --- | --- | --- |
| 系统全景、多层嵌套分区、子域划分、服务边界与模块间依赖拓扑图（≥2 组件且有连接、容器包含或跨分区/服务边界） | **✅ 进 `architecture`** | `POST /api/v1/mirror/flows/import-spec`（`target_category: "architecture"`） |
| 单个服务/模块的职责卡片、仓库路径、部署说明 | **❌ 禁止** | 留在所属图谱的 `services[]` 虚线框内，或写入 **Wiki** |
| 叙事型架构设计文档、RFC/ADR、演进方案、规则长文 | **❌ 禁止** | 写入 **Wiki**，再通过 `mirror_links` 双向关联到蓝图 |
| 一次请求/数据的端到端步骤执行链与算法流转 | **❌ 禁止** | 写入 **`flows`**（业务/数据流程） |
| 核心对象 Schema、枚举码表、配置正文、物理库表、接口契约 | **❌ 禁止** | 分别写入 5 类结构化字典（`entities` / `enums` / `configs` / `data` / `interfaces`） |

> 服务端所有写入入口（`POST/PATCH /api/v1/mirror/items`、`POST /api/v1/mirror/items/batch`、`import-spec`、MCP `mirror_upsert`）均强制拦截缺省/空 `spec`、`< 2` 节点（含单服务卡片与历史 `node_legacy` 占位壳）以及无拓扑关系（无连线/无嵌套/无分层/无服务边界）的伪图谱。

## 固定 8 大维度（1 自由画布 + 2 图谱 + 5 字典）

| 分组 | category | 中文名 | 职责边界 |
| --- | --- | --- | --- |
| 自由画布 | `canvas` | 画布 | **独立模块实体 + 可引用/可嵌套自由画布（排在首位）**：按项目/业务域多级目录分组，承载业务逻辑规则/步骤/伪代码与递归子画布，支持探索遨游与动态路径下钻 |
| 交互图谱 | `architecture` | 架构 | **2D 分层/分区架构图（Architecture Atlas）或子系统图 + 层级树**：整体系统架构 → 局部子域架构 / 业务流程下钻 |
| 交互图谱 | `flows` | 流程 | **1D 端到端流程图（Flow Atlas）+ 层级树**：业务/数据执行链 → 子流程下钻，支持步骤三色 `uses[]`、伪代码、数据样例与核心逻辑解读 |
| 结构化字典 | `entities` | 实体 | 核心业务对象、Proto/Struct 领域模型、多级存储位置（`storage[]`）与字段表（`fields[]`） |
| 结构化字典 | `enums` | 枚举 | 状态码、类型码、常量字典与跨枚举重号警示 |
| 结构化字典 | `configs` | 配置 | 动态规则、配置表、词表、开关/阈值与真实全量配置正文（>16 行 JSON 自动折叠树快搜） |
| 结构化字典 | `data` | 数据 | 物理存储库表、字段血缘账本、真实样本与组合矩阵 |
| 结构化字典 | `interfaces` | 接口 | 外部协议与内部 RPC / HTTP / MQ 接口契约 |

## 图谱范式选择路由（智能选图）

编写 spec 前，必须根据系统真实形态在 llmwiki **内置的三套作图规范**中选型——不要把多维分层复杂系统硬塞进一维横向长条流程，不要把端到端请求执行步骤简化成静态模块框，也不要把多输入形态 × 多配置 × 多枚举的对照映射堆成大段文字卡片：

| 场景特征与表达目标 | 范式（`category` / `meta.diagramType`） | 内置作图规范 Skill | 典型 `target_category` |
| --- | --- | --- | --- |
| 梳理**一个或多个项目的完整业务逻辑**供人探索与遨游：每个业务模块为独立持久化实体，支持跨画布引用（`card`）与原位递归嵌套（`nested`）、多项目目录分组与动态路径下钻 | **`canvas`（自由画布与可嵌套模块实体）** | **`llmwiki-canvas-atlas`**（`GET /skills/llmwiki-canvas-atlas.zh.md`） | `canvas` |
| 可按**正交多维**切分的复杂系统全景：如运行态分层（在线 / 近线 / 离线、控制面 / 数据面 / 底座）× 业务域嵌套分区（供给 / 核心引擎 / 追踪 / 数仓 / MLOps）、多入口、双向 RPC 与跨层回流闭环 | **`"architecture"`**（2D 分层与嵌套分区沙盘图） | **`llmwiki-arch-atlas`**（`GET /skills/llmwiki-arch-atlas.zh.md`） | `architecture` |
| 沿**单一主干从左到右**推进的端到端请求链、数据流水线或状态机，重点表达嵌套步骤 `flow[]`、三色 `uses[]`、伪代码与输入输出数据样例 | **`"flow"`**（1D 阶段泳道 + 单服务虚线框） | **`llmwiki-flow-atlas`**（`GET /skills/llmwiki-flow-atlas.zh.md`） | `flows`（或线性子系统链路） |
| 多种源输入形态 × 多环节实体 × 大量配置/枚举/模板池，需要**从左到右按行一眼拉通**映射关系、点列间 `⇄` 图标弹窗看转换规则与按行切片配置原文，并按需附带环节总表、跨列联动与漂移/耦合/SOP/重构治理 | **`"matrix"`**（冻结首列逻辑宽表 + 转换桥弹窗） | **`llmwiki-matrix-atlas`**（`GET /skills/llmwiki-matrix-atlas.zh.md`） | `flows`（常与端到端流程图互链并列） |

**选型原则**：画 L0/L1 系统全景或子域架构先读 `llmwiki-arch-atlas`；画端到端执行步骤与伪代码先读 `llmwiki-flow-atlas`；梳理多源形态到终端产出的实体/配置/枚举逻辑宽表先读 `llmwiki-matrix-atlas`。三者共享同一份基础 JSON 契约、字典实时水合（`refItemId`）、去重配置与 `drillDownFlowId` 层级下钻。

## 自包含作图与内置自动布局工作流

llmwiki 已将 1D 流程与 2D 架构的规范、确定性自动布局与校验引擎完整内聚在服务端，**无需依赖任何外部脚本或第三方画图 skill**：

1. **先查空间规则与已有蓝图目录**：
   - 确认目标空间已开启蓝图（`PATCH /api/v1/spaces/:id` 传 `{"mirror_enabled": true}`），先调 `GET /api/v1/spaces/:id/rules`（或 MCP `space_rules`）与 `GET /api/v1/mirror/tree`（或 MCP `mirror_tree`）查看写入策略与已有子目录。
   - `enforce` 模式下，拆解出的 5 类字典资产必须落入已注册的小写英文 kebab-case `folder_path`；缺目录先自顶向下调用 `POST /api/v1/mirror/folders`（或 MCP `mirror_folder`）并填简体中文 `display_name` 与边界 `description`。
2. **按场景选定范式并阅读对应内置 Skill**：
   - 复杂多维分层架构 → 读 `GET /skills/llmwiki-arch-atlas.zh.md`（设置 `meta.diagramType: "architecture"`）；
   - 端到端执行/数据流 → 读 `GET /skills/llmwiki-flow-atlas.zh.md`（设置 `meta.diagramType: "flow"`）；
   - 左→右实体/配置/枚举逻辑宽表 → 读 `GET /skills/llmwiki-matrix-atlas.zh.md`（设置 `meta.diagramType: "matrix"`）；
   - 同步确定 `meta.mode`：`standard`（默认，精炼全景）或 `deep`（详尽蓝图归档）。
3. **只写逻辑拓扑，不手算像素坐标**：
   - 默认省略 `meta.width`/`height`、`lanes[]`/`nodes[]` 的 `x`/`y`/`w`/`h` 与 `edges[]` 的 `points`/`labelPos`。
   - `architecture` 模式声明 `lanes[]` 的 `role`（`"layer"` / `"zone"` / `"infra"`）、`parent`、`band`、`col`、`colSpan`、`rowSpan`、`direction`、`gridCols`、`subtitle`，以及语义 `edges[]`（`edgeKind`：`"sync"` / `"async"` / `"feedback"` / `"control"`，`bidirectional`）。
   - `flow` 模式声明自左向右 `lanes[]`、单一部署服务 `services[]`、`nodes[]`（`lane`、可选 `col`/`tier`/`order`/`parent`）、`spine[]` 与 `flow[]`/`pseudocode`。
   - 遵守数据卫生红线：配置收拢至顶层 `configs{}` 且所有密钥/Token 脱敏为 `<redacted>`；合理归一化概念名；已有 L1 流程/局部架构时通过 `drillDownFlowId` 打通下钻。
4. **调用服务端内置布局与校验预览**：
   - 调用 `POST /api/v1/mirror/flows/layout`（或 MCP `mirror_layout_spec`），传 `{ spec, force_layout? }`，零副作用获取自动布局后的画布宽高比、嵌套分区盒、避障折线以及按范式和 `meta.mode` 分级的校验结果；
   - 或调用 `POST /api/v1/mirror/flows/validate`（传 `auto_layout: true`）。
5. **Dry-Run 预览并正式导入**：
   - 调用 `POST /api/v1/mirror/flows/import-spec`（或 MCP `mirror_import_flow_spec`），先传 `dry_run: true`（省略坐标时默认 `auto_layout: true`，全量重排可传 `force_layout: true`）；
   - 传 `target_category: "architecture"` 或 `"flows"`，并传 `folder_path` / `asset_folder_path`（跨子域共享资产可通过顶层 `asset_folders` 或单条 `configs[k].folder_path` / `concepts[i].folder_path` 覆盖）；
   - 支持来源留档与溯源绑定：传 `archive_file_id` 绑定已有档案文件，或传 `auto_archive: true` 自动将导入的 spec JSON 存入档案库并建立 `sourced_from` 关联（关联蓝图的档案更新时受同步调度保护，不误覆盖 Wiki）；
   - 确认 `valid: true`、0 Error、目录归类无误后，改 `dry_run: false` 落库。
   - 在 Web 端 Spec 编辑器中，用户也可随时点击「自动布局」按钮调用同一服务端引擎重排画布。
6. **层级下钻、水合读取与巡检**：
   - 通过 `parent_flow_id` 组织 L0 → L1 → L2 树，读取图谱带 `?resolve=1` 一次获得最新水合资产、祖先面包屑、子图谱列表与双向引用；
   - 语义/混合检索走 `GET /api/v1/mirror/search?q=...&mode=hybrid` 或 `GET /api/v1/search?scope=mirror|all&mode=hybrid`；批改后跑 `GET /api/v1/lint`（或 Web UI `/lint` 体检工作台）核查悬空关联（`mirror_dangling_link`）、图谱悬空引用（`mirror_flow_dangling_ref`）、核验逾期（`mirror_verification_overdue`）、未归类字典条目（`mirror_item_uncategorized`）与目录规范。

## HTTP API 速查（`/api/v1/mirror/*`）

每次请求均需带 `X-LLMWiki-Space: <space_id>`（或 `?space=<space_id>`）：

- `GET /api/v1/mirror/overview`、`GET /api/v1/mirror/tree`、`GET /api/v1/mirror/search?q=&mode=hybrid|keyword|semantic`
- `POST/PATCH/DELETE /api/v1/mirror/folders`、`POST /api/v1/mirror/folders/move`
- `GET/POST /api/v1/mirror/items`、`GET /api/v1/mirror/items/by-slug`、`GET/PATCH/DELETE /api/v1/mirror/items/:id`（`?resolve=1` 自动水合引用资产与节点 `drillDownFlowSlug` 懒解析）
- `POST /api/v1/mirror/items/{batch,batch-get}`、`GET /api/v1/mirror/items/:id/references`、`POST/DELETE /api/v1/mirror/items/:id/links*`
  - 建立关联请求体：`{ target_type: "mirror_item"|"wiki_document"|"archive_file", target_id: "<uuid>", relation: "documented_by"|"references"|..., meta?: {} }`（关系字段名为 **`relation`**，不是 `link_type`）
- `POST /api/v1/mirror/canvas/layout` — 纯只读自由画布自动排布与校验（`{ payload, force_layout? }` → `{ payload, layout_applied, validation }`）
- `POST /api/v1/mirror/canvas/import` — 批量声明式导入 1–100 个互联/嵌套自由画布模块（支持 `dry_run`、前向 `targetSlug` 两阶段解析、全图循环嵌套强检、自动排布与 `mirror_links` 同步）
- `POST /api/v1/mirror/flows/layout` — 纯只读内置 1D 流程 / 2D 架构自动布局 + 范式感知校验（`{ spec, force_layout? }` → `{ spec, layout_applied, diagram_type, validation }`）
- `POST /api/v1/mirror/flows/validate` — 校验逻辑或物化 spec（支持 `auto_layout` / `force_layout`、明文凭据拦截、范式与 `meta.mode` 告警）
- `POST /api/v1/mirror/flows/import-spec` — 自动布局 + 校验 + 去重拆解字典 + 解析 `parent_flow_slug`/节点 `drillDownFlowSlug` 并落库：
  - 单条请求体：`{ spec, target_category?: "flows"|"architecture", slug?, title?, subtitle?, plain?, parent_flow_id?, parent_flow_slug?, folder_path?, asset_folder_path?, asset_folders?, status?, verified_at?, tags?, extract_assets?, conflict_strategy?: "reuse"|"update"|"skip", dry_run?, auto_layout?, force_layout?, documented_by?, archive_file_id?, auto_archive? }`（显式传入 `plain` 时予以保留，仅在缺省或为空时回退到 `subtitle`/`spec.meta.subtitle`）。
  - 单条响应体（`dry_run` 返回 `200`，落库返回 `201`）：`{ dry_run, layout_applied, validation, flow_item, archive_file_id?, actions, linked_documents?, summary }` — 落库图谱对象位于顶层 **`flow_item`**（取 `flow_item.id`，不是 `flow` 或 `item`）。
  - 批量请求体：`{ flows: [ <单条参数>, ... ], ...顶层默认参数 }`（1–50 条），单次请求导入 L0+L1 图谱树并自动两阶段解析前向 `parent_flow_slug` 与节点 `drillDownFlowSlug`；返回 `{ dry_run, valid, items, summary }`。

## MCP 工具

- 只读（`r`）：`mirror_tree`、`mirror_read`（`canvas` 支持 `resolve=true, depth=1..4` 递归水合）、`mirror_search`、`mirror_references`、`mirror_layout_spec`、`mirror_layout_canvas`
- 读写（`rw`）：`mirror_upsert`、`mirror_delete`、`mirror_folder`、`mirror_link`、`mirror_import_flow_spec`（内置 `auto_layout` / `force_layout`）、`mirror_import_canvas`
