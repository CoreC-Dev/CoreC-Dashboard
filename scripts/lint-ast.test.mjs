// 用真实文件、真实入口验证扫描范围、AST 识别和退出码，不依赖业务源码或 tsconfig。
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { runLint } from './lint-ast.mjs'

function lint(t, script, files, expectedStatus) {
  const src = mkdtempSync(resolve(tmpdir(), 'dashboard-lint-'))
  t.after(() => rmSync(src, { recursive: true, force: true }))
  for (const [rel, text] of Object.entries(files)) {
    const file = resolve(src, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  const entry = resolve(import.meta.dirname, `${script}.mjs`)
  const result = spawnSync(process.execPath, [entry, src], { encoding: 'utf8' })
  assert.ifError(result.error)
  assert.equal(result.status, expectedStatus, result.stdout + result.stderr)
  if (expectedStatus === 0) assert.match(result.stdout, /通过/)
  return result.stderr
}

test('Node 24.0/24.1 没有 import.meta.main 时也只执行入口脚本', () => {
  const meta = { dirname: import.meta.dirname, filename: resolve(process.argv[1]) }
  let calls = 0
  runLint(meta, () => calls++)
  runLint({ ...meta, filename: 'imported.mjs' }, () => calls++)
  assert.equal(calls, 1)
})

const modules = {
  'stores/connection.ts': 'export const connection = true',
  'api/hooks/useConnection.ts': "import { connection } from '@/stores/connection'",
  'hooks/useUi.ts': 'export const useUi = () => null',
  'features/index.ts': 'export const home = true',
  'features/admin/index.ts': 'export const admin = true',
  'features/monitor/index.tsx': 'export const monitor = <div />',
  'lib/registryAdapter.ts': 'export const fields = []',
}

test('structure：api/hooks 引用 store、同域依赖合法；忽略注释、字符串和测试', (t) => {
  const files = {
    ...modules,
    'features/admin/page.ts': "export { admin } from '@/features/admin'",
    'features/admin/driverDetail/EditConfigSection.tsx': `
      import { fields } from /* registry */ '@/lib/registryAdapter'
      // const OLD_FIELDS: readonly DriverEditField[] = []
    `,
    'api/client.ts': `
      import '@/api/hooks/useConnection'
      // import { connection } from '@/stores/connection'
      /* export * from '@/features/admin' */
      const example = "import('@/stores/connection')"
    `,
    'api/client.test.ts': "import '@/stores/connection'",
  }
  lint(t, 'structure-lint', files, 0)
})

test('structure：拦截 api 非豁免目录、其余 api 禁边、跨域和无域入口', (t) => {
  const files = {
    ...modules,
    'api/client.ts': "import '@/stores/connection'",
    'api/endpoints/user.ts': "export { connection } from '../../stores/connection.js'",
    'api/hooks.ts': "type Store = typeof import('@/stores/connection')",
    'api/hooks-old/use.ts': 'void import(/* lazy */ `@/stores/connection`, {})',
    'api/lazy.ts': `void import(\`@/stores/\${name}\`)`,
    'api/endpoints/ui.ts': "import { useUi } from '@/hooks/useUi'",
    'api/hooks/useBad.ts': "export * from '@/features/monitor'",
    'lib/consumer.ts': "import '@/api/hooks/useConnection'",
    'features/admin/page.tsx': "import '@/features'; void import('@/features/monitor')",
    'features/admin/transportDetail/EditConfigSection.tsx': `
      // import { fields } from '@/lib/registryAdapter'
      const LOCAL_FIELDS: readonly TransportEditField[] = []
    `,
  }
  const err = lint(t, 'structure-lint', files, 1)
  assert.match(err, /9 处违规分层依赖/)
  assert.match(err, /\[api\] → hooks\/useUi.ts \[hooks\]/)
  for (const rel of ['client.ts', 'endpoints/user.ts', 'hooks.ts', 'hooks-old/use.ts']) {
    assert.ok(err.includes(`api/${rel} [api] → stores/connection.ts [stores]`), err)
  }
  assert.match(err, /\[api\/hooks\] → .*\[features:monitor\]/)
  assert.match(err, /\[lib\] → .*\[api\/hooks\]/)
  assert.match(err, /\[features:admin\] → features\/index.ts \[features\]/)
  assert.match(err, /\[features:admin\] → .*\[features:monitor\]/)
  assert.match(err, /api\/lazy.ts:1 动态导入路径无法静态检查/)
  assert.match(err, /must import @\/lib\/registryAdapter/)
  assert.match(err, /defines local field array LOCAL_FIELDS/)
})

test('custom：注释、字符串、JSX 文本和测试日志合法，保留 500 行边界', (t) => {
  const files = {
    'page.tsx': `
      // console.log('debug'); import './side'
      const text = "export { x } from '../other'"
      const page = <div>console.log() import('./other')</div>
      console.warn(text); console.error(page)
      void import('@/feature')
    `,
    'limit.ts': '\n'.repeat(499),
    'page.test.tsx': "console.log('test')",
    'test/setup.ts': "import './stub'",
  }
  lint(t, 'custom-lint', files, 0)
})

test('custom：生产日志、超长文件、相对模块引用（含测试）均失败', (t) => {
  const files = {
    'main.tsx': `import './index.css'
      export * from '../shared'
      import type { Options } from './options'
      void import(/* lazy */ \`./page\`)
      type Result = import('./types').Result
      import dep = require('./dep')
      require('../other')
      console /* debug */ .log('x'); globalThis.console['log']?.('x'); console?.log('x')
    `,
    'big.ts': '\n'.repeat(500),
    'page.spec.ts': "import './setup'; console.log('test')",
    'lazy.ts': "void import('../' + name)",
  }
  const err = lint(t, 'custom-lint', files, 1)
  assert.match(err, /main.tsx 含 3 处 console.log/)
  assert.match(err, /main.tsx 含 7 处相对导入/)
  assert.match(err, /main.tsx:1 .\/index.css/)
  assert.match(err, /lazy.ts:1 动态导入路径无法静态检查/)
  assert.match(err, /big.ts 501 行 > 500/)
  assert.match(err, /page.spec.ts 含 1 处相对导入/)
  assert.doesNotMatch(err, /page.spec.ts 含 .*console.log/)
})

test('any：忽略注释、属性名、字符串、JSX 文本和测试代码', (t) => {
  const files = {
    'page.tsx': `
      /** @type {any} */ const any = { any: 'any' } // any
      const page = <div>any {any.any}</div>
      type Mode = { any: 'any' }
    `,
    'page.test.ts': 'type Allowed = any',
    'test/setup.ts': 'type Allowed = any',
  }
  lint(t, 'any-ratchet', files, 0)
})

test('any：注释后、同一行、泛型及断言中的每个 any 单独计数并定位', (t) => {
  const files = {
    'page.tsx':
      '/* 注释 */ const value: any = input as any\nconst page = <div>{value as any}</div>',
    'types.d.ts': 'type Values = Array<any>',
  }
  const err = lint(t, 'any-ratchet', files, 1)
  assert.match(err, /4 处 any > 基线 0/)
  assert.match(err, /page.tsx:1:/)
  assert.match(err, /page.tsx:2:/)
  assert.match(err, /types.d.ts:1:/)
})
