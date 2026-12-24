---
name: llmwiki
description: 通过 HTTP API 操作 llmwiki 服务——读写 wiki 页面、跑摄取流水线、检查并修复知识库、查看与回滚修订历史。用户提到 llmwiki、wiki 服务，或要求新增、查询、摄取、整理、检查、回滚 wiki 知识时使用。本文件是入口，负责把任务路由到各阶段 skill。
license: MIT
metadata:
  author: llmwiki
  version: "2.1"
  lang: zh
---

# llmwiki

LLM Wiki 是由 PostgreSQL 驱动的 markdown 知识库（`wiki/` + `archives/`）。本 skill 只通过 HTTP 访问服务端：你既不需要、也不应该伸手去摸知识库所在文件系统，所有读写都走 API。

## 接入与认证

- **API Base**：以接入话术为准（形如 `http://127.0.0.1:8080` 或 `https://wiki.example.com`）。
- **认证**：全部 `/api/v1/*` 业务接口带 Header `Authorization: Bearer <API Key>`（`llmwiki_sk_…`，在 Web **设置 › 访问控制**创建，可绑定 `default_space_id` 与各空间 `r` / `rw` / `admin` 作用域；同时也兼容传统 `--token` / `api_token`）。
- **多空间寻址与智能路由**：通过 `?space=<id>` 或 Header `X-LLMWiki-Space: <id>` 指定目标空间（如 `default`、`team`、`shared`）；不传时默认落入当前凭证的 `default_space_id`。**写入前先调 `GET /api/v1/spaces` 读取各可见空间的 `description`，根据内容归属选定目标空间并显式传 `X-LLMWiki-Space`；随后必须调用 `GET /api/v1/spaces/<id>/rules`（MCP 调 `space_rules`）必读该空间的写入规则、文档组织规则与研究目标，严禁跳过空间规则直接写入**。不同设备只需分别配置各自作用域的 Key 环境变量，即可无感复用同一套 Skills。
- **免鉴权端点**：`GET /api/v1/health`、`GET /api/public/wiki/status`（在设置中开启全局 `public_wiki_enabled` 且目标空间 `visibility=public_readonly` 时含 `/api/public/wiki/*?space=<id>`）、`GET /skill.md`、`GET /skills/*`、`GET /api/v1/skills`。
- **权限边界**：Scoped Key 访问未授权空间、用只读权限写、管理凭证（`/api/v1/api-keys*`）或改全局基础设施设置一律返回 `403`。可通过 `GET /api/v1/auth/me` 与 `GET /api/v1/spaces` 查看当前可见空间与权限。
- **401 处理**：`401` 表示 Key 无效或已吊销，停止重试，提醒用户在 **设置 › 访问控制**重建并更新本机凭证（环境变量或本地 `.env` 文件）。输出与日志只显示 Key 前缀（如 `llmwiki_sk_abcd…`）。

```bash
# 通过环境变量配置 LLMWIKI_API_BASE / LLMWIKI_API_KEY
B="${LLMWIKI_API_BASE:-http://127.0.0.1:8868}"
K="${LLMWIKI_API_KEY:?set LLMWIKI_API_KEY}"
AUTH=(-H "Authorization: Bearer $K")

curl -fsS "$B/api/v1/health"                   # {"status":"ok"} 表示可达
curl -fsS "${AUTH[@]}" "$B/api/v1/workspace"   # 知识库布局与统计
```

每次都先调 `GET /api/v1/workspace`。它返回 `root`、`layout`（知识库各部分是否存在）、`counts`、`page_types`、`wiki_dirs`。计数全 0 且 `layout.index_db: false` 表示 PostgreSQL 未初始化：检查 `--database-url` 并先跑 `llmwiki init`。

## 获取与安装 skill

服务端免鉴权发布自身 skill 文档，无需克隆仓库：

```bash
curl -fsS "$APP_API_BASE/skill.md"           # 英文入口文档
curl -fsS "$APP_API_BASE/api/v1/skills"      # {"entry":"/skill.md","skills":[{name,description,lang,url,url_zh}]}
curl -fsS "$APP_API_BASE/skills/<name>.zh.md" # 各阶段中文文档（英文为 <name>.md）
```

