import { expect, test, type Locator, type Page } from "@playwright/test"

const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN || "e2e-admin-secret-123"

async function loginAsAdmin(page: Page) {
  await page.goto("/")
  const credentialInput = page.getByLabel("管理员令牌或 API Key")
  await expect(credentialInput).toBeVisible()
  await credentialInput.fill(ADMIN_TOKEN)
  await page.getByRole("button", { name: "登录" }).click()
  await expect(page.locator('[data-sidebar="footer"]').getByLabel("当前用户")).toContainText("管理员")
}

async function dragHandleBy(page: Page, handle: Locator, deltaX: number) {
  const box = await handle.boundingBox()
  expect(box).not.toBeNull()
  const startX = box!.x + box!.width / 2
  const startY = box!.y + box!.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + deltaX, startY, { steps: 8 })
  await page.mouse.up()
}

test.describe("Secondary sidebar default width & drag-resize", () => {
  test("widens default widths and supports drag resize, persistence, clamping, and double-click reset", async ({
    page,
  }) => {
    await loginAsAdmin(page)

    // 1. /wiki (Split sideWidth="lg" -> default 340px, range 220..560)
    await page.goto("/wiki")
    const wikiSide = page.locator('[data-surface="split-side"]').first()
    const wikiHandle = page.locator('[data-slot="split-resize-handle"]').first()
    await expect(wikiSide).toBeVisible()
    await expect(wikiHandle).toBeVisible()

    const initialWikiBox = await wikiSide.boundingBox()
    expect(initialWikiBox).not.toBeNull()
    expect(Math.abs(initialWikiBox!.width - 340)).toBeLessThanOrEqual(2)

    await dragHandleBy(page, wikiHandle, 100)
    const widenedWikiBox = await wikiSide.boundingBox()
    expect(widenedWikiBox).not.toBeNull()
    expect(Math.abs(widenedWikiBox!.width - 440)).toBeLessThanOrEqual(4)

    // Persisted across reload
    await page.reload()
    await expect(wikiSide).toBeVisible()
    const reloadedWikiBox = await wikiSide.boundingBox()
    expect(reloadedWikiBox).not.toBeNull()
    expect(Math.abs(reloadedWikiBox!.width - 440)).toBeLessThanOrEqual(4)

    // Clamps to minWidth (220px) and maxWidth (560px)
    await dragHandleBy(page, wikiHandle, -500)
    const minWikiBox = await wikiSide.boundingBox()
    expect(minWikiBox).not.toBeNull()
    expect(Math.abs(minWikiBox!.width - 220)).toBeLessThanOrEqual(2)

    await dragHandleBy(page, wikiHandle, 600)
    const maxWikiBox = await wikiSide.boundingBox()
    expect(maxWikiBox).not.toBeNull()
    expect(Math.abs(maxWikiBox!.width - 560)).toBeLessThanOrEqual(2)

    // Double-click resets to default (340px)
    await wikiHandle.dblclick()
    const resetWikiBox = await wikiSide.boundingBox()
    expect(resetWikiBox).not.toBeNull()
    expect(Math.abs(resetWikiBox!.width - 340)).toBeLessThanOrEqual(2)

    // 2. /settings/models (SectionLayout -> Split sideWidth="sm" -> default 224px)
    await page.goto("/settings/models")
    const settingsSide = page.locator('[data-surface="split-side"]').first()
    const settingsHandle = page.locator('[data-slot="split-resize-handle"]').first()
    await expect(settingsSide).toBeVisible()
    const initialSettingsBox = await settingsSide.boundingBox()
    expect(initialSettingsBox).not.toBeNull()
    expect(Math.abs(initialSettingsBox!.width - 224)).toBeLessThanOrEqual(2)

    await dragHandleBy(page, settingsHandle, 60)
    const widenedSettingsBox = await settingsSide.boundingBox()
    expect(widenedSettingsBox).not.toBeNull()
    expect(Math.abs(widenedSettingsBox!.width - 284)).toBeLessThanOrEqual(4)

    // 3. /chat (ListDetailLayout -> default 300px)
    await page.goto("/chat")
    const chatSide = page.locator('[data-surface="split-side"]').first()
    const chatHandle = page.locator('[data-slot="split-resize-handle"]').first()
    await expect(chatSide).toBeVisible()
    const initialChatBox = await chatSide.boundingBox()
    expect(initialChatBox).not.toBeNull()
    expect(Math.abs(initialChatBox!.width - 300)).toBeLessThanOrEqual(2)

    await dragHandleBy(page, chatHandle, 80)
    const widenedChatBox = await chatSide.boundingBox()
    expect(widenedChatBox).not.toBeNull()
    expect(Math.abs(widenedChatBox!.width - 380)).toBeLessThanOrEqual(4)
  })
})
