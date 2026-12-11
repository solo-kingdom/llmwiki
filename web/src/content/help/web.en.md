## Web UI Guide

Workbench navigation:

| Page | Purpose |
|------|---------|
| **Ingest** | Multi-turn chat; **Add context** for plain text (no AI reply); attachments; **Archive** with review |
| **Jobs** | Ingest job lifecycle (queued / running / succeeded / failed), retry and cancel |
| **Timeline** | Change history, diffs and rollbacks for `wiki/` (PostgreSQL revisions) |
| **Logs** | System activity logs |
| **Settings** | Providers, Account (UI language), Ingest & Search (global doc language, folder & review policies), Global Rules, Access Control (API Keys & remote MCP) |
| **Wiki** | Reader & space workbench: `/wiki` global overview, `/wiki/folder/*` folder overviews, tree, search (⌘K / Ctrl+K), knowledge graph, and **Space Settings** (scope, space rules, and policy overrides) |

Recommended flow: **chat or add context → archive → confirm plan in review → watch Jobs → read Wiki**.
