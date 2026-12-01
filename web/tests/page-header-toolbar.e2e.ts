import { expect, test, type Page } from "@playwright/test"

const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN || "e2e-admin-secret-123"

async function loginAsAdmin(page: Page) {
  await page.goto("/")
  const credentialInput = page.getByLabel("管理员令牌或 API Key")
  await expect(credentialInput).toBeVisible()
  await credentialInput.fill(ADMIN_TOKEN)
  await page.getByRole("button", { name: "登录" }).click()
  await expect(page.getByRole("heading", { name: "看板" })).toBeVisible()
}

async function assertSingleRowHeader(page: Page) {
  const header = page.locator("header").first()
  await expect(header).toBeVisible()
  const box = await header.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.height).toBeLessThanOrEqual(56)
  const overflow = await header.evaluate((el) => el.scrollWidth > el.clientWidth)
  expect(overflow).toBe(false)
}

test.describe("PageHeader embedded toolbars", () => {
  test("renders filter/control toolbars inside PageHeader on desktop (1280x800)", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAsAdmin(page)

    // 1. / (看板)
    const dashboardToolbar = page.locator('header [data-slot="page-header-toolbar"]')
    await expect(dashboardToolbar.getByRole("button", { name: "近 7 天" })).toBeVisible()
    await expect(dashboardToolbar.getByRole("button", { name: "近 30 天" })).toBeVisible()
    await expect(dashboardToolbar.getByRole("link", { name: "档案" })).toBeVisible()
    await expect(dashboardToolbar.getByRole("link", { name: "图谱" })).toBeVisible()
    await expect(page.locator('[data-scroll-region="main"] [data-surface="toolbar"]')).toHaveCount(0)
    await assertSingleRowHeader(page)
    const thirtyDaysBtn = dashboardToolbar.getByRole("button", { name: "近 30 天" })
    await thirtyDaysBtn.click()
    await expect(thirtyDaysBtn).toHaveClass(/bg-primary/)

    // 2. /jobs (摄入任务)
    await page.goto("/jobs")
    const jobsToolbar = page.locator('header [data-slot="page-header-toolbar"]')
    await expect(jobsToolbar.getByLabel("搜索任务")).toBeVisible()
    await expect(jobsToolbar.getByLabel("按类型筛选")).toBeVisible()
    await expect(jobsToolbar.getByRole("group", { name: "按状态筛选" })).toBeVisible()
    await expect(page.locator('.llmwiki-jobs-shell [data-surface="toolbar"]')).toHaveCount(0)
    await expect(page.locator('[data-scroll-region="main"] [data-surface="toolbar"]')).toHaveCount(0)
    await assertSingleRowHeader(page)

    await jobsToolbar.getByLabel("搜索任务").fill("nonexistent-job-query")
    await jobsToolbar.getByLabel("按类型筛选").click()
    await page.getByRole("option", { name: "文本" }).click()
    const succeededPill = jobsToolbar.getByRole("button", { name: /成功/ })
    await succeededPill.click()
    await expect(succeededPill).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByText(/还没有摄入任务|没有匹配的任务/)).toBeVisible()

    // 3. /timeline (时间线)
    await page.goto("/timeline")
    const timelineToolbar = page.locator('header [data-slot="page-header-toolbar"]')
    await expect(timelineToolbar.getByLabel("搜索变更")).toBeVisible()
    await expect(timelineToolbar.getByLabel("按时间周期筛选")).toBeVisible()
    await expect(timelineToolbar.getByRole("group", { name: "按变更类型筛选" })).toBeVisible()
    await expect(page.locator('[data-scroll-region="main"] [data-surface="toolbar"]')).toHaveCount(0)
    await assertSingleRowHeader(page)

    await timelineToolbar.getByLabel("搜索变更").fill("nonexistent-change")
    await timelineToolbar.getByLabel("按时间周期筛选").click()
    await page.getByRole("option", { name: "近 7 天" }).click()
    await expect(timelineToolbar.getByRole("button", { name: "清除筛选" })).toBeVisible()

    // 4. /logs (活动日志)
    await page.goto("/logs")
    const logsToolbar = page.locator('header [data-slot="page-header-toolbar"]')
    await expect(logsToolbar.getByLabel("按分类筛选")).toBeVisible()
    await expect(logsToolbar.getByLabel("按级别筛选")).toBeVisible()
    await expect(logsToolbar.getByRole("button", { name: "加载更多" })).toBeVisible()
    await expect(page.locator('[data-scroll-region="main"] [data-surface="toolbar"]')).toHaveCount(0)
    await assertSingleRowHeader(page)

    const logsOuterOverflow = await page.locator('[data-scroll-region="main"]').first().evaluate(
      (el) => el.scrollHeight > el.clientHeight + 2,
    )
    expect(logsOuterOverflow).toBe(false)

    await logsToolbar.getByLabel("按分类筛选").click()
    await page.getByRole("option", { name: "ingest" }).click()
    await logsToolbar.getByLabel("按级别筛选").click()
    await page.getByRole("option", { name: "info" }).click()

    // 5. /help/start (帮助语言切换)
    await page.goto("/help/start")
    const helpHeader = page.locator("header").first()
    await expect(helpHeader.getByRole("tab", { name: "简体中文" })).toBeVisible()
    await expect(helpHeader.getByRole("tab", { name: "English" })).toBeVisible()
    await expect(page.locator('[data-surface="split-main"] [role="tablist"]')).toHaveCount(0)
    await assertSingleRowHeader(page)

    await helpHeader.getByRole("tab", { name: "English" }).click()
    await expect(page.locator('[data-surface="split-side"]')).toContainText("Quick Start")
  })

  test("wraps toolbar cleanly onto second row on narrow viewport (720x800)", async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 800 })
    await loginAsAdmin(page)

    for (const route of ["/jobs", "/timeline"]) {
      await page.goto(route)
      const header = page.locator("header").first()
      const title = header.locator("h1")
      const toolbar = header.locator('[data-slot="page-header-toolbar"]')
      const refreshBtn = header.getByRole("button", { name: "刷新" })

      await expect(toolbar).toBeVisible()
      await expect(refreshBtn).toBeVisible()

      const overflow = await header.evaluate((el) => el.scrollWidth > el.clientWidth)
      expect(overflow).toBe(false)

      const titleBox = await title.boundingBox()
      const toolbarBox = await toolbar.boundingBox()
      const refreshBox = await refreshBtn.boundingBox()
      expect(titleBox).not.toBeNull()
      expect(toolbarBox).not.toBeNull()
      expect(refreshBox).not.toBeNull()

      // Toolbar sits below Row 1 title
      expect(toolbarBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height - 2)
      // Refresh button stays on Row 1 aligned with title
      const titleCenterY = titleBox!.y + titleBox!.height / 2
      const refreshCenterY = refreshBox!.y + refreshBox!.height / 2
      expect(Math.abs(refreshCenterY - titleCenterY)).toBeLessThanOrEqual(8)
    }
  })
})
