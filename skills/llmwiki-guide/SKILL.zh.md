---
name: llmwiki-guide
description: 通过 HTTP 安装与运维 llmwiki 服务——检查知识库状态、配置摄取与会话用的模型实例、配置 embedding、重建索引、查看与回滚修订历史。wiki 连不上、刚部署、缺模型配置、搜索结果过期，或用户要求查看历史、回滚、恢复时使用。
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
  lang: zh
---

# llmwiki-guide

安装与运维。每一步都是一次 HTTP 调用，不需要 shell 访问知识库。`$LLMWIKI_URL` 和可选的 `Authorization` 头来自入口 skill `llmwiki`。

## 1. 服务活着吗，有知识库吗

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/health"
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/workspace"
```

先读 workspace 返回：

| 字段 | 含义 | 不正常时怎么办 |
|---|---|---|
| `root` | 服务端的知识库路径 | 如实报告，不要当作本机路径 |
| `layout.purpose` / `layout.rules` | 是否已配置自定义 `purpose` / `rules` | 为 `false` 属正常（新建与默认空间直接使用系统内置规范 L0 与可选全局规则 L1） |
| `layout.wiki` / `layout.raw_sources` | 是否已有知识页 / 原始档案 | 为 `false` 仅说明暂无内容 |
| `layout.index_db` | PostgreSQL 是否可连通并已初始化 | `false` 时检查 `DATABASE_URL` 与服务端启动日志 |
| `counts` | 文档 / wiki 页面 / 来源数量 | 已有内容却计数为 0 时跑 `POST /api/v1/reindex` |
| `page_types` | 各类型页面数 | 与 `wiki_dirs` 不一致提示页面放错目录，见 `llmwiki-lint` |
| `wiki_dirs` | `wiki/` 各子目录的 md 数，`""` 为顶层 | 子目录全空说明还没有内容 |

这里返回 `503` 表示服务端数据库尚未就绪，停下报告，循环重试无用。

## 2. 重建派生索引

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/reindex"
```

返回 `{"indexed": <n>, "status": "ok"}`。它是同步的，而服务端对非流式请求有 60s 超时——大库超时不一定代表失败，先看 `GET /api/v1/workspace` 计数和 `GET /api/v1/lint`，再决定是否重试。Reindex 会基于 PostgreSQL 中的文档内容重建分块（chunks）与引用图（目录概览由数据库实时计算，不再落盘 `_overview.md`）。注意重建分块会级联清空已有向量（`chunk_embeddings`），开启 `embedding_auto_enabled` 时由后台 worker 异步重算（大库耗时较长；重算期间 `effective_mode` 仍可能报 `hybrid`，但语义召回尚未完全恢复）。

## 3. 配置摄取与会话用的模型

摄取作业和会话需要「一个 provider 实例 + 一个模型」，存于设置项 `job_instance_id` / `job_model`。

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/providers"                       # 目录：id、name、api_base
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/providers/{catalog_id}/models"   # 该目录项支持的模型
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/provider-instances" \
  -H 'Content-Type: application/json' \
  -d '{"name":"main","catalog_id":"<id>","api_key":"<key>","base_url":"<可选覆盖地址>"}'
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/provider-instances/{instance_id}/check"  # 实测连通
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/settings"
curl -fsS "${AUTH[@]}" -X PUT "$LLMWIKI_URL/api/v1/settings" \
  -H 'Content-Type: application/json' \
  -d '{"job_instance_id":"<instance_id>","job_model":"<model id>"}'