若同时装了基于文件的 `llm-wiki` skill，两者目标不同：那个直接编辑本地 markdown 目录，本 skill 通过 HTTP 驱动运行中的服务。同一个知识库不要同时用两套方式改——按用户实际访问方式选一个。

## 核心端点速查

| 域 | 方法与路径 | 说明 |
| --- | --- | --- |
| 系统 | `GET /api/v1/health` | 健康检查（免鉴权） |
| 工作区 | `GET /api/v1/workspace` | 布局、统计、页面类型与目录 |
| 索引 | `POST /api/v1/reindex` | 重建派生索引 |
| 目录树 | `GET /api/v1/tree`、`GET/POST/PATCH/DELETE /api/v1/folders`、`POST /api/v1/folders/move` | 主题目录树、幂等 `exist_ok`、目录移动/合并（`on_conflict=merge`） |
| 文档 | `GET/POST /api/v1/documents`、`GET /api/v1/documents/by-path`、`GET/PATCH/DELETE /api/v1/documents/:id` | 列出（支持 `folder`/`tags`/`updated_*`/`paginated`）、按路径寻址、CRUD |
| 正文 | `GET/PUT/PATCH /api/v1/documents/:id/content` | 读取、整篇替换或局部原子 `edits[]` 补丁（支持 `dry_run` 与乐观锁） |
| 生命周期与批量 | `POST /api/v1/documents/:id/{move,archive,reopen}`、`POST /api/v1/documents/{batch,batch-get,bulk-delete}` | 单 `change_set` 原子批处理（支持 `dry_run`）与批量读 `batch-get` |
| 空间与鉴权 | `GET /api/v1/auth/me`、`GET/POST/PATCH/DELETE /api/v1/spaces*`、`GET/PUT /api/v1/spaces/:id/rules`、`GET/PUT /api/v1/spaces/:id/mounts` | 当前会话权限、空间管理、空间规则（写入前必读）、共享空间只读挂载 |
| 搜索 | `GET /api/v1/search?q=&scope=&mode=&match=&include_mounts=&spaces=` | Wiki/档案/联合检索与权限内跨空间联合检索；`mode=hybrid\|keyword\|semantic`（默认 `hybrid`，详见 `llmwiki-query`；结果标注 `space_id` / `space_name`） |
| 跨空间提炼 | `POST /api/v1/documents/:id/promote` | 跨空间脱敏 `preview` 与单向无溯源 `apply` |
| 图谱与检查 | `GET /api/v1/graph`、`GET /api/v1/graph/{backlinks/:id,forward/:id,uncited,stale}`、`GET /api/v1/lint` | 知识图谱与健康检查 |
| 摄取 | `GET/POST /api/v1/ingest/jobs*`（`/text`、`/conversation` 支持 `?wait=30s` 短等待同步返回终态，上限 55s）、`GET/POST /api/v1/ingest/sessions*`、`GET/POST /api/v1/ingest/reviews*` | 摄取任务、对话会话、审阅计划 |
| 历史 | `GET /api/v1/history?kind=&from=&to=&q=&limit=&offset=`、`GET /api/v1/history/:id{,/diff}`、`POST /api/v1/history/:id/rollback`、`GET /api/v1/pages/history`、`POST /api/v1/revisions/:id/restore` | 变更集、差异、回滚、版本恢复 |
| 档案 | `GET /api/v1/archives/tree`、`GET /api/v1/archives/search`、`POST/PATCH/DELETE /api/v1/archives/folders`、`POST /api/v1/archives/folders/move`、`POST /api/v1/archives/files`、`GET /api/v1/archives/files/by-path{,/raw}`、`GET/PATCH/DELETE /api/v1/archives/files/:id`、`PUT/PATCH /api/v1/archives/files/:id/content`、`POST /api/v1/archives/files/{batch-get,bulk-move,bulk-delete,bulk-ingest,bulk-link}`、`POST /api/v1/archives/files/:id/ingest`、`POST/DELETE /api/v1/documents/:id/archive-sources` | 原始档案目录与文件存储（JSON/multipart 上传、`PATCH /content`、批量操作、Range 流、Wiki 关联与摄取） |
| 蓝图 | `GET /api/v1/mirror/{overview,tree,search}`、`POST/PATCH/DELETE /api/v1/mirror/folders`、`POST /api/v1/mirror/folders/move`、`GET/POST /api/v1/mirror/items`、`GET /api/v1/mirror/items/by-slug`、`GET/PATCH/DELETE /api/v1/mirror/items/:id`、`POST /api/v1/mirror/items/{batch,batch-get}`、`GET /api/v1/mirror/items/:id/references`、`POST/DELETE /api/v1/mirror/items/:id/links*`、`POST /api/v1/mirror/canvas/{layout,import}`、`POST /api/v1/mirror/flows/{layout,validate,import-spec}` | 系统蓝图（1 空间 = 1 蓝图）：固定 8 大维度（首位 `canvas` 自由画布与可嵌套独立模块 + 2 类交互图谱 `architecture`/`flows` + 5 类字典 `entities`/`enums`/`configs`/`data`/`interfaces`）、递归水合、向量混合检索与 Chat 联动（见 `/skills/llmwiki-mirror.zh.md`） |
| 设置 | `GET/PUT /api/v1/settings`、`POST /api/v1/settings/storage/check`、`GET/PUT /api/v1/spaces/:id/rules` | 运行设置（API Key 不可改 `api_token` 与存储凭据）、全局规则 `global_rules` 与空间规则 `purpose` / `rules` |

