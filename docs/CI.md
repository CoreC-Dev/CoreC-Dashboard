# CI

## 工作流

- `ci.yml`：PR、手动运行、被 `deploy.yml` 调用。非主分支推送不重复运行 PR 测试；无 PR 的分支可手动运行。CI 检出本仓及固定提交的 CoreC，使用 `.nvmrc` 和 CoreC 的 `go.mod`，检查 Actions 语法、安装锁定依赖，运行 `npm run integration -- --gates`，从同一份 `dist/` 打包并验收自托管服务。
- `deploy.yml`：主分支推送或手动运行。复用 CI，仅 `main` 上传 Pages 静态包和自托管归档。部署任务依赖全部业务门禁，在发布前核对仍为 `main` 分支头，不重新安装或构建。只有部署任务持有 Pages 与 OIDC 写权限。自托管包是 Actions 产物，不会自动替换生产服务器。
- `agent.yml`：主分支推送、PR 或手动运行，独立报告 AOCI 引导与一致性结果，不修改源码或正式认知，不参与发布阻断。

## 本地复现

```bash
npm ci
npm run gates                     # 仅本仓亦可运行
npm run integration               # 要求同级 CoreC 及 Go race 环境
npm run integration -- --gates    # CI 使用，生成真实响应后跑完整门禁
npm run package:self-hosted       # 验收已经构建的 dist，不重建
npm run test:journeys             # 需要匹配的 CoreC 和 Chrome，默认使用 dist
```

- Husky `pre-commit` 与 `gates` 都复用 `npm run lint:all`，覆盖 Biome、文档、分层、代码规范、显式 any 和工具契约。提交标题由 `commit-msg` 校验，正文不能替代标题。
- `gates` 在静态检查后执行带类型检查的构建、Node 脚本测试（包括代理冒烟）和一次带覆盖率的 Vitest。覆盖率下限由 `vitest.config.ts` 定义。`npm test` 不收集覆盖率。
- `integration` 可用 `COREC_DIR` 指定对照检出，记录两仓提交，校验 MCP 工具清单及摘要，运行真实断网和重启回放，要求两阶段的响应与 UI / AI 证据用例都实际通过。除脚本列出的固定交付基线外，还校验 CoreC 导出的混合写入审计、跨驱动同名点位的快照、实时帧和移除后的对账。只验交付的运行在摘要中明确标出。单仓 `gates` 不证明跨仓兼容。
- `test:journeys` 使用本机 Chrome（可用 `CHROME_BIN` 指定可执行文件）和独立临时目录，验证全部模板的真实引擎路由、配置冲突与写盘重试、三条实时流、设备拒绝和应答丢失、切站中止、死信重发、外发取消及 YAML 草稿。测试站、拒绝或不应答写入的模拟设备和通知接收端均在回环地址；模型请求和重发请求由浏览器拦截。设置 `DASHBOARD_ARCHIVE` 可测试解包后的自托管产物。CI 对同一归档校验摘要并执行这些检查，通过后才上传。
- 对照提交由 `ci.yml` 固定，修改协议后需复核此引用和 CoreC 侧引用；对照端应已可检出。用运行摘要中的提交复现，不能用浮动分支代替。另有 CoreC 的定时任务验证两仓最新主分支。

## Agent 接入与维护

将 `scripts/agent.mjs` 要求的 AOCI 可执行文件加入 PATH 或用绝对路径设置 `AOCI_BIN`。`npm run agent:doctor` 校验 Git 根、CLI、仓库配置、MCP stdio 握手与工具发现。`node scripts/agent.mjs config` 返回本检出的 MCP 配置片段，合并到本机 `.pi/mcp.json` 的 `mcpServers`，不要覆盖其他服务或提交本机路径。重新连接后在宿主实际确认工具可见，独立握手不能证明宿主已连接。

按 `AGENTS.md` 建立上下文。最后一次业务修改和验证完成后按当前 Guide 维护索引，`npm run agent:check` 可单独验证漂移。CI 固定并核验下载摘要，分别报告接入和检查结果；接入失败时跳过的检查不是通过。Dependabot 等机器人不代写语义，维护者应在审核最终变更时交给 Agent 处理，再确认漂移报告。

自托管安装与回滚见 [工程化说明](engineering.md)。
