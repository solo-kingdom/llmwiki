---
name: llmwiki-archive
description: 通过 HTTP API 或 MCP 管理 llmwiki 档案库（Archives）中的原始文件与多级目录树（markdown、html、图片、音视频、PDF、代码）：上传/覆盖、浏览、编辑文本并自动晋升存储、关联或解除关联 Wiki 页面，以及从档案文件触发 Wiki 摄入。
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-archive

档案库（Archives）用于独立存储原始文件与媒体资料，与抽象知识层（`wiki/`）解耦。`$LLMWIKI_URL` 与认证方式（`Authorization: Bearer <token_or_api_key>`）见入口 skill `llmwiki`。

## 目录组织规范

- **先查后传**：上传前先调用 `GET /api/v1/archives/tree` 查看现有目录，优先复用已有目录（如 `experience`、`knowledge`），不要随意新造重复目录，也不要把 `wiki/` 的主题域路径照搬进档案库。
- **英文 kebab-case 路径**：档案目录必须使用小写英文 kebab-case（`^[a-z0-9]+(?:-[a-z0-9]+)*$`，最多 4 级），中文或可读名称填在 `display_name`。在 `enforce` 模式下会拦截未登记的随意目录；系统自动摄入分桶（`inbox/YYYY-MM`、`ingest/{texts,uploads,conversations,sessions}/YYYY-MM`、`ingest/sessions/YYYY-MM/attachments`）会自动放行。
- **保留原始文件名**：上传的二进制文件与附件保留原始文件名，不会强制改写为 slug。
- **写清边界说明**：调用 `POST /api/v1/archives/folders` 新建目录时，务必填写 `description` 说明该目录收录与不收录的内容边界。
- **档案主权**：档案目录树与文件归用户/Agent 管理；后台 Wiki 同步不会自动搬迁或删除档案文件。
- **轻量节点属性**：文件支持 `tags`（`string[]`）、`metadata`（含可选的 `wiki_folder_hint` 与 `page_type_hint`）、`sync_policy`（`inherit|auto|manual|ignore`）、`sync_status` 与 `last_review_id`。目录同样支持 `sync_policy`，继承顺序为：文件 → 最近祖先目录 → 空间 `archive_default_sync_policy`（默认 `manual`）。

## 存储模型

- **小文件**（`size <= archive_inline_max_bytes`，默认 `131072` / 128 KB）直接内联存入 PostgreSQL（`storage_backend = "db"`）。
- **大文件**存入 `local`（`<workspace>/.archive-blobs`）或 `s3`（S3 / 阿里云 OSS / MinIO）。
- 通过 `PUT /api/v1/archives/files/:id/content` 或 `overwrite=true` 编辑后超过阈值时，会自动晋升到外部存储。
- `/raw` 返回 HTML 与 SVG 时会附带 `Content-Security-Policy: sandbox` 与 `X-Content-Type-Options: nosniff`。

## 常用 HTTP 接口

- 目录树与目录：`GET /api/v1/archives/tree`、`GET /api/v1/archives/search`、`POST/PATCH/DELETE /api/v1/archives/folders`、`POST /api/v1/archives/folders/move`
- 文件操作：`POST /api/v1/archives/files`、`GET /api/v1/archives/files/:id`、`GET /api/v1/archives/files/by-path`、`GET /api/v1/archives/files/:id/raw`、`PATCH /api/v1/archives/files/:id`、`PUT/PATCH /api/v1/archives/files/:id/content`、`DELETE /api/v1/archives/files/:id`
- 批量与 Wiki 联动：`POST /api/v1/archives/files/batch-get`、`bulk-move`、`bulk-delete`、`bulk-ingest`、`bulk-link`、`POST /api/v1/archives/files/:id/ingest`、`POST/DELETE /api/v1/documents/:id/archive-sources`

## MCP 工具

- 只读：`archive_list`、`archive_read`、`archive_search`
- 写入（需 `--mcp-allow-write`）：`archive_mkdir`、`archive_upload`、`archive_update`、`archive_patch`、`archive_move`、`archive_delete`、`archive_link`、`archive_ingest`、`archive_batch`
