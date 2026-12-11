## MCP Integration

**RPC-first** access: `llmwiki serve` exposes MCP at `POST /mcp` (JSON-RPC 2.0) in the same process.

### Local Development

1. Start: `llmwiki serve ~/research`
2. Generate config: `llmwiki mcp-config`
3. Paste into your MCP client (Claude Desktop, Claude Code, etc.)

### Remote Agent Access

Remote MCP access is disabled by default. A global admin can enable **Remote MCP Server (`POST /mcp`)** in **Settings › Access Control**. Requests require **Bearer API Key / Token authentication** and default to **readonly tools** only (`guide`, `space_rules`, `list_spaces`, `search`, `read`, `batch_read`, `references`, `lint`, `ingest_job_status`, `archive_list`/`archive_read`/`archive_search`, `mirror_tree`/`mirror_read`/`mirror_search`/`mirror_references`, `ping`).

1. Start the server:
   ```bash
   llmwiki serve ~/research --bind 0.0.0.0
   ```

2. Enable **Remote MCP Server** in **Settings › Access Control** and issue a scoped API Key.

3. Generate remote agent config:
   ```bash
   llmwiki mcp-config ~/research --bind 0.0.0.0 --token <api-key>
   ```
   Output includes endpoint URL, transport type, and Authorization header.

4. If write/delete tools are needed, enable **Allow Remote MCP Writes** in **Settings › Access Control** (still bounded by each API Key's per-space `r`/`rw`/`admin` scope).

### Security Recommendations

- **Use Scoped API Keys**: Grant only the minimum required spaces and roles per client.
- **Use HTTPS**: Place behind Nginx/Caddy or another reverse proxy for encrypted transport.
- **Disabled and readonly by default**: Both remote MCP access and write tools are explicitly toggled in Settings and take effect immediately.
- **Never expose unauthenticated `/mcp` on public networks**.

Tools expose wiki read, search, diagnostics, and more (see `tools/list`). Stdio `llmwiki mcp` remains available; HTTP RPC is the recommended path.
