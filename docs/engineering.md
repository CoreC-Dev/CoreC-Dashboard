# engineering.md

## 环境要求
- Node.js ≥ 24（`package.json` engines；`.nvmrc` 钉 24，CI 经 `node-version-file` 使用）
- npm

## 开发
```bash
npm install
npm run dev      # Vite dev server（HMR）
```
路径别名 `@` → `src/`（`vite.config.ts` resolve.alias + `tsconfig.app.json` paths）。i18n 资源在 `src/i18n/`。

## 构建
```bash
npm run build    # tsc -b && vite build → dist/
```
`vite.config.ts` 已配 manualChunks 按 vendor 库分包（清单见 vite.config.ts）+ 全路由懒加载。

## 测试
```bash
npm test                  # vitest run + server 冒烟（node --test scripts/server-smoke.test.mjs）
npm run test:coverage     # 覆盖率门禁（v8 provider）
```
- 配置：`vitest.config.ts`（jsdom + `src/test/setup.ts` + v8 coverage）。

### 跨仓交付演练

在 Dashboard 根目录运行，要求同级有 CoreC 源码及其 Go 测试环境：

```bash
export COREC_DELIVERY_FIXTURES="$(mktemp -d)"
(cd ../CoreC && go test -race ./e2e -run '^TestE2E_OutageReplay$' -count=1 -timeout=90s) && \
  npx vitest run src/delivery.integration.test.tsx
unset COREC_DELIVERY_FIXTURES
```

Go 测试核对 Modbus 序号、MQTT 确认、HTTP 备用接收与磁盘回放。前端读取故障和重启回放两组真实响应，检查传输卡片、诊断请求中的证据和引用；模型响应由测试替身提供。未设置环境变量时跳过这组跨仓用例。

## Lint / 格式化
```bash
npm run lint      # biome check src scripts server.mjs vite.config.ts
npm run lint:all  # biome + docs/structure/custom/any 四项自定义检查
```
`biome.json`：`noExplicitAny` 为 error；any 基线由 `npm run any:ratchet` 维护。

## 生产运行
```bash
npm run build
node server.mjs <port> <dist-dir> <corec-url>
# 默认：node server.mjs 8080 dist http://127.0.0.1:9090
```
`server.mjs`：静态托管 `dist/`（含 SPA fallback 与路径穿越防护）+ 双路反代——`/corec-api/*` → 固定 CoreC 目标、`/corec-proxy/*`（`X-CoreC-Target` 头）与 `/corec-ws` → 按实例动态代理；转发 WebSocket upgrade；安全响应头。

支持 HTTP/HTTPS 上游及对应的 WS/WSS 升级，使用 Node 默认的证书验证。私有 CA 通过 `NODE_EXTRA_CA_CERTS` 在启动前配置。开发服务器的固定上游可用 `COREC_TARGET` 指定；生产服务器使用命令行参数。代理须保留 `ETag` 和 `If-Match`，以防基于旧配置的提交覆盖新修改。

## 部署
- **GitHub Pages 静态 SPA**（`deploy.yml`：push `main` → 复用 `ci.yml` 全门禁 → build → deploy-pages；自定义域走 HTTP + `public/CNAME`）：无 server.mjs，启动探测 `/corec-proxy/` 404 → **直连模式**，浏览器直接 fetch 远程 CoreC（CSP `connect-src *`）。
- **server.mjs 自托管**：同源代理形态，浏览器只访问单端口（见上节"生产运行"）。

## 调试
- 连接问题：看实例卡片/连接横幅的探测状态（unauthorized/unreachable 区分）+ CoreC 后端可达性。
- WS 不连：`api/websocket.ts` 退避/重连上限；检查 token + CoreC WS 端点 + 防火墙。
- 配置不生效：`configStore` working/saved/dirty 状态 + `configSchema.validateConfig` 错误路径。
- 生产空白页：检查 Monaco 自托管资源（`dist/monaco/min/vs` 是否随构建产出）+ CSP 控制台违规。

## 排障清单
| 症状 | 先查 |
|---|---|
| 实例连不上 | ConnectionContext 探测 + CoreC `/` 可达 + Bearer 密钥 |
| Config Center 空白 | Monaco 加载（网络/CSP）+ `useConfigCenter` |
| WS 数据不更新 | `CoreCWebSocket` 状态 + 限流是否丢消息 + 重连是否到上限 |
| 配置 apply 失败 | `validateFullConfig` 错误 + `updateConfig.mutate` onError |
| 导出文件无密钥 | 默认脱敏；需含密钥则勾选 opt-in |
