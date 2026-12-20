# dsh-compaction-warm-cache

面向 DeepSeek Harness（DSH）`0.3.x` 的 Host-only 插件：让 `dsh-compaction-basic` 的**上下文压缩摘要调用**沿用当前会话最近一次路由请求的 `reasoningEffort` / `temperature`（并可选对齐 `maxTokens`），使 provider 的前缀缓存继续命中，而不是在每次压缩时把整段回放的历史按未缓存价重算一遍。

## 它解决什么问题

DSH 0.3 的 `dsh-compaction-basic` 会重放被压缩区间的对话前缀（系统提示、工具、消息）并在末尾追加一条压缩指令，本意就是复用 provider 的 warm prefix cache。但它组装摘要请求时只从会话路由头里取了 `provider` / `model`，请求信封缺少：

- 会话当前档位的 `reasoningEffort`（缺省后由适配器回落默认或完全不发送）；
- 会话路由上的 `temperature`；
- 摘要器强制使用自己的压缩预算 `maxTokens`（默认 `65536`），可能与路由请求的输出上限不同。

当 provider 的前缀缓存按请求信封（尤其思考档位）分桶时，档位一旦分叉，整段回放前缀都会 miss。某些网关在缺少 `reasoning.effort` 时还会改写请求——例如 CLIProxyAPI 的 Codex executor 对 `gpt-6*` 请求自动追加 `image_generation` 工具，使 `tools` 数组变化，同样会从工具定义处开始清空缓存。

本插件只补这些标量控制参数，不改消息、工具、`toolHistory`、`sessionId`、`provider`、`model` 或 `purpose`。

## 行为

插件在 Host 侧挂一个 `llm/stream` waterfall 监听器，只处理调用方自己打了 `purpose: 'compaction'` 标签的请求：

1. 用 `options.sessionId` 取当前 live session 的 `requestHeader()`；
2. 只有当会话最近一次路由的 `config.provider` / `config.model` 与摘要请求的 `provider` / `model` 完全一致时才对齐（显式指定不同摘要模型的路由保持原样）；
3. 对 `mirror` 列出的字段（默认 `reasoningEffort`、`temperature`）：仅当摘要请求未设置该字段、且会话头 `adapterDefaults` 未把它标记为适配器默认物化时，从 `config` 复制；
4. `maxTokens` 对齐默认关闭；仅在显式设置 `alignMaxTokens: true` 时，才把摘要请求的 `maxTokens` 覆盖为路由头中的正整数 `maxTokens`（即使该值被标记为适配器默认）。默认关闭是为了避免路由上限较小时把摘要预算压小，恢复高思考强度后隐藏推理 token 也计入 `maxTokens`，可能造成摘要截断；主流 provider 的前缀缓存通常不把 `max_output_tokens` 计入缓存 key；
5. 所有其他请求、缺失会话/路由头、被冻结的对象、任何内部异常都原样 `return next()`，绝不阻断模型调用，也不会尝试修改普通对话请求。

有一点实现约束：Cordis 的 waterfall `next()` 不接受新参数，后续链继续使用原来的 `options` 对象，因此对齐必须**原地修改** `options`。DSH 0.3 的摘要器用普通可变对象字面量构造该请求，所以可以安全写入；如果未来版本把它冻结，本插件会直接放行，不改语义。普通对话请求走的是 prepared call 且配置会做一致性校验，本插件永远不会碰它们。

因此本插件保证的是**回放前缀与关键标量字段一致**，不是整个请求信封逐字节相等：末尾仍会追加压缩指令，`purpose` 为 `'compaction'`（可能被自定义 `prepareHeaders` 观察到），路由头没有 `maxTokens` 或未开启 `alignMaxTokens` 时摘要上限仍保留摘要器预算。路由对齐只读取 live session 的**最新** `requestHeader()`，显式不同摘要路由或模型切换/溢出恢复时摘要路由与最新路由不一致的情形会按设计跳过，不扫描历史路由头。

## 配置

所有项都可选，默认值如下：

```yaml
- id: compaction-warm-cache
  name: dsh-compaction-warm-cache
  config:
    enabled: true          # 总开关；只在显式 false 时关闭
    log: true              # 每次实际对齐写一条 info 日志；只在显式 false 时关闭
    mirror:                # 未设置且非 adapterDefaults 时从路由头复制的标量字段
      - reasoningEffort
      - temperature
    alignMaxTokens: false  # 可选：将摘要请求 maxTokens 对齐为路由头的正整数 maxTokens；默认关闭以免压缩截断
```

- `mirror` 只接受 `reasoningEffort` 和 `temperature`，其他名字会被忽略，配置无法借此复制 `provider` / `model` / `messages` / `tools` / `sessionId` / `purpose`。显式给空数组表示不复制标量字段；此时只有显式开启 `alignMaxTokens` 才会对齐上限，否则完全不做。
- `adapterDefaults.reasoningEffort: true` 表示普通请求的档位也是适配器默认值，默认调用会重新物化出同一个值，因此不会显式复制；`maxTokens` 在显式开启对齐时不遵守这条跳过规则，原因见上。
- 只有当网关把 `maxTokens` 纳入缓存 key 或需要完全一致的请求信封时，才建议开启 `alignMaxTokens`，并确认路由上限不会低于压缩摘要所需预算。
- 插件不写任何文件、不建存储、不发送额外网络请求，也不修改 Session 日志。

## 安装与开发

发布到 npm 前，可在 profile 的 `package.json` 加 `link:` 依赖并把包名加入 `dsh.profile.bundles`，然后重启 DSH；发布后可通过插件市场或固定到完整 commit 的 Git spec 安装。

```bash
npm run check   # manifest / locale / 图标 / patch / 文档 / 语法
npm test        # 离线 node:test，不接触真实会话或 profile
```

发布流程沿用同类项目的 tag 驱动方式：`vX.Y.Z` tag 必须与 `package.json` 的 `version` 一致，由 `.github/workflows/publish.yml` 走 npm trusted publishing（OIDC + provenance）。

## 验证范围

`npm run check` 与 `npm test` 覆盖：配置归一化、只读路由头查找、字段白名单与 `adapterDefaults` 规则、路由不匹配跳过、`maxTokens` 默认不改与显式开启后的合法值校验、普通/冻结请求不被修改、`next()` 恰好调用一次、异常与日志故障 fail-open、`ctx.sessions` / `ctx.get('sessions')` 两种服务访问方式。真实 DSH Web 会话压缩的在线缓存命中验证尚未在本仓库自动执行；安装到 profile 后需用一次真实压缩请求确认上游请求已恢复关键字段（如 `reasoning.effort`）且 `tools` 与前缀内容未变。

## 文档

当前状态、架构、模块与代码约束见 [docs/README.md](docs/README.md)；流程划分、问题桶与两问约定见 [docs/project.md](docs/project.md#flows-and-issue-bucket)。本地 profile 细节和跨项目维护约定留在被忽略的 `AGENTS.md` 与 `.local/`。

## License

[MIT](LICENSE)
