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
 * 一键复制给 Agent 的单行接入信息（纯陈述句，仅描述复制对象与关键接入要素，不叠加动作指令）。
 * API 详情指向部署实例自带的 {base}/skill.md（随版本发布，权威且不漂移）。
 */
export function agentHandoffText(apiBase: string, key: string): string {
  const base = normalizeApiBase(apiBase)
  return `llmwiki Agent 接入信息：API Base ${base}，API Key ${key}，Skill 文档 ${base}/skill.md（中文 ${base}/skills/llmwiki.zh.md，索引 ${base}/api/v1/skills，均免鉴权；Bearer 鉴权；含密钥且不支持管理凭证）`
}
