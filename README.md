# dsh-compaction-warm-cache

面向 DeepSeek Harness（DSH）`0.3.x` 的 Host-only 插件：让 `dsh-compaction-basic` 的上下文压缩摘要调用沿用会话路由请求的 `reasoningEffort` / `temperature`，减少因请求参数不一致导致的前缀缓存失效。插件只处理这两个标量控制字段，不改变摘要预算、消息或工具。

**`0.1.2` 更新**：改用 `session.readEvents()` 回溯历史路由头，两个参数都已设置时跳过会话读取。读取或写入失败时仅记录失败阶段和错误类别，下游异常原样传递，不重试。

## 它解决什么问题

DSH 0.3 的 `dsh-compaction-basic` 会重放被压缩区间的对话前缀（系统提示、工具、消息）并在末尾追加压缩指令，以复用 provider 的前缀缓存。它选定摘要的 `provider` / `model` 后，使用摘要器自己的 `maxTokens` 预算，不会自动带上会话的 `reasoningEffort` / `temperature`。

当 provider 按请求参数（尤其是思考强度）区分缓存，或网关在缺少思考强度时改写请求（例如自动追加工具定义）时，重放的整段前缀可能无法复用。插件补齐这两个标量字段，不修改 `messages`、`tools`、`toolHistory`、`maxTokens`、`sessionId`、`provider`、`model`、`purpose`，也不修改普通对话请求。

## 行为

插件挂一个 `llm/stream` waterfall 监听器，只处理调用方打了 `purpose: 'compaction'` 标签的请求：

1. 摘要请求已有 `reasoningEffort` 和 `temperature` 时直接放行，不读取会话；否则通过 `ctx.sessions.get(options.sessionId)` 获取当前会话的最新路由头；
2. 优先使用与摘要 `provider` / `model` 一致的最新路由头。最新路由头缺失或不匹配时，通过 `session.readEvents()` 回溯最近一条匹配的 `request/header`，找不到则保持原样；
3. 只补齐缺失的字段，原样继承会话显式设置的 `reasoningEffort` 和 `temperature`。适配器默认的思考强度仍由适配器决定；插件不查询模型能力，也不转换档位；
4. 摘要预算 `maxTokens` 由 DSH 摘要器管理，可在 `dsh-compaction-basic` 配置中按模型调整，本插件不覆盖；
5. 找不到会话或匹配的路由头、请求被冻结、插件内部出错时，仍调用 `next()` 一次。下游错误原样传递，不重试。

Cordis 的 `next()` 不接受替换参数，插件在 DSH 摘要器创建的原 `options` 对象上补齐字段。不写文件、不建存储、不发额外网络请求，也不输出常规日志。意外读取或写入失败时，`ctx.logger.warn` 只记录失败阶段和固定的错误类别，不记录异常原文或会话内容。

## 安装

发布到 npm 前，可在 profile 的 `package.json` 加 `link:` 依赖并把包名加入 `dsh.profile.bundles`，然后重启 DSH；发布后可通过插件市场或固定到完整 commit 的 Git spec 安装。插件无需配置。

## 开发与检查

```bash
npm run check   # manifest / locale JSON / 图标与 patch / 发布文件 / Host-only 约束
npm test        # 离线 node:test，不接触真实会话或 profile
```

发布由 `vX.Y.Z` tag 触发 `.github/workflows/publish.yml`：tag 必须与 `package.json` 的 `version` 一致，CI 运行检查与测试后走 npm trusted publishing（OIDC + provenance）。

## 验证范围

离线测试覆盖原值继承（含自定义思考档位和温度 `0`）、已有字段与适配器默认值、跳过无须读取的会话、历史路由匹配、请求完整性、异常放行、日志脱敏和下游错误不重试。真实缓存命中需在安装并重启 DSH 后观察实际请求；插件不保证 provider 缓存命中。

## License

[MIT](LICENSE)
