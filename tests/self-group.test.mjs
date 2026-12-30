/**
 * /api/user/self 分组解析测试。
 *
 * 账号行要显示站点分配的用户分组（New API 用户对象的 `group` 字段）。
 * 这里锁住解析规则：
 *   - 标准包裹（data.group / data.user.group / data.data.group）都能取到
 *   - 少数分支用 user_group / group_name 也兼容
 *   - 空串、非字符串、缺失时返回 undefined，界面不渲染空分组
 *   - 不编造默认分组
 *
 * 纯函数测试，不依赖 Electron。运行：npm test
 */
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)

mkdirSync('.tmp', { recursive: true })
await build({
  entryPoints: ['src/main/sites/engine.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: '.tmp/engine-group.cjs',
  external: ['electron'],
  logLevel: 'error'
})

const { selfGroup } = require('../.tmp/engine-group.cjs')

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}

check('标准响应 data.group', selfGroup({ success: true, data: { quota: 1, group: 'vip' } }) === 'vip')
check(
  'data.user.group 包裹',
  selfGroup({ success: true, data: { user: { group: 'svip' } } }) === 'svip'
)
check(
  'data.data.group 双层包裹',
  selfGroup({ success: true, data: { data: { group: 'default' } } }) === 'default'
)
check(
  '兼容 user_group',
  selfGroup({ success: true, data: { user_group: 'pro' } }) === 'pro'
)
check(
  '兼容 group_name',
  selfGroup({ success: true, data: { group_name: 'team' } }) === 'team'
)
check('分组前后空白被裁掉', selfGroup({ data: { group: '  vip  ' } }) === 'vip')
check('空串不当作分组', selfGroup({ data: { group: '' } }) === undefined)
check('纯空白不当作分组', selfGroup({ data: { group: '   ' } }) === undefined)
check('非字符串不当作分组', selfGroup({ data: { group: 123 } }) === undefined)
check('缺失分组返回 undefined', selfGroup({ data: { quota: 1 } }) === undefined)
check('data 缺失返回 undefined', selfGroup({ success: false }) === undefined)
check('空响应返回 undefined', selfGroup(null) === undefined)
check('不编造默认分组', selfGroup({ data: { quota: 1 } }) !== 'default')

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length) process.exit(1)
