#!/usr/bin/env node
// custom-lint.mjs —— 自定义代码规范 linter（文件大小/console.log/相对导入）
// 用法：node scripts/custom-lint.mjs [src]

import { isStringLiteralLikeNode, SyntaxKind, skipOuterExpressions } from 'typescript/unstable/ast'
import { moduleSpecifier, runLint, sourceFiles, visit } from './lint-ast.mjs'

const MAX_LINES = 500

// 已登记豁免：超标文件须写明理由并钉版尺寸；拆分达标后从本表删除以收紧门禁。
const SIZE_EXEMPTIONS = []
const exemptSet = new Set(SIZE_EXEMPTIONS.map((e) => e.file))

function memberName(node) {
  if (node.kind === SyntaxKind.PropertyAccessExpression) return node.name.text
  if (node.kind === SyntaxKind.ElementAccessExpression) {
    const key = skipOuterExpressions(node.argumentExpression)
    if (isStringLiteralLikeNode(key)) return key.text
  }
}

function isConsoleLog(node) {
  if (node.kind !== SyntaxKind.CallExpression) return false
  const callee = skipOuterExpressions(node.expression)
  if (memberName(callee) !== 'log') return false
  const receiver = skipOuterExpressions(callee.expression)
  return (
    (receiver.kind === SyntaxKind.Identifier && receiver.text === 'console') ||
    memberName(receiver) === 'console'
  )
}

function main(src) {
  const errors = []
  const usedExemptions = new Set()

  for (const { source, rel, isTest } of sourceFiles(src, { includeTests: true })) {
    // 大小和 console.log 只检查生产代码；相对导入同时检查 .test/.spec 文件。
    if (!isTest) {
      const lines = source.text.split('\n').length
      if (lines > MAX_LINES) {
        if (exemptSet.has(rel)) {
          usedExemptions.add(rel)
        } else {
          errors.push(
            `${rel} ${lines} 行 > ${MAX_LINES}（God 文件；拆分为更小模块或在 SIZE_EXEMPTIONS 登记）`,
          )
        }
      }
    }

    let logs = 0
    const relatives = []
    visit(source, (node) => {
      if (!isTest && isConsoleLog(node)) logs++
      const spec = moduleSpecifier(node, rel, errors)
      if (spec && /^\.\.?(?:\/|$)/.test(spec)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart())
        relatives.push(`${rel}:${line + 1} ${spec}`)
      }
    })
    if (logs) {
      errors.push(`${rel} 含 ${logs} 处 console.log（生产代码禁用；用 console.warn/error 或移除）`)
    }
    if (relatives.length) {
      errors.push(
        `${rel} 含 ${relatives.length} 处相对导入（统一用 @/ 别名）：${relatives.join(', ')}`,
      )
    }
  }

  const unusedExemptions = SIZE_EXEMPTIONS.filter((e) => !usedExemptions.has(e.file))
  if (errors.length === 0) {
    console.log(`✅ custom-lint 通过：无超标文件、无 console.log、无相对导入。`)
    if (usedExemptions.size > 0) {
      console.log(`   已登记大小豁免（拆分后移除）：${usedExemptions.size} 个文件`)
    }
    if (unusedExemptions.length > 0) {
      console.log(`   ℹ️  豁免已修复可移除：${unusedExemptions.map((e) => e.file).join(', ')}`)
    }
    return
  }
  console.error(`❌ custom-lint 失败（${errors.length} 项）：`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exitCode = 1
}

runLint(import.meta, main)
