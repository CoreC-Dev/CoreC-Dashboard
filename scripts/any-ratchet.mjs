#!/usr/bin/env node
// biome noExplicitAny=error 的二级守卫：只统计显式 any 类型，不计同名标识符和文本。
// 用法：node scripts/any-ratchet.mjs [src]

import { SyntaxKind } from 'typescript/unstable/ast'
import { runLint, sourceFiles, visit } from './lint-ast.mjs'

const BASELINE = 0

function main(src) {
  let count = 0
  const hits = []
  for (const { source, rel } of sourceFiles(src)) {
    visit(source, (node) => {
      if (node.kind !== SyntaxKind.AnyKeyword) return
      count++
      if (hits.length < 10) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart())
        hits.push(`${rel}:${line + 1}:${character + 1}`)
      }
    })
  }

  if (count <= BASELINE) {
    console.log(`✅ any-ratchet 通过：${count} 处 any ≤ 基线 ${BASELINE}`)
    return
  }
  console.error(
    `❌ any-ratchet 失败：${count} 处 any > 基线 ${BASELINE}（新增 ${count - BASELINE} 处 explicit any）`,
  )
  console.error('  示例：')
  for (const h of hits) console.error(`    - ${h}`)
  console.error('  修复：用具体类型替换 any。')
  process.exitCode = 1
}

runLint(import.meta, main)
