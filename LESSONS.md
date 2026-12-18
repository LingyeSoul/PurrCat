# PurrCat 历史缺陷

改动前按受影响的入口查阅。每项保留触发条件、遗漏原因、用户可见结果和能捕获它的测试。复发时更新原条目，记录独立复现日期和新证据。涉及闪退、越权或数据损坏的规则立即写入开发规范。其余同因问题在三个不同日期复发时也写入规范。

每节的 JVM 和设备行列出相对 `com.galiais.agent` 和 `com.galiais.agent.acceptance` 的测试方法。Node 行列出脚本路径，Python 行列出维护工具测试类和方法。设备行只代表必须验收的入口。

## 自定义服务商仅启用 max 档位时会话 UI 显示多档且缺少 Max

2026-12-18 复现。Pi 网关会话新建时 Hub 把 Pi RPC 的网关模型线名 `galiais/<model>` 直接写入会话状态，未映射回应用侧模型 ID；同时 `CustomProvider` 的 `modelEfforts`/`modelMap` 查询只做大小写敏感的精确键匹配，不识别网关前缀、通配符别名或反向别名。供应商仅配置 `max` 时，会话 UI 的模型 ID 无法命中显式档位，退回 Agent 上报的 `off/low/medium/high/xhigh` 或协议默认 `low/medium/high/xhigh`，出现多个档位、最高档为“极高”且没有 Max。旧测试只覆盖无前缀模型 ID 和 Pi 模型配置落盘，没有覆盖会话状态模型 ID 的往返和会话 UI 档位选择。

Pi RPC 在网关模式下统一暴露应用侧模型 ID，Agent Hub 对 Pi 的模型、配置项和会话读取使用网关前缀双向映射；`CustomProvider` 对网关前缀、别名映射（含通配符与大小写）、反向别名统一解析显式模型能力，会话 UI 档位计算改为共用纯函数。回归覆盖显式 max 下各引擎会话 UI 排除 Agent 多档上报、无显式配置时的原有回退、前缀/别名/通配符/大小写模型 ID，以及 Pi 网关 RPC 模型 ID。

- JVM `ProviderModelEffortsTest.gatewayPrefixedModelIdsKeepExplicitMaxEffort` `ProviderModelEffortsTest.explicitEffortsResolveMappedAliasesCaseAndWildcards` `ProviderModelEffortsTest.sessionUiShowsOnlyExplicitMaxInsteadOfAgentReportedTiers`
- Node `tools/test-pi-rpc-driver.mjs`

## 容器时区补丁未生效且失败时假报同步

2026-12-16 检查 ffebcc0 与当前容器复现。提交只新增 runtime/prepare-timezone.sh，未登记到 runtime/components.json 的 runtimeFiles，装配与启动脚本都没有调用；离线安装工具包与基础 rootfs 也没有 tzdata，脚本只能输出主机时区后退出 0。失败路径仍把主机时区写到 stdout，警告却声称回退 UTC；has_zone 用 -L 把悬空符号链接视为存在，zoneinfo 为悬空链接时同样假报成功。旧测试未覆盖清单注册、装配调用和失败分支。

脚本加入运行时清单，分别在 Root/PRoot 装配的安装工具解包后和每次启动前执行；arm64 离线安装工具包固定并携带 tzdata，同时更新因软件源漂移失效的 libicu74 固定版本和工具包摘要。脚本改用 -f 校验时区文件，悬空 zone 先清理再复制，拒绝悬空 zoneinfo 链接；写入采用临时文件原子替换，失败时实际清理 localtime 并记录 UTC，stdout 只输出实际生效时区。回归覆盖正常同步、主机时区切换、无时区库、悬空 zone/zoneinfo 链接和有效链接。

- Node `tools/self-test.mjs`

## Kimi Code 与 MiniMax Code 登录态和套餐额度缺失

2026-12-15 对照真实 CLI 凭据目录结构复现。MiniMax Code 的登录态保存在 `~/.minimax/auth/<buildEnv>/<region>/mcode-public/auth.json`、`auth-state.json` 与 `preferences/mcode-region.json`，旧实现只扫描猜测的 `local-runtime.auth.json` 与 `cli-auth`，登录后始终显示未登录；两个新 Agent 也没有接入额度刷新，5 小时与 7 天套餐窗口、重置时间和套餐过期时间不可见。旧测试固化了错误的文件布局，没有覆盖真实凭据结构和官方额度接口。

MiniMax 登录态按真实目录与区域偏好读取并兼容旧路径，Kimi 读取凭证有效期与区域配置；两者按官方接口解析 5 小时、7 天、月度或视频窗口、重置时间和套餐过期时间，配额缓存按凭据哈希隔离且不输出密钥。Android 认证卡、Agent 额度卡、用量中心和会话用量面板展示窗口、重置与过期时间，账号池操作只对支持的 Agent 显示。回归覆盖真实目录登录态、配额刷新、请求签名、凭据脱敏和窗口渲染。

2026-12-16 对照 Kimi CLI 2.10 凭据文件与 JWT 声明复现。Kimi 凭据的 `expires_at`/`expires_in` 记录 15 分钟 access token 有效期，登录会话由 30 天 refresh token 维持并由 CLI 自动刷新；旧实现把 access token 过期时间显示为登录信息有效期并据此标记过期，登录后立即显示有效期很短或已过期。Kimi 认证状态改为优先读取 access/refresh JWT 的 `exp` 并取较晚者，refresh token 仍有效时不再标记登录过期；凭据缺少 JWT 声明时保留 `expires_at` 兼容。回归覆盖 access 已过期但 refresh 有效与两者都过期两种输入。

2026-12-16 复查 Kimi 官方订阅用量时再次独立复现：真实凭据的 access token 已过期，直接 `GET https://api.kimi.com/coding/v1/usages` 返回 HTTP 401 `invalid_authentication_error`，而 refresh token 仍有效；旧 `fetchKimiQuota` 从不按 CLI 的 `POST ${oauthHost}/api/oauth/token` 表单协议刷新，也未在 401 时强制刷新重试，导致官方套餐窗口始终为空并退回「仅显示本地用量」。同时旧解析只认已归一化的 `boosterWallet.balanceCents/totalCents`，与 CLI 真实返回的 `balance.{type,amount,amountLeft}`（微美分除以 1e6）及 `monthlyChargeLimit/monthlyUsed` 不兼容；Android 各处额度窗口只显示裸 `formattedPercent()`，没有同时显示已用和剩余。修复为凭据刷新使用官方 client_id 与设备头、`oauth/<storageName>.lock` 互斥、同进程去重、0600 临时文件原子写回并在失败时保留原凭据，主动刷新或 401 重试后回填新凭据哈希；解析兼容原始与归一化钱包；所有额度窗口统一显示「已用 X% · 剩余 Y%」，重置时间独立成行以适配窄屏与大字号。回归覆盖过期后主动刷新、401 强刷重试、轮换写回权限、刷新失败保护、原始钱包解析及 UI 展示。

- JVM `PiAndUniversalParityTest.subscriptionQuotaWindowsExposeUsageResetAndExpiry` `AgentProtocolAdaptationTest.rateLimitSummaryFormatsUsedAndRemainingPercent` `ChatInteractionSuiteTest.quotaWindowsRenderUsedAndRemainingAcrossSurfaces`
- Node `tools/test-agent-hub-configure.mjs`

## MiniMax Code 登录信息有效期显示为 12 小时 access token

2026-12-17 对照本机 MiniMax Code 0.8.8 CLI 与真实凭据复现。`~/.minimax/auth/prod/cn/mcode-public/auth.json` 与 `auth-state.json` 的 `expiresAtMs` 记录约 12 小时 access token 有效期；CLI 在 access token 到期前或收到 401 时向 `https://account.minimax.cn/oauth2/token`（国际区为 `account.minimax.io`，`client_id=mcode-public`、`scope=agent.default`、`audience=agent-backend`）提交 refresh token 自动轮换，登录会话由 refresh token 维持，凭据中没有 refresh token 过期时间。旧实现把 access token 过期时间当作登录有效期展示并据此标记过期，登录约 12 小时后显示「已过期」；`fetchMiniMaxQuota` 也不按 CLI 协议刷新 token，access token 过期后官方额度接口返回 401，额度窗口缺失。

MiniMax 认证状态在 refresh token 存在且 CLI 状态非 expired 时不再输出 access token 过期时间与过期标记，仅在缺少 refresh token 时按 access token 截止时间判定；`fetchMiniMaxQuota` 在 access token 即将过期时按 CLI 协议主动刷新，收到 401 时强制刷新并重试，复用 CLI 的 `auth.lock.lock` 互斥、同进程去重、0600 临时文件原子写回并同步 `auth.json`/`auth-state.json` 的世代号、过期时间与轮换令牌，失败时保留原凭据。回归覆盖过期与新鲜 access token、缺少 refresh token、CLI expired 状态、主动刷新、401 强刷重试、轮换写回权限和失败保护。

- Node `tools/test-agent-hub-configure.mjs`

## Kimi Code 与 MiniMax Code 选择自定义服务商后仍调用官方订阅

2026-12-16 对照真实 Kimi Code 2.10 与 MiniMax Code 0.8.8 CLI 复现。两个内置清单缺少 `providerBridge` 与 `customProvider` 能力，会话模型抽屉和 Agent 详情不展示自定义服务商；即使应用提交了服务商与模型，Hub 的 ACP 启动逻辑也只给 Pi、OpenCode、OMP 注入网关配置，Kimi 与 MiniMax 进程仍按自身默认配置使用已登录的官方订阅。旧测试只覆盖凭据读取、登录退出与套餐额度，没有从会话创建、模型切换和实际请求入口验证服务商选择。

两个内置清单开放自定义服务商桥接。Hub 为 Kimi 以 `KIMI_CODE_HOME` 指向会话隔离目录，克隆用户 `config.toml` 后写入本地网关 OpenAI 兼容服务商、`api_key_env=GALIAIS_GATEWAY_TOKEN`、模型能力/推理档位与 `solbraid-<providerId>/<model>` 别名；为 MiniMax 以 `MINIMAX_DATA_DIR` 指向会话隔离目录，写入 `custom_provider` 与 `${GALIAIS_GATEWAY_TOKEN}`，模型线名为 `custom_provider:solbraid-<providerId>/<model>`，同时保留用户共享指令、权限、插件与偏好链接并保持 0600 权限。Hub 对两者的 ACP 模型选项和模型目录双向映射并过滤官方订阅模型，模型切换会按新模型重写隔离配置；未选择服务商时不改动原有官方订阅启动路径。真实 CLI 已核对配置可被 `kimi doctor`、`mcode provider list` 解析，会话提示与请求路径均带网关地址与占位令牌而非官方订阅；回归覆盖清单能力、配置生成、隔离与权限、模型双向映射、流式请求和未选择服务商的负例。

- JVM `PiAndUniversalParityTest.kimiAndMinimaxUseOfficialAcpSubscriptionClients`
- Node `tools/test-agent-hub-configure.mjs` `tools/test-unified-gateway-models.mjs`

## Kimi Code 与 MiniMax Code 图标未使用官方图片

2026-12-15 对照 Agent 图标目录与官方发行物复现。Kimi Code 与 MiniMax Code 使用的是手绘近似矢量图，而其他内置 Agent 使用官方品牌位图，管理页、选择器与通知图标因此与官方产品标识不一致。旧测试只断言 `ic_agent_kimi.xml` 和 `ic_agent_minimax.xml` 存在，没有核对素材来源及两个绘制入口。

改用 `drawable-nodpi` 中的官方位图 `agent_kimi.png` 与 `agent_minimax.png`，统一管理页、选择器和通知适配器的资源引用，移除手绘矢量并调整底色。回归用例核对官方素材摘要、旧矢量已移除以及两处入口均引用新位图。

- JVM `PiAndUniversalParityTest.kimiAndMinimaxUseOfficialBrandImages`

## 手动压缩上下文后没有完成提示

2026-12-15 用模拟 ACP 代理复现。向 Agent 发送 `/compact` 后，代理正常返回空正文，Hub 却把空响应当成连接中断连续重试，既不结束轮次也不发送完成通知；Android 侧 Antigravity、OMP、OpenCode 没有完成提示，Pi 的重复提示被同轮文本去重吞掉，Codex 与 Pi 的提示又随上一轮轨迹折叠而不可见。旧测试只覆盖压缩命令解析和 Pi 原生接口，没有从用户入口验证完成反馈。

手动 `/compact` 的空响应不再触发网络重试，Hub 在成功或取消时发送带 `compact` 标记的完成通知，Pi 原生压缩返回后也发送同一类通知；Android 收到通知后显示完成提示并保留可重复的时间线通知，同时在时间线中把轮末压缩结果放到折叠轨迹之外。开始反馈提前到调用适配器之前，运行中的会话拒绝再次压缩，Claude 的本地命令输出与空完成事件补齐兜底提示。

- Node `tools/test-acp-thought-continuity.mjs`
- JVM `ChatInteractionSuiteTest.terminal compaction notice stays visible after completed turn`

## OMP 与 OpenCode 原生配置入口报未知 Agent

2026-12-14 对照运行端路径与 Hub 实测复现。Agent 管理详情里的原生配置入口对所有引擎开放，但 `agent-config.mjs` 的规格表只有 Codex、Claude Code、Antigravity 和 Pi，OMP 与 OpenCode（含遗留 `opencode` 别名）点击后返回「未知 Agent」，配置变更检查也因相同校验失败被静默忽略。旧测试只遍历前四种引擎，没有覆盖新增 ACP 引擎及其配置文件树。Hub 的重载入口还把 OMP/OpenCode 排除在释放实例白名单之外，配置页的「重启 Agent」无法生效。

