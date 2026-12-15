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

- **先读空间规则**：上传档案或新建目录前，**必须先调用 `GET /api/v1/spaces/<space_id>/rules`**（或 MCP `space_rules`）读取目标空间的写入与文档组织规则。
- **知识域金字塔对称 + 先查后传**：档案目录与 `wiki/` 统一采用 2–4 级「知识域金字塔」结构（如 `advertising/creative`、`system-network/proxy-dns`），**禁止使用 `experience`、`knowledge` 等内容类型词作目录根**（知识 / 经验 / 踩坑统一写入文件 `tags`）。上传前先调用 `GET /api/v1/archives/tree` 查看并复用已有目录。
- **英文 kebab-case 路径 + 简体中文 `display_name`**：目录路径必须为小写英文 kebab-case（`^[a-z0-9]+(?:-[a-z0-9]+)*$`，最多 4 级），人类可读名称（中文空间必填简体中文名词短语）写入 `display_name`（勿用英文 slug 占位）。新建多层目录须自顶向下先建父目录或在同一 `POST /api/v1/archives/folders` 请求中传入 `ancestors[]` 补齐每层祖先的 `display_name` 与 `description`；若同路径在 `wiki_folders` 已有中文 `display_name`，服务端也会自动继承。`enforce` 模式下会拦截未登记目录与空 `display_name`；仅 `inbox`（「收件箱」）与系统自动分桶放行。
- **保留原始文件名**：上传的二进制文件与附件保留原始文件名，不会强制改写为 slug。
- **写清边界说明**：调用 `POST /api/v1/archives/folders` 新建目录时，务必填写 `description` 说明该目录收录与不收录的内容边界。
- **档案主权**：档案目录树与文件归用户/Agent 管理；后台 Wiki 同步不会自动搬迁或删除档案文件。
- **轻量节点属性**：文件支持 `tags`（`string[]`）、`metadata`（含可选的 `wiki_folder_hint` 与 `page_type_hint`）、`sync_policy`（`inherit|auto|manual|ignore`）与 `sync_status`（`untracked|pending|synced|dirty|failed|ignored`）。目录同样支持 `sync_policy`，继承顺序为：文件 → 最近祖先目录 → 空间 `archive_default_sync_policy` → 全局默认（默认 `auto`）。

## 存储模型

- **小文件**（`size <= archive_inline_max_bytes`，默认 `131072` / 128 KB）直接内联存入 PostgreSQL（`storage_backend = "db"`）。
- **大文件**存入 `local`（`<workspace>/.archive-blobs`）或 `s3`（S3 / 阿里云 OSS / MinIO）。
- 通过 `PUT /api/v1/archives/files/:id/content` 或 `overwrite=true` 编辑后超过阈值时，会自动晋升到外部存储。
- `/raw` 返回 HTML 与 SVG 时会附带 `Content-Security-Policy: sandbox` 与 `X-Content-Type-Options: nosniff`。

## 常用 HTTP 接口

- 目录树与目录：`GET /api/v1/archives/tree`、`GET /api/v1/archives/search`、`POST/PATCH/DELETE /api/v1/archives/folders`、`POST /api/v1/archives/folders/move`
- 文件操作：`POST /api/v1/archives/files`、`GET /api/v1/archives/files/:id`（返回 `wiki_documents` 与反向 `mirror_links`）、`GET /api/v1/archives/files/by-path`、`GET /api/v1/archives/files/:id/raw`、`PATCH /api/v1/archives/files/:id`、`PUT/PATCH /api/v1/archives/files/:id/content`、`DELETE /api/v1/archives/files/:id`
- 批量、重同步与目录对称整理：
  - `POST /api/v1/archives/files/:id/ingest` 与 `POST /api/v1/archives/files/bulk-ingest`：手动触发 Wiki 摄入/重同步；对已同步或已关联 Wiki 的档案自动生成 `input_type: "archive_update"` 增量更新任务（注入关联 Wiki 页面与目录提示，避免重复造页），未关联的新档案走 `upload`。
  - `POST /api/v1/archives/reconcile-plan`（`{ dry_run?: boolean, source_prefixes?: string[] }`）：预演（`dry_run: true`）或执行（`dry_run: false`）历史档案目录对称整理，将分散在 `inbox/` 等旧桶中的档案迁移至所关联 Wiki 的主题目录，并原子同步改写 Wiki 正文引用与 `document_reference_entries`（亦可在 Web UI `/lint` 体检页操作）。
  - `POST /api/v1/archives/files/batch-get`、`bulk-move`、`bulk-delete`、`bulk-link`、`POST/DELETE /api/v1/documents/:id/archive-sources`。

### 关键写入请求与响应示例

1. **JSON 上传文本档案**（`POST /api/v1/archives/files`，响应从 `archive_file.id` 或顶层 `id` 取档案 ID）：

```json
{
  "folder_path": "orders/checkout",
  "filename": "checkout-spec-2026-01-15.md",
  "title": "Checkout Original Spec",
  "content": "# Raw Spec\n...",
  "media_type": "text/markdown",
  "source_ref": "manual-archive",
  "sync": "skip",
  "sync_policy": "ignore",
  "tags": ["orders", "spec"],
  "overwrite": true
}
```

2. **将档案绑定为 Wiki 页面来源**（`POST /api/v1/documents/:id/archive-sources`，绑定后 `lint` 将计为有效来源）：

```json
{
  "archive_file_id": "<archive_file_id>",
  "relation": "source"
}
```

## MCP 工具

- 只读：`archive_list`、`archive_read`、`archive_search`
- 写入（需在设置中开启「允许远程 MCP 写操作」）：`archive_mkdir`、`archive_upload`、`archive_update`、`archive_patch`、`archive_move`、`archive_delete`、`archive_link`、`archive_ingest`、`archive_batch`
