## CLI Reference

Common commands (works in pure PostgreSQL mode without a local workspace directory):

| Command | Description |
|---------|-------------|
| `llmwiki init [dir]` | Initialize PostgreSQL workspace (with optional one-way import from `[dir]`) |
| `llmwiki serve [dir]` | HTTP API + embedded Web UI (default `127.0.0.1:8868`) |
| `llmwiki ingest <file>` | Ingest a source file (merge protection) |
| `llmwiki reindex` | Rebuild chunks and reference graphs from PostgreSQL content |
| `llmwiki lint [dir]` | Check wiki health (PostgreSQL by default, or local dir if `[dir]` is passed) |
| `llmwiki export --out <dir>` | Export pages from PostgreSQL (`--include-raw`, `--with-index`) |
| `llmwiki cleanup-legacy` | Find and clean up legacy system pages (`wiki/log.md`, `wiki/index.md`, `wiki/templates/*`; add `--overviews` to clean auto-only `overview.md`/`_overview.md` while keeping manual prose) |
| `llmwiki mcp` | Local stdio MCP |
| `llmwiki mcp-config` | Print MCP JSON for Claude Desktop / Claude Code |
| `llmwiki version` | Version information |

Useful `serve` flags: `--bind`, `--port`, `--token`. Public read-only Wiki and remote MCP toggles are configured in **Settings › Access Control** and **Settings › Spaces**.