为 OMP 与 OpenCode 补齐全局/项目原生配置、指令、规则与代理目录，兼容 `opencode` 别名并允许 `.jsonc` 文本配置；配置检查与重载入口使用同一套引擎标识。重载白名单加入 OMP/OpenCode，Android 按 Hub 释放流程等待下次发送。测试先验证旧实现抛出「未知 Agent」和重载被拒绝，再验证读写、备份、修订号与 Hub 列表/重载。

- Node `tools/self-test.mjs` `tools/test-agent-hub-configure.mjs`

## 浏览器面板打开即创建空白会话

2026-12-14 对照代码路径复现。人工点击聊天页或设置页的浏览器按钮后，`showBrowser` 立即创建会话并补 `about:blank` 标签页；切换器只列会话没有关闭入口，关闭最后一个标签又会补回空白页，空会话持续占用并发上限且无法移除。原测试只覆盖 URL 策略与截图采样，没有覆盖面板打开和会话关闭。

打开面板只绑定已有会话，缺失时显示草稿空态；输入网址、新建标签页或 Agent 执行动作时才创建会话。会话切换器始终提供关闭入口，关闭当前会话切换到下一个，关闭最后一个后隐藏面板；关闭不存在的会话不再顺带创建或淘汰其他会话。回归先在旧规划上断言草稿失败，再覆盖已有会话绑定与关闭后的选择。

- JVM `BrowserUsePolicyTest.panelOpenWithoutSessionStaysDraftWithoutCreatingBlankTab` `BrowserUsePolicyTest.panelOpenTargetsExistingSessionWithoutReplacement` `BrowserUsePolicyTest.closingSessionSelectsNextOrHidesPanel`

## Pi、OMP 与 OpenCode 实时上下文缺少本轮明细

2026-12-14 在隔离会话复现。Pi 轮内 `usage_update`、OMP 会话转录读取和 OpenCode SQLite 消息读取只返回上下文总量 `used/size`，丢弃本轮输入、未缓存输入、缓存读写、输出与推理；Android 的 `usage_update` 处理也只更新总占用并沿用旧明细。轮内多步、缓存命中较高的请求因此长期显示上一轮或零值。Pi 消息结束与会话统计刷新、OMP/OpenCode 原生存储解析统一输出归一化明细，Hub 实时探针将明细透传到应用，应用在上下文更新时合并完整字段并保留纯总量更新的旧行为。覆盖轮内追加步骤、子代理编排扣除、流式未落 token 回退与结束刷新。

- Node `tools/test-live-context-usage.mjs` `tools/self-test.mjs`
- JVM `PiAndUniversalParityTest.liveUsageUpdatePreservesContextAndTokenBreakdown`

## Kimi Code 与 MiniMax Code 轮内上下文用量不刷新

2026-12-16 对照真实会话落盘结构复现。MiniMax Code 把每次模型请求的用量写入 `~/.minimax/v2/sessions/<日期>/<时间>-session_<base64url(sessionId)>/messages.jsonl` 的 assistant 消息，Kimi Code 把每次请求写入 `~/.kimi-code/sessions/<工作目录>/<sessionId>/agents/main/wire.jsonl` 的 `usage.record`；两者 ACP 都只在整轮结束（或压缩结束）时发送 `usage_update`。Hub 实时探针只接入 OMP 与 OpenCode，Kimi 与 MiniMax 长轮次开头的多步请求期间上下文用量、本轮输入、未缓存输入、缓存读写和输出都停留在上一轮或空值，Kimi 结束时缺少请求级 usage 还会用文本长度估算覆盖明细。两者接入原生存储实时探针，按 sessionId 解析工作目录或编码日期目录并缓存路径，从文件尾解析最新模型步骤的归一化明细，只追加不改写时按文件大小与 mtime 缓存结果；Hub 在事件期间节流采样并发送 `contextOnly` `usage_update`，轮末缺少原生 usage 时回落到同源最新明细，应用沿用现有合并逻辑实时展示。回归覆盖 Kimi/MiniMax 轮内采样、明细字段与轮末回落。

- Node `tools/test-live-context-usage.mjs`

## 设置搜索漏项与标签切换丢失现场

2026-12-16 用 Debug 产物复现。「副屏」无结果，「保活」和「投递箱」只打开默认标签。旧测试只核对部分页面路径，无法发现控件位置和标签变化。首页与搜索共用目录，校验页面、标签和控件三者一致。搜索只导航，不能修改屏幕选择或启动服务。标签分别保存滚动位置，分享草稿和提取码只在当前页面内存中保留。停止和重启入口统一检查运行中的任务。

- JVM `SettingsAndProviderUiTest.settingsSearchUnderstandsControlNamesAndScreenChoices` `SettingsAndProviderUiTest.settingsResultsOpenTheRightTabAndControl` `SettingsAndProviderUiTest.catalogIncludesEveryNavigableDestinationExactlyOnce` `SettingsAndProviderUiTest.inboxNavigationOnlyPreparesAnIsolatedPageDraft` `SettingsAndProviderUiTest.runtimeStopAndRestartUseLiveTaskStateAndOnlyExecuteOnceAfterConfirmation` `SettingsAndProviderUiTest.summariesDistinguishUnavailableDisplaysAndDesktopSelectionFromConnectivity`
- 设备 `SectionSpacingTest.settingsFocusScrollsOnceAndEachTabKeepsItsPosition` `SectionSpacingTest.inboxDeepLinkSelectsDropModeWithoutStartingServers`

## 主分支混入临时补丁和合并记录

2026-12-16 在临时仓库复现。末笔提交标题正常时，先前的临时补丁也能进入主分支。推送检查应读取 Git 传入的远端旧提交和实际目标提交，逐笔核对标题与父提交数量。工作分支可暂存草稿。

- Python `RepositoryTest.test_commit_check_reads_the_proposed_range` `RepositoryTest.test_main_push_rejects_fixups_and_merges`

## 只读 Bot 模式未确认与 OMP 服务商重复

2026-12-16 隔离复现。OpenCode 仅返回配置选项，OMP 拒绝切换，旧实现仍按请求的权限派发。创建与复用都核对 CLI 确认的模式和审批旁路，缺少确认时停止。完全访问保留各自原生模式。更新 OMP 配置前检查根键和服务商直接子键，识别带引号的等价键，拒绝重复项与无法安全改写的格式。

- JVM `BotCoordinatorTest.nativeModesDoNotConfuseNoPromptWithFullAccess`
- Node `tools/test-live-context-usage.mjs` `tools/test-unified-gateway-models.mjs`

## 搜索密钥跨服务复用与域名过滤遗漏

2026-12-16 用虚构密钥和本地回包复现。分开保存服务、地址和全局密钥会把旧密钥交给新地址。改为一次保存，按服务和规范化端点隔离凭据，旧版未绑定凭据需重新输入。服务商可能忽略查询中的域名提示，返回前还要逐项过滤。

- JVM `ProviderModelCapabilityTest.searchKeyBelongsToOneVendorAndEndpoint`
- Node `tools/test-web-search-proxy.mjs`

## 插件停用与急停后仍有手机请求

2026-12-16 隔离复现。异步健康检查与排队操作可能晚于插件停用结束，旧批次也可能在急停恢复后重新取得许可。服务句柄绑定激活实例，出队前复核取消信号。批次固定启动代次并在急停时取消。常驻宿主检测断连并取消未完成的触点。写入后回执丢失或提交失败时，禁止再次发送。

- Node `tools/self-test.mjs`
- JVM `MobileUseAndParityTest.lostControlAcknowledgementNeverReplaysAMutation` `MobileUseAndParityTest.emergencyStopCancelsWaitingBatchAndRejectsOldGeneration`

## 外发号码、短信正文与副屏回退不一致

2026-12-16 隔离复现。号码后缀匹配和无效条目被丢弃会扩大允许范围，审批只显示前 500 字也会掩盖不同的结尾。按完整号码授权，清空名单需确认，审批和发送共用正文限制、卡槽与请求快照。草稿、联系人、日历和系统面板在打开前核对主屏权限。

- JVM `MobileUseAndParityTest.outboundApprovalUsesExactRecipientAndEntireBody` `MobileUseAndParityTest.privateDisplayForbidsUiFallbackButAllowsBackgroundOperations`

## 升级探针未响应与子会话归属误判

2026-12-16 隔离复现。超时被误判为后台已退出。升级时重试状态未知的通道，未确认空闲则保留任务。OpenCode 按 ID 回放曾跳过父会话检查，重名角色也会选中首项。改为同一读快照核对父子归属，并在提示不能区分时返回空结果。

- JVM `RuntimeKeepAliveTest.muxReloadProbeHandlesLegacyTryAgainAndSeparatesReplayFromActiveWork`
- Node `tools/test-subagent-all-agents.mjs`

## OMP 与 Pi 工具结果和编辑卡片丢失

2026-12-14 对照 ACP 事件与历史记录复现。OpenCode 把传输状态放在 `metadata` 包装中，Pi/OMP 把结果放进 `{content, details, structuredContent}` 信封，直接拼接会让真实输出被 JSON 或簿记字段遮住；Pi 的终端输出与退出码只出现在 `_meta`，OMP 的替换式编辑只在 `details` 或 `old_string`/`new_string` 中给出补丁，旧时间线和历史恢复因此丢失命令、输出或差异卡片。

只保留用户可见输出并从终端元数据、rawInput 与 details 补全命令、退出码和差异卡片，历史记录缺少 diffs 时从工具输入重建；回显脚本按调用输入过滤，真实 JSON 内容保持不变。

- JVM `ToolDetailsMetadataTest.openCodeTransportMetadataNeverReachesTheTimeline` `ToolDetailsMetadataTest.ompToolResultEnvelopeKeepsContentOnly` `ToolDetailsTest.piBashTerminalMetadataSuppliesCommandOutputCwdAndExitCode` `AcpFileDiffTest.piEditArrayBecomesOneFileEdit` `AcpFileDiffTest.ompReplacePayloadBecomesOneFileEdit`
- Node `tools/test-tool-details.mjs`

## 系统入口复用旧审批和运行状态

2026-12-15 在 JVM 中先后构造同一引擎、会话和请求编号的两条不同命令。旧通知匹配了替换后的命令。单看请求编号不能区分重连后的操作。运行通知的附加参数也会因系统复用同一操作而被覆盖。

审批操作绑定本次请求的独立标识，执行前重新核对解锁状态和当前请求。运行操作按状态版本区分，磁贴与通知共用防重入检查。旧版缺少标识的审批只引导用户进入会话。重放同一组输入后，旧操作已被拒绝。

- JVM `AuditBatch1M3Test.decisionsRequireUnlockedDeviceAndExactLiveRequest` `AuditBatch1M3Test.oldNotificationCannotAnswerReusedRequestId` `DynamicIslandTest.stateProjectorRespectsApprovalQuestionProgressAndCompletionPriority` `SolComponentContractTest.systemActionsUseTheSamePhaseAndOperationAcrossSurfaces` `SolComponentContractTest.onlyOneConcurrentRequestWinsAndAnOldFailureCannotUnlockItsSuccessor` `SolComponentContractTest.islandActionCannotMoveToAnotherTurnOrConversation`

## 复制失败无反馈与键盘菜单冲突

2026-12-15 在 Chromium 中禁用剪贴板接口，原配对页点击复制后抛出异常，状态栏仍为空。组件菜单按 Shift+F10 会打开窗口菜单。旧检查只覆盖接口存在和鼠标点击，未覆盖权限拒绝、延迟完成及嵌套焦点。

复制只在写入完成时提示成功，失败时选中仍有效的原文。按钮等待期间阻止重复写入。键盘优先处理当前控件，取消或切换目标后不能误提交。用 `tools/sol-browser.mjs` 验证浏览器行为，用桌面代理的 `TestClipboardCommandMustSucceed` 验证系统命令失败。

- JVM `SolComponentContractTest.portsKeepAccessibleAlternativesAndRespectTheWorkArea` `SolDesignSystemTest.componentRegistryMatchesJsonManifestAndSupportsAgentDiscovery`
- Node `tools/test-sol-system.mjs`
- 设备 `DesignSystemAcceptanceTest.holdDoesNotFollowAChangedTargetOrDisabledAction` `DesignSystemAcceptanceTest.holdKeyboardTapAndCancellationNeverCommit` `DesignSystemAcceptanceTest.commandPaletteMovesByKeyboardAndEscDoesNotSubmit`

## 插件运行方式、来源与授权未贯穿更新流程

2026-12-15 在临时环境指定受限进程时，旧版仍返回主线程。切换插件代次后提交旧草稿也返回成功。工作区内指向区外文件的硬链接可读取原内容。独立线程传入非文本日志可能使宿主异常退出。旧测试只核对正常命令和线程启动，未验证系统限制、工作区文件身份、旧请求和异步错误。

拒绝未知执行方式。受限进程在动态加载阶段禁用异步系统调用环，随后启用全线程过滤并验证读文件被拒绝，最后才接收插件源码。Node 24 早期创建的环曾导致退出异常。工作区拒绝硬链接和特殊文件，替换前检查真实路径。签名来源和本地文件经过预检并绑定安装内容。服务需双方许可。工作台在重载后重新同步，新增权限再次核对。Bot 会话向已绑定的驱动派发，拒绝失效的源码和授权，事件不含会话内容。

