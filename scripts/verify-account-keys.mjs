/**
 * API Key 展示与复制的界面验证。
 *
 * 起因（用户现场）：账号行展开 Key 后只看到截断的 key（面板里带省略号），
 * 而且站点返回的裸 key 缺少 sk- 前缀，看起来「不完整」。
 *
 * 这里锁住：
 *   1. /api/token/ 返回的裸 key 会被补上 sk- 前缀
 *   2. 展开 Key 列表后完整 key 一次性显示出来，不截断（无省略号、可换行）
 *   3. 每把 Key 有复制按钮，点击后出现「Key 已复制」提示
 *   4. 站点未返回 key 时按钮禁用，不复制占位文案
 *
 * 演示数据全部使用 example.com 与 demo-user，不含真实账号。
 * 运行：node scripts/verify-account-keys.mjs（需先 npm run build）
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { electronPath } from './electron-path.mjs'

const root = process.cwd()
const electron = electronPath
const main = join(root, 'out', 'main', 'index.js')
const PORT = 9466
const userData = join(root, '.verify-keys-user-data')
rmSync(userData, { recursive: true, force: true })
mkdirSync(userData, { recursive: true })

const BARE_KEY = 'demo-bare-key-0001'
const FULL_KEY = `sk-${BARE_KEY}`

// 本地模拟站点：/api/token/ 返回裸 key；第二个 Key 故意没有 key 字段
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url.startsWith('/api/token')) {
    res.end(
      JSON.stringify({
        success: true,
        data: {
          items: [
            {
              id: 1,
              name: 'cc',
              key: BARE_KEY,
              group: 'default',
              status: 1,
              unlimited_quota: true,
              expired_time: -1
            },
            {
              id: 2,
              name: 'empty',
              group: 'default',
              status: 1,
              unlimited_quota: false,
              expired_time: -1
            }
          ]
        }
      })
    )
    return
  }
  if (req.url.startsWith('/api/user/self')) {
    res.end(JSON.stringify({ success: true, data: { quota: 500000, used_quota: 0 } }))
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
      provider: 'password',
      turnstile: false,
      quotaPerUnit: 500000,
      accounts: [
        {
          id: 'a1',
          siteId: 'demo-site',
          label: 'demo-user-01',
          provider: 'password',
          createdAt: now,
          lastStatus: { at: now - 60_000, ok: true, available: 1, used: 0 }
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

// 展开该账号的 Key 列表
await ev(`(() => {
  const row = document.querySelector('.account-row')
  const btn = [...row.querySelectorAll('.key-toggle')][0]
  if (btn) btn.click()
})()`)
await sleep(1200)

const rows = JSON.parse(
  (await ev(`JSON.stringify([...document.querySelectorAll('.key-row')].map(row => {
    const valueEl = row.querySelector('.key-value')
    const cs = valueEl ? getComputedStyle(valueEl) : null
    const copyBtn = row.querySelector('.key-copy')
    return {
      name: row.querySelector('.key-name')?.textContent || '',
      value: valueEl?.textContent || '',
      title: valueEl?.getAttribute('title') || '',
      textOverflow: cs?.textOverflow || '',
      whiteSpace: cs?.whiteSpace || '',
      overflow: valueEl ? valueEl.scrollWidth > valueEl.clientWidth + 1 : false,
      copyDisabled: copyBtn ? copyBtn.disabled : null
    }
  }))`)) || '[]'
)

const first = rows.find((r) => r.name === 'cc')
const second = rows.find((r) => r.name === 'empty')

ck('Key 列表展开渲染出两行', rows.length === 2, `${rows.length} 行`)
ck('裸 key 补上 sk- 前缀', first?.value === FULL_KEY, first?.value)
ck('完整 key 一次性显示（无省略号截断）', first?.value === FULL_KEY && !first?.value.includes('…'), first?.value)
ck('key 文本不再使用 ellipsis 截断', first?.textOverflow !== 'ellipsis', first?.textOverflow)
ck('key 文本允许换行完整展示', first?.whiteSpace === 'normal', first?.whiteSpace)
ck('完整 key 不产生横向溢出', first?.overflow === false, String(first?.overflow))
ck('有 key 的行复制按钮可用', first?.copyDisabled === false, String(first?.copyDisabled))
ck('无 key 的行复制按钮禁用', second?.copyDisabled === true, String(second?.copyDisabled))

// 点击复制：出现成功提示
await ev(`document.querySelector('.key-copy')?.click()`)
await sleep(500)
ck(
  '点击复制出现「Key 已复制」提示',
  (await ev(`[...document.querySelectorAll('.toast')].some(t => t.innerText.includes('Key 已复制'))`)) === true
)

// 确认剪贴板里确实是完整 key（失败时跳过，不把环境限制当功能失败）
const clip = await ev(`navigator.clipboard.readText().catch(() => '')`, true)
if (typeof clip === 'string' && clip.length > 0) {
  ck('剪贴板内容为完整 key', clip === FULL_KEY, clip)
} else {
  console.log('SKIP  剪贴板读取不可用，已通过界面提示验证复制路径')
}

const failedCount = checks.filter((x) => !x).length
console.log(`\n${failedCount === 0 ? 'ALL PASS' : `${failedCount} FAILED`} (${checks.length} checks)`)
ws.close()
child.kill()
server.close()
process.exit(failedCount === 0 ? 0 : 1)
