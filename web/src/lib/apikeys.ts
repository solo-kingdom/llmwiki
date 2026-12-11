/** Agent API Key：curl 示例与一键复制的 agent 接入话术。 */

/** 归一化服务基址，去掉末尾多余斜杠。 */
export function normalizeApiBase(apiBase: string): string {
  return apiBase.trim().replace(/\/+$/, "")
}

/** curl 调用示例（key 用占位或刚创建的明文）。 */
export function apiKeyCurlExample(apiBase: string, key = "llmwiki_sk_xxx"): string {
  const base = normalizeApiBase(apiBase)
  return [
    `curl ${base}/api/v1/workspace \\`,
    `  -H 'Authorization: Bearer ${key}'`,
  ].join("\n")
}

/** 复制文本到剪贴板，兼容非 HTTPS 局域网与异步回调场景。 */
export async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fallback to execCommand below
    }
  }
  if (typeof document === "undefined") {
    throw new Error("clipboard is unavailable")
  }
  const textarea = document.createElement("textarea")
  textarea.value = text
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.opacity = "0"
  textarea.style.pointerEvents = "none"
  document.body.appendChild(textarea)
  textarea.select()
  try {
    const ok = document.execCommand("copy")
    if (!ok) {
      throw new Error("clipboard copy failed")
    }
  } finally {
    document.body.removeChild(textarea)
  }
}

/**
 * 一键复制给 agent 的接入话术：保存 base/key + 指向应用自带的 /skill.md。
 * API 详情不内嵌：直接拉取 {base}/skill.md（随部署版本发布，权威且不漂移）。
 */
export function agentHandoffText(apiBase: string, key: string): string {
  const base = normalizeApiBase(apiBase)
  return [
    "请完成 llmwiki 的 agent 接入，之后通过 HTTP API 帮我管理知识库（查询、读写页面、目录整理、摄取、Lint 检查与历史回滚等）：",
    "",
    "1. 将以下接入信息保存为本地长期配置（含密钥，勿写入公开仓或外发）：",
    `   - API Base: ${base}`,
    `   - API Key: ${key}`,
    `   - Skill 文档: ${base}/skill.md（中文见 ${base}/skills/llmwiki.zh.md，各阶段文档索引见 ${base}/api/v1/skills，均免鉴权）`,
    `2. 拉取 ${base}/skill.md（或中文版）阅读完整 API 与操作规范，按需加载对应阶段的 skill 文档。`,
    "3. 所有 `/api/v1/*` 请求带 Header `Authorization: Bearer <API Key>`；先调用 `GET /api/v1/spaces` 查看可用空间，写入任意空间前必须先读 `GET /api/v1/spaces/{id}/rules`（或 MCP 工具 `space_rules`）遵循系统规范与空间边界。401 表示 Key 已失效，提醒我在 llmwiki 设置 › 访问控制 重建。",
    "",
    "注意：API Key 不能管理凭证（api-keys 与 settings.api_token），凭证管理请在 llmwiki Web 端进行。",
  ].join("\n")
}
