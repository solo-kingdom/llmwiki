---
name: llmwiki-lint
description: 通过 HTTP 体检并修复 llmwiki 知识库——按严重度读 lint 结果、把每条问题定位到页面、经文档接口修好，再 reindex 证明库已干净。用户要求体检、清理死链与孤立页，或 lint 报错时使用。
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
  lang: zh
---

# llmwiki-lint

Lint 只读：它报问题。修复走 `llmwiki-organize` 里的接口。`$LLMWIKI_URL` 和鉴权头来自入口 skill `llmwiki`。

## 跑一次

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/lint"
```

```json
{
  "issues": [
    {"severity": "error", "code": "dead_link", "path": "wiki/concepts/attention.md", "message": "死链：目标不存在 \"entities/transformer\""}
  ],
  "stats": {"page_count": 42, "source_count": 7, "last_updated": "…"},
  "checked_at": "…"
}
```

严重度：`error`（破坏导航、索引或页面契约）、`warning`（结构性偏差，人可以接受）、`info`（提示）。先用 `jq` 之类按 `code` 分组——同一种 code 出现二十次通常是一个原因。Web UI 同时提供 `/lint` 三域知识体检工作台（支持 `?code=<rule>` 深链筛选、一键跳转定位、多选问题发起 AI 整理会话与档案目录对称整理）。

## code 与修法

| Code | 严重度 | 含义 | 修法 |
|---|---|---|---|
| `missing_frontmatter` | error | 类型页面缺 `title`/`date`/`type` | 用 `PUT /documents/{id}/content` 补全 frontmatter |
| `type_dir_mismatch` | error | `type` 与 legacy 目录或 `wiki/sources/` 不符 | 判断哪边对：通常用 `POST /documents/{id}/move` 移至主题目录（保留 `document_id` 与历史），否则改 `type` |
| `dead_link` | error | `[[target]]` 指向不存在的页面 | 补建目标页，或把链接改到真实存在的页面 |
| `misplaced_wiki_page` | warning | 业务页放在 `wiki/*.md` | 移到主题域/主题组目录；不要把业务页放在 `wiki/` 根目录 |
| `legacy_type_root` | warning/error | 活跃页仍在 concepts/entities 等旧类型根；enforce 下为 error | 按主题迁移并保留 document_id 与入链 |
| `global_duplicate_page` | error | 跨目录标题、文件名或 alias 规范化后冲突 | 选定 canonical 页，保留独特信息并合并入链 |
| `folder_metadata_missing` | warning | Wiki 或档案目录缺人类可读 `display_name`（含裸英文 slug 占位）或边界说明 | 补齐简体中文 `display_name` 与收/不收/相邻边界 `description` |
| `folder_fanout` / `topic_depth_exceeded` | warning/error | 目录过挤、过稀或层级过深 | 人工复核稳定分类轴，不按阈值自动拆并 |
| `filename_noncanonical` / `non_canonical_path` | warning/error | 路径或文件名不符合小写英文 kebab-case 规范 | 改为小写英文 kebab-case slug，中文可读名放到 `display_name` / `title` |
| `experience_shape_mismatch` | warning | concept 正文实际是完整排障经验 | 复核为 experience 并补齐经验元数据 |
| `redaction_term_hit` | warning | 活跃页命中当前空间配置的 `redaction_terms` 脱敏词 | 核查是否应脱敏为 `<REDACTED>`，或确认仅允许在私有空间内保留 |
| `orphan_page` | warning | 没有其他活跃 wiki 页面链过来 | 从相关主题页面加一条链接 |
| `duplicate_page` | warning | 同目录下归一化文件名重复 | 合并成一页，改写入链，删掉多余页 |
| `entity_concept_coupling` | warning | 概念页标题绑定到某个实体 | 把概念页标题改中性，用 `[[entities/…]]` 链案例 |
| `confidence_invalid` / `confidence_missing` | error / warning | `confidence` 非法或活跃页缺失 | 补 `high`/`medium`/`low` |
| `verification_missing` | error | `high` 缺 `last_verified` 或 `validated` 经验缺核实/复审日期 | 补齐 `last_verified` / `review_after` |
| `date_invalid` | error | 日期非合法 `YYYY-MM-DD` | 修正日期格式 |
| `archive_metadata_invalid` | error | 归档字段不成对（缺 `archive_reason` 或无 `archived_at`） | 补齐或改走 `/archive` / `/reopen` |
| `kind_invalid` / `experience_status_invalid` | error | `kind` 或 `experience.status` 取值非法 | 修正为合法枚举 |
| `ambiguous_link` | error | 短链接命中多页 | 改用路径限定链接 `[[folder/slug]]` |
| `symptoms_missing` / `pattern_instances_insufficient` | warning | `pitfall`/`pattern` 缺现象词，或 `pattern` 活跃实例 `< 2` | 补 `symptoms` 或补充实例链接 |
| `review_overdue` / `archived_reference` | warning | 已过复审日 / 活跃页引用了归档页 | 复审更新或改指替代页 |
| `mirror_dangling_link` | error | Wiki 正文中的 `[[blueprint:...]]` 引用或 `mirror_links` 关联指向已删除/已归档/不存在的 Wiki、档案或蓝图条目 | 修正或移除失效的 `[[blueprint:...]]` 链接，或经 `DELETE /api/v1/mirror/items/:id/links/:linkId` 清理失效关联 |
| `mirror_verification_overdue` | warning | 已核实蓝图条目距 `verified_at` 超过 90 天，或 `draft` 条目超过 30 天未核验 | 对照系统现行态复核后，通过 `PATCH /api/v1/mirror/items/:id` 更新 `status` 与 `verified_at` |
| `mirror_flow_dangling_ref` | warning | Flow Atlas 图谱节点或配置的 `refItemId` 指向已删除或不存在的蓝图字典条目 | 重新绑定有效 `refItemId` 或重新导入更新后的 `flow-spec.json` |
| `mirror_item_uncategorized` / `mirror_folder_metadata_missing` / `mirror_orphan_folder` | warning / error | 蓝图字典条目未归入已注册目录、目录缺少中文 `display_name`/`description` 或引用未注册目录 | 通过 `POST/PATCH /api/v1/mirror/folders` 补齐目录元信息并归类条目 |

刚初始化的 PostgreSQL 知识库 lint 应当是空的；不是空就说明内容本身有问题。

主题目录不决定 page_type；只有 legacy 目录与 `sources/` 保留兼容推断。`date` 会校验 YYYY-MM-DD，title/H1 与经验形态也会单独提示。

`stats.page_count` / `source_count` 是批量导入后最快的体检指标，用于快速核对 PostgreSQL 中的活跃文档计数。

## 体检流程

1. `GET /lint`。`issues` 为空就报 stats 收工——不要顺手"改进"没人要求的页面。
2. 按 `code` 分组，先挑数量最多、修法最机械的一类（frontmatter 和日期优先，便宜且无歧义）。
3. 把 `path` 映射到文档：`GET /documents?source_kind=wiki&exclude_hidden=true` 里按 `relative_path` 匹配，或用 `GET /api/v1/search?q=<文件名>`；再 `GET /documents/{id}/content`。
4. 用 `PUT /documents/{id}/content`（整体正文）修复——只有它能同时改文件和索引。结构性搬移按 `llmwiki-organize` 做。
5. 每批之后：`POST /api/v1/reindex`，再 `GET /lint`，对比问题列表。数量变多说明你的改动引入了新问题（通常是漏改的链接）。
6. 剩下只有用户能定的问题（例如两页都看似正确、需要业务判断）就停下，带路径报告，不要替用户猜。

## 汇报

给出：修复前后按严重度的数量、改动过的文件、有意留下的问题、复现命令。`code` 和路径照抄，方便用户复核。执行过回滚时附上 change set id。

## 禁止

- 为了消灭一条问题去绕过文档 API 修改派生状态。
- 在有入链的情况下先删页面、后改链接。
- 批量删"孤立页"——孤立页往往只差一条链接，为了让数字好看而删用户知识不是修复。
- 不做修复后的 `GET /lint` 就声称库已干净。
