import * as React from "react"
import { KeyRoundIcon, ShieldCheckIcon } from "lucide-react"
import { Actions, Inline, Panel, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/context/auth-context"

export function AuthGate() {
  const { login } = useAuth()
  const [credential, setCredential] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState("")

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const trimmed = credential.trim()
    if (!trimmed) {
      setError("请输入管理员令牌或 Scoped API Key")
      return
    }
    setSubmitting(true)
    setError("")
    try {
      await login(trimmed)
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="llmwiki-auth-gate">
      <div className="llmwiki-auth-card">
        <Panel padding="md">
          <form onSubmit={handleSubmit}>
            <Stack gap="lg">
              <Stack gap="xs">
                <Actions align="between">
                  <Inline gap="sm">
                    <ShieldCheckIcon className="llmwiki-tone-indigo" />
                    <h1 className="text-lg font-semibold">知林 · 空间访问验证</h1>
                  </Inline>
                  <Badge variant="outline">Session Cookie</Badge>
                </Actions>
                <p className="text-sm text-muted-foreground">
                  输入管理员令牌进入全空间视图，或输入 Scoped API Key（llmwiki_sk_…）仅加载授权空间。
                </p>
              </Stack>

              <Stack gap="sm">
                <Stack gap="xs">
                  <Label htmlFor="auth-gate-credential">管理员令牌或 API Key</Label>
                  <Input
                    id="auth-gate-credential"
                    type="password"
                    autoFocus
                    aria-label="管理员令牌或 API Key"
                    placeholder="管理员令牌 或 llmwiki_sk_…"
                    value={credential}
                    onChange={(e) => setCredential(e.target.value)}
                  />
                </Stack>
                {error ? (
                  <p role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                ) : null}
              </Stack>

              <Actions align="between">
                <span className="text-xs text-muted-foreground">
                  使用 HttpOnly Cookie 保持会话
                </span>
                <Button type="submit" disabled={submitting}>
                  <KeyRoundIcon />
                  {submitting ? "验证中…" : "登录"}
                </Button>
              </Actions>
            </Stack>
          </form>
        </Panel>
      </div>
    </div>
  )
}
