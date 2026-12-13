## Web UI Guide

### Sidebar & Global Shortcuts

The sidebar is organized into **Space Context → Knowledge Base → Workbench → System**:

- **Top Workspace Switcher**: Positioned directly beneath the brand header, showing the active space name, shared/read-only badges, and mounted space count. Open the menu to switch spaces, jump to **Current Space Settings (`/space/settings`)**, or manage all spaces (admins).
- **Unified Search (`⌘K` / `Ctrl+K`)**: Persistent compact trigger right below the space switcher for parallel three-domain search across **Wiki, Archives, and Blueprint** (hybrid / keyword / semantic / phrase), cross-space scope switching, and quick commands.
- **Keyboard Shortcuts (`?`)**: Press `?` anywhere outside text inputs (or use the **Shortcuts** header action / user menu) to view all platform-adapted shortcuts (`⌘B` sidebar toggle, `E` edit Wiki, `⌘S` save, Flow Atlas zoom/search).

### Core Pages

| Group | Page | Purpose & Key Capabilities |
| --- | --- | --- |
| Home | **Dashboard (`/`)** | Multi-space strip with recent delta indicators, actionable pending attention bar (pending reviews, failed jobs, overdue reviews, dirty archives), three-domain coverage, health metrics, 90-day contribution heatmap, and deep-linked activity feeds |
| Knowledge Base | **Blueprint (`/mirror`)** | Shown when `mirror_enabled` is on: 2 interactive Flow Atlas canvases (`architecture` / `flows` with split WYSIWYG spec editor, drag layout, and drill-down) + 5 structured registries (`entities` / `enums` / `configs` / `data` / `interfaces`) |
| Knowledge Base | **Wiki (`/wiki`)** | Global & folder overviews (`/wiki/folder/*`), topic tree, rich reader (Callouts, Mermaid, KaTeX, inline Blueprint preview cards), and split Markdown editor (`E` to edit, `⌘S` to save, `[[` wikilink & `[[blueprint:...]]` autocomplete) |
| Knowledge Base | **Archives (`/archives`)** | Raw file & multi-level folder tree, drag-and-drop upload, inline preview (Markdown, sandboxed HTML, images, range media, PDF, text edit), sync status banner, and bidirectional Wiki/Blueprint links |
| Knowledge Base | **Graph (`/wiki/graph`)** | Three-domain knowledge graph combining Wiki, Blueprint, and Archive nodes, orphan filtering (`?orphans=1`), and multi-hop focus |
| Knowledge Base | **Health Check (`/lint`)** | Three-domain governance workbench: filter by severity, domain, or rule code (including Blueprint link & verification checks), jump to offending items, launch AI organize sessions for selected issues, and preview/apply archive folder reconciliation |
| Workbench | **Chat (`/chat`)** | Multi-turn chat (`qa` / `organize` / `ingest` modes), citation chips, attachments, one-click **Distill to Wiki** on assistant replies, and full session archive-to-review |
| Workbench | **Reviews (`/reviews`)** | Master-detail split review workbench: filter/search and batch approve/reject in the left pane; toggle structured change checklist vs Markdown, inspect historical plan versions, submit feedback, replan, or approve in the right pane |
| Workbench | **Jobs (`/jobs`)** | Ingest job lifecycle with inline failure summaries, quick retry/dismiss actions, toolbar **Batch Dismiss Failed**, deep links (`?job=` / `?status=`), and remediation / missing-dependency guidance in the detail drawer |
| System | **Timeline (`/timeline`)** | Revision history with Unified/Split `DiffViewer`, clickable affected Wiki pages, `?change=` / `?date=` deep links, and rollback |
| System | **Logs / Settings / Help** | Virtualized activity log stream (`/logs`), 10-section global settings (`/settings/*`), and bilingual built-in documentation (`/help/*`) |

Recommended flow: **Search (`⌘K`) or explore in Chat → distill replies to Wiki or archive to Review → inspect structured plan & approve in Reviews → monitor/triage in Jobs → keep all three domains clean in Health Check (`/lint`)**.