## 知识库模型

```
/wiki、/wiki/folder/*  基于 PostgreSQL 实时计算的总览视图（GET /api/v1/folders/overview；不再落库 overview.md/_overview.md 文件）
wiki/<主题>/…          多级英文 kebab-case 主题目录（页面类型由 frontmatter `type:` 标注：entity|concept|synthesis|comparison|query|experience|ledger|page）
archives/              原始档案库（DB inline / local / S3）
PostgreSQL             页面、目录树、版本、规则、搜索、图谱、lint — 唯一真源
```

- **写操作走 API**；所有变更直接写入 PostgreSQL 并自动记录 `change_sets` 与版本历史。
- `archives/` 承载原始来源与工作附件，由用户与 Agent 自主管理（可自由上传、局部 patch、移动、删除）；Wiki 同步不会擅自搬移或删除原始档案。
- **两条推荐知识路径**：
  1. **原始资料、笔记、草稿、媒体 → 档案库（`llmwiki-archive`）**：在 `archives/` 内按与 `wiki/` 对称的 2–4 级知识域目录管理；按需配置 `sync_policy`（`auto`/`manual`/`ignore`）与 `metadata.wiki_folder_hint`/`page_type_hint` 自动同步 Wiki。
  2. **已结构化整理好的知识 → 直写 Wiki（`llmwiki-organize` 或 `POST /api/v1/ingest/jobs/text` 的 `mode: "direct"`）**：直接读写/补丁 Wiki 页面。
- 响应里的路径都是逻辑相对路径（如 `wiki/products/llmwiki/page.md`），汇报时照抄这个路径。

## 路由