- JVM `SelfEvolvingPluginModelTest.signedPluginReviewsRequireMatchingPublisherAndVersion` `SelfEvolvingPluginModelTest.pluginReviewUsesCurrentEnvironmentAndRejectsDuplicateSubmission` `PluginWorkbenchTest.applyRequiresTheReviewedGenerationAndCompleteDraft` `PluginWorkbenchTest.newServicePeersAndDependenciesRequireAuthorization` `PluginWorkbenchTest.monitoringRejectsAnotherGenerationAndDoesNotInventSamples` `BotCoordinatorTest.pluginBotRequiresCurrentBindingAndReadOnlyText` `BotCoordinatorTest.revokedPluginDuringSessionCreationNeverReceivesPrompt`
- Node `tools/test-plugin-market.mjs` `tools/test-plugin-sandbox.mjs` `tools/test-plugin-platform.mjs` `tools/test-plugin-grants.mjs`
- 设备 `DesignSystemAcceptanceTest.pluginImportDropsStaleReviewAndKeepsSignedDraft` `DesignSystemAcceptanceTest.pluginMarketReviewsHistoryAndConfirmsAutomaticUpdates` `BotRoomAcceptanceTest.pluginDriverSelectionRequiresRebindingAfterUpdate`

## 自构建验收未指定 Android 用户

2026-12-15 运行旧的安装和恢复用例，提取的脚本片段因缺少 `user_id` 提前退出。完整看门狗会从宿主身份取得用户编号。两处独立测试补充非零用户并核对查询安装路径、创建安装任务与回退命令的目标用户。

- Node `tools/test-audit-batch3-m1.mjs` `tools/test-audit-batch4-m1.mjs`

## 宿主插件更新丢失旧版，停用后仍可用旧入口

2026-12-15 在临时目录导入缺失入口或激活抛错的版本，旧版覆盖原文件或返回成功。拒绝可选权限后，声明式命令和面板仍各注册一项。读取工作区相邻目录成功，导出遗漏 150 KB 文件。带点号的插件 ID 和 RPC 名组合后还可能调用另一个插件。冷启动时，损坏的状态或恢复记录会使核心服务无法初始化，清单 ID 错误的目录可以冒用内置插件。旧测试集中在正常启动，未覆盖异常冷启动、更新中断、关闭授权、连接更替和页面复用。

启动时核对清单与目录，恢复记录损坏时保留原件。权限状态不可读时只加载核心插件。先预检再确认，串行替换单个插件，更新前归档，激活失败恢复原目录和授权。导出与快照共用完整性检查。注册失败要传回宿主，释放时清理命令和驱动。工作区校验真实路径。宿主和页面核对当前插件、授权与代次，断线后丢弃旧结果和排队请求。原生组件校验覆盖嵌套标签页、交互动作与数量限制。

- JVM `SelfEvolvingPluginModelTest.importUsesOnlyReviewedFilesAndChosenSupportedPermissions` `SelfEvolvingPluginModelTest.pluginControlsReflectConfiguredGrantsEntryAndActualStatus` `SelfEvolvingPluginModelTest.pluginRequestsAreOrderedAndDisconnectedResultsAreDiscarded` `PluginSurfaceStateTest.sameGenerationDisableSafeModeAndDisconnectInvalidateLiveSurfaces` `PluginSurfaceStateTest.formIdentityChangesWithWorkspaceGenerationAndGrantsButNotUnrelatedRefresh` `PluginSurfaceStateTest.staleRequestDoesNotRunOrPublishAfterItsOwnerChanges` `PluginSurfaceStateTest.pluginWebViewBridgeRequiresTheOpenedGenerationWorkspaceAndRpcGrant`
- Node `tools/test-plugin-lifecycle.mjs` `tools/test-plugin-runtime.mjs` `tools/test-plugin-grants.mjs`
- 设备 `DesignSystemAcceptanceTest.pluginImportRequiresReviewAndRetainsDraftOnFailure`

## Bot 无法选用工具审批策略

2026-12-15 在只读私聊完成一轮后尝试切换到直接编辑，旧版报错「更换成员、项目或权限请另建房间」。派发时又固定了 Codex 严格审批。旧测试只验证默认值，没有覆盖用户切换和撤销。另将只读沙箱与禁止询问一起写入会话设置，旧版回读的沙箱字段为空。

在空闲房间选择各成员的执行策略。保存后由调度器按原生能力派发，复用前检查实际权限。变更时暂停定时与提交触发器，旧任务不能通过重试升权。Codex 保存并恢复沙箱范围，避免把仅自动放行误认成完全访问。

- JVM `BotCoordinatorTest.privateChatCanChangeWorkspaceWithoutLosingHistoryOrReusingSandbox` `BotCoordinatorTest.fullAccessPersistsAcrossTurnsAndRevocationStartsARestrictedSession` `BotCoordinatorTest.mixedRoomDispatchesIndependentNativeModesAndRevokesRemovedMembers` `BotCoordinatorTest.policyChangePausesTriggersAndCannotElevateAnExistingRetry` `BotCoordinatorTest.codexRestrictedNoPromptSandboxIsPreservedByConversationOptions` `BotCoordinatorTest.staleEngineStateOrLostSandboxPreventsThreadReuse`
- 设备 `BotRoomAcceptanceTest.roomPolicyRequiresSaveAndSurvivesReopenWithoutSending` `BotRoomAcceptanceTest.assignedCodexTitleSurvivesFirstTurnWithoutSampling`

## 更新界面时中断运行中的会话

2026-12-15 界面与运行服务共用安装包，覆盖安装会结束宿主进程。临时目录中的真实后台通道和模拟引擎在断线期间发出 2200 条进度，原缓冲只保留 2047 条。旧测试仅检查重连成功，未覆盖完成消息再次断线、重复调度手机操作和确认期间新任务启动。

会话界面使用独立安装包。模拟 Android 用户 10 时，原安装和备份命令未指定用户，验收失败。查询、安装、恢复和启动都使用目录属主对应的用户。按用户、包名、签名和协议校验，主程序等待连续空闲，交给安装器前核对目标与摘要。后台通道按进程代次和序号确认消息。未确认的完成事件可再次投递，已派发且结果未知的手机操作不得重试。设备验收须单独验证会话界面覆盖前后主程序进程和原任务均未更换。

- JVM `SelfBuildConfigTest.panelRequiresCompatibleProtocolPackageAndSigner` `SelfBuildConfigTest.panelSnapshotIsBoundedAndDoesNotExposePrivateToolInput` `SelfBuildConfigTest.replayRequiresSuccessfulHandlingAndDoesNotConsumeDuplicatesTwice` `SelfBuildConfigTest.confirmationRaceKeepsVerifiedCandidateUntilNextIdleWindow` `UniversalAgentTurnLifecycleTest.recoveredTurnCanFinishExactlyOnceWithoutReplacingLiveTurn`
- Node `tools/test-keepalive.mjs` `tools/test-self-update-watchdog.mjs` `tools/test-self-build.mjs` `tools/test-native-ctl.mjs`
- 设备 `ArchiveSignatureTest.androidRecognizesSingleSigner` `ArchiveSignatureTest.panelServiceRequiresSignatureAndRejectsHostAsPanel` `LiveRuntimeAcceptanceTest.restartAndRecover`

## Linux 管理的安装状态被磁盘统计阻塞

2026-12-15 在独立验收包中配置两个环境，在第一个环境加入 6000 个小文件。旧实现逐个遍历目录，直到第一个环境统计完才显示第二个环境已安装。未知状态还会显示成已停止和 0 B。旧测试只验证配置与挂载，没有核对状态到达顺序和详情直开。

列表先发布整批安装状态，存储统计最多同时处理两个环境。详情直开只请求目标环境。区分主环境和用户选中的默认环境，保留原名称搜索入口和自定义名称。验证并发、缓存失效、手动刷新、失效回调和挂载排除。设备不允许创建硬链接时，在 JVM 上用真实硬链接验证去重。

- JVM `AgentProfileAndLinuxEnvTest.linuxManagementPreservesAliasesAndCustomEnvironmentNames` `AgentProfileAndLinuxEnvTest.linuxStateSeparatesPendingMissingAndPartialStorage` `AgentProfileAndLinuxEnvTest.linuxStatsCountRealHardLinksOnce` `AgentProfileAndLinuxEnvTest.linuxStatsCoalesceRequestsAndExpireOnlyMatchingStorage` `AgentProfileAndLinuxEnvTest.linuxStatsBoundConcurrencyAndDiscardDeletedResults`
- 设备 `LinuxManagementTest.publishesEveryInstallationBeforeWalkingTheFirstTree` `LinuxManagementTest.managerShowsConfiguredEnvironmentsAndOpensDetails` `LinuxManagementTest.directDetailRefreshesOnlyThisEnvironment` `LinuxManagementTest.storageExcludesMountsAndLinksAndValidatesMarker`

## 官方远控的配对与跨设备会话

2026-12-14 Codex 返回 `env_id`、`display_name` 和分页游标，旧样本仅含 `environment_id`。电脑会显示成临时编号，下一页不可见。仅列出远控主机，按真实编号去重。配对链接和 CLI 配对 JSON 只在确认后交给 ChatGPT，不显示码值。Google 控制台使用浏览器登录，不能把已发现设备当作应用内直连。

旧 Claude 发送体缺少远程会话编号，SDK 远程回合中断未确认时还会被当作本地进程关闭。官方会话使用安装目录内的浏览器 SDK，区分历史和实时事件，远程权限逐次确认。区分凭据失效与组织拒绝授权。

Claude SDK 远程会话也持有查询对象。只有远端会话时，未指定会话的 MCP 设置曾发往电脑。本地模拟服务收到了额外的 `mcp_set_servers`。全局操作只选择本地会话，远程会话不能载入手机的 MCP 配置。

- JVM `DesktopParityAndRemoteTest.codexPairingRecognizesOfficialQrAndRejectsInvalidOrExpiredCodes`
- Node `tools/test-desktop-parity.mjs` `tools/test-claude-turn-lifecycle.mjs`
- 设备 `DesktopConnectTest.officialPairingOnlyHandsCodeToChatGptAfterConfirmation` `DesktopConnectTest.accountControllersAreAvailableWithoutLocalRuntime`

## 桌面已连接却无法打开会话

2026-12-16 新建面板只按手机安装状态筛选，已连接的电脑没有会话入口。失效配置仍会出现在当前目标中。旧版 Claude SSH 首次启动没有传入手机保存的会话编号，重新连接时无法恢复原对话。Antigravity 在手机上检查电脑目录，首次发消息还可能改用本机驱动。

连接页、会话首页和新建面板共用通过校验的目标。连接编号和配置版本随会话保存，切换前后都核对执行端。Codex 恢复时核对常驻进程，Claude SSH 首次启动与恢复共用编号，Antigravity 通过 SSH 执行 ACP，电脑目录由远端校验。账号配对和仅公钥配置保留各自的官方入口。

- JVM `DesktopParityAndRemoteTest.desktopSessionEntryRequiresVerifiedRunnableTarget` `DesktopParityAndRemoteTest.desktopSessionsRestoreOnlyTheirOwnDeviceAndDirectory`
- Node `tools/test-desktop-parity.mjs`
- 设备 `DesktopConnectTest.desktopSessionsEnterFromHomeAndActiveConnectionWithoutLocalAgents`

## 电脑连接误报成功与配对覆盖

2026-12-14 本地回显服务只完成 WebSocket 握手，旧探测就返回成功。扫码还会改写转义路径，丢失重复查询项。普通协议往返测试没有核对初始化响应。Codex 应检查初始化请求编号和客户端信息，Claude 应确认会话身份，SSH 应在指定目录检查远端程序。切换前验证合并后的配置。Codex 忙碌时保留原路由，恢复失败时明确提示。

Codex 0.177.4 的真实本机套接字使用 WebSocket，并以符号链接指向私有目录。旧样本仅覆盖直接传输的换行 JSON。通用规则继续拒绝符号链接，Codex 桥接单独核对源路径摘要、链接属主、目标目录与套接字权限。连接独立推导的目标地址。

副屏实测将 SSH 端口从 2202 改成 3422，切到 WebSocket 再切回时修改丢失。端口输入独立于保存模型，需要按协议保留原始文本和每个引擎上次选择的方式。

同一主机 ID 再次导入会覆盖已配对电脑。新增时拒绝冲突，失败保留草稿。编辑后清除旧 USB 直连与 SSH 隧道。设备用例只在独立副屏操作，网络用例使用本地回显服务、协议样本和临时目录。

- JVM `DesktopParityAndRemoteTest.desktopLinksKeepRoutingAndExtractSecretsWithoutChangingTheRequest` `DesktopParityAndRemoteTest.desktopSwitchRevertsBusyAndFailedRestartsWithoutClaimingRecovery` `DesktopParityAndRemoteTest.desktopDraftSeparatesAccountAuthAndRetainsExplicitEdits` `ComputerUseModelTest.rejectsInvalidPcPairingInsteadOfChangingDestination`
- Node `tools/test-desktop-parity.mjs` `tools/test-pc-usb-autodetect.mjs`
- 设备 `DesktopConnectTest.failedProbeKeepsDraftAndLetsUserSaveWithoutConnecting` `DesktopConnectTest.discoveryReachesSeventhDesktopAndIdentifiesSavedAction` `DesktopConnectTest.pcPairingKeepsOriginalSshDetailsAfterRejectedSave` `DesktopConnectTest.sshDraftKeepsCustomPortAndMethodAcrossTabs`

