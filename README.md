# dsh-compaction-warm-cache

面向 DeepSeek Harness（DSH）`0.3.x` 的 Host-only 插件：让 `dsh-compaction-basic` 的上下文压缩摘要调用沿用会话路由请求的 `reasoningEffort` / `temperature`，减少因请求参数不一致导致的前缀缓存失效。插件只处理这两个标量控制字段，不改变摘要预算、消息或工具。

## 它解决什么问题

DSH 0.3 的 `dsh-compaction-basic` 会重放被压缩区间的对话前缀（系统提示、工具、消息）并在末尾追加压缩指令，以复用 provider 的前缀缓存。但它组装摘要请求时只从会话路由头取 `provider` / `model`，没有带上会话的 `reasoningEffort` / `temperature`，并使用摘要器自己的 `maxTokens` 预算。

当 provider 按请求参数（尤其是思考强度）区分缓存，或网关在缺少思考强度时改写请求（例如自动追加工具定义）时，重放的整段前缀可能无法复用。插件补齐这两个标量字段，不修改 `messages`、`tools`、`toolHistory`、`maxTokens`、`sessionId`、`provider`、`model`、`purpose`，也不修改普通对话请求。

## 行为

插件挂一个 `llm/stream` waterfall 监听器，只处理调用方打了 `purpose: 'compaction'` 标签的请求：

1. 通过 `ctx.sessions.get(options.sessionId)` 读取当前 live session 的最新路由头；
2. 仅当摘要请求的 `provider` / `model` 与该路由头的 `config.provider` / `config.model` 一致时使用它；不一致时（例如模型切换请求失败后，摘要仍发给上一路由），从会话历史中向前查找同一 `provider` / `model` 的最近 `request/header`，找不到则保持原样；
3. 若摘要请求未设置 `reasoningEffort`（且路由头未把它标记为适配器默认值）或未设置 `temperature`，则从对应路由头复制；
4. 摘要预算 `maxTokens` 由 DSH 摘要器管理，可在 `dsh-compaction-basic` 配置中按模型调整，本插件不覆盖；
5. 缺失会话/路由头、找不到同路由历史、冻结对象或任何内部异常都原样调用 `next()` 一次，不阻断模型调用。

由于 Cordis 的 waterfall `next()` 不接受替换参数，后续链继续使用原 `options` 对象，插件必须原地修改；DSH 0.3 的摘要器用可变对象字面量构造该请求。插件只在最新路由头不匹配时查找会话历史的 `request/header` 事件，不扫描历史消息，不写文件、不建存储、不发额外网络请求，也不输出常规日志。

## 安装

发布到 npm 前，可在 profile 的 `package.json` 加 `link:` 依赖并把包名加入 `dsh.profile.bundles`，然后重启 DSH；发布后可通过插件市场或固定到完整 commit 的 Git spec 安装。插件无需配置。

## 开发与检查

```bash
npm run check   # manifest / 发布文件 / locale / 图标 / patch / Host-only 约束
npm test        # 离线 node:test，不接触真实会话或 profile
```

发布由 `vX.Y.Z` tag 触发 `.github/workflows/publish.yml`：tag 必须与 `package.json` 的 `version` 一致，CI 运行检查与测试后走 npm trusted publishing（OIDC + provenance）。

## 验证范围

`npm run check` 与 `npm test` 覆盖：同路由字段继承（含温度 `0`）、非压缩请求不读取会话、路由不一致不继承、同路由历史回退、已有字段与 `adapterDefaults.reasoningEffort` 不覆盖、请求完整性、冻结/缺失/异常放行，以及 `next()` 恰好调用一次。真实 DSH 会话压缩的在线缓存命中验证需要在 profile 安装并重启后观察实际请求，本仓库不自动执行；插件不保证 provider 缓存命中，只让关键请求参数与会话路由一致。

## License

[MIT](LICENSE)
