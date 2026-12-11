## 多空间与多设备协作

核心模式：**单套服务端 + 按设备签发 Scoped API Key 做默认落点与权限硬隔离 + 将共享空间只读挂载到私有空间**。同一套工作流与客户端配置可在工作设备、个人设备间无缝复用，无需手动切换或担心串空间。

### 典型场景：个人、工作与通用三空间

#### 1. 空间与挂载配置

在「设置 › 空间管理」或通过空间 API 创建 3 个空间：

- `personal`（`private`）：个人知识空间
- `work`（`private`）：工作知识空间（默认私有，仅全局管理员可在设置中显式开启公开并需二次确认）；建议在「知识库 › 空间设置 › 写入策略与脱敏」中补充 `redaction_terms`（公司名称、内部域名、项目代号等，跨空间提炼与通知自动脱敏，空间内 `lint` 输出 `redaction_term_hit` 告警）与 `notify_policy`（`redacted` 或 `mute`）
- `common`（`shared`）：跨设备复用的通用技术与经验空间

所有空间的语言、目录策略（默认 `report`）、自动摄入审阅（默认 `auto`）与档案同步策略（默认 `auto`）均继承「设置 › 摄入与检索」中的全局默认，仅在确有差异时于「知识库 › 空间设置」按需覆写。

通过「设置 › 空间管理」或 `PUT /api/v1/spaces/:id/mounts`，将 `common` 分别挂载到 `personal` 与 `work`。

#### 2. 按设备签发 Scoped API Key

在「设置 › 访问控制」或 `POST /api/v1/api-keys` 为不同设备分别签发受限凭证：

| 设备类型 | `default_space_id` | `scopes.spaces` | `allow_promote` | 隔离效果 |
| --- | --- | --- | --- | --- |
| **工作设备** | `work` | `{ "work": "rw", "common": "rw" }`（或 `"common": "r"`） | `true` | 默认落入 `work`；`GET /api/v1/spaces` 与 MCP `guide` 自动裁剪 `personal`，强传 `?space=personal` 返回 `403` |
| **个人设备** | `personal` | `{ "personal": "rw", "common": "rw" }` | `true` | 默认落入 `personal`；不包含 `work`，避免 Agent 误操作工作空间 |

已创建的 API Key 可随时在设置页或通过 `PATCH /api/v1/api-keys/:id` 重新设置空间权限与默认空间，无需更换密钥且立即生效。

### 不同入口的使用方式

- **HTTP API / Agent**：各设备复用同一套调用逻辑，仅本地环境变量中的 `LLMWIKI_API_KEY` 不同。
  - **空间解析优先级**：`?space=<id>` → Header `X-LLMWiki-Space` → 当前 Key 的 `default_space_id`。
  - **联合检索**：`GET /api/v1/search` 默认 `include_mounts=true`，在 `work` 下搜索会自动联合检索已挂载的 `common`，并在每条结果中标注 `space_id`。
  - **显式写入共享空间**：同一把 Key 下无需更换凭证，显式传 `?space=common` 或 `X-LLMWiki-Space: common` 即可写入 `common`。

  ```bash
  export LLMWIKI_API_BASE="https://wiki.example.com"
  export LLMWIKI_API_KEY="llmwiki_sk_..."

  # 1. 不传空间参数：自动落入当前设备 Key 的 default_space_id（同时联合检索已挂载空间）
  curl -fsS -H "Authorization: Bearer $LLMWIKI_API_KEY" \
    "$LLMWIKI_API_BASE/api/v1/search?q=docker"

  # 2. 显式指定目标空间：写入或读取 common
  curl -fsS -H "Authorization: Bearer $LLMWIKI_API_KEY" \
    -H "X-LLMWiki-Space: common" \
    "$LLMWIKI_API_BASE/api/v1/workspace"
  ```

- **MCP（`POST /mcp`）**：为不同设备配置各自的 `Authorization: Bearer <Key>`。工具调用按 `args.space` → `X-LLMWiki-Space` → `default_space_id` 寻址；`tools/list` 会根据 Key 作用域动态裁剪写工具与 `promote` 工具。
- **Web UI**：
  - **工作设备浏览器**：建议直接使用工作设备的 API Key 登录（生成受限作用域会话 Cookie），顶栏空间切换器仅展示 `work` 与 `common`，不暴露 `personal` 与全局管理设置。
  - **个人 / 管理设备浏览器**：使用管理员账号密码或 OAuth 登录管理全部空间与凭证，切换空间时前端会自动附加 `X-LLMWiki-Space` 请求头。

### 跨空间脱敏沉淀（Promote）

需要将 `work` 中的通用工程经验沉淀到 `common` 时，可使用 Web 页面的提炼弹窗、MCP `promote` 工具，或调用 `POST /api/v1/documents/:id/promote`：

1. 先调用 `mode: "preview"`：服务端自动脱敏密钥、内网 IP 与源空间的 `redaction_terms`。
2. 人工或 Agent 确认无敏感信息残留后，调用 `mode: "apply"`：单向、无溯源引用地写入 `common`。

### 安全建议

- **保密边界靠 Key 隔断**：不要将 `personal` 与 `work` 混入同一把日常 Key。
- **工作设备最小权限**：不在工作设备上保存管理员密码或通配符（`legacy_wildcard`）Key。
- **跨网访问启用 HTTPS**：通过公网或隧道访问自建实例时务必使用 HTTPS，服务端会话 Cookie 会自动启用 `Secure` 属性。
