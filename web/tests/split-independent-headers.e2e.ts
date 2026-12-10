import { expect, test, type Page } from "@playwright/test"

const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN || "e2e-admin-secret-123"

async function loginAsAdmin(page: Page) {
  await page.goto("/")
  const credentialInput = page.getByLabel("管理员令牌或 API Key")
  await expect(credentialInput).toBeVisible()
  await credentialInput.fill(ADMIN_TOKEN)
  await page.getByRole("button", { name: "登录" }).click()
  await expect(page.locator('[data-sidebar="footer"]').getByLabel("当前用户")).toContainText("管理员")
}

async function assertAlignedDualHeaders(page: Page, sideHeaderSelector: string) {
  const sideHeader = page.locator(sideHeaderSelector).first()
  const mainHeader = page.locator("header").first()
  const sidePane = page.locator('[data-surface="split-side"]').first()

  await expect(sideHeader).toBeVisible()
  await expect(mainHeader).toBeVisible()
  await expect(sidePane).toBeVisible()

  const sideBox = await sideHeader.boundingBox()
  const mainBox = await mainHeader.boundingBox()
  const paneBox = await sidePane.boundingBox()

  expect(sideBox).not.toBeNull()
  expect(mainBox).not.toBeNull()
  expect(paneBox).not.toBeNull()

  // Both headers are 48px high and flush on the same top & bottom horizontal rules.
  expect(Math.abs(sideBox!.height - 48)).toBeLessThanOrEqual(1)
  expect(Math.abs(mainBox!.height - 48)).toBeLessThanOrEqual(1)
  expect(Math.abs(sideBox!.y - mainBox!.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(sideBox!.y + sideBox!.height - (mainBox!.y + mainBox!.height))).toBeLessThanOrEqual(1)

  // Side pane and main content header sit side-by-side separated by the full-height vertical divider.
  expect(Math.abs(paneBox!.x + paneBox!.width - mainBox!.x)).toBeLessThanOrEqual(2)
  expect(Math.abs(paneBox!.y - mainBox!.y)).toBeLessThanOrEqual(1)
}

test.describe("Independent dual headers for secondary-menu pages", () => {
  test("renders flush 48px side and content headers across all secondary-menu routes", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAsAdmin(page)

    const cases: Array<{ route: string; sideHeaderSelector: string; sideLabel: string }> = [
      { route: "/wiki", sideHeaderSelector: '[data-surface="split-side-header"]', sideLabel: "Wiki 页面" },
      { route: "/archives", sideHeaderSelector: '[data-surface="split-side-header"]', sideLabel: "档案文件树" },
      { route: "/wiki/graph", sideHeaderSelector: '[data-surface="split-side-header"]', sideLabel: "图谱节点" },
      { route: "/chat", sideHeaderSelector: '[data-surface="pane-header"]', sideLabel: "会话列表" },
      { route: "/settings/models", sideHeaderSelector: '[data-surface="split-side-header"]', sideLabel: "设置分区" },
      { route: "/help/start", sideHeaderSelector: '[data-surface="split-side-header"]', sideLabel: "帮助章节" },
    ]

    for (const item of cases) {
      await page.goto(item.route)
      await assertAlignedDualHeaders(page, item.sideHeaderSelector)

      // Collapse button lives in the side header; expand trigger is hidden while expanded.
      const collapseBtn = page.getByRole("button", { name: `收起${item.sideLabel}` })
      const expandBtn = page.getByRole("button", { name: `展开${item.sideLabel}` })
      await expect(collapseBtn).toBeVisible()
      await expect(expandBtn).toHaveCount(0)
    }

    // Check section-specific right header titles on settings and help.
    await page.goto("/settings/models")
    await expect(page.locator("header h1")).toHaveText("模型与 Harness")
    await page.goto("/help/start")
    await expect(page.locator("header h1")).not.toHaveText("帮助")
  })

  test("collapses and expands secondary menu on desktop with persistence, and uses Sheet on narrow viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAsAdmin(page)

    // Desktop collapse/expand on /wiki
    await page.goto("/wiki")
    const mainHeader = page.locator("header").first()
    const expandedHeaderBox = await mainHeader.boundingBox()
    expect(expandedHeaderBox).not.toBeNull()

    await page.getByRole("button", { name: "收起Wiki 页面" }).click()
    await expect(page.locator('[data-surface="split-side"]')).toHaveCount(0)
    const expandWikiBtn = page.getByRole("button", { name: "展开Wiki 页面" })
    await expect(expandWikiBtn).toBeVisible()

    const collapsedHeaderBox = await mainHeader.boundingBox()
    expect(collapsedHeaderBox).not.toBeNull()
    expect(collapsedHeaderBox!.width).toBeGreaterThan(expandedHeaderBox!.width + 200)

    // Persisted across reload
    await page.reload()
    await expect(page.locator('[data-surface="split-side"]')).toHaveCount(0)
    await expect(expandWikiBtn).toBeVisible()

    // Expand back
    await expandWikiBtn.click()
    await expect(page.locator('[data-surface="split-side"]')).toBeVisible()
    await expect(expandWikiBtn).toHaveCount(0)

    // Desktop collapse/expand on /chat
    await page.goto("/chat")
    await page.getByRole("button", { name: "收起会话列表" }).click()
    await expect(page.locator('[data-surface="split-side"]')).toHaveCount(0)
    const expandChatBtn = page.getByRole("button", { name: "展开会话列表" })
    await expect(expandChatBtn).toBeVisible()
    await expandChatBtn.click()
    await expect(page.locator('[data-surface="split-side"]')).toBeVisible()

    // Narrow viewport (< 720 breakpoint) turns secondary menu into a Sheet opened from the content header
    await page.setViewportSize({ width: 640, height: 800 })
    await page.goto("/settings/models")
    await expect(page.locator("header h1")).toHaveText("模型与 Harness")
    await expect(page.locator('[data-surface="split-side"]')).toHaveCount(0)
    const expandSettingsBtn = page.getByRole("button", { name: "展开设置分区" })
    await expect(expandSettingsBtn).toBeVisible()
    await expandSettingsBtn.click()
    await expect(page.getByRole("dialog")).toBeVisible()
    await expect(page.getByRole("dialog").getByRole("link", { name: "摄入与检索" })).toBeVisible()
    await page.getByRole("dialog").getByRole("link", { name: "摄入与检索" }).click()
    await expect(page).toHaveURL(/\/settings\/ingest$/)
    await expect(page.locator("header h1")).toHaveText("摄入与检索")
    await expect(page.getByRole("dialog")).toHaveCount(0)
  })

  test("clicking an already-active primary nav item toggles the secondary menu without losing the sub-route", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAsAdmin(page)

    const wikiNav = page.locator('a[data-sidebar="menu-button"][href="/wiki"]')
    const graphNav = page.locator('a[data-sidebar="menu-button"][href="/wiki/graph"]')
    const chatNav = page.locator('a[data-sidebar="menu-button"][href="/chat"]')
    const settingsNav = page.locator('a[data-sidebar="menu-button"][href="/settings"]')
    const sidePane = page.locator('[data-surface="split-side"]')

    // Clicking an inactive nav item navigates normally and shows its secondary menu.
    await wikiNav.click()
    await expect(page).toHaveURL(/\/wiki$/)
    await expect(sidePane).toBeVisible()

    // Clicking the already-active nav item collapses the secondary menu and persists across reload.
    await wikiNav.click()
    await expect(sidePane).toHaveCount(0)
    await expect(page.getByRole("button", { name: "展开Wiki 页面" })).toBeVisible()
    await page.reload()
    await expect(sidePane).toHaveCount(0)

    // Clicking it again expands the secondary menu back.
    await wikiNav.click()
    await expect(sidePane).toBeVisible()
    await expect(page.getByRole("button", { name: "展开Wiki 页面" })).toHaveCount(0)

    // Clicking a sibling nav item (/wiki/graph) navigates normally rather than toggling /wiki's secondary menu.
    await graphNav.click()
    await expect(page).toHaveURL(/\/wiki\/graph$/)
    await expect(sidePane).toBeVisible()

    // Works on ListDetailLayout (/chat).
    await chatNav.click()
    await expect(page).toHaveURL(/\/chat$/)
    await expect(sidePane).toBeVisible()
    await chatNav.click()
    await expect(sidePane).toHaveCount(0)
    await chatNav.click()
    await expect(sidePane).toBeVisible()

    // Works on a nested sub-route (/settings/ingest) even when the primary sidebar is collapsed to icons,
    // and keeps the current sub-route instead of redirecting back to /settings/models.
    await page.goto("/settings/ingest")
    await expect(page).toHaveURL(/\/settings\/ingest$/)
    await expect(sidePane).toBeVisible()
    await page.locator('[data-sidebar="footer"]').getByLabel("收起侧边栏").click()
    await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute("data-state", "collapsed")

    await settingsNav.click()
    await expect(page).toHaveURL(/\/settings\/ingest$/)
    await expect(sidePane).toHaveCount(0)
    await settingsNav.click()
    await expect(page).toHaveURL(/\/settings\/ingest$/)
    await expect(sidePane).toBeVisible()

    // Narrow desktop viewport where primary sidebar is visible (>= 768) while Split uses Sheet (< 900).
    await page.setViewportSize({ width: 820, height: 800 })
    await page.goto("/wiki")
    await expect(sidePane).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await wikiNav.click()
    await expect(page.getByRole("dialog")).toBeVisible()
  })
})
