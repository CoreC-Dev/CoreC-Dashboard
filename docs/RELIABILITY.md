# RELIABILITY.md

## 不变量
- **交付监控**：按主路由显示注册以来各阶段的点数及有界事件，阶段有重叠。以传输返回成功为准，不把入队、连接状态或未记录丢弃当成端到端交付证明。诊断时间窗只筛选事件，不能把累计值当成时段增量。
- **写入审计**：`api`、`api-batch`、`command` 分别表示单笔 API、批量 API 和命令通道。历史与简报共用来源校验，简报不发送写入值、操作方地址或凭据。
- **点位对账**：测点页用 `(driver, device, tag)` 合并 `/tags/snapshot` 与 `/tags/stream`。只依据通过校验、范围匹配且 `complete: true` 的快照移除缺失点，保留请求期间收到的实时帧。`404`、`501` 时回退到按名称聚合的 `/tags`，提示快照不完整；其他错误或异常数据不触发清空。
- **离线缓冲**：`global.buffer.required` 需同时启用缓冲，重启后核对 `/stats` 的 `offline_buffer.required`。诊断页根据 Prometheus 状态区分已启用、未启用、初始化失败和最近写入失败。缺少状态指标或抓取失败显示未知；初始化失败时不把缺失的持久队列报告为零积压。累计写入失败与待回放批次是不同指标。
- **配置提交**：编辑底稿与 `GET /configs/raw` 的 `ETag` 绑定，完整 YAML 提交携带 `If-Match`。收到 `412` 时保留草稿，读取最新配置供对比，不自动重试。旧服务未返回版本时不能提供并发覆盖保护。
- **WebSocket**（`api/websocket.ts`）：指数退避 + 抖动 + 重连上限 + 环形缓冲限流（O(1) 零分配）+ 升级拒绝检测 + `destroy()` 清空 handler。
- **图表**：`TrafficChart`/`MemoryChart` 滑动窗口封顶（`useLiveChartStream`），unmount 清 socket。
- **批处理**：`AlertStreamProvider`（AppShell 级全局 `/logs` 订阅，供告警 feed/徽标）rAF 批告警事件 + `alertStore` events 封顶（`MAX_ALERT_EVENTS`）；`EventLogTerminal` 在诊断/配置页另开 `/logs`，定时批 flush + unmount 释放终端与 socket；`TagExplorerPage` rAF 批合并 + 趋势样本封顶（`MAX_TREND_SAMPLES`）。
- **虚拟化**：`TagExplorerPage` `@tanstack/react-virtual` + `memo` 行 + `useDeferredValue` 搜索。
- **超时与周期任务**：`apiRequest` AbortController 超时（`api/client.ts`）；`useHomepageProbe` 单请求超时 + unmount abort。周期 `setInterval` 均在 unmount 清理——首页重探（`useHomepageProbe.ts`）、连接上下文复核（`ConnectionContext.tsx`）、测点页快照对账（`TagExplorerPage.tsx`，`TAG_SNAPSHOT_POLL_MS`）。
- **有界与清理**：stores 缓冲有界；socket 随 unmount 清理；detail hook 逐个使用，不在 `.map` 内调用。
- **拆分**：`vite.config.ts` manualChunks 分包；`App.tsx` 全路由懒加载；React Query staleTime 在 `ConnectionContext` 设置，按 hook 设 refetchInterval（见 `api/hooks`）。

## 流式数据边界
缓冲、窗口、列表、快照均封顶。无界增长即缺陷。