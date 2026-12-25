# engineering.md

## 环境要求
- Node.js ≥ 24（`package.json` engines；`.nvmrc` 钉 24，CI 经 `node-version-file` 使用）
- npm

## 开发
```bash
npm ci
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
npm test                  # Vitest + Node 脚本与代理冒烟
npm run test:coverage     # Vitest 覆盖率门禁（v8 provider）
npm run gates             # 静态检查、构建、Node 回归和覆盖率
```
- 配置：`vitest.config.ts`（jsdom + `src/test/setup.ts` + v8 coverage）。

### 跨仓交付演练

在 Dashboard 根目录运行，要求同级有 CoreC 源码及其 Go 测试环境：

```bash
npm run integration              # 工具契约 + 跨仓演练
npm run integration -- --gates    # CI 使用，包含完整前端门禁
```

Go 测试核对 Modbus 序号、MQTT 确认、HTTP 备用接收与磁盘回放。前端读取故障和重启回放两组真实响应，检查传输卡片、诊断请求中的证据和引用；模型响应由测试替身提供。`integration` 设置临时 `COREC_DELIVERY_FIXTURES` 并核对测试结果；单仓运行 Vitest 未设置时跳过这组用例。

## Lint / 格式化
```bash
npm run lint      # biome check src scripts server.mjs vite.config.ts
npm run lint:all  # biome + docs/structure/custom/any + 工具契约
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
- **GitHub Pages 静态 SPA**：门禁、构建及产物验收通过后部署同一份 `dist/`。自定义域由 `public/CNAME` 指定，须在 Pages 设置中配置证书并启用强制 HTTPS。Pages 不运行 `server.mjs`，浏览器直连时使用 HTTPS/WSS，CoreC 配置明确的 CORS 来源。仅支持 HTTP 的内网设备应使用自托管代理，不要降级管理页面。
- **自托管**：入口网关统一做访问控制、TLS 和 WebSocket Upgrade。`server.mjs` 未设置 `DASHBOARD_HOST` 时监听所有 IPv4 地址；同机网关使用 `127.0.0.1`。动态代理应限制出站网络，见 [安全说明](SECURITY.md)。

### 自托管升级与回滚

使用成功主分支运行的 `corec-dashboard-<提交>` 产物，解开 Actions 外层归档，保留其中的 `.tar.gz` 和 `.sha256`。也可在干净检出执行 `npm run gates && npm run package:self-hosted`，从 `release/` 取得本地包；含 `-dirty` 的包不用于生产。运行时只需兼容的 Node，无需安装 npm 依赖。

在可信来源核对运行和提交后，进入包含包和校验清单的目录。以下示例假定安装目录由部署用户管理、`REV` 已设为目标完整提交号：

```bash
set -eu
name="corec-dashboard-${REV:?set the expected revision}"
sha256sum --check --strict "$name.tar.gz.sha256"
mkdir -p /opt/dashboard/releases
release="/opt/dashboard/releases/$REV"
mkdir "$release"
tar -xzf "$name.tar.gz" -C "$release"
test "$(head -n 1 "$release/REVISION")" = "$REV"
cd "$release"
DASHBOARD_HOST=127.0.0.1 node server.mjs 8081 dist https://corec.example.org
```

由进程管理器在备用端口保持新实例，旧实例继续提供服务。在另一终端请求 `curl -fsS http://127.0.0.1:8081/healthz/ready`，核对 `status=ready` 和 `revision`。此探针只检查本机 SPA 入口可读且非空，不代表 CoreC 已就绪。再检查 `/corec-api/healthz/ready`、静态资源和网关的 WebSocket 升级。全部符合预期后切换网关上游；失败则保持或切回旧端口并停止新实例。归档、旧进程和原配置保留至验收结束。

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
