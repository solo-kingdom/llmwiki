import * as React from "react"
import { ExternalLinkIcon, KeyRoundIcon, UserPlusIcon } from "lucide-react"
import { Inline, Panel, Stack } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/context/auth-context"
import { useDocumentTitle } from "@/lib/document-title"

type AuthMode = "password" | "setup" | "register" | "credential"

const OAUTH_ERROR_LABELS: Record<string, string> = {
  oauth_provider_not_found: "OAuth2 提供方未找到或已禁用",
  oauth_invalid_origin: "登录来源地址不在允许的白名单内",
  oauth_state_mismatch: "登录状态校验失败，请重试",
  oauth_state_invalid: "登录会话已过期或已使用，请重试",
  oauth_provider_denied: "外部认证已取消或被拒绝",
  oauth_token_exchange_failed: "换取外部认证令牌失败",
  oauth_jwt_invalid: "外部身份令牌签名或声明校验失败",
  oauth_userinfo_failed: "获取外部用户信息失败",
  oauth_identity_conflict: "该外部身份已绑定到其他本地账号",
  oauth_user_not_found: "未找到对应账号，且当前提供方未开启自动建号",
  oauth_user_disabled: "该账号已被禁用，请联系管理员",
  oauth_internal_error: "OAuth2 登录处理异常，请稍后重试",
}

