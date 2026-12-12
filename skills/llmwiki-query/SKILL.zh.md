---
name: llmwiki-query
description: 通过 HTTP 从 llmwiki 知识库取答案与结构——检索片段、读页面、查反向/正向链接、找未被引用和过期内容。用户问 wiki 里某个主题是什么、要基于页面作答，或问页面之间关系时使用。
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
  lang: zh
---

# llmwiki-query

答案来自知识库，不来自记忆。`$LLMWIKI_URL` 和鉴权头来自入口 skill `llmwiki`。

## 检索

```bash
curl -fsS -G "${AUTH[@]}" "$LLMWIKI_URL/api/v1/search" \
  --data-urlencode "q=注意力机制" \
  --data-urlencode "scope=wiki" \
  --data-urlencode "mode=hybrid" \
  --data-urlencode "limit=10" \
  --data-urlencode "offset=0" \
  --data-urlencode "filter=wiki" \
  --data-urlencode "match=fuzzy" \
  --data-urlencode "types=concept"
```

- `q` 必填，空值返回 `400`。
- `scope`（`wiki|archives|mirror|all`，默认 `wiki`）：可只查 Wiki、只查档案（`archive_results` / `archive_total`）、只查蓝图（`mirror_results` / `mirror_total`）或并行联合检索。当 `scope=all` 时，响应还会返回 `unified_results`——按跨域归一化得分排序的统一命中列表（含 `{domain, id, title, path, space_id, space_name, snippet, score, domain_score, match_type, updated_at, item}`），便于单流展示与全局定位。
- `mode`（`hybrid|keyword|semantic`，默认 `hybrid`）：`hybrid` 关键词 + 向量融合，适合一般提问；`semantic` 只走向量，适合换了说法的口语化问法和查重；`keyword` 适合标识符、报错码、命令名——这类查询在 `hybrid` 下精确命中可能被挤到第 2–3 位。
- `filter=wiki`（默认）只查业务 wiki 页面并跳过 `wiki/sources/`；`filter=wiki/sources` 查 `wiki/sources/` 下的来源摘要页（`filter=sources` 仅匹配 `source_kind!=wiki` 的非 wiki 旧来源记录，搜不到 `wiki/sources/`）；`filter=wiki/<子目录>` 按目录前缀缩小范围，`folder=<子目录>` 在当前 `filter` 允许的范围内进一步筛选（默认 `filter=wiki` 下 `folder=sources` 同样被排除）。
- `match`（`fuzzy|all_terms|phrase|regex`，默认 `fuzzy`）与 `case_sensitive=true|false`：`phrase` 与 `regex`（非法正则返回 `400`）只走关键词，`effective_mode` 变为 `keyword`，并返回 `matched_lines: [{line, text}]`。
- `match_type`：`hybrid` / `semantic` 下为 `hybrid`（关键词与向量双路同时命中）、`keyword`（仅关键词命中）或 `semantic`（仅向量召回，噪声较多，读 `snippet` 确认）；`match=phrase|regex` 时为 `phrase` / `regex`。
- `score` 不可跨模式比较：`keyword` 为词面分，`semantic` 为余弦相似度，`hybrid` 为名次融合分（RRF，不是置信度）。
- 富筛选与排序：`types`、`kinds`、`statuses`、`confidences`、`tags` + `tag_mode=any|all`、`updated_after`、`updated_before`、`archived`（`exclude|include|only`）、`review_overdue=true`、`sort`（`relevance|updated_desc|updated_asc`）、`group_by`（`document|chunk`，默认按文档去重）。
- 分页与可观测降级：`limit`（1–100）、`offset`、`total`、`has_more`、`min_cosine`（`0–1`，覆盖全局 `embedding_min_cosine` 默认 `0.48`，设为 `0` 关闭余弦阈值），以及 `effective_mode` 与 `degraded_reason`。低于余弦阈值的向量命中会被过滤（无关查询在 `mode=semantic` 下直接返回空），但 `hybrid` 关键词侧仍可能因 bigram 命中返回结果，判断"库里有没有"仍应看正文/片段或切 `mode=semantic`。
- `degraded_reason` 非空 = 向量不可用、短超时降级（查询侧 embedding 采用短超时 + 0 重试，避免拖慢交互检索）或 `match=phrase|regex` 强制退回关键词：可多换几种说法或稍后重试。注意 `effective_mode=hybrid` 仅说明向量查询未报错；页面写入或 `reindex` 后向量异步生成，关键词立即可搜，语义命中稍后才出现。
- 检索会匹配 `aliases`、`symptoms`、`tags` 与元数据 `description`，结果直接附带 `relative_path`、`tags`、`updated_at`、`snippet`、`description`、`version` 及可选 `matched_lines`。

