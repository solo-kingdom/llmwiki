import { describe, expect, it } from "vitest"
import {
  agentHandoffText,
  apiKeyCurlExample,
  normalizeApiBase,
} from "./apikeys"

describe("apikeys helpers", () => {
  it("normalizes trailing slashes in apiBase", () => {
    expect(normalizeApiBase("https://wiki.example.com///")).toBe("https://wiki.example.com")
    expect(normalizeApiBase("  http://127.0.0.1:8080/  ")).toBe("http://127.0.0.1:8080")
  })

  it("builds curl example with Bearer header", () => {
    const cmd = apiKeyCurlExample("https://wiki.example.com/", "llmwiki_sk_abc123")
    expect(cmd).toContain("curl https://wiki.example.com/api/v1/workspace")
    expect(cmd).toContain("Authorization: Bearer llmwiki_sk_abc123")
  })

  it("builds single-line declarative agent handoff text with credentials, skill.md pointer, and boundary", () => {
    const text = agentHandoffText("https://wiki.example.com/", "llmwiki_sk_testkey")
    expect(text.includes("\n")).toBe(false)
    expect(text.includes("\r")).toBe(false)
    expect(text).toContain("llmwiki Agent 接入信息")
    expect(text).toContain("API Base https://wiki.example.com")
    expect(text).toContain("API Key llmwiki_sk_testkey")
    expect(text).toContain("https://wiki.example.com/skill.md")
    expect(text).toContain("https://wiki.example.com/skills/llmwiki.zh.md")
    expect(text).toContain("https://wiki.example.com/api/v1/skills")
    expect(text).toContain("均免鉴权")
    expect(text).toContain("Bearer 鉴权")
    expect(text).toContain("含密钥且不支持管理凭证")
    expect(text).not.toContain("请完成")
    expect(text).not.toContain("拉取")
    expect(text).not.toContain("提醒我")
    expect(text).not.toContain("solo-skills")
    expect(text).not.toContain("project-design-patterns")
    expect(text).not.toContain("npx skills")
  })
})
