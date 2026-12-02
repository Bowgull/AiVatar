import { expect, laptop, openHome, tab, test } from './fixtures'

// The Chat page (sheet 73 A / 74): tabs you tap or swipe, the NEW line, the ↓ key, the banner, a draft per chat,
// Whispers as faces. Every line here is said through the fake laptop, then reaches the page at its next poll.
test.describe('chat', () => {
  test('tabs show; a swipe goes from Guild to Party', async ({ page, shot }) => {
    await openHome(page, 'chat')
    const names = await page.locator('.ctabs .ctab').allInnerTexts()
    for (const t of ['All', 'Whispers', 'Guild', 'Party', 'Trade', 'General']) expect(names.map(n => n.trim())).toContain(t)
    await tab(page, 'guild')
    await shot('guild')
    const box = (await page.locator('.cwrap .pager').boundingBox())!
    const y = box.y + box.height * 0.45
    await page.mouse.move(box.x + box.width * 0.85, y)
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + box.width * (0.85 - 0.06 * i), y)
    await page.mouse.up()
    await expect(page.locator('.ctabs .ctab.on[data-t="party"]')).toBeVisible()
    await shot('swiped-to-party')
  })

  test('a chat with new lines opens at its NEW line', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'all')
    await laptop.say('[Guild] Hadrik Stone: anyone up for RFC', '[Guild] Morrowyn Ash: after this quest')
    await expect(page.locator('.ctabs .ctab[data-t="guild"] .dot')).toBeVisible()
    await tab(page, 'guild')
    await expect(page.locator('.cwrap .page .newl')).toHaveText('NEW')
    await shot('new-line')
  })

  test('scrolled up: new lines keep your place and the ↓ key counts them', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'guild')
    await laptop.say(...Array.from({ length: 30 }, (_, i) => `[Guild] Thornwick Vale: line ${i + 1} of a long talk about tomb weed`))
    await expect(page.locator('.cwrap .page .feed')).toContainText('line 30 of a long talk')
    await page.locator('.cwrap .page .feed').evaluate(f => { f.scrollTop = 0; f.dispatchEvent(new Event('scroll')) })
    await laptop.say('[Guild] Hadrik Stone: one more', '[Guild] Hadrik Stone: and another')
    await expect(page.locator('.cwrap .cjump')).toBeVisible()
    await expect(page.locator('.cwrap .cjump .gem')).toHaveText('2')
    await shot('jump-key')
    await page.locator('.cwrap .cjump').click()
  })

  test('another chat speaking shows a banner; a tap goes there', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'guild')
    await laptop.say('[Party] Ana Reyes: pull in five')
    const banner = page.locator('.cwrap .cbanner')
    await expect(banner).toContainText('pull in five')
    await shot('banner')
    await banner.click()
    await expect(page.locator('.ctabs .ctab.on[data-t="party"]')).toBeVisible()
    await expect(page.locator('.cwrap .page .feed')).toContainText('pull in five')
  })

  test('each chat keeps its own draft', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'guild')
    const box = page.locator('.cwrap .send .box')
    await expect(box).toBeVisible()   // no speech in Safari: the typing bar, not the mic
    await box.fill('half a thought for the guild')
    await box.blur()                  // the keyboard away first: while typing, the tabs make room for it
    await tab(page, 'party')
    await expect(box).toHaveValue('')
    await tab(page, 'guild')
    await expect(box).toHaveValue('half a thought for the guild')
    await shot('draft')
  })

  test('Whispers: the list, a thread, and back', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'whispers')
    const rows = page.locator('.cwrap .wlist .crow')
    await expect(rows.first()).toBeVisible()
    await shot('whispers')
    const name = (await rows.first().locator('.l1 span').first().innerText()).trim()
    await rows.first().click()
    await expect(page.locator('.cwrap .chead .nm2')).toHaveText(name)
    await shot('thread')
    await page.locator('.cwrap .chead .back').click()
    await expect(page.locator('.cwrap .wlist')).toBeVisible()
    await expect(page.locator('.ctabs .ctab.on[data-t="whispers"]')).toBeVisible()
  })
})
