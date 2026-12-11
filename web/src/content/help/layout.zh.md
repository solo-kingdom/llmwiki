## 数据与逻辑结构

PostgreSQL 是知识库内容、目录树、变更历史（`change_sets` / `page_revisions`）与原始档案（`archives`）的唯一真源：

```text
PostgreSQL SSOT
├── 全局通用规则（app_config.global_rules，所有空间共同遵守）
├── 空间配置与规则（spaces）
│   ├── 研究目标（purpose）
│   ├── 空间专属规则（rules / rules_supplement）
│   └── 写入策略覆盖（目录策略 / 语言 / 审阅 / 档案同步）
├── wiki/                     # 结构化知识页（逻辑路径，总览由数据库实时计算）
│   ├── <domain>/             # 英文小写 kebab-case 主题域
│   │   └── <group>/          # 英文小写 kebab-case 主题组
│   │       └── <page>.md     # 知识页
└── archives/                 # 原始档案库（DB inline / local / S3）
```

- **`archives/`**：原始 PDF、笔记、会话附件等，由档案库统一承载。
- **`wiki/`**：按「主题域 → 主题组 → 页面」组织的知识页，`page_type` 只描述页面职责。
- **双层规则**：全局管理员在「设置 → 全局通用规则」维护跨空间基线；各空间在左侧导航「知识库 → 空间设置」独立维护本空间的研究目标、专属规则与写入策略，两者自动叠加参与摄入、对话与整理提示词。