function readAuthErrorFromUrl(): string {
  if (typeof window === "undefined") return ""
  const url = new URL(window.location.href)
  const code = url.searchParams.get("auth_error")?.trim() ?? ""
  if (!code) return ""
  url.searchParams.delete("auth_error")
  window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`)
  return OAUTH_ERROR_LABELS[code] ?? `认证失败（${code}）`
}

export function AuthGate() {
  const { me, login, loginWithPassword, setupAdmin, register } = useAuth()
  const oauthProviders = me?.oauth_providers ?? []
  const selfRegistrationEnabled = Boolean(me?.self_registration_enabled)
  const multiUserEnabled = Boolean(me?.multi_user_enabled)
  const setupRequired = Boolean(me?.setup_required)
  const canBootstrapAdmin = Boolean(me?.can_bootstrap_admin)
  const setupRequiresApiToken = Boolean(me?.setup_requires_api_token)

  const defaultMode: AuthMode = React.useMemo(() => {
    if (setupRequired) return "setup"
    if (multiUserEnabled || oauthProviders.length > 0 || selfRegistrationEnabled) return "password"
    return "credential"
  }, [setupRequired, multiUserEnabled, oauthProviders.length, selfRegistrationEnabled])

  const [selectedMode, setSelectedMode] = React.useState<AuthMode | null>(null)
  const mode = selectedMode ?? defaultMode

  const [username, setUsername] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [displayName, setDisplayName] = React.useState("")
  const [email, setEmail] = React.useState("")
  const [setupApiToken, setSetupApiToken] = React.useState("")
  const [credential, setCredential] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState(() => readAuthErrorFromUrl())

  function switchMode(next: AuthMode) {
    setSelectedMode(next)
    setError("")
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError("")
    setSubmitting(true)
    try {
      if (mode === "password") {
        if (!username.trim() || !password) {
          setError("请输入用户名和密码")
          return
        }
        await loginWithPassword(username.trim(), password)
      } else if (mode === "setup") {
        if (!username.trim() || password.length < 8) {
          setError("请输入用户名与至少 8 位密码")
          return
        }
        if (setupRequiresApiToken && !setupApiToken.trim()) {
          setError("当前实例已配置管理员令牌，初始化首个管理员需验证该令牌")
          return
        }
        await setupAdmin({
          username: username.trim(),
          password,
          ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(setupApiToken.trim() ? { api_token: setupApiToken.trim() } : {}),
        })
      } else if (mode === "register") {
        if (!username.trim() || password.length < 8) {
          setError("请输入用户名与至少 8 位密码")
          return
        }
        await register({
          username: username.trim(),
          password,
          ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
        })
      } else {
        const trimmed = credential.trim()
        if (!trimmed) {
          setError("请输入管理员令牌或 Scoped API Key")
          return
        }
        await login(trimmed)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败")
    } finally {
      setSubmitting(false)
    }
  }

  function startOAuthLogin(providerId: string) {
    const origin = window.location.origin
    const returnTo = `${window.location.pathname}${window.location.search}` || "/"
    window.location.assign(
      `/api/v1/auth/oauth/${encodeURIComponent(providerId)}/start?origin=${encodeURIComponent(origin)}&return_to=${encodeURIComponent(returnTo)}`,
    )
  }

  const modeLabel =
    mode === "setup"
      ? "初始化管理员"
      : mode === "register"
        ? "注册账号"
        : mode === "credential"
          ? "空间访问验证"
          : "账号登录"
  useDocumentTitle(modeLabel)
  const title = `知林 · ${modeLabel}`

  const subtitle =
    mode === "setup"
      ? "创建首个全局管理员账号以启用多用户管理与个人空间。"
      : mode === "register"
        ? "注册新成员账号，系统将为你分配个人私有空间。"
        : mode === "credential"
          ? "输入管理员令牌进入全空间视图，或输入 Scoped API Key（llmwiki_sk_…）仅加载授权空间。"
          : "使用本地账号密码或已接入的 OAuth2 统一认证登录。"

  return (
    <div className="llmwiki-auth-gate">
      <div className="llmwiki-auth-card">
        <Panel padding="md">
          <form onSubmit={handleSubmit}>
            <Stack gap="lg">
              <Stack gap="xs">
                <div className="flex items-center gap-3">
                  <img
                    src="/icon.png"
                    alt=""
                    width={40}
                    height={40}
                    className="size-10 shrink-0 rounded-xl object-contain shadow-xs"
                    draggable={false}
                  />
                  <div className="min-w-0">
                    <h1 className="llmwiki-auth-title">{title}</h1>
                    <p className="llmwiki-auth-subtitle mt-0.5">{subtitle}</p>
                  </div>
                </div>
              </Stack>

              {mode === "credential" ? (
                <Stack gap="sm">
                  <label className="llmwiki-auth-field">
                    <span className="llmwiki-auth-label">管理员令牌或 API Key</span>
                    <Input
                      type="password"
                      autoFocus
                      aria-label="管理员令牌或 API Key"
                      placeholder="管理员令牌 或 llmwiki_sk_…"
                      value={credential}
                      onChange={(e) => setCredential(e.target.value)}
                    />
                  </label>
                </Stack>
              ) : (
                <Stack gap="sm">
                  <label className="llmwiki-auth-field">
                    <span className="llmwiki-auth-label">用户名</span>
                    <Input
                      autoFocus
                      aria-label="用户名"
                      placeholder="小写字母、数字、._-"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                  </label>
                  <label className="llmwiki-auth-field">
                    <span className="llmwiki-auth-label">密码</span>
                    <Input
                      type="password"
                      aria-label="密码"
                      placeholder={mode === "password" ? "输入密码" : "至少 8 位密码"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  {(mode === "setup" || mode === "register") ? (
                    <>
                      <label className="llmwiki-auth-field">
                        <span className="llmwiki-auth-label">显示名（可选）</span>
                        <Input
                          aria-label="显示名"
                          placeholder="例如：张三"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                        />
                      </label>
                      <label className="llmwiki-auth-field">
                        <span className="llmwiki-auth-label">邮箱（可选）</span>
                        <Input
                          type="email"
                          aria-label="邮箱"
                          placeholder="name@example.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </label>
                    </>
                  ) : null}
                  {mode === "setup" && setupRequiresApiToken ? (
                    <label className="llmwiki-auth-field">
                      <span className="llmwiki-auth-label">实例管理员令牌（api_token）</span>
                      <Input
                        type="password"
                        aria-label="实例管理员令牌"
                        placeholder="验证已有 api_token 以防未授权抢占"
                        value={setupApiToken}
                        onChange={(e) => setSetupApiToken(e.target.value)}
                      />
                    </label>
                  ) : null}
                </Stack>
              )}

              {error ? (
                <p role="alert" className="llmwiki-auth-error">
                  {error}
                </p>
              ) : null}

              <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                {mode === "register" ? <UserPlusIcon /> : <KeyRoundIcon />}
                {submitting
                  ? "处理中…"
                  : mode === "setup"
                    ? "初始化并登录"
                    : mode === "register"
                      ? "注册并登录"
                      : "登录"}
              </Button>

              {oauthProviders.length > 0 && mode === "password" ? (
                <div className="llmwiki-auth-divider">
                  <Stack gap="xs">
                    <span className="llmwiki-auth-label">或使用第三方认证</span>
                    <Stack gap="xs">
                      {oauthProviders.map((provider) => (
                        <Button
                          key={provider.id}
                          type="button"
                          variant="outline"
                          onClick={() => startOAuthLogin(provider.id)}
                        >
                          <ExternalLinkIcon />
                          使用 {provider.name} 登录
                        </Button>
                      ))}
                    </Stack>
                  </Stack>
                </div>
              ) : null}

              <div className="llmwiki-auth-mode-links">
                <Inline gap="xs" wrap>
                  {mode !== "password" && (multiUserEnabled || oauthProviders.length > 0) ? (
                    <Button type="button" size="xs" variant="link" className="px-0 text-muted-foreground hover:text-primary" onClick={() => switchMode("password")}>
                      账号密码登录
                    </Button>
                  ) : null}
                  {mode !== "register" && selfRegistrationEnabled ? (
                    <Button type="button" size="xs" variant="link" className="px-0 text-muted-foreground hover:text-primary" onClick={() => switchMode("register")}>
                      注册新账号
                    </Button>
                  ) : null}
                  {mode !== "setup" && canBootstrapAdmin ? (
                    <Button type="button" size="xs" variant="link" className="px-0 text-muted-foreground hover:text-primary" onClick={() => switchMode("setup")}>
                      初始化首个管理员
                    </Button>
                  ) : null}
                  {mode !== "credential" ? (
                    <Button type="button" size="xs" variant="link" className="px-0 text-muted-foreground hover:text-primary" onClick={() => switchMode("credential")}>
                      使用令牌 / API Key 登录
                    </Button>
                  ) : null}
                </Inline>
              </div>
            </Stack>
          </form>
        </Panel>
      </div>
    </div>
  )
}