## 并行 Bot 验收错认成员

2026-12-14 辩论测试向先抵达的调用注入失败，再断言第一位成员失败。并行生成提示词会改变调用顺序，导致实际失败的是另一位成员。按步骤和会话编号定位该成员最近一次调用，保留对成功、失败和后续停止的检查。

- JVM `BotCoordinatorTest.debateRunsBlindPositionsThenCrossExaminationThenChairAndStopsOnFailure` `BotCoordinatorTest.steerTargetsRunningStepAndSkipUnlocksPanelChair` `BotCoordinatorTest.boardUpdatesWhileBusyInjectActiveItemsParseSuggestionsAndGuardRoutines`

## 不同 Bot 显示相同头像

2026-12-14 在 Android 16 独立验收包中排列 20 位同引擎成员。编号 `Aa` 与 `BB` 的头像逐像素相同。线团猫主题只按编号哈希选取五种颜色和三种花纹，其他主题直接复用引擎图标。原有测试检查了消息和名称，未比较头像。

按运行环境为现有成员保留独立编号，缺失或冲突时补齐。新建、复制、连续预览和保存都要检查占用情况。验收时区分编号去重和实际绘制，逐层检查最小缩略图，核对编辑取消和旧版数据库重开。

- JVM `BotCoordinatorTest.avatarPoolBalancesSmallGroupsAndUsesEveryCombinationOnce` `BotCoordinatorTest.missingAndDuplicateAvatarsAreRepairedOnceWithoutChangingProfiles` `BotCoordinatorTest.competingAvatarDraftsKeepDistinctFacesAfterRenameAndRemoval` `BotCoordinatorTest.changingOnlyTheAvatarKeepsSchedulesAndRunningTurnsIntact`
- 设备 `BotRoomAcceptanceTest.portraitsDistinguishTwentyMembersOnOneEngine` `BotRoomAcceptanceTest.everyPortraitLayerChangesTheRoomThumbnail` `BotRoomAcceptanceTest.avatarPreviewCancelsSavesAndGivesCopiesANewFace` `BotRoomAcceptanceTest.legacyProfilesGetUniqueAvatarsOnFirstOpenAndKeepThemOnDisk`

## Bot 编辑器的模型菜单被表单挡住

2026-12-14 在 Android 16 独立验收包中用九个模型复现。菜单注册到了根窗口，绘制顺序早于弹窗遮罩。测试树里能找到选项，实际点第二项后仍是第一项。每层对话框应在卡片外持有自己的全窗菜单，点按、返回和外部关闭先交给最上层。验收需要在应用同款窗口中实际触摸选项，检查字段变化及取消后重新打开的值。

离线时模型卡清空了本地服务商的配置。切换服务商应同步切换列表，同一来源刷新期间保留当前结果。新建 Bot 手输模型后直接保存，原先会落盘旧值。编辑器现在只维护一份可保存的草稿，独立的角色设置仍需点击应用。

- 设备 `BotRoomAcceptanceTest.modelMenuReceivesTouchesAndBackBeforeBotEditor` `BotRoomAcceptanceTest.offlineBotEditorUsesOnlyTheSelectedProvidersConfiguredModels` `BotRoomAcceptanceTest.savingNewBotKeepsTypedModelWithoutAnExtraApplyStep`

## 已命名的 Bot 首轮重复请求标题

2026-12-14 真机接力时，同一成员在首轮同时触发回答和标题请求。编排只更新了界面，Codex 仍将会话视为未命名，首条消息覆盖了任务标题并触发额外模型调用。现在先登记新会话的任务名，再写入引擎。命名回执晚于发送时仍保留标题。

- 设备 `BotRoomAcceptanceTest.assignedCodexTitleSurvivesFirstTurnWithoutSampling`

## Codex 增量工具声明被服务商拒绝

2026-12-14 使用本地 Responses 服务复现。Codex 将工具声明放入 `input` 的 `additional_tools` 项，部分中转返回 400。原网关只处理顶层 `tools`，直接转发时请求失败，转入其他协议时工具丢失。

原生接口先保留请求，仅在明确拒绝此类型时合并增量声明。按请求重建工具清单，保留命名空间、工具调用与结果，处理同名更新和撤回。兼容记录只保存接口能力，按服务商、地址和模型隔离。校验错误不触发格式重试。覆盖流式回复、会话恢复、上下文压缩和跨协议工具回传。

- Node `tools/test-cross-protocol-matrix.mjs`

## 命令摘要误报和长草稿遮挡

2026-12-14 混合日志中的通过字样与另一行的失败字样被拼成一份 pytest 报告。检测应核对完整摘要，区分 unittest、pytest 和 Gradle，跳过项不计入通过数。命令详情采用代码区配色，输出截断不影响复制原文。

长草稿和排队栏超过原渐变高度时，命令卡从输入区间隙透出，居中的回底按钮还会盖住输出。使用输入区实测上沿限制消息绘制和触控，保留列表锚点。为避让命令输出把回底按钮移到右边后，普通聊天和投递时按钮分别偏到右侧和左侧。旧检查只验证按钮可见和可点击。回底按钮应在消息区水平居中，投递时独占操作栏上方一行，长草稿、窄屏和从右到左布局都要检查中心位置。

2026-12-15 用户截图显示运行中输入 `/` 后，回底按钮和排队、引导操作隔开了命令列表与编辑器。旧布局把候选列表放在整个输入区上方，原测试只检查了按钮居中和命令匹配。命令与文件候选放在操作栏和插件栏之后，紧贴编辑器。先测量编辑器和操作区，再用剩余高度显示可滚动的候选。消息区按完整底栏裁剪，滚动范围排除候选列表的临时高度。

- JVM `ChatComposerAndDraftTest.inlineSuggestionsSitBetweenRunningControlsAndTheEditor` `ChatComposerAndDraftTest.inlineSlashPopupMatchesAsciiFullWidthAndRunningSafeCommands`
- 设备 `ActivityStatusAcceptanceTest.slashSuggestionsStayBelowRunningActionsAndTouchTheEditorWithIme`
- JVM `ui.InteractiveVisualComponentsTest.commandReportsRequireRealTestSummaries` `RuntimeKeepAliveTest.scrollControlIsCenteredAboveTheMeasuredComposer`
- 设备 `AdaptiveAppearanceAcceptanceTest.commandReportUsesCodeColorsAndOnlyAppearsAfterCompletion` `AdaptiveAppearanceAcceptanceTest.bothCommandCardsCopyTheFullPayloadEvenWhenThePreviewIsBounded`
- 设备 `AdaptiveAppearanceAcceptanceTest.deliveryHintKeepsItsIconAndBothActionsReadableAtLargeText` `ActivityStatusAcceptanceTest.runningScrollControlUsesDotsAndStillScrollsToTheLatestMessage`

## 旧会话工具调用与手机命令权限

2026-12-13 旧会话仍发送创建时登记的工具名。Codex 和 MCP 只识别新名称，导致健康检查被拒绝。兼容入口只接收已登记工具，新会话不重复注册。错误动作只提示正确用法。分身和异步任务检查同一套本机限制。

Linux 就绪曾被当作 Android Root 证据，手机操控可用也没有说明系统命令是否可用。按实际驱动区分身份，执行前复核授权与急停。隔离样本还复现了 Android 命令退出失败却显示任务完成，异步结果应保留退出码。

- JVM `MobileUseAndParityTest.restoredCodexToolKeepsArgumentsAndApprovalChecks`
- JVM `ActivityStatusTest.hostActionsAreReadableInRestoredAndLiveActivity`
- JVM `MobileUseAndParityTest.hostShellDoesNotInheritLinuxRootOrGeneralUiReadiness`
- JVM `MobileUseAndParityTest.hostShellIdentifiesTheAuthorizedDriverAndRechecksApproval`
- JVM `MobileUseAndParityTest.androidHostExecutorReportsActualExitCodeAndDoesNotRunWhenBlocked`
- JVM `MobileUseAndParityTest.oldAndNewControlsDescribeAndroidWithoutExposingCommandText`
- Node `tools/test-native-ctl.mjs`
- 设备 `ChatAcceptanceTest.restoredCodexControlCallsReachTheSameHubExactlyOnce`

## 子会话导航和执行步骤

2026-12-13 上游将工具默认标题写入说明，展开清单时重复展示。生成计划时只保存实际说明，恢复历史时过滤原有默认标题。父会话导航的固定尾宽会挤压大字号入口，按可用宽度分配标签空间。上下文进度环曾将零用量显示为百分之五，改用共享进度组件。

- JVM `PlanProgressTest.generatedTitlesAreHiddenWithoutDroppingRealPlanNotes`
- 设备 `ChatAcceptanceTest.composerUsageDistinguishesZeroUnknownAndMissingReadings`
- 设备 `ChatAcceptanceTest.antigravityApprovalAndPlan`
- 设备 `DelegationAcceptanceTest.childReturnControlWorksOnNarrowLargeTextLayout`
- 设备 `DelegationAcceptanceTest.parentShowsWaitingChildAndOpensManager`

## 统一功能名称后的升级兼容

2026-12-13 用旧版配置样本复现改名后读取到默认指令。新配置目录原本已存在，不能直接替换整棵目录。按项迁移账号池和控制配置，新文件优先。旧会话、图片和配方仍可读取，导出和新命令使用 galiais。桌面端迁移必须保留配对和急停状态。旧命令仅在内容校验通过后清理，不删除同名私人脚本。升级样本还复现了旧子代理文件重复加载、同前缀的私人扩展被清理。同步时对照前后两版登记表，核对子代理文件内容与 MCP 启动命令或地址，保留未登记的同前缀配置。

- JVM `AgentProfileAndLinuxEnvTest.legacyDataReadsUseCurrentIdentifiersOnExport`
- Node `tools/test-agent-control.mjs`

## 分身复制范围和 Linux 环境归属

2026-12-13 在临时目录复现来源分身缺失仍创建成功、同步覆盖同名私人服务。旧解析器还接受错配的引擎编号，允许挂载覆盖系统目录，配方内保留启动命令。旧用例只核对正常复制与基本脱敏。失效详情页通过默认值回退会使管理操作指向主环境。

分身按实例编号核对来源和基础引擎。各复制选项单独验证，禁用扩展只移除上次写入且未被用户修改的内容。安装在新目录中进行，校验系统目录与 Shell 后才登记。管理操作必须找到指定环境，失效编辑不能新建记录。配方只迁移可共享的设置。

同日复现旧启动请求会重建已删除的分身目录，修改分身指令后重启提示不更新，无关引擎的目录链接也会阻断会话复制。启动时必须找到原分身，重启检测读取同一份启动设置。子环境启动失败应逆序关闭本次新开的服务。启动器确认后仍需限制来宾握手长度与等待时间，避免阻塞其他环境操作。隔离启动脚本测试复现子环境挂载全部分身目录，已限制为主运行环境。

- JVM `AgentProfileAndLinuxEnvTest.guestHandshakeRejectsPartialOrUnboundedReplies` `AgentProfileAndLinuxEnvTest.failedBootStopsOnlyServicesLaunchedByThisAttempt` `AgentProfileAndLinuxEnvTest.staleEnvironmentNeverResolvesToPrimaryAndCleanupIsExact` `AgentProfileAndLinuxEnvTest.incompleteAndExternalRootFilesCannotBePublished` `AgentProfileAndLinuxEnvTest.persistedIdsNeverChangeOwnerOrBecomePrimary` `AgentProfileAndLinuxEnvTest.mountsRejectAliasesAndRuntimeOverlays` `AgentProfileAndLinuxEnvTest.recipesNeverReplayHostAccessOrCommands` `AgentProfileAndLinuxEnvTest.profileDefaultsRespectExplicitRoutingAndIsolatedHome` `AgentProfileAndLinuxEnvTest.packageActionsAndBackupConditionsFailClosed`
- 设备 `CloneEnvironmentAcceptanceTest.suiteAllowsPiAndRequiresAtLeastOneMember` `CloneEnvironmentAcceptanceTest.failedImportDoesNotPublishOrChangeDefault` `CloneEnvironmentAcceptanceTest.staleEditsCannotRecreateDeletedEntries`
- Node `tools/test-agent-cloning-and-linux-envs.mjs` `tools/test-agent-control.mjs`

## 分身配置和重启误用默认实例

2026-12-13 用两个临时 Codex 分身复现。配置编辑器按基础引擎选文件，分身读到了默认配置。后台可以启动分身，却拒绝单独停止它。专用编辑器还会沿目录链接读到另一分身。原有测试只验证分身专用配置接口，未从通用编辑器和重启入口检查真实进程。使用 Codex 0.177.4 还复现了新会话在首次发送前重启后无法读取。Claude Code 2.1.346 的插件和技能重载均返回成功，新增的 MCP 却没有接入。

2026-12-15 在 Android 宿主快速将技能内容从 `example` 改为 `updated`，两次写入的文件大小和时间戳一致，应用漏掉了更新。编辑器支持范围内的可读配置和技能按内容核对，保留原有分身隔离、链接检查和读取上限。测试固定修改时间，分别覆盖只改时间和等长改写。

