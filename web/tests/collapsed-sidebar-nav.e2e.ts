import { expect, test } from "@playwright/test"

const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN || "e2e-admin-secret-123"

const NAV_HREFS = [
  "/",
  "/wiki",
  "/archives",
  "/wiki/graph",
  "/chat",
  "/jobs",
  "/timeline",
  "/logs",
  "/settings",
  "/help",
]

test.describe("Collapsed sidebar navigation", () => {
  test("collapsed icon-only sidebar nav items are clickable and not covered by hidden group labels", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto("/")

    const credentialInput = page.getByLabel("管理员令牌或 API Key")
    await expect(credentialInput).toBeVisible()
    await credentialInput.fill(ADMIN_TOKEN)
    await page.getByRole("button", { name: "登录" }).click()
    await expect(page.getByRole("heading", { name: "看板" })).toBeVisible()

    const footer = page.locator('[data-sidebar="footer"]')
    const sidebar = page.locator('[data-slot="sidebar"]')

    await footer.getByLabel("收起侧边栏").click()
    await expect(sidebar).toHaveAttribute("data-state", "collapsed")
    await expect(sidebar).toHaveAttribute("data-collapsible", "icon")
    await page.waitForTimeout(300)

    const labelPointerEvents = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-sidebar="group-label"]')).map((el) =>
        getComputedStyle(el).pointerEvents,
      ),
    )
    expect(labelPointerEvents.length).toBeGreaterThan(0)
    for (const pe of labelPointerEvents) {
      expect(pe).toBe("none")
    }

    const hitChecks = await page.evaluate((hrefs) => {
      return hrefs.map((href) => {
        const el = document.querySelector(`a[data-sidebar="menu-button"][href="${href}"]`)
        if (!el) return { href, found: false, points: [] }
        const r = el.getBoundingClientRect()
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
        const points = [
          { name: "top", x: cx, y: r.top + 4 },
          { name: "center", x: cx, y: cy },
          { name: "bottom", x: cx, y: r.bottom - 4 },
        ].map((pt) => {
          const hit = document.elementFromPoint(pt.x, pt.y)
          return { name: pt.name, ok: hit !== null && el.contains(hit) }
        })
        return { href, found: true, points }
      })
    }, NAV_HREFS)

    for (const check of hitChecks) {
      expect(check.found, `missing nav link ${check.href}`).toBe(true)
      for (const pt of check.points) {
        expect(pt.ok, `${check.href} (${pt.name}) covered by another element`).toBe(true)
      }
    }

    await page.locator('a[data-sidebar="menu-button"][href="/wiki/graph"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/wiki\/graph$/)

    await page.locator('a[data-sidebar="menu-button"][href="/logs"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/logs$/)

    await page.locator('a[data-sidebar="menu-button"][href="/wiki"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/wiki$/)

    await page.locator('a[data-sidebar="menu-button"][href="/"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/$/)

    await footer.getByLabel("展开侧边栏").click()
    await expect(sidebar).toHaveAttribute("data-state", "expanded")
    await page.waitForTimeout(300)

    const expandedLabelPointerEvents = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-sidebar="group-label"]')).map((el) =>
        getComputedStyle(el).pointerEvents,
      ),
    )
    for (const pe of expandedLabelPointerEvents) {
      expect(pe).toBe("auto")
    }
  })
})