```

`PUT /api/v1/settings` 是部分更新，只发要改的键。全局管理员可用键包括 `global_rules`、`job_instance_id`、`job_model`、`job_parallel_enabled`、`job_max_concurrent`、`temperature`、`max_tokens`、`chunk_size`、`chunk_overlap`、`doc_language`（`zh`/`en`，全局默认位于 **设置 › 摄入与检索**；单空间覆盖通过 `PATCH /api/v1/spaces/:id` 在 **知识库 › 空间设置** 配置）、`structure_policy_mode`、`ingest_review_mode`、`archive_default_sync_policy`、`auto_cluster_mode`、`auto_cluster_min_size`、`auto_cluster_overcrowded_threshold`、`embedding_instance_id`、`embedding_model`、`embedding_dim`、`embedding_auto_enabled`、`default_agent_kind`、`default_acp_agent_id`；个人界面语言 `ui_language` 位于 **设置 › 个人账号**。未知键会被忽略，改完重新读 settings 确认。

查 provider 实例时只返回 `api_key_masked`，不会回传密钥；`PUT /api/v1/provider-instances/{id}` 可换字段，包括 key。

约有 25 个目录里的 provider 自身没有 `api_base`（如 `openai`、`groq`、`xai`），这类实例必须自己传 `base_url` 才能用；否则 check 会报「未设置 Base URL」。

密钥：不要把 `api_key` 回显给用户，也不要写进报告。

## 4. 服务端能解析什么

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/capabilities"
```

返回 `file_types[]`（含 `tier`、`can_extract`、`can_chunk`、`missing_deps`、`remediation`）和 `runtime_dependencies[]`。目标格式带 `missing_deps` 时，直接告诉用户缺哪个依赖，不要丢一个注定失败的摄取作业过去。

知识库写入现在是 PostgreSQL 单一真源；每次写入都会生成 change set 与页面修订。

## 5. 分层规则体系（L0 系统内置 / L1 全局规则 / L2 空间设置）

系统采用清晰的四层规则模型：
- **L0 系统内置规范（只读）**：双树 2–4 级金字塔目录、简体中文目录 `display_name` 与边界 `description`、7 类页面模板、内容忠实性与凭据 `<REDACTED>` 红线，由服务端内置保障并在 `system_contract_summary` 中返回。
- **L1 全局通用规则（`global_rules`）**：全局管理员在 **设置 › 全局通用规则**（`PUT /api/v1/settings`，上限 8,000 字，可选）维护跨空间一致的实例级偏好。
- **L2 空间设置（`purpose` / `rules`）**：空间管理员在 **知识库 › 空间设置** 维护当前空间的定位与收录边界（`purpose`，上限 4,000 字）与空间差异规则（`rules`，上限 8,000 字，可选留空）。

**Agent 在向任意空间写入前必须先读取该空间规则**（返回中已自动合并 L0 系统摘要、生效 `write_policies`、L1 `global_rules` 与 L2 `purpose`/`rules`）：

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/spaces/<space_id>/rules"   # 权威入口：含 system_contract_summary、global_rules、purpose、rules、write_policies 与 rendered_markdown
```

空间管理员可通过 API 或 Web **知识库 › 空间设置** 修改：

```bash
curl -fsS "${AUTH[@]}" -X PUT "$LLMWIKI_URL/api/v1/spaces/<space_id>/rules" \
  -H 'Content-Type: application/json' \
  -d '{"purpose":"收录本域架构事实与排障经验；不收录无关业务流水。","rules":"## 专属术语约定\n- 核心服务名保持代码原文\n"}'
```

`PUT` 支持按需更新 `purpose`、`rules`（传 `""` 清空；`rules_supplement` 与 `prompts_step_appends` 已退场）。只有用户要求修改约定时才动它——它会影响该空间之后每一次内置 LLM 摄取/评审/聚类/对话，以及所有遵循协议的外部 Agent。不要把系统已内置的通用规则重复抄入 `global_rules` 或 `rules`。

## 6. 历史与回滚

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history?limit=20"          # change set 列表
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history/{id}"              # 影响页面与修订
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history/{id}/diff"         # unified diff
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/pages/history?path=wiki/concepts/x.md"
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/history/{id}/rollback"   # 撤销该 change set
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/revisions/{id}/restore"  # 恢复单个页面修订
```

回滚是确定性的：把 change set 内每个页面恢复到父修订，或软删由该 change set 新建的页面；不会再调用 LLM。`POST /api/v1/ingest/rollback {"change_set_id":"…"}` 会排队一个回滚作业，像其他作业一样轮询。旧 `commit_sha` 不再接受。

## 7. 收尾

汇报：知识库 `root`、reindex 后的计数、当前 `job_instance_id`/`job_model`、embedding 是否配置、执行过的回滚 change set id。没动过的字段不用提。
