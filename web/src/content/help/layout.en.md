## Data & Logical Layout

PostgreSQL is the single source of truth for wiki pages, topic folders, revision history (`change_sets` / `page_revisions`), and raw `archives`:

```text
PostgreSQL SSOT
├── Global Rules (app_config.global_rules, applies to all spaces)
├── Space Settings & Rules (spaces)
│   ├── Purpose
│   ├── Space-specific Rules (rules / rules_supplement)
│   └── Write Policy Overrides (structure / language / review / archive sync)
├── wiki/                     # Structured knowledge pages (overviews computed dynamically from DB)
│   ├── <domain>/             # Lowercase kebab-case topic domain
│   │   └── <group>/          # Lowercase kebab-case topic group
│   │       └── <page>.md     # Knowledge page
└── archives/                 # Raw source archive (DB inline / local / S3)
```

- **`archives/`**: original PDFs, notes, and session attachments stored via ArchiveStorageService.
- **`wiki/`**: knowledge pages organized by topic domain and group; `page_type` describes page role.
- **Layered Rules**: global admins maintain cross-space baseline rules in **Settings → Global Rules**; each space maintains its own purpose, specific rules, and write policies in **Knowledge Base → Space Settings**. Both layers stack automatically into ingest, chat, and organize prompts.
