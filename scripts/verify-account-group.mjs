/**
 * 账号行显示站点用户分组的界面验证。
 *
 * 起因：/api/user/self 返回的 group 字段一直没有展示，用户看不出账号
 * 在站点上属于哪个计费/限流分组（default / vip / svip 等）。
 *
 * 这里锁住：
 *   - 刷新成功且站点返回 group 时，账号行显示「分组 xxx」
 *   - 站点没返回 group 时不渲染空分组，也不编造「默认」
 *   - 分组解析在真实主进程里完成：用本地模拟站点跑一次刷新，
 *     验证 /api/user/self 的 group 被读进 lastStatus 并渲染到界面
 *
 * 演示数据全部使用 example.com 与 demo-user，不含真实账号。
 * 运行：node scripts/verify-account-group.mjs（需先 npm run build）
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { electronPath } from './electron-path.mjs'

const root = process.cwd()
const electron = electronPath
const main = join(root, 'out', 'main', 'index.js')
const PORT = 9465
const userData = join(root, '.verify-group-user-data')
rmSync(userData, { recursive: true, force: true })
mkdirSync(userData, { recursive: true })

// 本地模拟站点：返回带 group 的 /api/user/self，供真实主进程刷新读取
let selfRequests = 0
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url.startsWith('/api/user/self')) {
    selfRequests++
    res.end(
      JSON.stringify({
        success: true,
        data: { quota: 500000, used_quota: 0, group: 'vip' }
      })
    )
    return
  }
  if (req.url.startsWith('/api/user/checkin')) {
    res.end(JSON.stringify({ success: true, data: { checked_in_today: false } }))
    return
  }
  res.end(JSON.stringify({ success: true, data: {} }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

const now = Date.now()
const demoConfig = {
  version: 1,
  sites: [
    {
      id: 'demo-site',
      name: 'DemoSite',
      baseUrl,
      mode: 'BUTTON',
      kind: 'NEWAPI',
      provider: 'github',
      turnstile: false,
      quotaPerUnit: 500000,
      accounts: [
        {
          id: 'a1',
          siteId: 'demo-site',
          label: 'demo-user-01',
          provider: 'github',
          createdAt: now,
          lastStatus: { at: now - 60_000, ok: true, available: 1, used: 0, group: 'svip' }
        },
        {
          id: 'a2',
          siteId: 'demo-site',
          label: 'demo-user-02',
          provider: 'github',
          createdAt: now,
          lastStatus: { at: now - 60_000, ok: true, available: 2, used: 0 }
        }
      ]
    }
  ],
  credentials: [],
  settings: { proxy: { mode: 'direct', url: '' } },
  logs: []
}
writeFileSync(join(userData, 'config.json'), JSON.stringify(demoConfig, null, 2))

const child = spawn(
  electron,
  [main, `--user-data-dir=${userData}`, `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu'],
  { cwd: root, stdio: 'ignore' }
)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let page
for (let i = 0; i < 40; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    page = l.find((t) => t.type === 'page')
    if (page) break
  } catch {}
  await sleep(400)
}
if (!page) {
  console.error('FAIL: 渲染进程未启动')
  child.kill()
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pend = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m)
    pend.delete(m.id)
  }
})
await new Promise((r) => ws.addEventListener('open', r))
const send = (method, params = {}) =>
  new Promise((res) => {
    const i = ++id
    pend.set(i, res)
    ws.send(JSON.stringify({ id: i, method, params }))
  })
await send('Runtime.enable')
const ev = (expr, ap = false) =>
  send('Runtime.evaluate', { expression: expr, awaitPromise: ap, returnByValue: true }).then(
    (r) => r.result?.result?.value
  )

const checks = []
const ck = (name, ok, detail) => {
  checks.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}

await sleep(1800)

const rowInfo = async (label) =>
  JSON.parse(
    (await ev(`JSON.stringify((() => {
      const row = [...document.querySelectorAll('.account-row')].find(r =>
        (r.querySelector('.account-label')?.firstChild?.textContent || '').includes(${JSON.stringify(label)}))
      if (!row) return null
      const stat = [...row.querySelectorAll('.account-meta .stat')].find(s =>
        (s.textContent || '').includes('分组'))
      return {
        text: stat ? stat.textContent.trim() : '',
        group: row.querySelector('.account-meta .group-name')?.textContent || ''
      }
    })())`)) || 'null'
  )

// 1) 已有分组快照的账号直接显示分组
const r1 = await rowInfo('demo-user-01')
ck('账号行显示分组', r1?.text === '分组 svip', JSON.stringify(r1))
ck('分组使用强调样式（group-name）', r1?.group === 'svip', JSON.stringify(r1))

// 2) 没有分组时不渲染空分组，也不编造「默认」
const r2 = await rowInfo('demo-user-02')
ck('无分组时不显示分组项', r2 !== null && r2.text === '' && r2.group === '', JSON.stringify(r2))

// 3) 真实刷新：本地模拟站点 /api/user/self 返回 group=vip，刷新后落库并显示
await ev(`window.api.account.status('a2')`, true)
await sleep(600)
const after = JSON.parse(
  (await ev(`window.api.config.get().then(c => JSON.stringify(
    c.sites[0].accounts.find(a => a.id === 'a2')?.lastStatus || null
  ))`, true)) || 'null'
)
ck('刷新读取 /api/user/self 的 group', after?.group === 'vip', JSON.stringify(after))
ck('模拟站点确实被请求过 /api/user/self', selfRequests > 0, String(selfRequests))

await sleep(400)
const r3 = await rowInfo('demo-user-02')
ck('刷新后界面显示站点返回的分组', r3?.text === '分组 vip', JSON.stringify(r3))

const failedCount = checks.filter((x) => !x).length
console.log(`\n${failedCount === 0 ? 'ALL PASS' : `${failedCount} FAILED`} (${checks.length} checks)`)
ws.close()
child.kill()
server.close()
process.exit(failedCount === 0 ? 0 : 1)