同日在临时目录复现 Codex 同步本地网关后反复提示配置和 MCP 更新。配置指纹未变，首次检查却按整份 TOML 的修改时间判定。切换项目和断线重连会重新触发首次检查。Codex 后台在启动和自动恢复前记录全局启动配置、MCP 与技能的摘要，按进程代次和项目分别核对。旧进程缺少摘要时，带网关配置的文件从首次观察开始比较。忽略只对相同内容有效，工具重载通过核对才更新工具记录。覆盖原样重写、端口和字段顺序变化、首次打开聊天前修改、删除、分身隔离和同一后台进程内的恢复。使用 Codex 0.177.4 在临时目录实际执行 `config/batchWrite`，还发现首次启动时自动安装的 7 个系统技能会触发重载提示。仅跳过当前实例全局技能目录中带官方安装标记的 `.system`，项目同名目录和无标记目录仍需检查。

同日真机取消排队后记录到 8 条电源状态通知，重启探测与中断均为零。验收曾把同名的单向通知也计为重启探测。按请求编号和电源字段区分两者，并检查原任务仍在运行。

配置定位、重启和排队都用完整实例编号。先确认任务和审批结束，保留空会话原有标题，再重启目标并核对新进程。断线后仍须向后台核实任务和待审批请求。工具重载需回读全部 MCP 分页和技能，不能清除尚未应用的启动配置。Claude 通过 SDK 更新当前会话的 MCP，保留内置委派并核对连接状态。检查另外一个分身、默认实例和终端仍可用。

- JVM `AgentReloadTest.channelIdentityAndBusyScope` `AgentReloadTest.waitsForOnlyTheTargetAndCoalescesRequests` `AgentReloadTest.rechecksAfterLockAndDefersIfDaemonBusy` `AgentReloadTest.cancelledWorkDoesNotReturnAndFailedReloadCanRetry` `AgentReloadTest.runningRestartCannotBeCancelledOrDuplicated` `AgentReloadTest.toolsNeverClearAnUnappliedStartupChange` `AgentReloadTest.readbackRejectsMissingOrBrokenServices` `AgentReloadTest.ignoredChangesFollowTheBackendAndRespectProjectBoundaries` `AgentReloadTest.verifiedToolReloadSurvivesReconnectAndDetectsReverts`
- 设备 `AgentReloadAcceptanceTest.restartCanBeDismissedOrCancelledWhileBusy` `AgentReloadAcceptanceTest.reloadVerifiesEveryPageAndTheSelectedWorkspace` `AgentReloadAcceptanceTest.claudeReloadChecksTheSelectedSessionAndRejectsFailedServers` `AgentReloadAcceptanceTest.ignoredGlobalChangeStaysDismissedUntilTheNextEdit`
- Node `tools/test-agent-control.mjs` `tools/test-claude-turn-lifecycle.mjs` `tools/test-agent-config.mjs`

## 会话切换服务商时弹窗被遮挡

2026-12-13 在 Android 16 的独立验收包复现。聊天页的模型抽屉使用独立窗口。多模型和手动填写模型的弹窗挂到了底下的聊天窗口，点击服务商后看不到选项。单模型切换失败时，错误提示也在抽屉后面。原测试只覆盖当前服务商的模型与推理档位，没有检查弹窗所属窗口。

从输入框依次进入「更多模型与服务商」和目标服务商。模型选择框必须在抽屉窗口中，取消不改路由，失败保留原选择并能重试。核对会话历史、草稿、下一轮模型和本地网关的实际转发目标。

- 设备 `ProviderSwitchTest.modelPromptIsInsideTheSheetAndCancellationDoesNotSwitch` `ProviderSwitchTest.singleModelFailureIsVisibleAndCanBeRetried` `ProviderSwitchTest.codexSwitchUsesChosenModelInTheSameConversation` `ProviderSwitchTest.activeTurnBlocksSwitchUntilIdleThenManualModelIsApplied` `ProviderSwitchTest.switchingBackToOfficialMigratesOnlyAfterConfirmation`
- Node `tools/test-provider-parameters.mjs`

## 项目回归测试误派发

2026-12-13 在临时 Git 仓库复现。上下限颠倒的配置仍能通过 JSON 语法检查。接入项目测试后，缺依赖等普通异常也曾被当成可自动修复的回归。只看通过率还无法发现用例被替换、旧失败消失但发生新失败的情况。

项目测试单独授权。核对测试版本、用例身份、运行计数和退出状态。异常中断、跳过、缺项或计数矛盾都不能派发。继续返工前比较失败序号，要求新集合是旧集合的真子集。系统未授权运行测试时保持原有文件检查。

- JVM `MaintenancePolicyTest.projectChecksPinTheTestAndEveryReproducedCase` `SuperAgentCoordinatorTest.regressionRepairRejectsAWeakerOrSubstitutedCheck`
- 设备 `MaintenanceEditorTest.testsAreOptInAndRequireAnIndependentFile` `SuperAgentDeliveryTest.pinnedTestsDetectBrokenConfigurationAndRefuseReplacement`
- Node `tools/test-super-agent-maintenance.mjs`

## 文档巡检范围与移动歧义

2026-12-13 在本仓库复现跨目录引用和标题标点导致的误报。用临时仓库复现隐藏子目录里的二进制文档导致检查中止。两个原文件内容相同、同时删除后仅新增一个同内容文件时，单看新版本会误判为唯一移动。

批量读取正文前过滤隐藏路径与发布说明。范围外引用单列，越出仓库的路径继续阻止生成补丁。按内容核对移动时，旧版和新版都必须只匹配一个路径。用真实 Git 仓库验证跨文件补丁可应用，歧义时仅报告问题。

- Node `tools/test-super-agent-maintenance.mjs`

## 维护工单在派发前中断

2026-12-13 核查到保存修复输入与创建工单分两步执行。中间退出可能留下已记账但无工单的输入。原恢复测试只检查未完成任务会阻塞。新增测试在旧版上将已持久化且从未启动的维护工单恢复成了阻塞状态。

巡检结果、授权、工单编号和初始队列行同事务提交。启动前必须先持久化执行状态。只有未经尝试的初始维护工单可以在计划恢复后重新入队，已启动、取消、丢失授权和普通工单继续阻塞。数据库测试覆盖缺工单回滚、重复提交和重开。

- JVM `SuperAgentCoordinatorTest.onlyCommittedUnstartedRepairsMayReenterTheQueue` `SuperAgentCoordinatorTest.repairRecoveryWaitsForAdmissionAndStartsExactlyOneAttempt`
- 设备 `MaintenanceStoreTest.committedRepairSurvivesRestartAndMissingIntentRollsBack`

## 维护检查漏报改动和测试缺项

2026-12-13 在独立仓库复现。只暂存的文件和改名显示为零项。移除设备用例的测试注解后引用检查仍然通过。一份仅含 54 个历史用例、声明有跳过的报告也能通过。旧检查仅查同名函数和部分报告，未核对完整测试清单。旧版只检查 Node 脚本是否存在，未核对实际执行。

改动范围取暂存区、工作区、未跟踪文件和指定提交范围的并集。按测试注解建立清单，逐项核对结果。设备验收核对批次、两份 APK 和每个用例的开始与结束状态。上游连接失败时不能将本地固定版本报告为最新。

- Python `RepositoryTest.test_staged_only` `RepositoryTest.test_staged_rename_and_unicode` `RepositoryTest.test_shared_theme` `RepositoryTest.test_registry_does_not_accept_a_helper_or_comment` `RepositoryTest.test_incomplete_suite_cannot_pass` `RepositoryTest.test_skipped_counter_cannot_pass` `RepositoryTest.test_node_needs_completion_and_each_registered_call` `DeviceReportTest.test_stale_packages_mode_and_wrong_target` `DeviceReportTest.test_ignored_failed_truncated_and_duplicate_events`
- Node `tools/test-cli-watch.mjs` `tools/test-catalog-frames.mjs`

## 思考内容被空白消息切片

2026-12-13 用 OMP 19.4.11 连接本地模拟服务商，在隔离会话复现。ACP 适配层把仅含空白字符的 `agent_message_chunk` 当成正文起点，关闭当前推理并建立空白助手气泡；后续思考获得新的条目编号，界面显示为多段截断的推理摘要。旧用例只覆盖正常文本增量，没有覆盖推理段之间的空白增量，也没有核对同一段思考的条目编号。

只有非空白正文才能结束推理，正文开始前的空白增量直接忽略。历史中已被切开且只隔空白气泡的相邻推理在展示时合并为一块；真实工具、计划或正文仍保持分隔。

- Node `tools/test-acp-thought-continuity.mjs`
- JVM `ChatInteractionSuiteTest.groupIntoTurnBlocks joins adjacent reasoning fragments split by blank message chunks` `ChatInteractionSuiteTest.groupIntoTurnBlocks keeps reasoning on opposite sides of real work separate` `ChatInteractionSuiteTest.groupIntoTurnBlocks merges indexed reasoning summary parts without losing paragraphs`

## 外部文件夹挂载后闪退

2026-12-12 复现。系统选择器返回授权后，文件页在创建工具浮层时向本地路径解析器传入 `saf://`，触发 `IllegalStateException`。此前仅验证了授权与绑定，漏过文件页重组。旧实现上有效授权和失效目录均在 `FilesProOverlayHost` 失败。

目录浏览应走文档提供程序。本地工具按需检查两侧目录，遇到授权目录给出提示，禁止回退到默认工作区。卸载后所有标签页、双向历史和上次位置都要清除相关引用，保留相似前缀。真机须从文件页进入选择器，再检查子目录、切换、原文件写入和撤权。

- JVM `engine.fs.ExternalTreeRegressionTest.fileBrowserDoesNotBypassTheStorageRouter` `engine.fs.ExternalTreeRegressionTest.documentTreesNeverReachPhysicalResolution` `engine.fs.ExternalTreeRegressionTest.localToolsPreserveOrderAndNeverRedirectMissingDestinations` `engine.fs.ExternalTreeRegressionTest.unmountPurgesOnlyItsTreeAndBindingsFromBothDirections` `DirectWorkspacesTest.staysInGrantAndRejectsUnsafeMountNames`
- 设备 `FilesScreenTest.lostTreeIsRecoverableFromTheFilesScreen` `DirectWorkspaceDeviceTest.isolatedExternalDirectory` `ExternalTreePickerTest.persistBindAndRevoke`

## 直接工作区重入、撤权和副本隔离

2026-12-13 对照 #3 复查。旧测试只检查了首次绑定和读写。文件标签把「子目录 a」显示为挂载编号，重新进入仍给出首次连接提示。设置外部目录为默认项目后，副本目标落到了原目录下的 mounts 中。真机卸载后未列入项目的子目录仍受信任。模拟系统授权丢失时，重启检查跳过了绑定，仍保留关联和信任。

显示名与执行路径分开。已关联的父目录可直接提供子目录，重入不能触发重启。同步副本必须位于独立的 Linux 目录，写回前必须有明确的副本记录。撤权要清理关联、默认项目、折叠和全部下级信任，保留相似前缀和独立副本。系统收回权限时保留可重新授权的目录入口。

2026-12-13 锁屏复测时，自动化服务在超时后断开，测试恢复服务标志时的空指针掩盖了原始错误并留下测试目录。系统选择器验收先确认设备已亮屏解锁，断开时仍清理虚拟显示和临时目录。锁屏中止不计为通过。

- JVM `DirectWorkspacesTest.externalNamesKeepNavigationTargetsAndDistinguishNestedProjects` `DirectWorkspacesTest.reusesTheNearestConnectedAncestorWithinTheGrant` `DirectWorkspacesTest.syncingACopyNeverWritesInsideTheOriginalOrAnotherExternalProject` `DirectWorkspacesTest.projectPickerRoutesOnlyMountedTreesToPhoneStorage`
- 设备 `DirectWorkspaceDeviceTest.removingExpiredTreeClearsNestedTrustWithoutTouchingNeighbors` `DirectWorkspaceDeviceTest.runtimeRefreshDropsRevokedBindingsButKeepsTheCopy` `ExternalTreePickerTest.persistBindAndRevoke`

## 安装选择和重复进度

新装时允许选择四个 Agent，未确认前不下载。工作区独立可用。下载、解压和校验共用一个进度来源，管理页和详情页分别只显示一条进度。Pi 保留自己的安装状态。总量未知时不显示百分比。测试同时覆盖冷启动、取消和重复进入。

- JVM `AgentFeedbackTest.onlyOneProgressOwnerPerAgent` `AgentFeedbackTest.byteCountsAndProgressAreOnlyForActiveTransfers` `AgentFeedbackTest.notificationDismissalAndCancellationDoNotRetainOldActions`
- 设备 `AgentChooserTest.freshInstallOffersAllAgents` `OnDemandRuntimeTest.isolatedRuntime` `AgentFeedbackDeviceTest.agentsHaveOneProgressIndicatorAndDismissibleNotices`

## 未安装 Agent 的外部配置抛出空指针

2026-12-13 在真实运行环境复现。Antigravity 未安装时，Android 冷启动仍把它的清单发给 `hub/configure`，运行端构造登录命令时直接对为 null 的 `binary` 调用 `replace`，管理页每次启动都提示「外部 Agent 配置失败：Cannot read properties of null (reading 'replace')」。旧用例只发送已安装或非 Antigravity 的清单，没有覆盖未安装入口。

未安装的 Agent 仍需保留清单供应用内安装，但二进制路径和登录命令必须按实际安装状态生成，状态探测报告未安装而不是抛错。已安装时继续使用解析出的绝对路径。

- Node `tools/test-agent-hub-configure.mjs`

## 工具图片与活动状态

