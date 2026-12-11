import { expect, test } from "@playwright/test"

const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN || "e2e-admin-secret-123"
const WORK_KEY = process.env.E2E_WORK_KEY || "llmwiki_sk_e2e_work_key_9876543210"

test.describe("Multi-space isolation & controlled sharing E2E", () => {
  test("Admin perspective: sees all spaces and full settings, then logs out", async ({ page }) => {
    await page.goto("/")

    const credentialInput = page.getByLabel("管理员令牌或 API Key")
    await expect(credentialInput).toBeVisible()
    await credentialInput.fill(ADMIN_TOKEN)
    await page.getByRole("button", { name: "登录" }).click()

    const footer = page.locator('[data-sidebar="footer"]')
    const switcher = footer.getByLabel("切换知识空间")
    await expect(switcher).toBeVisible()

    // Verify footer stack order (space -> theme -> collapse -> user at bottom) and aligned sizing
    const themeBtn = footer.getByRole("button", { name: "主题" })
    const collapseBtn = footer.getByLabel("收起侧边栏")
    const userBtn = footer.getByLabel("当前用户")
    await expect(themeBtn).toBeVisible()
    await expect(collapseBtn).toBeVisible()
    await expect(userBtn).toBeVisible()
    await expect(userBtn.locator("svg")).toBeVisible()
    await expect(userBtn).toContainText("管理员")

    const switcherBox = await switcher.boundingBox()
    const themeBox = await themeBtn.boundingBox()
    const collapseBox = await collapseBtn.boundingBox()
    const userBox = await userBtn.boundingBox()
    expect(switcherBox).not.toBeNull()
    expect(themeBox).not.toBeNull()
    expect(collapseBox).not.toBeNull()
    expect(userBox).not.toBeNull()
    expect(switcherBox!.y).toBeLessThan(themeBox!.y)
    expect(themeBox!.y).toBeLessThan(collapseBox!.y)
    expect(collapseBox!.y).toBeLessThan(userBox!.y)
    for (const box of [switcherBox!, collapseBox!, userBox!]) {
      expect(Math.abs(box.x - themeBox!.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.width - themeBox!.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.height - themeBox!.height)).toBeLessThanOrEqual(1)
    }

    // Verify user menu displays full identity and logout action
    await userBtn.click()
    await expect(page.getByText("管理员 · 全空间")).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "退出登录" })).toBeVisible()
    await page.keyboard.press("Escape")

    // Desktop header sidebar trigger is hidden; footer collapse button toggles icon-only sidebar
    await expect(page.locator('header [data-sidebar="trigger"]').first()).toBeHidden()
    const sidebar = page.locator('[data-slot="sidebar"]')
    await expect(sidebar).toHaveAttribute("data-state", "expanded")
    await collapseBtn.click()
    await expect(sidebar).toHaveAttribute("data-state", "collapsed")
    const expandBtn = footer.getByLabel("展开侧边栏")
    await expect(expandBtn).toBeVisible()
    await expect(userBtn).toBeVisible()
    await expandBtn.click()
    await expect(sidebar).toHaveAttribute("data-state", "expanded")

    // Open space switcher and verify all 3 spaces exist
    await switcher.click()
    await expect(page.getByRole("menuitemradio", { name: /个人空间/ })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: /工作空间/ })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: /通用开发/ })).toBeVisible()
    await page.keyboard.press("Escape")

    // Visit admin-only settings pages
    await page.goto("/settings/spaces")
    await expect(page.getByRole("heading", { name: /空间管理|Spaces/i }).first()).toBeVisible()

    // Verify "创建空间" dialog has visible field labels & descriptions
    await page.getByRole("button", { name: "创建空间" }).click()
    const createSpaceDialog = page.getByRole("dialog")
    await expect(createSpaceDialog.getByText("空间 ID（必填）")).toBeVisible()
    await expect(createSpaceDialog.getByText("空间名称（必填）")).toBeVisible()
    await expect(createSpaceDialog.getByText("空间类型")).toBeVisible()
    await expect(createSpaceDialog.getByText("通知策略")).toBeVisible()
    await expect(createSpaceDialog.getByText("空间说明（可选）")).toBeVisible()
    await createSpaceDialog.getByRole("button", { name: "取消" }).click()

    // Verify "编辑空间" dialog has visible field labels
    await page.locator('button[aria-label^="编辑空间 "]').first().click()
    const editSpaceDialog = page.getByRole("dialog")
    await expect(editSpaceDialog.getByText("空间名称（必填）")).toBeVisible()
    await expect(editSpaceDialog.getByText("公开只读访问")).toBeVisible()
    await expect(editSpaceDialog.getByText("独立本地存储目录（可选）")).toBeVisible()
    await editSpaceDialog.getByRole("button", { name: "取消" }).click()

    await page.goto("/settings/access")
    await expect(page.getByText("Work Agent Key")).toBeVisible()

    // Verify "创建 API Key" dialog has visible field labels
    await page.getByRole("button", { name: "创建 API Key" }).click()
    const createKeyDialog = page.getByRole("dialog")
    await expect(createKeyDialog.getByText("名称（必填）")).toBeVisible()
    await expect(createKeyDialog.getByText("默认空间")).toBeVisible()
    await expect(createKeyDialog.getByText("各空间读写权限")).toBeVisible()
    await createKeyDialog.getByRole("button", { name: "取消" }).click()

    // Logout returns to AuthGate
    await footer.getByLabel("当前用户").click()
    await page.getByRole("menuitem", { name: "退出登录" }).click()
    await expect(page.getByLabel("管理员令牌或 API Key")).toBeVisible()
  })

  test("Work Scoped Key perspective: isolated spaces, pruned settings, cookie media, federated search, and sanitized promote", async ({
    page,
  }) => {
    await page.goto("/")

    const credentialInput = page.getByLabel("管理员令牌或 API Key")
    await expect(credentialInput).toBeVisible()
    await credentialInput.fill(WORK_KEY)
    await page.getByRole("button", { name: "登录" }).click()

    const userBtn = page.locator('[data-sidebar="footer"]').getByLabel("当前用户")
    await expect(userBtn).toContainText("受限会话")
    await userBtn.click()
    await expect(page.getByText(/受限会话 ·/)).toBeVisible()
    await page.keyboard.press("Escape")

    // Space switcher only contains work and common, never personal
    const switcher = page.getByLabel("切换知识空间")
    await switcher.click()
    await expect(page.getByRole("menuitemradio", { name: /工作空间/ })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: /通用开发/ })).toBeVisible()
    await expect(page.getByRole("menuitemradio", { name: /个人空间/ })).toHaveCount(0)
    await page.keyboard.press("Escape")

    // /settings redirects to /settings/rules and hides admin tabs
    await page.goto("/settings")
    await expect(page).toHaveURL(/\/settings\/rules/)
    await expect(page.getByRole("link", { name: "空间管理" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "访问控制" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "模型与 Harness" })).toHaveCount(0)

    // /archives loads work PNG preview via HttpOnly cookie
    await page.goto("/archives")
    await page.getByRole("button", { name: "全部展开" }).click()
    await page.getByRole("link", { name: /Work Architecture Diagram/ }).click()
    const img = page.locator("img").first()
    await expect(img).toBeVisible()
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)

    // Federated search hits work + common, never personal
    await page.goto("/wiki")
    await page.getByRole("button", { name: "搜索 Wiki" }).click()
    const searchDialog = page.getByRole("dialog")
    const searchInput = searchDialog.locator("input").first()
    await expect(searchInput).toBeVisible()

    // Verify mounted search toggle is enabled ("已含挂载空间")
    await expect(searchDialog.getByRole("button", { name: /已含挂载空间/ })).toBeVisible()

    await searchInput.fill("COMMON_SHARED_MARKER_773")
    await expect(searchDialog.getByText("Common Engineering Guide").first()).toBeVisible()

    await searchInput.fill("PERSONAL_ONLY_MARKER_991")
    await expect(searchDialog.getByText("Personal Diary Note")).toHaveCount(0)

    await searchInput.fill("WORK_ONLY_MARKER_442")
    await expect(searchDialog.getByText("Work Architecture Notes").first()).toBeVisible()
    await searchDialog.getByText("Work Architecture Notes").first().click()

    // Open PromoteDialog and verify redaction of secret + InternalCodename
    await expect(page.getByRole("heading", { name: "Work Architecture Notes" })).toBeVisible()
    await page.getByRole("button", { name: "提炼到共享空间" }).click()
    await page.getByRole("button", { name: "生成脱敏预览" }).click()

    const previewBody = page.getByLabel("脱敏后正文")
    await expect(previewBody).toBeVisible()
    const previewText = await previewBody.inputValue()
    expect(previewText).not.toContain("sk-live-1234567890abcdef1234567890abcdef")
    expect(previewText).not.toContain("InternalCodename")

    await page.getByRole("button", { name: "确认提炼到目标空间" }).click()
    await expect(page.getByRole("button", { name: "确认提炼到目标空间" })).toHaveCount(0)

    // Switch to common space and verify promoted doc exists there
    await switcher.click()
    await page.getByRole("menuitemradio", { name: /通用开发/ }).click()
    await page.getByRole("link", { name: "知识", exact: true }).click()
    await page.getByRole("button", { name: /architecture 1/ }).click()
    await expect(page.getByText("Work Architecture Notes").first()).toBeVisible()
    await page.getByRole("link", { name: /Work Architecture Notes/ }).first().click()
    await expect(page.getByText(/WORK_ONLY_MARKER_442/)).toBeVisible()
    await expect(page.getByText(/InternalCodename/)).toHaveCount(0)
    await expect(page.getByText(/sk-live-1234567890abcdef1234567890abcdef/)).toHaveCount(0)
  })
})
