## Multi-Space & Multi-Device

Recommended pattern: **one server instance + one Scoped API Key per device for default routing and hard isolation + shared spaces mounted read-only into private spaces**. Clients, skills, and MCP setups stay identical across devices without manual space switching or accidental cross-space writes.

### Typical Setup: Personal, Work, and Common Spaces

#### 1. Spaces and Mounts

Create three spaces in **Settings › Spaces** or via the Spaces API:

- `personal` (`private`): personal knowledge base
- `work` (`private`): work knowledge base (private by default; only global admins can enable public read-only access in Settings with explicit confirmation); configure `redaction_terms` (company names, internal domains, project codenames — auto-redacted on promote & notifications, and flagged as `redaction_term_hit` warnings in `lint`) and `notify_policy` (`redacted` or `mute`) under **Knowledge Base › Space Settings › Policies & Redaction**
- `common` (`shared`): general engineering and reusable knowledge shared across devices

By default every space inherits the global defaults from **Settings › Ingest & Search** (language, `report` folder policy, `auto` ingest review, and `auto` archive sync); override per space in **Knowledge Base › Space Settings** only when needed.

Mount `common` onto both `personal` and `work` in **Settings › Spaces** or via `PUT /api/v1/spaces/:id/mounts`.

#### 2. Scoped API Key per Device

Issue dedicated Scoped API Keys in **Settings › Access Control** or via `POST /api/v1/api-keys`:

| Device | `default_space_id` | `scopes.spaces` | `allow_promote` | Isolation Effect |
| --- | --- | --- | --- | --- |
| **Work device** | `work` | `{ "work": "rw", "common": "rw" }` (or `"common": "r"`) | `true` | Defaults to `work`; `personal` is pruned from `GET /api/v1/spaces` and MCP `guide`, and `?space=personal` returns `403` |
| **Personal device** | `personal` | `{ "personal": "rw", "common": "rw" }` | `true` | Defaults to `personal`; excludes `work` so agents never touch work notes by mistake |

Existing API Keys can have their space permissions and default space updated anytime in settings or via `PATCH /api/v1/api-keys/:id` without rotating the key; changes take effect immediately.

### Using Each Entry Point

- **HTTP API / Agents**: Keep identical scripts and skills on every device; only `LLMWIKI_API_KEY` differs.
  - **Resolution order**: `?space=<id>` → `X-LLMWiki-Space` header → the key's `default_space_id`.
  - **Federated search**: `GET /api/v1/search` defaults to `include_mounts=true`, so searching under `work` automatically includes mounted `common` results labeled with `space_id`.
  - **Writing to the shared space**: With the same key, pass `?space=common` or `X-LLMWiki-Space: common` explicitly.

  ```bash
  export LLMWIKI_API_BASE="https://wiki.example.com"
  export LLMWIKI_API_KEY="llmwiki_sk_..."

  # 1. Omit space: routes to the key's default_space_id and searches mounted spaces
  curl -fsS -H "Authorization: Bearer $LLMWIKI_API_KEY" \
    "$LLMWIKI_API_BASE/api/v1/search?q=docker"

  # 2. Target a specific space explicitly
  curl -fsS -H "Authorization: Bearer $LLMWIKI_API_KEY" \
    -H "X-LLMWiki-Space: common" \
    "$LLMWIKI_API_BASE/api/v1/workspace"
  ```

- **MCP (`POST /mcp`)**: Configure each device with its own `Authorization: Bearer <Key>`. Tool calls resolve `args.space` → `X-LLMWiki-Space` → `default_space_id`, and `tools/list` dynamically prunes write tools and `promote` based on key permissions.
- **Web UI**:
  - **Work browser**: Sign in with the work device's API Key to obtain a scoped session cookie. The space switcher only shows `work` and `common`, hiding `personal` and global settings.
  - **Personal / Admin browser**: Sign in with username/password or OAuth to manage all spaces and credentials; switching spaces automatically sends `X-LLMWiki-Space`.

### Sanitized Cross-Space Promotion

To extract general knowledge from `work` into `common`, use the Web promote dialog, the MCP `promote` tool, or `POST /api/v1/documents/:id/promote`:

1. Call with `mode: "preview"` to automatically redact secrets, private IPs, and the source space's `redaction_terms`.
2. Review the redacted output, then call `mode: "apply"` to write a clean, one-way copy into `common` with no back-reference to the source document.

### Security Recommendations

- **Enforce boundaries with keys**: Never put both `personal` and `work` into the same everyday API Key.
- **Least privilege on work machines**: Do not store admin passwords or `legacy_wildcard` keys on work devices.
- **Use HTTPS remotely**: Always serve remote instances behind HTTPS so session cookies automatically carry the `Secure` flag.
