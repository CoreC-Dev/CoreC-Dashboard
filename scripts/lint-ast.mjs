// TypeScript 语法检查共用的 CLI 入口、文件范围和模块引用识别。
import { readdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { isStringLiteralLikeNode, SyntaxKind, skipOuterExpressions } from 'typescript/unstable/ast'
import { API } from 'typescript/unstable/sync'

// Node 24.0/24.1 没有 import.meta.main。可选参数为待检查的 src 目录。
export function runLint(meta, main) {
  if (meta.main ?? (process.argv[1] && resolve(process.argv[1]) === meta.filename)) {
    main(resolve(process.argv[2] ?? resolve(meta.dirname, '../src')))
  }
}

export function* sourceFiles(src, { includeTests = false } = {}) {
  const files = []
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() || !/\.tsx?$/.test(entry.name)) continue
    const file = resolve(entry.parentPath, entry.name)
    const rel = relative(src, file).replaceAll('\\', '/')
    const isTest = /\.(test|spec)\.tsx?$/.test(entry.name)
    if (rel.startsWith('test/') || (isTest && !includeTests)) continue
    files.push({ file, rel, isTest })
  }

  // TS 7 不再导出 createSourceFile。一次快照覆盖所有文件（含不在 tsconfig 中的文件）。
  const api = new API({ cwd: src })
  try {
    const snapshot = api.updateSnapshot({ openFiles: files.map(({ file }) => file) })
    for (const { file, rel, isTest } of files) {
      const program = snapshot.getDefaultProjectForFile(file)?.program
      const source = program?.getSourceFile(file)
      if (!source) throw new Error(`TypeScript 无法读取 ${file}`)
      const [error] = program.getSyntacticDiagnostics(file)
      if (error) throw new Error(`${rel}: TS${error.code} ${error.text}`)
      yield { source, rel, isTest }
    }
  } finally {
    api.close()
  }
}

export function visit(source, check) {
  function walk(node) {
    check(node)
    node.forEachChild(walk)
  }
  walk(source)
}

// 只从模块引用节点取值，不把注释、普通字符串或 JSX 文本当作依赖。
export function moduleSpecifier(node, rel, errors) {
  let specifier
  switch (node.kind) {
    case SyntaxKind.ImportDeclaration:
    case SyntaxKind.ExportDeclaration:
      specifier = node.moduleSpecifier
      break
    case SyntaxKind.ImportType:
      if (node.argument.kind === SyntaxKind.LiteralType) specifier = node.argument.literal
      break
    case SyntaxKind.ExternalModuleReference:
      specifier = node.expression
      break
    case SyntaxKind.CallExpression: {
      const callee = skipOuterExpressions(node.expression)
      if (
        callee.kind !== SyntaxKind.ImportKeyword &&
        !(callee.kind === SyntaxKind.Identifier && callee.text === 'require')
      ) {
        return
      }
      const arg = node.arguments[0] && skipOuterExpressions(node.arguments[0])
      if (arg && isStringLiteralLikeNode(arg)) return arg.text
      // 运行时拼接的路径无法验证分层或别名，不能静默放行。
      const { line } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart())
      errors.push(`${rel}:${line + 1} 动态导入路径无法静态检查，请使用字符串字面量`)
      return
    }
  }
  if (specifier && isStringLiteralLikeNode(specifier)) return specifier.text
}
