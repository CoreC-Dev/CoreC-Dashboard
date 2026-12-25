#!/usr/bin/env node
// structure-lint.mjs —— 架构结构测试（分层依赖方向）
// 扫描 src/ 所有 .ts/.tsx 的 import，断言分层依赖单向，禁止跨层/跨域直连。
// 已登记豁免须写明理由与移除条件；新违规即失败。
// 用法：node scripts/structure-lint.mjs [src]   退出码 0=通过 1=失败

import { statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { SyntaxKind, skipOuterExpressions } from 'typescript/unstable/ast'
import { moduleSpecifier, runLint, sourceFiles, visit } from './lint-ast.mjs'

function layerOf(rel) {
  if (rel.startsWith('test/')) return 'test'
  if (rel === 'main.tsx' || rel === 'App.tsx' || rel === 'vite-env.d.ts') return 'app'
  if (rel.startsWith('types/')) return 'types'
  if (rel.startsWith('lib/')) return 'lib'
  if (rel.startsWith('api/hooks/')) return 'api/hooks'
  if (rel.startsWith('api/')) return 'api'
  if (rel.startsWith('stores/')) return 'stores'
  if (rel.startsWith('hooks/')) return 'hooks'
  if (rel.startsWith('contexts/')) return 'contexts'
  if (rel.startsWith('components/ui/')) return 'components-ui'
  if (rel.startsWith('components/')) return 'components'
  if (rel.startsWith('i18n/')) return 'i18n'
  const m = rel.match(/^features\/([^/]+)\//)
  if (m) return `features:${m[1]}`
  if (rel.startsWith('features/')) return 'features'
  return 'other'
}

function resolveImport(src, importerRel, spec) {
  const [path] = spec.split(/[?#]/, 1)
  let base
  if (path.startsWith('@/')) base = resolve(src, path.slice(2))
  else if (path.startsWith('/src/')) base = resolve(src, path.slice(5))
  else if (path.startsWith('.') || path.startsWith('/')) {
    base = resolve(src, dirname(importerRel), path)
  } else return null // 外部包

  // 同时覆盖目录入口和 TS 源码中使用的 .js 扩展名。
  const stem = base.replace(/\.jsx?$/, '')
  for (const ext of ['', '.ts', '.tsx', '.d.ts', '.js', '.jsx', '/index.ts', '/index.tsx']) {
    const file = stem + ext
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return relative(src, file).replaceAll('\\', '/')
    }
  }
  return null
}

// 依赖规则：importer 层 → 禁止的 importee 层集合
const FORBIDDEN = {
  types: [
    'lib',
    'stores',
    'api',
    'hooks',
    'contexts',
    'components',
    'components-ui',
    'features',
    'i18n',
  ],
  lib: ['stores', 'api', 'hooks', 'contexts', 'components', 'components-ui', 'features', 'i18n'],
  api: ['stores', 'hooks', 'contexts', 'components', 'components-ui', 'features'],
  stores: ['hooks', 'contexts', 'components', 'components-ui', 'features'],
  hooks: ['components', 'components-ui', 'features'],
  contexts: ['components', 'components-ui', 'features'],
  'components-ui': ['hooks', 'stores', 'features', 'api', 'contexts'],
  components: ['features'],
}

function baseLayer(layer) {
  if (layer === 'api/hooks') return 'api'
  if (layer.startsWith('features:')) return 'features'
  return layer
}

export function isForbidden(importerLayer, importeeLayer) {
  const target = baseLayer(importeeLayer)
  // 只有同域直连合法；无域入口也不能作为跨域跳板。
  if (importerLayer.startsWith('features:') && target === 'features') {
    return importerLayer !== importeeLayer
  }
  // api/hooks 只豁免向 stores 的边，其余出入边与 api 相同。
  if (importerLayer === 'api/hooks' && target === 'stores') return false
  return FORBIDDEN[baseLayer(importerLayer)]?.includes(target) ?? false
}

// 已登记豁免（登记时写明移除条件）
// 每条：importer 子串 + importee 子串 + 豁免标识
const EXEMPTIONS = []

function isExempt(importerRel, importeeRel) {
  return EXEMPTIONS.find(
    (e) => importerRel.includes(e.importer) && importeeRel.includes(e.importee),
  )
}

// 详情页字段元数据必须来自 registryAdapter，不能在本地维护 *_FIELDS 数组。
const SINGLE_SOURCE_FILES = new Set([
  'features/admin/driverDetail/EditConfigSection.tsx',
  'features/admin/transportDetail/EditConfigSection.tsx',
])

function definesLocalFields(node) {
  if (node.kind !== SyntaxKind.VariableDeclaration || node.name.kind !== SyntaxKind.Identifier) {
    return false
  }
  if (!node.name.text.endsWith('_FIELDS')) return false
  const type = node.type?.kind === SyntaxKind.TypeOperator ? node.type.type : node.type
  return (
    type?.kind === SyntaxKind.ArrayType ||
    (node.initializer &&
      skipOuterExpressions(node.initializer).kind === SyntaxKind.ArrayLiteralExpression)
  )
}

function main(src) {
  const violations = []
  const usedExemptions = new Set()
  const errors = []

  for (const { source, rel: importerRel } of sourceFiles(src)) {
    const importerLayer = layerOf(importerRel)
    if (importerLayer === 'app' || importerLayer === 'other') continue
    const singleSource = SINGLE_SOURCE_FILES.has(importerRel)
    let hasAdapter = false
    visit(source, (node) => {
      if (singleSource && definesLocalFields(node)) {
        errors.push(
          `${importerRel}: defines local field array ${node.name.text} (use registry adapter)`,
        )
      }
      const spec = moduleSpecifier(node, importerRel, errors)
      if (!spec) return
      if (
        singleSource &&
        spec === '@/lib/registryAdapter' &&
        node.kind === SyntaxKind.ImportDeclaration &&
        node.importClause &&
        !node.importClause.isTypeOnly
      ) {
        hasAdapter = true
      }
      const importeeRel = resolveImport(src, importerRel, spec)
      if (!importeeRel) return
      const importeeLayer = layerOf(importeeRel)
      if (!isForbidden(importerLayer, importeeLayer)) return
      const ex = isExempt(importerRel, importeeRel)
      if (ex) {
        usedExemptions.add(ex.td)
      } else {
        violations.push({ importerRel, importeeRel, importerLayer, importeeLayer, spec })
      }
    })
    if (singleSource && !hasAdapter) {
      errors.push(`${importerRel}: must import @/lib/registryAdapter (single source)`)
    }
  }

  const unusedExemptions = EXEMPTIONS.filter((e) => !usedExemptions.has(e.td))

  if (violations.length === 0 && errors.length === 0) {
    console.log(`✅ structure-lint 通过：分层依赖方向合规。`)
    if (usedExemptions.size > 0) {
      console.log(`   已登记豁免（修复后移除）：${[...usedExemptions].sort().join(', ')}`)
    }
    if (unusedExemptions.length > 0) {
      console.log(
        `   ℹ️  豁免已修复可移除：${unusedExemptions.map((e) => e.td).join(', ')}（从 EXEMPTIONS 删除以收紧门禁）`,
      )
    }
    return
  }

  console.error(
    `❌ structure-lint 失败：${violations.length} 处违规分层依赖，${errors.length} 项其他错误：`,
  )
  for (const v of violations.slice(0, 30)) {
    console.error(
      `  - ${v.importerRel} [${v.importerLayer}] → ${v.importeeRel} [${v.importeeLayer}]  (import '${v.spec}')`,
    )
  }
  if (violations.length > 30) console.error(`  ... 还有 ${violations.length - 30} 处`)
  for (const v of errors) {
    console.error(`  - ${v}`)
  }
  console.error(
    `\n修复指引：将共享逻辑下沉到更底层（lib/api/hooks/stores/components），或在 EXEMPTIONS 登记豁免。`,
  )
  process.exitCode = 1
}

runLint(import.meta, main)