图片折叠时不加载原图，展开显示缩略图，点击后按像素预算打开大图，加载失败可重试。已有活跃命令时应显示动作，不能被旧摘要、已完成事件或笼统的等待提示覆盖。只展示官方可见事件和摘要。

- JVM `ToolImagesTest.imageToolsAndFileReads` `ToolImagesTest.fullScreenshotsKeepTheirResolutionWithinPixelBudget` `ActivityStatusTest.aFinishedTrailingItemAndOldFocusDoNotHideAnActiveCommand`
- 设备 `ToolImagePreviewTest.expandAndPreviewOnDevice` `ActivityStatusAcceptanceTest.codexWireSummaryCommandAndExitStatus` `ActivityStatusAcceptanceTest.claudeWireTaskProgressAndFile`

## 折叠区与换行按钮贴边

2026-12-13 在 Android 16 真机的独立显示上复现。Super Agent 的外层抽屉有间距，折叠区内部的项目按钮与工作区卡片却相隔 0 dp。外部目录、批量重命名和聊天操作换行后也相隔 0 dp。插件容器内的按钮、预览失败提示与重试按钮同样贴边。288 dp 宽度下手动派发的最后一个模板被截断。

让直接排列子项的容器设置间距。卡片按需启用内部行距，保留分组列表的分隔线。用实际边界验证单项目、多项目换行、动态隐藏、紧凑和舒展布局，同时点击末行按钮检查结果。

- 设备 `SectionSpacingTest.projectChipsClearTheWorkspaceCardEvenWhenWrapped` `SectionSpacingTest.dispatchTemplatesStayReadableAndSelectable` `SectionSpacingTest.wrappedExternalDirectoryActionsHaveRowSpacing` `SectionSpacingTest.batchRenameOptionsClearTheNextLine` `SectionSpacingTest.narrowQueueDockSeparatesActions` `SectionSpacingTest.pluginContainerSeparatesButtons` `SectionSpacingTest.previewRetryClearsTheFailureMessage` `SectionSpacingTest.cardSpacingOnlySeparatesVisibleChildren`

## 应用角色模型后推理强度丢失

2026-12-13 在 Android 16 真机复现。总控规划选择 Antigravity 的 Gemini 4 Neon，选中「极高」再点「应用」，重新读取设置时 `xhigh` 变成 `null`。手动应用和列表选择各自清空了强度。只验证选择后的高亮会漏掉第二次写入。

两种入口共用模型更新逻辑。重复应用同一模型保留强度。新模型支持该档位或能力未知时也保留，明确不支持时回到自动并告知原因。官方服务商与跟随默认分开解析。检查落盘值、其他角色和各角色实际传给编排宿主的档位。

- JVM `RoleRouteModelTest.reapplyingSameModelNeverResetsEffort` `RoleRouteModelTest.compatibleAliasesUnknownModelsAndDefaultPreserveExplicitEffort` `RoleRouteModelTest.onlyKnownIncompatibilityClearsEffortWhenChangingModels` `SuperAgentCoordinatorTest.allThreeEnginesCompleteUsingTheirOwnRoutingAndFreshResults` `SuperAgentCoordinatorTest.orchestratorPlanDependencyOrderAndAutoReviewReviseLoopWorkEndToEnd`
- 设备 `RoleRouteAndDeletionTest.applyingTheOrchestratorModelPreservesExplicitEffort` `RoleRouteAndDeletionTest.explicitOfficialCatalogKeepsCompatibleEffortWhenDefaultIsThirdParty`

## 删除确认时整页闪烁

2026-12-13 在 Android 16 真机复现。确认删除时业务层立即移除了弹窗，遮罩亮度在白底上从 107 直接跳到 255，三次采样为 107 → 255 → 255。原先只有部分取消路径播放退场动画。同一帧连续激活还会提交两次。

确认操作立即执行，窗口在业务层关闭弹窗时一同淡出卡片和遮罩。退场期间移除交互和副作用。真机用受控时钟分别采样遮罩和卡片，再通过会话、服务商和文件页面验证删除目标、失败恢复及相邻条目。另验收减少动态效果、抽屉返回和重复激活。

- 设备 `RoleRouteAndDeletionTest.confirmingDeletionFadesTheScrimInsteadOfFlashingThePage` `RoleRouteAndDeletionTest.dismissalOnlyFollowsActualRemovalAndAllowsRetry` `RoleRouteAndDeletionTest.repeatedActivationBeforeTheNextFrameDeletesOnlyOnce` `RoleRouteAndDeletionTest.sheetBackDismissesOnlyTheTopConfirmation` `RoleRouteAndDeletionTest.reducedMotionClosesWithoutLeavingAScrim` `RoleRouteAndDeletionTest.conversationDeletionSendsOnceAndRestoresOnFailure` `RoleRouteAndDeletionTest.deletingAProviderLeavesOtherSettingsIntact` `RoleRouteAndDeletionTest.deletingAFileKeepsItsSiblingAndCurrentDirectory`

## 从会话列表和指定轮次新建会话

2026-12-13 在独立测试包中复现。列表复制未打开的 Codex 会话时先恢复了原线程，且复制任务会随原列表项移出屏幕而取消。回复下方缺少按轮新建入口。Agent Hub 按用户消息标识截断会遗漏当轮回答。Antigravity 原生会话只同步索引时还会复制出空记录。旧版还会把复制来源当作父会话。

复制任务跟随页面，只打开独立的新标识。按轮复制在下一条真实提问前截止，失效节点不能改为复制整段。原生记录按完整标识查找，不能用短前缀猜测。保留委派、原生子代理与 Git 分支。Claude SDK 会重新分配消息标识，按轮次和附件内容核对后再复制本地附件索引。

- JVM `DelegationConfigurationTest.independentConversationTitlesRemoveOnlyGeneratedMarkersWithinTheEngineLimit` `DelegationConfigurationTest.savedForkOptionsRestoreAsIndependentWhileDelegationRemainsLinked` `DelegationConfigurationTest.copyNeverUsesOriginalIdOrTurnsAnAgentIntoAnIndependentConversation` `AuditBatch2M2AndroidTest.targetedForkChecksEarlierPagesAndRejectsMissingNode` `AuditBatch2M2AndroidTest.forkedAttachmentsSurviveRemovingSourceWithoutCopyingLaterMessages`
- 设备 `ConversationForkTest.listCopiesUnopenedConversationWithoutResumingIt` `ConversationForkTest.replyActionUsesSelectedTurnEvenWhenPromptsRepeat` `ConversationForkTest.completedTurnStillCopiesWhileNextTurnIsInProgress` `ConversationForkTest.claudeUsesCompleteTurnAndIndependentProviderSettings` `ConversationForkTest.hubUsesCompleteTurnAndIndependentProviderSettings` `ConversationForkTest.invalidCopyDoesNotOpenOrModifySourceAndCanRetry`
- Node `tools/test-claude-turn-lifecycle.mjs` `tools/test-audit-batch2-m2-android.mjs` `tools/test-native-ctl.mjs`

## 滚动到边缘时出现黑条

2026-12-13 确认公共主题仍启用系统过度滚动效果。由主题统一关闭边缘拉伸和发光，聊天记录的下拉加载保留自己的手势处理。验收时用浅色列表分别在顶部和底部保持拖动，采样边缘像素，并检查正常滚动。

- 设备 `ConversationForkTest.scrollingPastBothEndsKeepsScrollingWithoutSystemEdgeEffects`

## 状态栏下方重复显示背景图

2026-12-13 在 Android 16 真机的独立显示上复现。主导航已铺满整屏，SSH、文件、设置和插件页又按扣除系统栏后的高度裁剪同一张图。状态栏下方重复显示图片顶部，切换标签时背景也会错位。之前只验收了图片导入和缩放。

主导航统一绘制背景和纹理，标签只排列内容。独立页面和主题预览保留自己的画布。导入顶端带色带的图片，分别模拟悬浮底栏和固定底栏的留白，切换各标签后与整屏背景逐像素比对顶部两段采样。

- 设备 `BackdropImportAcceptanceTest.floatingTabsKeepOneBackdropBelowTheStatusBar` `BackdropImportAcceptanceTest.dockedTabsKeepOneBackdropBelowTheStatusBar`

## 返回手势遮住背景图

2026-12-13 在 Android 16 真机上复现。原测试只比对静止标签的顶部。拖动返回时，`PageLayers` 给前后两页铺上纯色，左右各拖到一半，文件列表空白处整行 1080 个像素都变色。嵌套设置页各自绘制背景，拖动到 20% 时有 436 个像素错位。模式选择页和气泡工作台也只绘制了纯色。

主标签和局部页面栈分别由最外层绘制背景。返回时按实际位移裁剪上一页，抵消视差，避免内容透到当前页。独立入口使用整窗主题背景。用内置图和导入色带图检查两个方向、回拉、取消、完成和减弱动效，同时核对文件行位移。

- JVM `UiTransitionAndTabStabilityTest.backRevealClipsOnlyTheExposedStripAfterParallax`
- 设备 `FilesScreenTest.returningFromFolderKeepsBackdropAcrossTheListAndRevealedParent` `BackdropImportAcceptanceTest.returningHomeRevealsOnlyTheExposedStripOverTheImportedBackdrop` `BackdropImportAcceptanceTest.rtlLocalStackRevealsOnlyTheExposedStripOverTheImportedBackdrop` `BackdropImportAcceptanceTest.standalonePagesUseTheFullWindowBackdrop`

## 聊天上下边缘持续模糊

2026-12-13 复查发现，长会话松手后仍有黑边。聊天列表只要能往回滚，就在实心顶栏下方绘制 10 dp 磨砂或渐变。白底列表的端点拖动测试没有经过聊天页，漏掉了这层遮罩。当时只移除了顶部遮罩，保留了底部效果。

2026-12-14 消息区已按输入区上沿裁剪，仍在最后 18 dp 叠加磨砂，关闭特效时还会绘制渐变。旧测试要求末行像素发生变化，反而保留了这条横带。停止录制消息列表，阴影仅在输入区内绘制。浅色、深色大字号和生成中切换阴影，检查消息上下沿稳定，并把同一段文字滚到下沿排查常驻渐变。Android 13 及以上另查输入框阴影生效。

- JVM `RuntimeKeepAliveTest.scrollingChatNeverRecordsOrOverlaysTheTimelineForComposerEffects` `FlagshipUxBenchmarkTest.composerShadowUsesOnlyGeometryWithNoMessageTexture`

- 设备 `ChatTopEdgeTest.lightChatKeepsFirstLineClear` `ChatTopEdgeTest.darkChatKeepsFirstLineClear` `ChatTopEdgeTest.streamingChatKeepsFirstLineClear`

## 标签切换和预测性返回

2026-12-14 真机复现。两页透明度之和为一，逐层覆盖仍会二次衰减下层。黑底红蓝页在 96 毫秒时两个通道之和只有 196。两页各占一半时跳往第三页，首帧又变成了纯红。现在仅在切换期间隔离背景，按权重合成页面。连续切换最多保留两个淡出页，反向时用同一帧的参照画面核对颜色。目录和局部返回不额外持有历史页面。

Bot 中心切换时清空了共用搜索词，旧页在退出前先恢复完整列表。房间和 Bot 分开保存搜索与滚动状态，搜索栏与离线提示各绘制一次。快速切换三页后回到原页，应保留原筛选结果。切回房间后，常驻任务页仍暴露同名入口。只有当前页应提供可操作的语义节点。

- JVM `UiTransitionAndTabStabilityTest.thirdTabKeepsBothVisibleFramesAndCanReturnToEitherOne`
- 设备 `PageMotionTest.tabFramesBlendWithoutExposingTheBackdrop` `BotRoomAcceptanceTest.centerKeepsEachSearchWhenTabsChangeQuickly` `BotRoomAcceptanceTest.panelHighlightsChairAndOpensTheirSession`

2026-12-13 在独立验收包复现。文件页按存储域索引决定是否播放动画，同一标签内进入目录时先清空列表，新行横坐标三次采样均为 42 px。转场应在目标数据可绘制后开始。等待读取时保留原列表并屏蔽输入，过期请求不得回写。手势完成后直接接续预览。

长目录验收还复现了应用专属目录为空时误报缺少所有文件访问权限。公共目录可能被分区存储过滤。应用自己的外部文件或缓存目录成功返回空列表时，应直接显示空态。验证时不授予额外存储权限。

单测只看最终页会漏掉动画硬切。普通模式需检查中间帧和快速反向。返回预览跟随实际边缘，取消不改目录历史，提交后只前进一次。减少动态效果单独验证。

- JVM `UiTransitionAndTabStabilityTest.tabBodiesBothMoveAndPassThroughVisibleIntermediateFrames` `UiTransitionAndTabStabilityTest.gestureDirectionIsPhysicalButToolbarAndTabPositionsFollowLayoutDirection` `UiTransitionAndTabStabilityTest.fileBackPreviewUsesTheSameHistoryOrParentAsTheCommittedReturn`
- 设备 `MotionAcceptanceTest.bothTabHostsRenderIntermediateFramesAndReducedMotionSettlesDirectly` `MotionAcceptanceTest.directoryPreviewLeavesHistoryAloneAndRespectsSearchAndHiddenTabs`
- 设备 `FilesScreenTest.openingAndReturningFromFolderMovesListInOppositeDirections` `FilesScreenTest.delayedDirectoryStaysVisibleButInertAndOnlyLatestResultMovesIn` `FilesScreenTest.gridEmptyStateSearchAndGestureReturnRestoreTheScrolledFolder`
- 设备 `PageMotionTest.localPagesReverseInPlaceAndFollowBackGestureWithoutReplaying` `PageMotionTest.conversationRouteMovesOnlyTheFrontPageAndReleasesItAfterPop`

