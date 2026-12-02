import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Starts the fake laptop + the real remote server (../omashu-dev.ts --ah: WoW up, the auction house open with
 * Improved's window) and its test-only control door, waits until the remote says WoW chat is up, and hands the
 * addresses to the tests through env (E2E_BASE, E2E_PAIR, E2E_CONTROL). Nothing real: no word files, no chatter on a
 * timer (the tests say every line themselves), Aang's state in a throwaway folder.
 */
export const PHONE_KEY = 'dev-phone-key-0123456789abcdef'   // omashu-dev.ts's own dev key, not a secret

export default async function globalSetup() {
  const port = Number(process.env.E2E_PORT ?? 47880), control = port + 1
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omahome-e2e-'))
  const child = spawn(process.execPath, ['--no-warnings', path.join(import.meta.dirname, '..', 'omashu-dev.ts'), '--ah'], {
    env: { ...process.env, PORT: String(port), DEV_CONTROL: String(control), CHAT_MS: '0', OMAHOME_CODEX: '', OMAHOME_WORDS: '', OMAHOME_STATE: path.join(dir, 'state.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', d => process.stdout.write(`[dev] ${d}`))
  child.stderr.on('data', d => process.stdout.write(`[dev!] ${d}`))
  const base = `http://127.0.0.1:${port}`
  const t0 = Date.now()
  for (;;) {
    if (child.exitCode !== null) throw new Error(`omashu-dev.ts exited (${child.exitCode})`)
    if (Date.now() - t0 > 60_000) { child.kill(); throw new Error('the remote never said WoW chat is up') }
    try {
      const r = await fetch(`${base}/api/poll?after=0`, { headers: { cookie: `omashu=${PHONE_KEY}` } })
      if (r.ok && (await r.json()).chat) break
    } catch { /* not listening yet */ }
    await new Promise(r => setTimeout(r, 300))
  }
  process.env.E2E_BASE = base
  process.env.E2E_PAIR = `${base}/pair/${PHONE_KEY}`
  process.env.E2E_CONTROL = `http://127.0.0.1:${control}`
  console.log(`[e2e] fake laptop + remote ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  return async () => { child.kill(); rmSync(dir, { recursive: true, force: true }) }
}