| 任务 | 阶段 skill | 端点 |
| --- | --- | --- |
| 初次安装、配置模型与 embedding、历史与回滚 | `llmwiki-guide` | `GET /skills/llmwiki-guide.zh.md` |
| 回答问题、找页面、看引用关系 | `llmwiki-query` | `GET /skills/llmwiki-query.zh.md` |
| 新建、改写、合并、移动、删除页面 | `llmwiki-organize` | `GET /skills/llmwiki-organize.zh.md` |
| 管理原始档案、目录树、媒体与 Wiki 来源关联 | `llmwiki-archive` | `GET /skills/llmwiki-archive.zh.md` |
| 把文件/文本变成 wiki 知识 | `llmwiki-ingest` | `GET /skills/llmwiki-ingest.zh.md` |
| 维护系统蓝图、图谱范式路由与结构化字典 | `llmwiki-mirror` | `GET /skills/llmwiki-mirror.zh.md` |
| 梳理单/多项目完整业务逻辑为可引用/可嵌套自由画布模块（`category: "canvas"`） | `llmwiki-canvas-atlas` | `GET /skills/llmwiki-canvas-atlas.zh.md` |
| 编写 2D 分层嵌套复杂系统架构图（`diagramType: "architecture"`） | `llmwiki-arch-atlas` | `GET /skills/llmwiki-arch-atlas.zh.md` |
| 编写 1D 端到端业务/数据流程图（`diagramType: "flow"`） | `llmwiki-flow-atlas` | `GET /skills/llmwiki-flow-atlas.zh.md` |
| 编写左→右实体/配置/枚举逻辑宽表矩阵（`diagramType: "matrix"`） | `llmwiki-matrix-atlas` | `GET /skills/llmwiki-matrix-atlas.zh.md` |
| 发现并修复知识库问题 | `llmwiki-lint` | `GET /skills/llmwiki-lint.zh.md` |

动手前先读对应阶段 skill，里面写了准确的请求体和验证步骤。

## 硬规则

1. **先读空间规则与查重，再写入。** 向任何空间写入（新建、改写、移动、建目录、摄取、归档、维护蓝图）前，**必先调用 `GET /api/v1/spaces/{id}/rules`（或 MCP `space_rules`）阅读该空间的研究目标、写入规则、文档组织规则与生效写入策略并严格遵循**；再用 `GET /api/v1/search?mode=semantic`（看余弦相似度，向量不可用时退回关键词）和 `GET /api/v1/documents?source_kind=wiki` 查重确认现状，不要新建与已有页面语义重复的内容。
2. **一个页面一个真相。** 局部修改优先走 `PATCH /api/v1/documents/{id}/content`（`edits[]` + `expected_version`/`expected_content_hash` 或 `If-Match`）；整篇重写走 `PUT /api/v1/documents/{id}/content`；多页协同改动走 `POST /api/v1/documents/batch`（先 `dry_run: true`）。
3. **frontmatter 必填**：`title`、`date`（`YYYY-MM-DD`）、`type`；`experience`/`ledger` 必填 `status`；建议填 `confidence`（`high|medium|low`）与 `sources`。
4. **不编造。** 知识库没有依据就明说，改为摄取来源，不要靠猜填空；`draft` / `deprecated` / 已归档页不作为现行真理。
5. **高风险先确认。** 删除、覆盖、批量修改前向用户复述目标并等待确认。
6. **每批改动后跑 lint**；`GET /api/v1/lint` 还有你造成的 `severity: error` 时不许报成功。
7. **不直接修改派生状态**；所有变更通过文档/设置/档案 API 完成。
8. **报证据不报动作**：列出改动的路径、lint 结果、执行过回滚就给出 change set id。

## 响应约定

- 错误是 `{"error": "message"}` + 4xx/5xx。`/api/v1/workspace` 或摄取接口返回 `503` 表示服务端没配知识库——停下报告，不要循环重试。
- 列表返回 `[]`，不会是 `null`。
- 摄取作业同步返回 job id；轮询 `GET /api/v1/ingest/jobs/{id}`（`queued → running → succeeded|failed`），不要假定已完成。
- `GET /api/v1/ingest/jobs` 返回 `{ jobs, total, counts }`，不是裸数组。可用 `status`（逗号分隔：`queued`、`running`、`succeeded`、`failed`、`cancelled`）、`input_type`、`q`（匹配 id、来源路径、source ref）筛选。`limit` 默认 50、最大 100；`offset` 按 `total` 翻页。`counts` 是不带筛选条件的各状态总数。
- 除 SSE 外，服务端对每个请求有 60s 超时。大库上的 `POST /api/v1/reindex` 可能被切断——超时不等于失败，先重新读状态，别盲目再发一次。
