---
name: llmwiki-mirror
description: 操作 llmwiki「蓝图」（Mirror）结构化系统域（1 空间 = 1 蓝图）：围绕 2 类 Flow Atlas 交互图谱（架构、流程）与 5 类强结构化字典（实体、枚举、配置、数据、接口）维护系统现行态规格，对齐 flow-atlas 双档模式与确定性自动布局工作流，支持整体/局部架构与流程层级下钻、一键导入 flow-spec.json、向量混合检索与 Chat 对话联动。
license: MIT
metadata:
  author: llmwiki
  version: "2.1"
---

# llmwiki-mirror（系统蓝图）

「蓝图」是 llmwiki 中面向大型系统的**现行态（As-Is）交互图谱与结构化字典工作台**。采用 **1 Space = 1 蓝图** 模型（空间开启 `mirror_enabled: true` 即可使用，通过新建空间管理多个系统）。关闭 `mirror_enabled` 时，服务端会拦截所有 HTTP（`403`）与 MCP 蓝图写操作，并跳过 Chat 蓝图上下文注入，只读查询仍保留可用。

## 与知识库（Wiki）的硬边界

- **蓝图**：只存**现行态系统图谱与强结构化字典**——交互式 Flow Atlas 图谱（`architecture` 整体/局部架构、`flows` 业务流程）以及可被画布实时水合、机器查表的结构化字典（`entities`/`enums`/`configs`/`data`/`interfaces`）。`markdown_body` 仅写简短备注，不堆砌长文。
- **Wiki**：承接**叙事、演进与经验**——术语/ID 规范解读、业务规则长文分析、架构设计方案/ADR、单服务介绍、排障复盘、踩坑经验与调研对比。已在蓝图登记的实体字段、枚举、配置、数据与接口**严禁整表抄录进 Wiki**，请直接在 Wiki 正文写 `[[blueprint:<category>/<slug>]]`（或 `[[blueprint:<category>/<slug>|别名]]`）引用：Wiki 创建/更新/批量写入时会自动同步 `mirror_links`（保留人工关联，移除链接或删页自动级联清理），读取 Wiki 页面时同时返回反向 `mirror_links[]`。
- 蓝图资产已自动接入后台向量补算（`mirror_embeddings`）、全站混合检索（`GET /api/v1/search?scope=mirror|all`）与 `Chat` 对话上下文（自动预召回 + `mirror_read` 只读工具），无需为检索/问答把内容双写进 Wiki。

## 写入 `architecture` 前的语义准入判断门

向 `architecture` 写入前，**先判断内容本质是否确实应该用架构图表达**，不要把任何带“架构”二字的文档或服务卡直接塞进 `architecture`：

| 内容形态 | 是否进 `architecture` | 正确落点 |
| --- | --- | --- |
| 系统全景、子域划分、服务边界与模块间依赖/分层拓扑图（≥2 组件且有连接、容器包含或跨泳道/服务边界） | **✅ 进 `architecture`** | `POST /api/v1/mirror/flows/import-spec`（`target_category: "architecture"`） |
| 单个服务/模块的职责卡片、仓库路径、部署说明 | **❌ 禁止** | 留在所属流程图的 `services[]` 虚线框内，或写入 **Wiki** |
| 叙事型架构设计文档、RFC/ADR、演进方案、规则长文 | **❌ 禁止** | 写入 **Wiki**，再通过 `mirror_links` 双向关联到蓝图 |
| 一次请求/数据的端到端步骤执行链与算法流转 | **❌ 禁止** | 写入 **`flows`**（业务/数据流程） |
| 核心对象 Schema、枚举码表、配置正文、物理库表、接口契约 | **❌ 禁止** | 分别写入 5 类结构化字典（`entities` / `enums` / `configs` / `data` / `interfaces`） |

> 服务端所有写入入口（`POST/PATCH /api/v1/mirror/items`、`POST /api/v1/mirror/items/batch`、`import-spec`、MCP `mirror_upsert`）均强制拦截缺省/空 `spec`、`< 2` 节点（含单服务卡片与历史 `node_legacy` 占位壳）以及无拓扑关系（无连线/无嵌套/无分层/无服务边界）的伪图谱。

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

## Flow Atlas 图谱生成规范（对齐 `flow-atlas` skill）

`architecture` 与 `flows` 图谱统一采用 `flow-atlas` 的 `flow-spec.json` 契约，遵循**先逻辑拓扑、再确定性自动布局与校验、最后导入布局产物**的闭环：

1. **先选档位（`meta.mode`）**：
   - `standard`（默认，日常出图与评审，目标 3~5 分钟）：完整水平主干拓扑、泳道、单一服务虚线框、`spine[]` 与核心实体/配置/枚举；核心或里程碑节点（`milestone: true`）配齐 `plain`、`inputs`/`outputs` 与关键 `flow[]`；仅复杂状态机/算法节点写 `pseudocode`；普通同服务直连边写 `plain` 或 `desc` 即可；`logicExplainers` 保留 0~2 个高价值核心机制 Tab。
   - `deep`（详尽系统蓝图 / 归档知识库）：全主线 `process`/`hub` 配齐嵌套 `flow[]`（`depth: 0..3`、三色 `uses[]`、`sample`）、`inputs`/`outputs` 与 `pseudocode`；关键内存中间对象建独立 `entity`（附 `storage[]`/`fields[]`）；跨多仓复杂系统按泳道分块采证并脚本拼装，避免单次输出截断。
