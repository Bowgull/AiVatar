import { expect, openHome, test } from './fixtures'

// Now and Gold open with something on them and nothing in the console (the guard fails a test on any error).
test('Now: a new level first, then the talent tree and the list', async ({ page, shot }) => {
  await openHome(page, 'now')
  await expect(page.locator('.wh .lvl h3')).toHaveText('Level 31')
  await shot('level')
  await page.locator('.wh .lvl .go').click()
  await expect(page.locator('.wh .nd.next')).toHaveCount(1)
  await page.locator('.wh .hbar .bk[data-p="now"]').click()
  await expect(page.locator('.wh .row').first()).toContainText('Spend your talent point')
  await shot('now')
})

test('Gold: + puts a pick on the list', async ({ page, shot }) => {
  await openHome(page, 'gold')
  const row = page.locator('.wh .row', { hasText: 'Grave Moss' })
  await row.locator('.mini').click()
  await expect(row.locator('.mini')).toHaveClass(/\bon\b/)
  await shot('gold')
  await page.locator('.wh .hbar .bk[data-p="now"]').click()
  await expect(page.locator('.wh .well')).not.toBeEmpty()
})
