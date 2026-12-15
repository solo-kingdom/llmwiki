## Workflows

### New Wiki

1. Initialize with `llmwiki init` and start the server with `llmwiki serve`
2. Configure your Provider and model in **Settings › Providers**; optionally add instance-wide preferences in **Settings › Global Rules**
3. Set the space's **Scope & Inclusion Boundaries** (`purpose`) and any **Space-specific Rules** (`rules`) in **Knowledge Base › Space Settings**
4. Start ingesting your first batch of materials on **Ingest**

### Continuous Ingestion (daily)

1. Open **Ingest** (Chat mode)
2. Chat to explore materials, or use **Add context** to paste notes/text
3. When satisfied, click **Archive** to save the conversation and write to Wiki automatically (non-blocking auto-review)
4. Monitor execution on **Jobs**, read results on **Wiki**

### Periodic Maintenance (monthly)

1. Run Lint checks — prioritize error-level issues
2. Switch to Organize mode, describe your restructuring goals
3. AI diagnoses with audit + structure, then proposes optimizations
4. Click **Archive** to apply changes automatically (roll back anytime on **Timeline**)

### Deep Q&A

1. Switch to **QA** mode on **Ingest**
2. Ask specific questions → AI retrieves existing wiki content and synthesizes answers
3. Valuable answers can be saved as `type: query` pages in their relevant topic folder (`wiki/<domain>/<group>/`) as reusable knowledge pages