## 安装器提示缺少签名

2026-12-12 核验 GitHub 的 v1.0.6 ARM64 包。文件 SHA-256 与发布记录一致，V2 验证通过，按 API 23 检查时缺少 META-INF/MANIFEST.MF。以应用最低版本为下限会漏掉 JAR 签名缺失。一加 Ace 2 的安装失败仍需在同机用完整文件复测。

打包和发布均要求同一证书的 V1、V2、V3 签名。官方仓库额外匹配已发布证书的 SHA-256。检查 APK 的对齐和摘要，禁止用调试包覆盖正式安装。

- 构建 `:app:verifyReleaseRuntimePackage` `:app:verifyDebugRuntimePackage`
- 验证 `apksigner verify --min-sdk-version 23 --verbose --print-certs`
- 设备 `ArchiveSignatureTest.androidRecognizesSingleSigner`

## 工单存盘失败和下游误派发

2026-12-12 复现。旧协调器发起异步保存后立即创建工作树，存盘失败仍会启动模型。取消父工单只停止了当前会话，排队的子孙仍可能启动。进一步注入合并回执写入失败和运行环境切换，还观察到下游提前执行及旧回调带回已切换环境的工单。

派发前等待保存确认，取消前阻断全部后代。保留环境归属和操作代次。合并回执未持久化时只核对交付结果。真实数据库测试同时验证多次触发只认领一次，普通委派和工单的预留不能超出共享预算。

- JVM `SuperAgentCoordinatorTest.unsavedExecutionMustNotCreateWorktreeOrStartModel` `SuperAgentCoordinatorTest.cancelledParentStopsQueuedDescendants` `SuperAgentCoordinatorTest.lostReceiptWriteKeepsDeliveryPendingUntilInspected` `SuperAgentCoordinatorTest.environmentReplacementNeverImportsRunningWorkFromOldCallbacks` `MaintenancePolicyTest.sameIssueAggregatesAndOnlyVerifiedSuccessResetsTheBaseline`
- 设备 `MaintenanceStoreTest.concurrentClaimsRecoveryAndBudgetAreAtomic` `SuperAgentDeliveryTest.verifiedIntegrationAndStaleConfirmation`
- Node `tools/test-super-agent-maintenance.mjs`

## 审查后内容变化与工单旧写入

2026-12-12 在临时仓库复现。旧版展示 v1 后会将未审的 v2 一并合入。两个工单分别修改下限和上限时各自检查成功，合并后约束失效。旧实现仅测试 Git 冲突和正常保存顺序。直接发送旧记录还能把已合并工单退回执行中。

合并按冻结的集成版本交付，验收绑定到候选、目标、测试文件和合并选项。合并前保存请求，响应丢失时查回执。模型结论和空报告不能代替验证。保存工单要检查预期修订号。部分暂存或清理不确定时保留现场，禁止批量清除。

- JVM `SuperAgentCoordinatorTest.changesInvalidateVerificationAndModelApprovalCannotDeliver` `SuperAgentCoordinatorTest.savedIntentRecoversLostMergeResponseWithoutSecondDelivery` `SuperAgentCoordinatorTest.plannerValidatesAllEdgesAndWaitsForEveryParent`
- 设备 `SuperAgentDeliveryTest.verifiedIntegrationAndStaleConfirmation`
- Node `tools/test-super-agent-worktrees.mjs`

## 空测试文件取得工单验收凭据

2026-12-13 在 GitHub Actions 和本地 Node 24.22.3 复现。未注册用例的文件也收到一条带行号的通过事件。旧检查用源码位置识别真实用例，内置 Node 22.14.0 的占位事件没有行号，单版本验证漏掉了误判。

在测试运行器初始化时加载指定模块，关闭自动文件发现。核对实际用例事件与汇总计数。空文件、空套件、跳过、待办和加载失败都不能取得验收凭据。另用真实嵌套用例检查通过计数。

- Node `tools/test-super-agent-worktrees.mjs`

## 产物工作台超出 DEX 寄存器上限

2026-12-12 独立 Debug 验收包在工作台布局方法使用 256 个寄存器，Release 经 R8 优化后没有暴露该问题。仅提取标题行仍超限。将顶栏、画布和底栏分别编译为独立 Compose 内容后，保留原来的 255 上限，继续检查未压缩的 Debug 包和优化后的 Release 包。

- 构建 `:app:verifyDebugRuntimePackage` `:app:verifyReleaseRuntimePackage`

## 清理、取消与维护工单的授权边界

2026-12-13 复现。人工验收后清除父工单会解除子工单的实测要求。取消父工单后，正在验收或已验收的后代仍能合并。保存合并意图期间取消也未阻止发送。旧测试只检查排队和执行阶段，遗漏验收、清理和持久化交错。清理期间切换环境还可能删掉新环境的同名工单。隔离目录消失后再次清理会强删重建的同名分支。

取消要覆盖整个依赖图，迟到结果只能补充现场信息。已发出的合并保留核对凭据。清理仅解除已满足的普通依赖。清理前后核对环境、工作树和分支提交。维护工单验收及交付都要匹配授权提交，损坏的报告不能降级为人工通过。旧版已取消的工单恢复时作废审批，缺少计数的失败报告不能显示负数。

- JVM `SuperAgentCoordinatorTest.removingManuallyAcceptedParentCannotBypassRequiredTests` `SuperAgentCoordinatorTest.parentCancellationInvalidatesAlreadyVerifiedDescendant` `SuperAgentCoordinatorTest.lateVerificationCannotUndoAncestorCancellation` `SuperAgentCoordinatorTest.cancellingWhileSavingTheIntentStopsDeliveryBeforeTheRpc` `SuperAgentCoordinatorTest.removingAnOldWorktreeCannotDeleteItsNamesakeAfterEnvironmentChange` `SuperAgentCoordinatorTest.deletingAnActiveParentCannotLeaveAReviewOrphaned` `SuperAgentCoordinatorTest.maintenanceVerificationCannotAuthorizeAnotherHead` `MaintenancePolicyTest.malformedStoredEvidenceCannotBecomeAManualPass` `MaintenancePolicyTest.failedOrMalformedReportsNeverBecomeSuccessfulTestEvidence` `MaintenancePolicyTest.failedVerificationWithoutCountersCannotDisplayNegativeTotals` `MaintenancePolicyTest.restoredCancellationCannotDisplayAnApprovalFromAnOlderBuild`
- Node `tools/test-super-agent-maintenance.mjs` `tools/test-super-agent-worktrees.mjs`
- 设备 `SuperAgentDeliveryTest.verifiedIntegrationAndStaleConfirmation`

## 条件派发与延迟巡检

2026-12-13 复现。没有前置任务的失败分支直接启动，深层分支跳过不彻底。失败记录延迟落盘时，等待中的分支需要其他操作才会唤醒。之前用同步保存和短依赖链测试，没有覆盖这些时序。周期检查则把完成时刻或重试时间用作下轮基准，导致计划漂移，漏检窗口提前清空。

规划、直接提交与恢复重试共用条件限制。落盘确认后重新检查队列。按原始计划合并错过的周期，重试和事件采用独立唤醒时间。真机使用充电条件和真实 JobScheduler，检查巡检来源、回执数量、下一轮安排与撤销。

- JVM `SuperAgentCoordinatorTest.failureBranchWaitsForCommitThenRunsWithoutAnotherSignal` `SuperAgentCoordinatorTest.skippedConditionStopsArbitrarilyDeepBranches` `SuperAgentCoordinatorTest.conditionalRootIsNotAnUnconditionalWorker` `SuperAgentCoordinatorTest.directSubmissionRejectsEmptyOrBlankDependencies` `SuperAgentCoordinatorTest.restoredConditionalRootCannotStartOnRetry` `MaintenancePolicyTest.delayedAndMissedTriggersKeepTheOriginalClock` `MaintenancePolicyTest.aRetryMustNotMoveTheNextCalendarRunOrDiscardTheMissedWindow`
- 设备 `SuperAgentDeliveryTest.verifiedIntegrationAndStaleConfirmation`

## 重试推迟常规巡检

2026-12-14 用模拟时钟复现。距常规巡检还有两分钟时检查失败，原逻辑优先读取十五分钟后的重试时间。之前的回归只核对周期基准，遗漏了实际唤醒时刻。失败重试和条件延后都应保留更早的巡检。自动巡检按计划时区处理跨午夜和夏令时，报告与系统调度采用同一计算。

夏令时回拨前若当天的巡检时段已结束，直接查找次日时段会漏掉回拨后再次出现的时段。调度在时区偏移变化时重新判断当前时段。

自定义上限与不限状态分别保存。不限修复不改变项目预算、未知费用拦截、目标授权和无进展停止条件。留空兼容已有项目预算，轮次为零仍暂停派发。

- JVM `MaintenancePolicyTest.scheduledCheckIsNotDelayedByALateFailureOrDeferral` `MaintenancePolicyTest.savedRetryAndReuseSettingsControlTheNextRun` `MaintenancePolicyTest.automaticWindowCoversMidnightMissedChecksRetriesAndDst` `MaintenancePolicyTest.clockRollbackCanReopenAWindowThatAlreadyClosed`
- JVM `MaintenancePolicyTest.optionalRepairLimitsNeverOverrideRevocationOrOutstandingCosts` `MaintenancePolicyTest.foreverAndDisabledLimitsSurviveEditingWithoutChangingOtherPolicies` `MaintenancePolicyTest.invalidLimitsOnlyBlockTheirOwnActiveFields` `MaintenancePolicyTest.optionalLookbackAndAlertsAreLocalToTheirKinds` `MaintenancePolicyTest.unlimitedReuseAndZeroRetriesNeverHideAFailedCheck`
- 设备 `MaintenanceEditorTest.advancedLimitsRestoreDraftValuesAndPreviewTheActualPolicy` `MaintenanceEditorTest.unlimitedAlertAndIssueHistoryStayIndependent` `MaintenanceStoreTest.unlimitedPlanStillHonorsSharedBudgetAndRevocation`

## 维护计划自定义数值被拒绝或改写

2026-12-13 复现。编辑页只提供固定选项，模型校验也会拒绝 25 小时、每天 8 轮和单次 137 分钟。调度按整天换算长周期，导致 25 小时少算 1 小时。旧计划只保存到期时刻，重新编辑一律预填 30 天。旧测试只覆盖预设周期，未核对用户输入、落库和系统任务是否一致。

检查间隔保存数值和单位，整天按本地日历计算，其他间隔按实际时长计算。有效期同时保存天数和到期时刻。旧数据沿用小时单位，按剩余天数回填。修复和项目轮次分别按授权预留，金额按百万分之一美元精确读写。用量告警和修复限额不得串用。

- JVM `MaintenancePolicyTest.customHoursAndRepairLimitsAreNotRestrictedToPresets` `MaintenancePolicyTest.customRepairAndProjectRoundsKeepTheirExactLimits` `MaintenancePolicyTest.minuteIntervalsRestoreAndBoundRetriesWithoutMovingTheSchedule` `MaintenancePolicyTest.oldHoursAndExpiryAndCustomWeeksRemainValidAcrossDst` `MaintenancePolicyTest.badDurationsCannotBecomeGrantsAndDollarValuesRoundTripExactly`
- 设备 `MaintenanceEditorTest.customValuesSurvivePreviewAndOnlyValidNumbersCanRun` `MaintenanceEditorTest.usagePlanReopensWithItsUnitExpiryAndExactThreshold` `MaintenanceEditorTest.projectBudgetReopensAndDistinguishesZeroFromNoLimit` `MaintenanceEditorTest.largeTextKeepsRepairInputsAndActionsReachable` `MaintenanceStoreTest.customPlanReopensAndSchedulesTheExactMinuteAndRoundLimit`

## 真机验收首帧与测试结果

2026-12-13 在系统调度回调之后复现。虚拟显示调用 `setContent` 后首帧尚未挂载，查找「维护报告」直接抛出 `No compose hierarchies found`。另一次控制连接提前断开，测试结果已写入，但运行器在断开 UiAutomation 时出错。

等待按钮期间允许界面暂未挂载，仍须在原时限内找到并点击目标，失败也要撤销测试计划。长任务应保持设备端的测试进程直至正常结束，核对断言、最终状态和退出日志。仅凭 Shell 退出码或前次报告不能判定通过。

- 设备 `SuperAgentDeliveryTest.verifiedIntegrationAndStaleConfirmation`

## 系统安装器被未知来源权限中止

2026-12-13 用户报告 APK 面板选择「系统安装器」后返回 `INSTALL_FAILED_ABORTED: User rejected permissions`。该文案只由 `PackageInstallerSession.setPermissionsResult(false)` 产生；旧实现直接提交安装会话，没有检查 `canRequestPackageInstalls()`，系统在「安装未知应用」未授权时会先展示权限拦截，返回后把会话记成用户拒绝。

系统安装前检查未知来源权限，未授权时打开当前应用的设置页并停止提交会话。系统回调按权限状态区分授权缺失与用户取消，取消不再显示为安装失败。APK 面板在返回时刷新权限状态。

- JVM `ApkAndSyntaxProTest.classifiesSystemInstallerAbortAndPermissionFailures`
- 设备：未执行；需在未授权「安装未知应用」的真机上核对设置跳转、返回刷新和授权后安装

