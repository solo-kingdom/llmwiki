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

    const geometry = await page.evaluate(() => {
      const container = document.querySelector('[data-slot="sidebar-container"]')
      const inset = document.querySelector('[data-slot="sidebar-inset"]')
      const containerRect = container?.getBoundingClientRect()
      const insetRect = inset?.getBoundingClientRect()
      const buttons = Array.from(document.querySelectorAll('[data-sidebar="menu-button"]'))
        .filter((el) => {
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.height > 0
        })
        .map((el) => {
          const r = el.getBoundingClientRect()
          const visibleSvgs = Array.from(el.children).filter((child) => {
            if (child.tagName.toLowerCase() !== "svg") return false
            const style = getComputedStyle(child)
            const cr = child.getBoundingClientRect()
            return style.display !== "none" && cr.width > 0 && cr.height > 0
          })
          const svgRect = visibleSvgs[0]?.getBoundingClientRect() ?? null
          const nonSvgChildren = Array.from(el.children)
            .filter((child) => child.tagName.toLowerCase() !== "svg")
            .map((child) => ({
              tag: child.tagName.toLowerCase(),
              display: getComputedStyle(child).display,
              width: child.getBoundingClientRect().width,
            }))
          return {
            label: el.getAttribute("aria-label") || el.getAttribute("href") || el.textContent?.trim() || "",
            width: r.width,
            height: r.height,
            left: r.left,
            right: r.right,
            btnCenterX: r.left + r.width / 2,
            svgCenterX: svgRect ? svgRect.left + svgRect.width / 2 : null,
            visibleSvgCount: visibleSvgs.length,
            nonSvgChildren,
          }
        })
      return {
        containerWidth: containerRect?.width ?? 0,
        insetLeft: insetRect?.left ?? 0,
        buttons,
      }
    })

    expect(geometry.containerWidth).toBeGreaterThanOrEqual(46)
    expect(geometry.containerWidth).toBeLessThanOrEqual(50)
    expect(geometry.insetLeft).toBeGreaterThanOrEqual(46)
    expect(geometry.insetLeft).toBeLessThanOrEqual(50)
    expect(geometry.buttons.length).toBeGreaterThanOrEqual(NAV_HREFS.length + 3)

    for (const btn of geometry.buttons) {
      expect(Math.abs(btn.width - 32), `${btn.label} width=${btn.width}`).toBeLessThanOrEqual(1)
      expect(Math.abs(btn.height - 32), `${btn.label} height=${btn.height}`).toBeLessThanOrEqual(1)
      const leftGutter = btn.left
      const rightGutter = geometry.insetLeft - btn.right
      expect(Math.abs(leftGutter - rightGutter), `${btn.label} gutters ${leftGutter}/${rightGutter}`).toBeLessThanOrEqual(2)
      expect(btn.visibleSvgCount, `${btn.label} should have 1 visible icon`).toBe(1)
      expect(btn.svgCenterX, `${btn.label} missing icon rect`).not.toBeNull()
      expect(
        Math.abs((btn.svgCenterX as number) - btn.btnCenterX),
        `${btn.label} icon off-center (${btn.svgCenterX} vs ${btn.btnCenterX})`,
      ).toBeLessThanOrEqual(1.5)
      for (const child of btn.nonSvgChildren) {
        expect(
          child.display === "none" || child.width <= 1,
          `${btn.label} leaked <${child.tag}> width=${child.width} display=${child.display}`,
        ).toBe(true)
      }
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
    await expect(page).toHaveURL(/\/wiki\/graph(?:\?|$)/)

    await page.locator('a[data-sidebar="menu-button"][href="/logs"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/logs(?:\?|$)/)

    await page.locator('a[data-sidebar="menu-button"][href="/wiki"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/wiki(?:\?|$)/)

    await page.locator('a[data-sidebar="menu-button"][href="/"]').click({ timeout: 3000 })
    await expect(page).toHaveURL(/\/(?:\?.*)?$/)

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

    const expandedLabelWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[data-sidebar="menu-button"] > span')).map((el) =>
        el.getBoundingClientRect().width,
      ),
    )
    expect(expandedLabelWidths.length).toBeGreaterThanOrEqual(NAV_HREFS.length)
    for (const width of expandedLabelWidths) {
      expect(width).toBeGreaterThan(10)
    }
  })
})