会影响结论的检索特性：

- 关键词检索基于 PostgreSQL 全文检索 + trigram（`pg_trgm`），配合向量检索后中英文都可直接用自然语言提问；标识符、报错码、命令名优先用 `mode=keyword`。
- `title`、`filename`、`path` 也参与匹配。
- 一种说法查不到不等于不存在：先换 1–2 种说法（或用 `mode=semantic` 看余弦相似度），再搜 `filter=wiki/sources`（或列 `GET /api/v1/documents?folder=sources`），必要时查 `scope=archives`。

## 读页面

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents/by-path?path=wiki/concepts/attention.md&include_content=false"
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents/{id}/content"
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/documents/batch-get" \
  -H 'Content-Type: application/json' -d '{"paths":["wiki/concepts/attention.md"],"fields":"outline"}'
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents?source_kind=wiki&exclude_hidden=true&paginated=true&limit=50"
```

`GET /api/v1/documents/by-path` 支持按逻辑路径直查（`include_content=false` 只取元信息）；`POST /api/v1/documents/batch-get` 批量读取多个页面（`fields=meta|content|outline`）；`GET /api/v1/documents` 支持 `folder`、`tags`、`tag_mode`、`updated_after`、`updated_before`、`limit`、`offset`、`paginated=true`。

## 结构与关系

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph?limit=300"        # {nodes, edges, total_nodes, truncated}
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/backlinks/{id}"   # 谁链到这里
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/forward/{id}"     # 这页链到哪
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/uncited"          # 没有页面引用的来源
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/graph/stale"            # 需要刷新的页面
```

节点是 `{id, document_id, title, type, link_count}`，边是 `{source, target, type}`，用页面路径而不是文档 id 作键。反链/正链结果同样遵循 `path` 为目录、`filename` 为文件的约定。`truncated: true` 表示图被 `limit` 截断——只有确实需要全图时才调大。

## 回答流程

1. 换 2–3 种说法检索，再判断"库里没有"。
2. 完整读前 2–5 个页面，片段不等于页面。
3. 查 `backlinks`，看有没有矛盾或补充条件的页面。
4. 用用户的语言作答，每个结论都带上页面路径（`wiki/concepts/attention.md`）。
5. 库里确实没有就直说，指出缺什么，并建议用 `llmwiki-ingest` 补来源。除非用户明确要求，不要用通用知识填空；用了必须标注"知识库外"。
6. 来源与页面说法冲突时，两个都摆出来并点名冲突，不要悄悄选一个。

## 只读边界

查询不写任何东西。如果回答需要新建或合并页面，交给 `llmwiki-organize`，当前问题仍用已有内容先答完。

## 多空间与挂载联合检索

- 通过 `?space=<id>`（或 `X-LLMWiki-Space: <id>`）指定当前检索空间。
- `include_mounts=true`（默认）会自动叠加当前空间挂载的只读 `shared` 空间；传 `include_mounts=false` 仅检索当前空间。
- 传 `spaces=work,common` 可显式指定多空间联合检索（所有空间均需有读权限，越权返回 `403`）。
- 每条命中都会返回 `space_id` 与 `space_name`，引用挂载空间内容时注明来源空间。
