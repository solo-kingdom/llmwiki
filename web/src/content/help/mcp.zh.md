## MCP 接入

首选 **RPC-first** 模式：`llmwiki serve` 在同一进程暴露 MCP HTTP 端点 `POST /mcp`（JSON-RPC 2.0）。

### 本地开发

1. 启动服务：`llmwiki serve ~/research`
2. 生成客户端配置：`llmwiki mcp-config`
3. 将配置粘贴到 Claude Desktop / Claude Code 等 MCP 客户端

### 远程 Agent 接入

远程 MCP 访问默认关闭，需由全局管理员在 **设置 › 访问控制** 中开启「远程 MCP 服务（`POST /mcp`）」，并使用 **Bearer API Key / Token 认证**。开启后默认仅暴露**只读工具**（`guide`、`space_rules`、`list_spaces`、`search`、`read`、`batch_read`、`references`、`lint`、`ingest_job_status`、`archive_list`/`archive_read`/`archive_search`、`mirror_tree`/`mirror_read`/`mirror_search`/`mirror_references`、`ping`）。

1. 启动服务并创建管理员账号或签发 API Key：
   ```bash
   llmwiki serve ~/research --bind 0.0.0.0
   ```

2. 在 Web **设置 › 访问控制** 开启「远程 MCP 服务」，并签发对应空间作用域的 API Key。

3. 生成远程 Agent 配置：
   ```bash
   llmwiki mcp-config ~/research --bind 0.0.0.0 --token <api-key>
   ```
   输出包含 endpoint URL、transport 类型和 Authorization header。

4. 如果需要写入/删除能力，在 **设置 › 访问控制** 中显式开启「允许远程 MCP 写操作」（仍受 API Key 的空间 `r`/`rw`/`admin` 权限约束）。

### 安全建议

- **按设备签发 Scoped API Key**：为不同客户端分配最小空间权限。
- **推荐 HTTPS**：使用 Nginx/Caddy 等反向代理为远程 MCP 提供加密传输。
- **默认关闭且默认只读**：需在设置页显式开启远程 MCP 与写操作开关，改完立即生效。
- **不要在公网无认证暴露 `/mcp`**。

客户端可通过 MCP 工具读取 Wiki、搜索、触发诊断等（具体工具列表以 `tools/list` 为准）。stdio 模式 `llmwiki mcp` 仍可用，但 HTTP RPC 为推荐接入方式。
