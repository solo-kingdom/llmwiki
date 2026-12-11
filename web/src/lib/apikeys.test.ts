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

  it("builds self-contained agent handoff text with credentials, skill.md pointer, and boundary", () => {
    const text = agentHandoffText("https://wiki.example.com/", "llmwiki_sk_testkey")
    expect(text).toContain("API Base: https://wiki.example.com")
    expect(text).toContain("API Key: llmwiki_sk_testkey")
    expect(text).toContain("https://wiki.example.com/skill.md")
    expect(text).toContain("https://wiki.example.com/skills/llmwiki.zh.md")
    expect(text).toContain("https://wiki.example.com/api/v1/skills")
    expect(text).toContain("Authorization: Bearer <API Key>")
    expect(text).toContain("401")
    expect(text).toContain("api-keys")
    expect(text).not.toContain("solo-skills")
    expect(text).not.toContain("project-design-patterns")
    expect(text).not.toContain("npx skills")
  })
})