## OMP Code Mode 结果重复脚本

2026-12-13 在 OMP 19.4.11 的 ACP eval 上复现。OMP 在开始事件的内容块中发送 `[js]\n<script>`，完成更新又把同一块和真实输出合并；旧实现把内容块一起拼进结果，时间线已在「编排脚本」展示脚本，结果区再次出现。`cells` 多单元格形式还会被误判为终端命令，长脚本超过运行时 12k 输入缓存后回显过滤失效。

编排脚本只从 rawInput 读取，结果仅保留真实输出。多单元格 `cells` 识别为脚本输入；完成更新缺少 rawInput 时使用开始事件缓存的回显文本，缓存只保留匹配所需的前缀。OMP、Pi、OpenCode 的 start/result 形态分别加入回归。

- JVM `ToolDetailsTest.ompEvalEchoedScriptIsNotRenderedAsResult` `ToolDetailsTest.multiCellEvalInputCountsAsScript` `ToolOrchestrationUiTest.ompMultiCellEvalIsOrchestration`
- Node `tools/test-tool-details.mjs`

## 清理环境的子进程找不到 curl 和 libatomic

2026-12-14 复核历史会话与本机环境。内置 Node 26 动态依赖 `libatomic.so.1`，下载链路直接执行 `curl`，最小 rootfs 两个包都没有（`dpkg -l` 为空，归档里只有 `libcurl3t64-gnutls`）。安装器把二者放在 `/opt/galiais-codex/usr/lib/chatgpt/resources` 和 `/opt/galiais-install-tools/current/node-libs`，只靠启动脚本注入的 `PATH` 与 `LD_LIBRARY_PATH` 生效。白名单环境的子进程（`tools/test-super-agent-clis.mjs`、`tools/test-toolchain-install.mjs`、`env -i`）会丢掉这两条路径，报 `缺少下载工具 curl，请修复本地运行环境` 与 `libatomic.so.1: cannot open shared object file`，验收被误判成环境损坏。

装配时把 `curl` 和 `libatomic.so.1` 补到 guest 的默认查找路径（`/usr/bin/curl`、`/usr/lib/<triplet>/libatomic.so.1`），已存在时保持原样。默认路径生效后不再依赖每个调用方自行转交环境变量。

2026-12-15 本地最新释放构建启动报运行环境启动失败，切换旧版可以启动。隔离执行 `prepare-installer-tools.sh` 复现：脚本在 `set -eu` 下使用未定义的 `triplet`，退出码 2，默认路径链接均未建立；原测试只核对脚本文本，没有实际运行脚本。按架构补齐 `aarch64-linux-gnu` 与 `x86_64-linux-gnu` 映射，并执行脚本验证两种架构均创建预期链接。

- Node `tools/self-test.mjs`

## Codex 目标丢失状态和暂停后续跑

2026-12-13 在独立验收包复现。`/goal` 带目标时被当作普通消息发送，超过预算后聊天页仍只显示目标文字。旧测试只检查了目标名称。Codex 0.177.3 接本地模拟服务时，单独中断当前轮后目标仍为活跃状态。进程重启后目标仍显示活跃，线程却尚未加载。恢复线程会立即开始下一轮，旧路径没有应用自定义计划指令。

命令和聊天菜单共用目标面板，启动前确认预算，同步模型和计划设置，保留线程权限。以服务端返回状态和用量为准，重新进入会话只读取目标，迟到的读取结果不能覆盖新通知。中断任务先暂停目标再停止当前轮。继续使用目标协议，不额外发送聊天消息。清除前确认，失败保留现场。

- JVM `CodexGoalTest.parsesNativeStatesAndKeepsUsage` `CodexGoalTest.pausedAndClearedGoalsRejectLateReadsAndOlderEvents` `CodexGoalTest.statusOnlyRequestsPreserveObjectiveAndBudget` `CodexGoalTest.slashMatchesOnlyAnExactCodexCommandAndPreservesLines`
- 设备 `CodexGoalTest.budgetLimitIsVisibleOnComposer` `CodexGoalTest.slashDraftDoesNotSendChatMessage` `CodexGoalTest.nativeStartPauseAndResumeNeverSendSyntheticTurns` `CodexGoalTest.reloadFailureAndLateReadPreserveNewerGoal` `CodexGoalTest.interruptPausesSchedulingBeforeStoppingCurrentTurn` `CodexGoalTest.clearRequiresConfirmationAndKeepsStateOnFailure` `CodexGoalTest.rejectedSettingsKeepDraftAndDoNotStart` `CodexGoalTest.coldGoalWaitsForSettingsBeforeResuming` `CodexGoalTest.plusMenuOpensGoalWithoutConsumingUnrelatedDraft`

2026-12-13 复核 Codex 0.177.3。旧版把控制命令当作目标，网关还会把 Codex 已转换的推理强度改回 `persistent`。只在完整参数匹配时执行 `pause`、`resume`、`edit` 和 `clear`。清除回包为否时保留目标。持续推理由模型能力决定，启动和恢复使用线程设置。活跃目标的当前轮和后续轮分别更新。网关保留 Codex 解析后的请求值。

- JVM `CodexGoalTest.onlyExactControlArgumentsAreReserved` `CodexGoalTest.persistentIsNamedAndNeverOfferedAsGenericEffort` `DelegationConfigurationTest.persistentIsPreservedForCodexOnlyBeforeModelValidation`
- 设备 `CodexGoalTest.slashPauseResumeAndEditKeepTheExistingObjective` `CodexGoalTest.slashClearWaitsForConfirmationAndRejectsFalse` `CodexGoalTest.persistentSurvivesResumeAndAppliesToNativeGoalSettings` `CodexGoalTest.unsupportedModelDoesNotOfferPersistentOrResumeExhaustedGoal` `CodexGoalTest.customRouteAndOrdinaryChatUsePersistentWithoutAGoal`
Codex 0.177.3 默认关闭 `step_model_switching`，会拒绝当前轮更新。启动参数开启该功能，保留用户配置的显式关闭。已开始的推理步骤不会被重发。普通聊天和原生目标都要验证切换，退出持续推理时向新模型传递其声明的默认档位。

- Node `tools/test-provider-parameters.mjs` `tools/test-agent-control.mjs`

## 异步回答重复显示

2026-12-13 用已答问题、旧轮回复、回传消息和新轮回复复现。旧时间线同时绘制问答卡和回传气泡。直接删除消息会把两轮合并，丢失第一轮的独立回复和用时。

保留原消息和轮次，只隐藏与问答卡完整匹配的回传气泡。带回答标识的消息可以跨轮匹配，卡片晚于消息恢复时也要核对。旧记录只匹配紧邻的下一条消息。附件、执行计划、提交结果未知和后续手写消息保持可见。题干按行内 Markdown 渲染，提交原文保持不变。

- JVM `AsyncUserQuestionsTest.answerEchoHidesOnlyItsBubbleAndKeepsBothFinalsAcrossCacheUpdates`
- 设备 `AsyncQuestionAcceptanceTest.inlineCodeRendersWithoutChangingTheSubmittedText` `AsyncQuestionAcceptanceTest.idleMultipleQuestionsSendOneTurnWithCustomAnswer` `AsyncQuestionAcceptanceTest.runningQuestionIsInteractiveRetryableAndRestored` `AsyncQuestionAcceptanceTest.restoredBatchExpandsWithoutExposingSecretAnswers`

## Codex 检查更新遇到 GitHub 限流

2026-12-13 用已安装 0.177.3 的隔离环境复现。GitHub 匿名 API 配额耗尽时返回 403，管理页直接显示 curl 错误。旧测试模拟了更新器的返回值，未经过版本查询和归档校验。

查询接口不可用时读取 OpenAI 的 GitHub 正式发布页。主程序和代码模式组件必须匹配同一版本与架构，分别核对下载地址和同一行的 SHA-256。信息缺失、冲突或重复时停止更新，保留已安装版本。测试覆盖并发检查、403、429、清单异常和服务恢复。另在 ARM64 隔离目录下载并安装 0.177.4，重开更新器复查版本。

- Node `tools/test-cli-watch.mjs`

## Mobile Use 急停按钮遮挡操作目标

2026-12-13 按两种旧窗口的布局参数复算。360 × 800 dp 可用区域内，右上角的点击位置 x 336、y 56 落在按钮内。旧窗口跟随动作文案变宽，无障碍与普通悬浮窗各自实现，均未检查手势坐标。

两种窗口共用固定尺寸和贴边位置。注入主屏手势前检查实际窗口是否已让开，双指分别检查。手动拖动才保存位置，系统取消触摸不能触发急停。副屏通过审批后恢复操作指示，不使用副屏坐标移动主屏按钮。

- JVM `MobileUseAndParityTest.stopButtonClearsToolbarAndRespectsSafeEdgesAfterRotation` `MobileUseAndParityTest.stopButtonAvoidsTapsDragsAndBothFingersWithoutLosingUserDock`
- 设备 `MobileUseImeTest.floatingStopAvoidsGesturesAndKeepsEditorFocus`

## Mobile Use 副屏反复拉起主屏输入法

2026-12-13 在 Android 16 真机复现。独立焦点未隔离输入法，系统对副屏返回策略 1，会把键盘请求转到主屏。旧测试在两个屏幕上都禁止自动弹出键盘。无障碍写入未聚焦输入框时还会多点一次。Root 单次命令退出时会回收同组的副屏服务，导致连接超时。

副屏服务先验证独立焦点，设置并回读仅限副屏的隐藏策略，成功后才返回屏幕编号。失败立即释放副屏。Root 副屏服务单独建组，连接关闭时退出。无障碍直接写入，明确提交时才按需聚焦。测试保留输入框默认的键盘行为，核对主屏输入法窗口、重复输入、提交、密码框保护和副屏重建。

同日运行服务商切换验收时复发。系统记录显示验收副屏连续请求三次键盘。旧测试只覆盖 Mobile Use 服务，独立验收包自行创建的副屏仍使用策略 1。普通验收和系统选择器副屏都要在启动页面前检查系统授予的标志，复用副屏服务设置并回读策略 2。验证失败立即释放，禁止修改主屏策略。测试在创建、输入和释放期间持续检查主屏键盘窗口。

- 设备 `MobileUseImeTest.acceptanceDisplaysIsolateEditorsFromTheMainScreen` `ProviderSwitchTest.activeTurnBlocksSwitchUntilIdleThenManualModelIsApplied`
- 设备 `MobileUseImeTest.isolatedDisplayNeverRoutesEditorRequestsToMainScreen` `MobileUseImeTest.accessibilityWritesWithoutSyntheticClicksOrFocusChanges`

## 本机构建无实时反馈并被 15 分钟超时取消

2026-12-15 用户报告软件内打包等待 30 分钟没有反应。现场日志显示 19:08:53 开始的 Debug 本机构建默认执行 R8 与资源裁剪，停留在 `:app:minifyDebugWithR8` 17 分 51 秒后因 Gradle 客户端断开被取消；19:27:32 的第二次构建在运行环境重启时终止。旧实现只在请求结束时返回一段输出，界面只有静态加载文案；插件内核 15 分钟超时短于手机端完整构建所需时间，界面 920 秒超时也与服务端不一致。

构建输出改为流式上报，插件内核按节流间隔推送最近任务行、输出尾部和已用时，结束时发送成功、失败或超时事件；界面订阅进度并展示动态计时、当前任务和实时日志，失败后保留输出尾部。本机构建硬超时统一为 30 分钟，界面和 CLI/Agent 控制调用不再设置更短的客户端超时；超时和失败错误包含退出码或信号及最近输出。行为测试使用真实内核与构建脚本桩覆盖流式事件、超时终止和失败诊断。

- Node `tools/test-self-build.mjs`

## 主屏输入时副屏操作或验收收起键盘

2026-12-15 用户反馈主屏已展开的键盘在副屏操作或验收中被收起。旧用例只验证键盘原本关闭的情况。单测复现了两个漏判。输入法服务已报告隐藏时，窗口仍可能可见。无障碍点击和仅写入也可能触发编辑器切换。另有验收用例直接请求隐藏输入法。

副屏检查主屏窗口和输入法服务，结合无障碍可见信号。状态不明时不执行，等待后连续确认收起才继续。每次注入重新核对目标窗口。验收在打开主屏和副屏窗口前使用相同检查。独立副屏只观察键盘状态。新增主屏验收在自己的编辑框内验证键盘、焦点和草稿，关闭该键盘后再打开副屏。

- JVM `MobileUseAndParityTest.mainImeStillVisibleDuringInputMethodTransitions` `MobileUseAndParityTest.secondaryActionsCanOpenEditorsEvenWithoutInjectingTouch` `MobileUseAndParityTest.imeVisibilityIsScopedToTheMainWindowAndCannotBeInferredFromFailures`
- JVM `MobileUseAndParityTest.waitingForImeRejectsFlickerTimeoutAndCancellation` `MobileUseAndParityTest.resumedInputChecksFocusFromTheSameDisplaySnapshot` `MobileUseAndParityTest.secondaryDisplayYieldsWhileMainDisplayImeIsVisibleAndAllowsNonDisruptiveOps`
- 设备 `ChatAcceptanceTest.secondaryLaunchWaitsWithoutDismissingTheActiveKeyboard` `AsyncQuestionAcceptanceTest.idleMultipleQuestionsSendOneTurnWithCustomAnswer` `MobileUseImeTest.acceptanceDisplaysIsolateEditorsFromTheMainScreen`
