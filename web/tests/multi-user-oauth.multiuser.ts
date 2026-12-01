import { expect, test } from "@playwright/test"

test.describe("Multi-user local auth, space members, user API keys & OAuth2 E2E", () => {
  test("1. Setup first admin, create member, grant space access, configure OAuth2 provider", async ({ page }) => {
    await page.goto("/")

    // Bootstrap first admin
    await expect(page.getByRole("heading", { name: /初始化管理员/ })).toBeVisible()
    await page.getByLabel("用户名").fill("root")
    await page.getByLabel("密码").fill("root-password-1")
    await page.getByLabel("显示名").fill("Root Admin")
    await page.getByRole("button", { name: "初始化并登录" }).click()

    const footer = page.locator('[data-sidebar="footer"]')
    const userBtn = footer.getByLabel("当前用户")
    await expect(userBtn).toContainText("Root Admin")
    await userBtn.click()
    await expect(page.getByText("Root Admin · 管理员")).toBeVisible()
    await page.keyboard.press("Escape")

    // Create member "alice" in /settings/users
    await page.goto("/settings/users")
    await page.getByRole("button", { name: "新建用户" }).click()
    await page.getByLabel("新用户名").fill("alice")
    await page.getByLabel("新用户显示名").fill("Alice")
    await page.getByLabel("新用户密码").fill("alice-password-1")
    await page.getByRole("button", { name: "创建", exact: true }).click()
    await expect(page.getByText("alice", { exact: true }).first()).toBeVisible()

    // Assign alice rw permission on "team" space in /settings/spaces
    await page.goto("/settings/spaces")
    await page.getByLabel("成员管理 团队空间").click()
    await page.getByLabel("选择成员用户").click()
    await page.getByRole("option", { name: /Alice/ }).click()
    await page.getByRole("button", { name: "添加 / 更新" }).click()
    await expect(page.getByRole("dialog").getByText("alice")).toBeVisible()
    await page.getByRole("button", { name: "关闭" }).click()

    // Add Casdoor OAuth2 provider in /settings/access
    await page.goto("/settings/access")
    await page.getByRole("button", { name: "新增 OAuth2 提供方" }).click()
    await page.getByLabel("OAuth ID").fill("casdoor-demo")
    await page.getByLabel("OAuth 名称").fill("Casdoor Demo")
    await page.getByLabel("Issuer URL").fill("https://auth.example.com")
    await page.getByLabel("Client ID").fill("cid-demo")
    await page.getByLabel("Client Secret").fill("secret-demo")
    await page.getByRole("button", { name: "保存", exact: true }).last().click()
    await expect(page.getByText("Casdoor Demo")).toBeVisible()

    // Logout
    await userBtn.click()
    await page.getByRole("menuitem", { name: "退出登录" }).click()
    await expect(page.getByRole("heading", { name: /账号登录/ })).toBeVisible()
  })

  test("2. Member login, space isolation, change password, and personal API key", async ({ page }) => {
    await page.goto("/")

    await page.getByLabel("用户名").fill("alice")
    await page.getByLabel("密码").fill("alice-password-1")
    await page.getByRole("button", { name: "登录", exact: true }).click()

    const userBtn = page.locator('[data-sidebar="footer"]').getByLabel("当前用户")
    await expect(userBtn).toContainText("Alice")
    await userBtn.click()
    await expect(page.getByText("Alice · 成员")).toBeVisible()
    await page.keyboard.press("Escape")

    // Switcher only shows u-alice and team (not default)
    const switcher = page.getByLabel("切换知识空间")
    await switcher.click()
    await expect(page.getByRole("menuitemradio", { name: /团队空间/ })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: /Alice 的空间/ })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: /默认空间/ })).toHaveCount(0)
    await page.keyboard.press("Escape")

    // /settings redirects member to /settings/account and hides admin sections
    await page.goto("/settings")
    await expect(page).toHaveURL(/\/settings\/account/)
    await expect(page.getByRole("link", { name: "用户管理" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "访问控制" })).toHaveCount(0)

    // Create personal API key and verify it can be viewed/copied again after closing
    await page.getByRole("button", { name: "创建 API Key" }).click()
    await page.getByLabel("API Key 名称").fill("Alice Personal Agent")
    await page.getByRole("button", { name: "创建", exact: true }).click()
    await expect(page.getByText("API Key 已创建", { exact: true })).toBeVisible()
    const createdPlainKey = await page.getByLabel("新创建的 API Key 明文").inputValue()
    expect(createdPlainKey.startsWith("llmwiki_sk_")).toBe(true)
    await page.getByRole("button", { name: "完成" }).click()
    await expect(page.getByText("Alice Personal Agent")).toBeVisible()
    await expect(page.getByLabel("复制 Alice Personal Agent")).toBeVisible()

    // Re-open the key via "查看" and verify the exact same plaintext key is displayed
    await page.getByLabel("查看 Alice Personal Agent").click()
    await expect(page.getByText("API Key「Alice Personal Agent」")).toBeVisible()
    await expect(page.getByLabel("API Key 明文")).toHaveValue(createdPlainKey)
    await page.getByRole("button", { name: "关闭" }).click()

    // Edit space permissions on the created API key and verify persistence across reload
    await page.getByLabel("编辑权限 Alice Personal Agent").click()
    await expect(page.getByRole("heading", { name: "编辑 API Key 空间权限" })).toBeVisible()
    await page.getByLabel("编辑空间 team 权限").click()
    await page.getByRole("option", { name: "r", exact: true }).click()
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await expect(page.getByText("已更新 API Key 空间权限")).toBeVisible()
    await expect(page.getByText(/team:r/)).toBeVisible()
    await page.reload()
    await expect(page.getByText(/team:r/)).toBeVisible()

    // Change password
    await page.getByLabel("当前密码").fill("alice-password-1")
    await page.getByLabel("新密码", { exact: true }).fill("alice-password-2")
    await page.getByLabel("确认新密码", { exact: true }).fill("alice-password-2")
    await page.getByRole("button", { name: "保存资料与密码" }).click()
    await expect(page.getByText("个人账号信息已更新")).toBeVisible()

    // Logout
    await userBtn.click()
    await page.getByRole("menuitem", { name: "退出登录" }).click()
    await expect(page.getByRole("heading", { name: /账号登录/ })).toBeVisible()
  })

  test("3. OAuth2 / OIDC browser redirect login via Mock IdP", async ({ page }) => {
    await page.goto("/")
    await page.getByRole("button", { name: "使用 Mock OIDC 登录" }).click()
    const userBtn = page.locator('[data-sidebar="footer"]').getByLabel("当前用户")
    await expect(userBtn).toContainText("Charlie OIDC")
    await userBtn.click()
    await expect(page.getByText("Charlie OIDC · 成员")).toBeVisible()
  })
})