2. **用逻辑拓扑代替手算像素坐标**：
   - 默认省略 `meta.width`/`height`、`lanes[]`/`nodes[]` 的 `x`/`y`/`w`/`h` 与 `edges[]` 的 `points`/`labelPos`，仅声明 `lane`、可选 `col`（省略时按拓扑自动推导）、`tier`（`config` / `main` / `aux`）、`order` 与 `parent`（父容器 `container: true`）；确需局部微调时再补显式坐标。
   - 遵守 `flow-atlas` 采证与质量红线：每个 `services[]` 对应单一真实部署服务/进程（禁止混框）；概念名按数据结构归一化（`*Map`/`*Index`、`*Set`、`*Cache`），原代码变量名以 1:1 单一粒度记入 `alias`、文件路径放 `source`；全量配置收拢到顶层 `configs{}`（记 `source`/`verifiedAt`，所有密钥/密码/Token 脱敏为 `<redacted>`）；停用或现网 0 条配置显式标注，跨枚举重号在 `plain` 注明，避免无语义 `StepN`，伪代码采用语言无关标准中文伪代码。
3. **导入前先跑 `flow-atlas` 一键布局、校验与验收**：
   ```bash
   python3 <flow-atlas>/scripts/build_atlas.py .tmp/<slug>.spec.json .tmp/<slug>.html \
     --auto-layout --write-layout .tmp/<slug>.layout.spec.json
   ```
   - 常用选项：`--force-layout`（全量重排坐标）、`--skip-verify`（跳过浏览器验收）、`--plain`、`--export-md <dir> [--prefix <slug>] [--link-style md|wiki]`、`--open`。
   - 退出码：`0` 全部通过；`1` 校验 `ERROR`/编译或运行时验收失败；`2` HTML 渲染成功但无可用无头浏览器（未验证）。
   - 独立分步脚本完全兼容：`layout_flow.py`、`validate_flow.py [--json]`（按 `meta.mode` 分级规范告警、标牌/节点/连线碰撞、明文凭据拦截、符号 0 冲突）、`render_flow.py [--plain] [--auto-layout]`、`verify_html.py [--engine auto|playwright|chrome]`（自动适配 Playwright 与本机 Chrome 单进程 CDP）、`export_md.py`。

## 推荐工作流

1. **先查规则与已有蓝图目录**：确认目标空间已开启蓝图（`PATCH /api/v1/spaces/:id` 传 `{"mirror_enabled": true}`），先调用 `GET /api/v1/spaces/:id/rules`（或 MCP `space_rules`）与 `GET /api/v1/mirror/tree`（或 MCP `mirror_tree`）查看该空间的写入策略与已有子目录。
2. **严格按目录归类 5 类字典**：向 `entities` / `enums` / `configs` / `data` / `interfaces` 写入条目或通过 `import-spec` 自动拆解资产时，必须显式传入已注册的小写英文 kebab-case `folder_path`（`enforce` 模式下空目录或未注册目录会被服务端拒绝；新建目录须先自顶向下调用 `POST /api/v1/mirror/folders` 或 MCP `mirror_folder` 并填简体中文 `display_name` 与边界 `description`）。
   - `import-spec` 中，`folder_path` / `asset_folder_path` 作为拆解资产的默认归属目录；若单次导入包含跨子域共享资产（如 `shared-common`），可通过顶层 `asset_folders`（按 slug / config key / concept id 映射）或在单条 `configs[k].folder_path` / `concepts[i].folder_path` 上按资产粒度覆盖。
3. **生成图谱并导入**：先按上节 `flow-atlas` 流程产出并验收布局后的 `.tmp/<slug>.layout.spec.json`（含物化坐标 `x`/`y`/`w`/`h`、`points`、`labelPos`、`meta.width`/`height`，并保留 `meta.mode` 与 `col`/`tier`/`order`/`parent`），再调用 `POST /api/v1/mirror/flows/import-spec`（或 MCP `mirror_import_flow_spec`，先传 `dry_run: true` 预览校验结果与每条资产目标目录）：
   - 传 `target_category: "architecture"` 导入整体/局部架构图谱，传 `"flows"`（默认）导入业务流程图谱；
   - 支持来源留档与溯源绑定：传 `archive_file_id` 绑定已有档案文件，或传 `auto_archive: true` 自动将导入的 `flow-spec.json` 存入档案库并建立 `sourced_from` 关联（关联蓝图的档案在更新时受同步调度保护，不误覆盖 Wiki）；
   - 自动校验（含明文凭据拦截、目录合规校验与按 `meta.mode` 分级的 `flow-atlas` 质量告警）、去重拆解 `configs`/`entities`/`enums`/`data`/`interfaces` 字典并回填 `refItemId`（`services[]` 与 `id`/`transform` 概念保留在图谱内，不生成碎片文档）。
4. **层级下钻与水合读取**：层级架构与层级流程均通过 `parent_flow_id` 组织 L0 → L1 → L2 树，并在节点填写 `drillDownFlowId` 实现画布内点击下钻（支持架构→局部架构、架构→业务流程、流程→子流程）；读取图谱带 `?resolve=1` 可一次获得最新水合资产、祖先面包屑、子图谱列表与双向引用。
5. **检索与巡检**：语义/混合检索走 `GET /api/v1/mirror/search?q=...&mode=hybrid` 或 `GET /api/v1/search?scope=mirror|all&mode=hybrid`；批改后可跑 `GET /api/v1/lint`（或在 Web UI `/lint` 体检工作台）核查是否存在悬空关联（`mirror_dangling_link`）、图谱悬空引用（`mirror_flow_dangling_ref`）、核验逾期（`mirror_verification_overdue`）、未归类字典条目（`mirror_item_uncategorized`）或缺失中文名的目录（`mirror_folder_metadata_missing`）。
