## Data & Logical Layout

PostgreSQL is the single source of truth for wiki pages, topic folders, revision history (`change_sets` / `page_revisions`), and raw `archives`:

```text
PostgreSQL SSOT
├── L0 Built-in System Contract (code-owned: fidelity, dual-tree folders, 7 page types, redaction baseline; read-only summary in Space Settings)
├── L1 Global Rules (app_config.global_rules, instance-wide preferences across all spaces)
├── L2 & L3 Space Settings & Rules (spaces)
│   ├── Scope & Inclusion Boundaries (purpose)
│   ├── Space-specific Rules (rules, space-only differences; leave empty when not needed)
│   └── Typed Policy Overrides (structure / language / review / archive sync / mirror / redaction)
├── wiki/                     # Structured knowledge pages (overviews computed dynamically from DB)
│   ├── <domain>/             # Lowercase kebab-case topic domain
│   │   └── <group>/          # Lowercase kebab-case topic group
│   │       └── <page>.md     # Knowledge page
└── archives/                 # Raw source archive (DB inline / local / S3)
```

- **`archives/`**: original PDFs, notes, and session attachments stored via ArchiveStorageService.
- **`wiki/`**: knowledge pages organized by topic domain and group; `page_type` describes page role.
- **Four-layer Rule Model**: L0 built-in contract and L3 typed policies apply automatically; global admins maintain L1 instance preferences in **Settings › Global Rules**; each space maintains its L2 scope, space-specific rules, and L3 policy overrides in **Knowledge Base › Space Settings**. All layers assemble automatically for ingest, chat, and organize prompts.
