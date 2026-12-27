# SECURITY.md

## 防护

- **路径穿越**：`server.mjs` `safeStaticPath` 做 URI 解码 + null 字节剥离 + 路径分隔符边界检查。
- **代理转发面**：`/corec-api/*` 反代到启动参数固定的 CoreC 目标（`process.argv[4] || 'http://127.0.0.1:9090'`），不接受客户端指定 host；`/corec-proxy/*`（`X-CoreC-Target` 头）与 `/corec-ws`（`target` 查询参数）转发到客户端指定的 http/https 目标。`parseTarget` 校验协议（http/https）与 hostname。
- **无 XSS sink**：无 `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function`。
- **密钥存储**：实例元数据存 localStorage（`corec_instances`）；API 密钥默认存 sessionStorage（本标签页），仅显式勾选记住密钥时写 localStorage（XSS 可读）。保存前 UI 明示明文存储；导出默认脱敏、含密钥需显式 opt-in。服务端 `GET /configs/raw` 返回明文配置，暴露面由 Bearer secret 约束。
- **Provider 密钥**：模型密钥和附加请求头默认仅存本标签页的 sessionStorage；明确勾选记住时才存 localStorage。两者均为本站脚本可读的明文。提供方按独立 ID 选择，迁移时重名不能自动选择。
- **模型请求**：向本地或外部模型发送前均核对实例连接、服务地址、模型和范围。单次授权只覆盖当前请求；任务许可有时限和次数限制，增加数据类别或工具时需重新确认。设置中可重置授权、查看或清除最近请求的元数据，不能撤回已发数据。浏览器记录并非服务端审计。
- **出站请求**：只向配置的 HTTP(S) 模型地址拼接 `/chat/completions`，不携带浏览器凭据、不跟随跳转。基础地址不得包含内嵌凭据、查询或片段；请求正文检查已知凭据及敏感格式。不要在消息或地址里填写密钥。
- **控制与授权**：写类工具（`write_tag`/`pause_driver`/`resume_driver`/`ack_alert`）须同时开启内存中的总开关和当前连接许可，重连后需重新授权。外发许可不授予控制权限。控制前独立确认并复核对象、状态或写入版本。暂停和告警确认的复核是客户端检查，并非服务端原子锁。
- **回执**：一次控制提议结束本轮，不继续向模型发送控制结果。停止回答不撤回已发送的指令；未发送、明确拒绝、结果未知和已确认分开显示。结果未知先核对历史和现场，不自动重发；请求编号只用于关联，驱动确认不代表现场回读。
- **助手权限面**：助手只经既有 REST，权限边界为调用方持有的 CoreC API secret。
- **依赖完整性**：`package-lock.json` 锁定官方 registry 完整性哈希；`npm audit` 需 `--registry=https://registry.npmjs.org`。
- **安全响应头**：`server.mjs` `serveStatic` 加 `X-Content-Type-Options: nosniff` / `Referrer-Policy: strict-origin-when-cross-origin` / `X-Frame-Options: DENY` / `Content-Security-Policy: frame-ancestors 'none'` / `Permissions-Policy`。页面通过 `worker-src 'self' blob:` 加载自托管 Monaco 的工作线程；`script-src` 仅允许同源脚本和固定哈希的主题引导。独立静态托管时需由宿主配置防嵌入响应头。HSTS 未加。
- **dompurify**：`package.json` `overrides` 强制经 `monaco-editor` 传递的 dompurify 至安全版；Monaco 资源自托管。
- **ErrorBoundary**：仅 DEV 输出完整 error 对象与 componentStack，生产日志脱敏（`src/components/ErrorBoundary.tsx`）。
- **访问边界**：Dashboard 不提供用户登录；动态代理能从服务所在网络访问客户端指定的上游。不要把自托管服务作为未认证的公网代理。通过 `DASHBOARD_HOST=127.0.0.1` 限制监听，入口网关对页面、API 和 WebSocket 统一认证并终止 TLS，限制代理进程的出站目标。Pages 仅提供静态站点，生产直连使用 HTTPS/WSS。

## 报告

安全问题请开私有 advisory（GitHub Security Advisories）或直接联系维护者，勿在公开 issue 描述可利用细节。
