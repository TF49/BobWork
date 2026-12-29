# DeepSeek 账号

[English](account.md) | 中文

[dsh-deepseek-account](../../packages/account/deepseek-account) 的账号服务通过系统浏览器完成登录，把得到的授权作为[凭据 seam](credentials.zh.md) 的一条凭据记录保存，并向 Host 消费方释放按请求的账号凭据。消费方只说明一次请求的目标地址并取得该请求所携带的请求头；它们既不读取已存 token，也不选择其请求头，也不决定哪个来源可以接收它。客户端通过不携带凭据的 `account` Remote 命名空间观察账号状态。

来源：[`packages/account/deepseek-account/src/index.ts`](../../packages/account/deepseek-account/src/index.ts)

## 请求凭据

`resolveRequestCredential(url)` 仅限 Host。未登录、凭据删除进行中，以及目标地址不在配置的 `inferenceOrigin` 之内时，它回答 `undefined`；否则返回一个 `AccountRequestCredential`：可直接发送的 `headers` 以 `x-dsh-auth-token` 携带 token，并包含客户端元数据（如有）；`reject()` 仅在已存授权仍与该 token 一致时删除它，并隔离存储失败，使调用方报告的是目标地址的拒绝。使用 `credentialHeaders ?? headers` 计算按凭据区分的缓存键，不计入客户端元数据。其 `revoked` 信号在账号退出该 token 所属的登录时中止，无论退登由用户发起还是由拒绝触发，且在 `deepseek-account/signed-out` 的监听器返回之后；账号模型路由和 DeepSeek Web 提供方让携带该 token 的每个模型、Files、Search 与 Fetch 请求受它约束，因此即使发出请求的插件已卸载，退登仍会结束这些请求。消费方不直接调用它：[`ctx.deepseekAuth`](../../packages/account/deepseek-auth/README.zh.md) 代 `deepseek-account` 模型路由和 DeepSeek Web 提供方索取这份凭据，目标地址位于该路由基础地址的 origin 之下；没有该路由时，位于 `DEEPSEEK_BASE_URL` 的 origin 之下。`reject()` 在被调用时挂载的账号服务上执行，因此请求与目的地应答之间发生的重载仍会移除授权；没有挂载的服务时，授权留给下一个挂载的服务处理。已被替换的账号服务释放的凭据，其信号保持未中止，因为替换后的服务只撤回自己释放的凭据。

按账号计费的模型路由在 `ctx.effect()` 内用 `registerRunningTaskReport(report)` 注册运行中任务报告；只要有报告回答 true，`hasRunningAccountTasks()` 就回答 true，使退登确认能够提醒退登将打断的工作。`deepseek-account/signed-out` 之后取消这些工作由路由插件负责；比插件存活更久的请求通过其凭据的 `revoked` 信号结束，插件为该请求提供的失败回调随后取消这些工作。

## 内嵌 Platform 凭证

PlatformSession 是 getPlatformSession 返回的仅限 Host 快照：origin 指定所配置的 Platform 签发来源，token 包含其已存账号凭证。userId 复制最近一次成功 getProfile 得到的稳定账号 ID；尚无一次成功读取或资料不含 ID 时为 null。快照复用该 ID，不自行发起资料请求，因此 ID 未知时只会让 userId 为 null，而不会延迟调用方；资料读取首次取得稳定 ID 或该 ID 变化时仅通知使用 `watch(signal, true)` 的 Host 订阅者，供标识使用方重新读取快照。使用方以 origin 和 userId 作为持久化浏览器存储的键，为 null 时退回临时存储。账号已退登或读取凭证期间凭证变化时不返回快照；签发来源不匹配时失败。原生使用方负责在凭证变化时使文档失效。账号 Remote API、AccountView 和 AccountDetails 均不包含此快照。

AccountDetails.balance 将充值钱包投影为 value、赠送钱包投影为 bonusWallets，分别保留币种和十进制余额字符串。查询失败不包含钱包数组。

通知查询返回 AccountNotificationBatch，包含服务端的 nextPollAfterSeconds 和按服务端顺序排列的通知。每条 AccountNotification 携带不透明 id、createdAt、可为 null 的 displayUntil、本地化的 title 与 body、有序 actions 以及可选的 JSON data，绝不包含凭证。getNotificationContent 按 id 读取一条通知，包括已消费的通知；reportNotificationEvent 为其上报 displayed、cta_clicked 或 dismissed。通知操作通过 x-client-locale 传递发起界面的语言，不使用语言查询参数。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbobaccount--bobaccount"></a>

### `ctx.bobAccount` — `BobAccount`

Password sign-in, session renewal, model key and model routes of one Bob API account.

```ts cordis-catalog
/**
 * Read whether an account is signed in and the latest sign-in attempt.
 * @returns a snapshot without credentials.
 */
@Remote async getState(): Promise<AccountView>

/**
 * Read the account's display identity from the site.
 * @param client - identity of the requesting UI; unused, kept for the shared account interface.
 * @returns the profile outcome, or null while signed out.
 */
@Remote async getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null>

/**
 * Read the account balance from the site, in the currency the site displays.
 * @param client - identity of the requesting UI; unused, kept for the shared account interface.
 * @returns the balance outcome, or null while signed out.
 */
@Remote async getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null>

/**
 * Read one of the signed-in user's usage listings with the sign-in session. Only the usage paths are sent, and
 * the answer carries the site's body as it came, which holds no credential.
 * @param path - one of the usage paths.
 * @param query - query parameters; absent values are left out.
 * @param signal - cancellation.
 * @returns the site's answer, or why there was none.
 * @throws {Error} for a path that is not a usage path.
 */
async readUsage(path: BobUsagePath, query: Readonly<Record<string, string | number | undefined>>, signal?: AbortSignal): Promise<BobUsageRead>

/**
 * Send one request of the skills plugin with the sign-in session. Only the skill paths are sent: the catalog, the
 * user's own submissions, a package path of the catalog's form, and a new submission, which is never repeated.
 * @param request - what to send.
 * @param signal - cancellation.
 * @returns the site's answer, or why there was none.
 * @throws {Error} for a package path that is not of the catalog's form.
 */
async skillRequest(request: BobSkillRequest, signal?: AbortSignal): Promise<BobSkillRead>

/**
 * What reading and pricing the account's usage needs: the key in use, the site's currency and model prices.
 * @returns the context; `signed-out` without a session, `unavailable` while the site's display settings cannot be read.
 */
async usageContext(): Promise<BobUsageContext | 'signed-out' | 'unavailable'>

/**
 * Account notifications; Bob API publishes none.
 * @param client - identity of the requesting UI; unused.
 * @returns null, the answer of an account without notifications.
 */
@Remote getNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null>

/**
 * Content of one account notification; Bob API publishes none.
 * @param id - notification identity; unused.
 * @param client - identity of the requesting UI; unused.
 * @returns null.
 */
@Remote getNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null>

/**
 * Report a notification interaction; Bob API publishes none.
 * @param id - notification identity; unused.
 * @param event - interaction; unused.
 * @param client - identity of the requesting UI; unused.
 * @returns false: nothing was reported.
 */
@Remote reportNotificationEvent(id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata): Promise<boolean>

/**
 * Read what the site requires before a password sign-in.
 * @returns the site's sign-in settings, or why they could not be read.
 */
@Remote async getLoginOptions(): Promise<BobLoginOptions | BobFailure>

/**
 * Read the account name to fill in on the sign-in page. It is kept through sign-out and session expiry.
 * @returns the name kept for this site, and whether to offer keeping the next one.
 */
@Remote async getRememberedLogin(): Promise<BobRememberedLogin>

/**
 * Remove the kept account name at once, and keep none until a sign-in asks for it again.
 * @returns the state after the removal.
 */
@Remote async forgetLogin(): Promise<BobRememberedLogin>

/**
 * Request a new slider puzzle for the sign-in being prepared. Every puzzle allows one answer; a wrong answer or
 * a failed sign-in needs a new one.
 * @returns the puzzle, or why none could be issued.
 */
@Remote async createCaptcha(): Promise<BobCaptchaChallenge | BobFailure>

/**
 * Submit the person's answer to a slider puzzle. On success the proof stays with the sign-in being prepared and
 * the next password submission uses it.
 * @param answer - the position and the recorded movement.
 * @returns whether the site accepted it.
 */
@Remote async verifyCaptcha(answer: BobCaptchaAnswer): Promise<BobCaptchaVerification>

/**
 * Sign in with the account password. The password is sent once, encrypted when the site asks for it, and is not
 * kept. A request whose answer is lost is not sent again.
 * @param username - account name as typed.
 * @param password - password exactly as typed.
 * @param remember - whether a completed sign-in keeps the account name for the next one; otherwise a kept name is removed.
 * @returns signed in, a required second step, a required slider puzzle, or the failure.
 */
@Remote async signInWithPassword(username: string, password: string, remember: boolean): Promise<BobSignInResult>

/**
 * Finish a sign-in with the code of the account's second step.
 * @param code - authenticator code or backup code, as typed.
 * @returns signed in, or the failure; a wrong code may be corrected until the step expires.
 */
@Remote async submitTwoFactor(code: string): Promise<BobSignInResult>

/**
 * Drop the sign-in being prepared: the slider proof and a pending second step.
 * @returns the current account state.
 */
@Remote abandonSignIn(): Promise<AccountView>

/**
 * Browser sign-in of the shared account interface. Bob API signs in with a password inside the app, so no
 * browser attempt starts.
 * @param client - identity of the requesting UI; unused.
 * @param callbackOrigin - unused.
 * @param loginSource - unused.
 * @returns the current account state.
 */
@Remote startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView>

/**
 * Cancel a browser sign-in attempt of the shared account interface; none exists here.
 * @param attemptId - unused.
 * @returns the current account state.
 */
@Remote cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView>

/**
 * Sign out: end the session on the site when it can be reached, then remove the session cookie and the model
 * key from this machine. The key itself stays on the site and is reused by the next sign-in.
 * @param client - identity of the requesting UI; unused.
 * @returns the signed-out state; local removal does not depend on the site's answer.
 */
@Remote signOut(client: AccountClientMetadata): Promise<AccountView>

/**
 * Register a report of running work that signing out would interrupt.
 * @param report - answers whether such work is running now.
 * @returns the disposer removing the report.
 */
registerRunningTaskReport(report: () => boolean): () => void

/**
 * Inspect running work before sign-out.
 * @returns whether a running task uses one of the account's model routes.
 */
@Remote hasRunningAccountTasks(): boolean

/**
 * Read whether the account's models are ready to use.
 * @returns the state, with the reason and the key's name when the person has to act.
 */
@Remote getModelAccess(): BobModelAccess

/**
 * Open or close long context for a conversation. Until it is open, the conversation's requests to a model billed in
 * tiers stay within the first tier; the choice also covers the subagents of the conversation.
 * @param agent - the conversation's agent.
 * @param enabled - whether its requests may be longer.
 * @param signal - cancellation before the choice is recorded.
 * @returns fulfillment once the choice is stored; it applies from the next request.
 */
@Remote async setLongContext(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void>

/**
 * List the origins model requests may go to: the site itself, then the nodes the site lists.
 * @returns the origins, with the one model requests use marked.
 */
@Remote async listApiNodes(): Promise<BobApiNodeList>

/**
 * Send model requests through one origin. The choice is kept on this computer and outlasts sign-out.
 * @param id - a node id from {@link listApiNodes}, or empty for the site itself.
 * @returns the origins after the choice, or `rejected` when the site does not list the node.
 */
@Remote async selectApiNode(id: string): Promise<BobApiNodeList | BobFailure>

/**
 * Check the model key again and list the account's models and their prices. A key is created only on the first
 * sign-in of this installation; afterwards this only reads.
 * @param rebind - look the key up by name again, after the person replaced it on the site.
 * @returns the state after the check.
 */
@Remote async retryModelAccess(rebind: boolean): Promise<BobModelAccess>

/**
 * Choose the model new conversations start with. A chosen model stays the default when a conversation picks
 * another; without one, the model last chosen in a conversation becomes the default.
 * @param choice - a provider and model the account offers, or null to follow the model last chosen.
 * @returns the model access with the new default, or `rejected` when the account does not offer the model or the
 * Host serves no default model.
 */
@Remote async setDefaultModel(choice: BobModelChoice | null): Promise<BobModelAccess | BobFailure>

/**
 * The models the current key listed, including those no chat route serves, such as image models.
 * @returns the model IDs in the site's order; empty until a key listed its models.
 */
listedModelIds(): string[]

/**
 * Send one request to the site's model API under the current model key. The key goes only to the configured
 * site origin and is never returned.
 * @param path - path of the model API below `/v1/`, such as `/v1/images/generations`.
 * @param body - a `FormData`, sent as `multipart/form-data`, or a JSON value.
 * @param options - deadline of the request in milliseconds, the caller's cancellation, and the conversation the
 * request belongs to, which the site receives in its headers.
 * @returns the answer, or why there is none. The caller's cancellation rejects with the signal's reason.
 */
async requestModelApi( path: string, body: unknown, options: { timeoutMs: number; signal?: AbortSignal; sessionId?: string }, ): Promise<BobModelApiResult>

/**
 * List the account's keys, so the person can choose the one model requests use.
 * @returns the keys in the site's order, or why they could not be read. The keys themselves are not included.
 */
@Remote async listKeys(): Promise<BobKeyList | BobFailure>

/**
 * Use one of the account's keys for model requests, and list the models it offers. The choice is kept for this
 * account on this installation. A key the person selects is used as it is.
 * @param id - the key's id from {@link listKeys}.
 * @returns the model access with the selected key, or why the key could not be read.
 */
@Remote async selectKey(id: number): Promise<BobModelAccess | BobFailure>

/**
 * Subscribe to session expiry without replay.
 * @param signal - subscription lifetime; service disposal also ends it.
 * @returns expiry notifications emitted during the subscription.
 */
@Remote({ mode: 'stream' }) async *watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'>

/**
 * Subscribe to account state, starting with the current state.
 * @param signal - subscription lifetime.
 * @returns the state after every sign-in, sign-out and expiry.
 */
@Remote({ name: 'watch', mode: 'stream' }) async *watchState(signal: AbortSignal): AsyncIterable<AccountUpdate>
```

Types: [Agent](core.zh.md)

Source: [`packages/account/bob-account/src/index.ts`](../../packages/account/bob-account/src/index.ts)

<a id="ctxbobdouyin--bobdouyinservice"></a>

### `ctx.bobDouyin` — `BobDouyinService`

The Douyin library, the creator monitor, the processing queue, the tools, the install checks, and the Remote API.

```ts cordis-catalog
/**
 * Follow the sign-in, the creators and the queue: the current state first, then the state after each change.
 * @param signal - subscription lifetime; service disposal also ends it.
 * @returns the overview after each change.
 * @throws {RemoteError} `bobDouyin/owner-only` for a caller that is not the owner.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<DouyinOverview>

/**
 * List works of the library.
 * @param query - search text, filters and page.
 * @returns the page.
 * @throws {RemoteError} `bobDouyin/invalid` for a malformed query.
 */
@Remote async works(query: DouyinWorkQuery): Promise<DouyinWorkPage>

/**
 * Everything the library keeps about a work.
 * @param awemeId - the work.
 * @returns the work, or `not-found`.
 */
@Remote async work(awemeId: string): Promise<DouyinWorkDetail | DouyinFailure>

/**
 * Add a work from a share text or link and queue it ahead of monitor finds.
 * @param share - the pasted text.
 * @param signal - Client cancellation.
 * @returns the work's id, or why it was not added.
 */
@Remote async analyze(share: string, signal: AbortSignal): Promise<{ readonly status: 'queued'; readonly awemeId: string } | DouyinFailure>

/**
 * Process a work again from its first missing step, or analyze it again when `reanalyze` is set.
 * @param awemeId - the work.
 * @param reanalyze - whether to write a new analysis of a processed work.
 * @returns `queued`, or `not-found`.
 */
@Remote async retry(awemeId: string, reanalyze: boolean): Promise<{ readonly status: 'queued' } | DouyinFailure>

/**
 * Take a work off the queue, stopping it when it runs.
 * @param awemeId - the work.
 * @returns `cancelled`, or `not-found` when it is not queued.
 */
@Remote async cancel(awemeId: string): Promise<{ readonly status: 'cancelled' } | DouyinFailure>

/**
 * Delete a work, its analyses and its video.
 * @param awemeId - the work.
 * @returns `removed`, or `not-found`.
 */
@Remote async removeWork(awemeId: string): Promise<{ readonly status: 'removed' } | DouyinFailure>

/**
 * A work's transcript and analysis as Markdown.
 * @param awemeId - the work.
 * @returns the text, or `not-found`.
 */
@Remote async markdown(awemeId: string): Promise<{ readonly status: 'markdown'; readonly text: string } | DouyinFailure>

/**
 * Show a work's downloaded video in the file manager with `revealCommand`.
 * @param awemeId - the work.
 * @returns `shown`; `unavailable` when `revealCommand` is empty; `not-found` when no video is kept.
 */
@Remote async reveal(awemeId: string): Promise<{ readonly status: 'shown' } | DouyinFailure>

/**
 * Monitor a creator.
 * @param input - the creator's page or a share link of it.
 * @param intervalHours - hours between checks; one of the configured intervals.
 * @param maxPerCheck - most new works one check queues.
 * @returns the creator, or why it was not added.
 */
@Remote async addCreator(input: string, intervalHours: number, maxPerCheck: number): Promise<DouyinCreator | DouyinFailure>

/**
 * Change a creator's settings.
 * @param id - the creator.
 * @param patch - the settings to change.
 * @returns the creator, or `not-found`.
 */
@Remote async updateCreator(id: string, patch: DouyinCreatorPatch): Promise<DouyinCreator | DouyinFailure>

/**
 * Stop monitoring a creator; their works stay in the library.
 * @param id - the creator.
 * @returns `removed`, or `not-found`.
 */
@Remote async removeCreator(id: string): Promise<{ readonly status: 'removed' } | DouyinFailure>

/**
 * Check a creator as soon as the gap between checks allows.
 * @param id - the creator.
 * @returns `scheduled`, or `not-found`.
 */
@Remote async checkNow(id: string): Promise<{ readonly status: 'scheduled' } | DouyinFailure>

/**
 * Open Douyin in a visible window of the built-in browser so the user signs in or passes a verification themself.
 * @returns the sign-in state once the window is closed.
 */
@Remote async openDouyin(): Promise<DouyinLogin>

/**
 * Sign the built-in browser out of Douyin.
 * @returns the sign-in state afterwards.
 */
@Remote async signOut(): Promise<DouyinLogin>
```

Source: [`packages/account/bob-douyin/src/index.ts`](../../packages/account/bob-douyin/src/index.ts)

<a id="ctxbobmemory--bobmemoryservice"></a>

### `ctx.bobMemory` — `BobMemoryService`

Per-project memory files, the memory tools, the memory index of each request, background review, and the Remote list.

```ts cordis-catalog
/**
 * The project of a Session's current working directory.
 * @param session - the Session.
 * @returns its project.
 */
projectOf(session: Session): Promise<BobMemoryProject>

/**
 * Follow the memories of a project: the current list first, then the list after each change.
 * @param directory - absolute project directory, such as a Session's working directory.
 * @param signal - subscription lifetime; service disposal also ends it.
 * @returns the memory list after each change.
 * @throws {RemoteError} `bobMemory/owner-only` for a caller that is not the owner, `bobMemory/rejected` for a relative directory.
 */
@Remote({ mode: 'stream' }) async *watch(directory: string, signal: AbortSignal): AsyncIterable<BobMemoryListing>

/**
 * Save a memory the user wrote.
 * @param directory - absolute project directory.
 * @param draft - the memory.
 * @param signal - Client cancellation.
 * @returns the saved memory, or the equal memory saved before.
 * @throws {RemoteError} `bobMemory/rejected` with the store's reason when the memory is not accepted.
 */
@Remote async save(directory: string, draft: BobMemoryDraft, signal: AbortSignal): Promise<BobMemoryRecord>

/**
 * Change the title and text of a memory.
 * @param directory - absolute project directory.
 * @param id - the memory.
 * @param edit - the new title and text.
 * @param signal - Client cancellation.
 * @returns the changed memory.
 * @throws {RemoteError} `bobMemory/rejected` with the store's reason when the change is not accepted.
 */
@Remote async edit(directory: string, id: BobMemoryId, edit: BobMemoryEdit, signal: AbortSignal): Promise<BobMemoryRecord>

/**
 * Move a memory to the project's archive.
 * @param directory - absolute project directory.
 * @param id - the memory.
 * @param signal - Client cancellation.
 * @throws {RemoteError} `bobMemory/rejected` with reason `MEMORY_NOT_FOUND` when no active memory has the id.
 */
@Remote async forget(directory: string, id: BobMemoryId, signal: AbortSignal): Promise<void>
```

Types: [Session](session.zh.md)

Source: [`packages/account/bob-memory/src/index.ts`](../../packages/account/bob-memory/src/index.ts)

<a id="ctxbobnotify--bobnotifyservice"></a>

### `ctx.bobNotify` — `BobNotifyService`

Notifications, robot messages, and remote stop.

```ts cordis-catalog
/**
 * Answer one robot message: list the running tasks, stop all of them, or stop one by its number in the list.
 * @param message - the message text.
 * @returns the reply.
 */
async answer(message: string): Promise<string>

/**
 * List the saved group robots.
 * @returns each robot without its address or secret.
 * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
 */
@Remote async imTargets(): Promise<BobNotifyImTarget[]>

/**
 * Save a group robot.
 * @param input - its platform, webhook address, and optional signing secret.
 * @returns the saved robot, or `invalid` when the address is not a webhook of that platform.
 * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner, `bobNotify/invalid` for a malformed input.
 */
@Remote async addImTarget(input: BobNotifyImTargetInput): Promise<BobNotifyImSaved>

/**
 * Remove a group robot.
 * @param id - the robot's identity.
 * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
 */
@Remote async removeImTarget(id: string): Promise<void>

/**
 * Send a test message to a group robot.
 * @param id - the robot's identity.
 * @returns whether the robot accepted it, or `missing` for a robot that is not saved.
 * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
 */
@Remote async testImTarget(id: string): Promise<BobNotifyImSent>

/**
 * Read the DingTalk robot that takes stop commands.
 * @returns its connection state and client ID.
 * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner.
 */
@Remote async remoteStop(): Promise<BobNotifyRemoteStop>

/**
 * Save or remove the DingTalk robot that takes stop commands, and connect it.
 * @param input - the application's credentials, or null to remove them.
 * @returns the robot's state after the change.
 * @throws {RemoteError} `bobNotify/owner-only` for a caller that is not the owner, `bobNotify/invalid` for a malformed input.
 */
@Remote async setRemoteStop(input: BobNotifyRemoteStopInput | null): Promise<BobNotifyRemoteStop>
```

Source: [`packages/account/bob-notify/src/index.ts`](../../packages/account/bob-notify/src/index.ts)

<a id="ctxbobskills--bobskillsservice"></a>

### `ctx.bobSkills` — `BobSkillsService`

The skill catalog, installs into the skills directory with their components, checks, and exports.

```ts cordis-catalog
/**
 * Register a check of a library skill; its plugin calls this inside `ctx.effect()`.
 * @param check - the check.
 * @returns the disposer that withdraws it.
 */
registerCheck(check: BobSkillCheck): () => void

/**
 * List the catalog: shipped skills and the library's verified catalog, where a skill both list comes from the one of
 * the higher version, each with its state in the skills directory.
 * @param options - `refresh` reads the library's catalog again instead of reusing a recent read.
 * @param signal - Client cancellation.
 * @returns the catalog and how the library's catalog was read.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner.
 */
@Remote async catalog(options: { readonly refresh: boolean }, signal: AbortSignal): Promise<BobSkillCatalog>

/**
 * List what installing a catalog skill would write and set up.
 * @param id - the skill id.
 * @param version - the catalog version the caller saw.
 * @param signal - Client cancellation.
 * @returns every file, marking the ones that could run, and the components, or why there is no preview.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed
 * id or version.
 */
@Remote async preview(id: string, version: string, signal: AbortSignal): Promise<BobSkillPreview | BobSkillFailure>

/**
 * Install a catalog skill, or update a copy Bob Work installed at an older version and nobody changed since: first
 * the components that apply on this platform, in catalog order, then the skill's files. A failed or cancelled
 * component undoes every earlier change. An entry Bob Work did not install, or one changed since install, is left
 * as it is.
 * @param id - the skill id.
 * @param version - the catalog version the caller previewed.
 * @param signal - Client cancellation; it stops the install at the next step and undoes it.
 * @returns progress after each change; the last carries the installed entry or why nothing was kept.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed
 * id or version.
 */
@Remote({ mode: 'stream' }) async *installSkill(id: string, version: string, signal: AbortSignal): AsyncIterable<BobSkillInstallProgress>

/**
 * Remove a skill Bob Work installed by moving its directory into the backups, changed or not, and undo what its
 * components changed: bundles it installed or switched on, unless another installed skill uses them, and helper
 * programs it unpacked. Downloaded speech models and the data of the skill's plugins stay.
 * @param id - the skill id.
 * @returns the backup path and changes that could not be undone, or why nothing was moved.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
 */
@Remote async removeSkill(id: string): Promise<BobSkillRemoved | BobSkillFailure>

/**
 * Check an installed library skill: each component that applies on this platform, then each check its plugins
 * registered. A check that throws reads as failed; a check's own run bounds its time.
 * @param id - the skill id.
 * @param signal - Client cancellation.
 * @returns a row per check, or `not-installed` for a skill with neither a component record nor a registered check.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
 */
@Remote async checkSkill(id: string, signal: AbortSignal): Promise<BobSkillChecks | BobSkillFailure>

/**
 * Start the repair a registered check offers, such as opening a sign-in window.
 * @param id - the skill id.
 * @param checkId - the check id.
 * @returns once the repair returns, or `unknown` for a check without a repair.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
 */
@Remote async repairCheck(id: string, checkId: string): Promise<{ readonly status: 'repaired' } | BobSkillFailure>

/**
 * List the skills the user owns in the skills directory, such as the ones `/save-skill` wrote.
 * @returns them by id.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner.
 */
@Remote async userSkills(): Promise<BobUserSkills>

/**
 * Write a skill the user owns as `<exportDir>/<id>.zip`, checked against the package limits, to propose it to the
 * library in a pull request.
 * @param id - the skill's directory name.
 * @returns the zip's path and the page that explains the pull request, or why nothing was written.
 * @throws {RemoteError} `bobSkills/owner-only` for a caller that is not the owner, `bobSkills/invalid` for a malformed id.
 */
@Remote async exportSkill(id: string): Promise<BobSkillExported | BobSkillFailure>
```

Source: [`packages/account/bob-skills/src/index.ts`](../../packages/account/bob-skills/src/index.ts)

<a id="ctxbobusage--bobusageservice"></a>

### `ctx.bobUsage` — `BobUsageService`

The account's usage read from the site, task costs, and spending caps.

```ts cordis-catalog
/**
 * Read one page of the account's billed requests, newest first.
 * @param query - page, period and filters.
 * @param signal - Client cancellation.
 * @returns the page, or why there is none.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
 */
@Remote async logs(query: BobUsageLogQuery, signal: AbortSignal): Promise<BobUsageLogPage | BobUsageFailure>

/**
 * Read the account's usage per local day and model.
 * @param query - days, the user's time zone and the key filter.
 * @param signal - Client cancellation.
 * @returns every day of the period, or why there is none.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
 */
@Remote async daily(query: BobUsageDailyQuery, signal: AbortSignal): Promise<BobUsageDaily | BobUsageFailure>

/**
 * Make a CSV file of the account's billed requests in a period, newest first.
 * @param query - period, filters and the user's time zone.
 * @param columns - the column names in the user's language: time, model, key, input tokens, output tokens, cost,
 *   seconds, request id. The cost column gets the currency appended.
 * @param signal - Client cancellation.
 * @returns the file, or why there is none.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
 */
@Remote async exportLogs(query: BobUsageExportQuery, columns: readonly string[], signal: AbortSignal): Promise<BobUsageExport | BobUsageFailure>

/**
 * Make a CSV file of the account's usage per local day and model.
 * @param query - days, the user's time zone and the key filter.
 * @param columns - the column names in the user's language: date, model, requests, tokens, cost. The cost column
 *   gets the currency appended.
 * @param signal - Client cancellation.
 * @returns the file, or why there is none.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for a malformed query.
 */
@Remote async exportDaily(query: BobUsageDailyQuery, columns: readonly string[], signal: AbortSignal): Promise<BobUsageExport | BobUsageFailure>

/**
 * The task a conversation's requests count toward: the conversation itself, or for a subagent the conversation
 * that started it.
 * @param sessionId - the conversation.
 * @returns the task's conversation id.
 */
taskOf(sessionId: SessionId): SessionId

/**
 * Follow what a task has spent: the current cost first, then the cost after each recorded or matched request.
 * @param sessionId - the task's conversation, or one of its subagents.
 * @param signal - subscription lifetime; service disposal also ends it.
 * @returns the cost after each change, or why it cannot be priced.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner.
 */
@Remote({ mode: 'stream' }) async *watchTask(sessionId: SessionId, signal: AbortSignal): AsyncIterable<BobTaskCost | BobUsageFailure>

/**
 * Match a task's unmatched requests with the site's log.
 * @param task - the task's conversation id.
 * @returns whether requests stay unmatched.
 */
async match(task: string): Promise<boolean>

/**
 * Read the spending caps.
 * @returns the caps; both off when none were saved, in the site's currency when it is known.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner.
 */
@Remote async limits(): Promise<BobSpendingLimits>

/**
 * Save the spending caps.
 * @param limits - the caps; null turns one off.
 * @returns the saved caps.
 * @throws {RemoteError} `bobUsage/owner-only` for a caller that is not the owner, `bobUsage/invalid` for caps that
 *   are not positive amounts of at most a million.
 */
@Remote async setLimits(limits: BobSpendingLimits): Promise<BobSpendingLimits>

/**
 * Whether a request outside the agent loop, such as a background check, may spend under the caps. It never asks
 * the user: a reached cap the user has not continued past for this task or today refuses the request.
 * @param sessionId - the conversation the request is made for; it counts toward that conversation's task.
 * @param provider - the request's provider.
 * @returns false when the provider is a Bob API route and spending reached a cap; otherwise true.
 */
async allowsSpending(sessionId: SessionId, provider: string): Promise<boolean>
```

Types: [SessionId](core.zh.md)

Source: [`packages/account/bob-usage/src/index.ts`](../../packages/account/bob-usage/src/index.ts)

<a id="ctxdeepseekaccount--deepseekaccount"></a>

### `ctx.deepseekAccount` — `DeepSeekAccount`

Account login, credentials, and client-safe Remote operations.

```ts cordis-catalog
/**
 * Read stored-account presence and the latest login attempt.
 * @returns a snapshot without credentials or PKCE secrets.
 */
@Remote async getState(): Promise<AccountView>

/**
 * Query Platform profile independently of wallet balances.
 * A ready result whose stable profile ID first becomes available or changes notifies identity-enabled watch
 * consumers, so they re-read getPlatformSession; repeated IDs stay silent.
 * @param client - identity of the requesting UI for this call.
 * @returns profile outcome, or null if signed out or the grant changed during the query.
 */
@Remote async getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null>

/**
 * Query Platform recharge and bonus wallet balances independently of profile data.
 * @param client - identity of the requesting UI for this call.
 * @returns balance outcome, or null if signed out or the grant changed during the query.
 */
@Remote getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null>

/**
 * Query unconsumed account notifications in server order without reading profile data.
 * @param client - identity of the requesting UI for this call; its language selects the server-authored message.
 * @returns notifications with their next query delay, or null if signed out or the grant changed during the query.
 */
@Remote async getNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null>

/**
 * Query localized content of a notification, including one already consumed.
 * @param id - notification whose content is requested.
 * @param client - identity of the requesting UI; its language selects the localized content.
 * @returns content without changing consumption, or null if signed out or the grant changed.
 */
@Remote async getNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null>

/**
 * Report a notification interaction; the backend decides consumption.
 * @param id - notification the user interacted with.
 * @param event - displayed frame, non-dismiss action click, or explicit dismissal.
 * @param client - identity of the requesting UI for this call.
 * @returns true once the server accepts the event; false if signed out or credentials changed during the call.
 */
@Remote async reportNotificationEvent(id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata): Promise<boolean>

/**
 * Open the chat-history export requests of the account signed in now. Host-only: a consumer that imports the
 * export requests it, then follows the task. Every request of one access is sent with the grant stored when the
 * access was opened, so a sequence of requests never continues with another account.
 * @param client - identity of the requesting UI, sent with each request.
 * @returns the requests; each answers null once that grant is replaced or removed.
 */
openChatHistoryExport(client: AccountClientMetadata): ChatHistoryExportAccess

/**
 * Read existing login identity without creating a device or returning credentials.
 * @returns optional device/account identifiers and the provider's OS version string.
 */
async getDeviceIdentity(): Promise<{ deviceId?: string; userId?: AccountUserId; osVersion: string }>

/**
 * Read credentials for the configured embedded-page origin, bound to their account environment, and
 * pair them with the account ID from the last successful profile read; no profile request is made.
 * @returns a Host-only snapshot, or null while signed out or when the credential changed during the read.
 */
async getPlatformSession(): Promise<PlatformSession | null>

/**
 * Release the account credential for one request to `url` as the request
 * carries it, together with its invalidation, which runs on the account
 * service mounted when it is called, and the signal this service aborts
 * when it signs out of that credential. Host-only.
 * @param url - actual request destination or API base URL.
 * @returns the request credential, or undefined for other origins or a signed-out account.
 */
async resolveRequestCredential(url: string): Promise<AccountRequestCredential | undefined>

/**
 * Join an active attempt or start browser authorization.
 * @param client - identity of the requesting UI; a new attempt captures it, and joining retains the original attempt's identity.
 * @param callbackOrigin - browser-accessible loopback HTTP origin, including any SSH local port.
 * @param loginSource - initiating UI, used to return from a failed exchange.
 * @returns the initial snapshot without waiting for browser approval.
 */
@Remote async startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView>

/**
 * Cancel only the named attempt; committing attempts settle before returning.
 * @param attemptId - attempt identity from this Host.
 * @returns state after cancellation or an already-started commit.
 */
@Remote async cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView>

/**
 * Remove the local grant while retaining API keys; the provider revokes it in the background.
 * @param client - identity of the requesting UI, captured for the background revocation retries.
 * @returns the signed-out state after local removal; remote failures never restore the grant.
 */
@Remote signOut(client: AccountClientMetadata): Promise<AccountView>

/**
 * Register a report of running work that signing out would interrupt. The
 * plugin billing the account to a model route registers one from within
 * `ctx.effect()`; without any report nothing is known to be running.
 * @param report - answers whether such work is running now.
 * @returns the disposer removing the report.
 */
registerRunningTaskReport(report: () => boolean): () => void

/**
 * Inspect running work before sign-out.
 * @returns whether a registered report says a running task uses the account; false without reports.
 */
@Remote hasRunningAccountTasks(): boolean

/**
 * Subscribe to live credential expiry without replay.
 * @param signal - subscription lifetime; provider disposal also ends it.
 * @returns expiry notifications emitted during the subscription.
 */
@Remote({ mode: 'stream' }) async *watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'>

/**
 * Subscribe to ordered updates including a complete initial snapshot.
 * @param signal - subscription lifetime; ending it never cancels login.
 * @param includeIdentityChanges - also notify when cached Platform identity changes; defaults to false.
 * @returns complete state with snapshot or credentials-changed event type; credential changes take priority when updates coalesce.
 */
watch(signal: AbortSignal, includeIdentityChanges: boolean = false): AsyncIterable<AccountUpdate>

/**
 * Stream account state without the Host-only identity subscription option.
 * @param signal - subscription lifetime.
 * @returns initial state, login progress, and credential-change updates.
 */
@Remote({ name: 'watch', mode: 'stream' }) watchState(signal: AbortSignal): AsyncIterable<AccountUpdate>
```

Source: [`packages/account/deepseek-account/src/index.ts`](../../packages/account/deepseek-account/src/index.ts)

<a id="ctxdeepseekauth--deepseekauth"></a>

### `ctx.deepseekAuth` — `DeepSeekAuth`

`ctx.deepseekAuth`: the two DeepSeek credential kinds behind one request-authorization operation.

```ts cordis-catalog
/**
 * Connect the deployment a model route plugin's settings name for one kind. Call it from within `ctx.effect()`.
 * @param kind - the kind the plugin's route bills.
 * @param route - provider route the plugin registers; {@link routeKind} answers `kind` for it while connected.
 * @param connection - reads the plugin's current settings; a throw marks the kind unresolved for that operation.
 * @returns the disposer removing the connection.
 * @throws {DeepSeekAuthError} code `DUPLICATE_CONNECTION` when the kind is already connected.
 */
connect(kind: DeepSeekAuthKind, route: string, connection: () => DeepSeekAuthConnection): () => void

/**
 * The kind that bills a conversation on one model route.
 * @param route - provider route of a model request; undefined names none.
 * @returns the kind connected under that route, or undefined for a route no plugin connected.
 */
routeKind(route: string | undefined): DeepSeekAuthKind | undefined

/**
 * The kinds one request can authenticate with, in the order its billing tries them, each bound to its destination.
 * Nothing is read from a credential store.
 * @param request - the request.
 * @returns candidates and unresolved kinds, first preferred; empty when the destination accepts no kind the
 *   billing allows or no allowed kind serves an absolute destination.
 */
candidates(request: DeepSeekAuthRequest): (DeepSeekAuthCandidate | DeepSeekAuthUnresolved)[]

/**
 * Release the credential of the first candidate that has one. A later candidate is not read once an earlier one
 * has a credential, fails to read, or does not resolve.
 * @param request - the request.
 * @param signal - cancellation for the lookups.
 * @returns the authorization, or undefined when no candidate has a credential.
 * @throws {DeepSeekAuthError} code `UNRESOLVED_CONNECTION` at an unresolved kind, `INVALID_CREDENTIAL` for an
 *   unusable API key; store failures propagate.
 */
async authorize(request: DeepSeekAuthRequest, signal?: AbortSignal): Promise<DeepSeekAuthorization | undefined>
```

Source: [`packages/account/deepseek-auth/src/index.ts`](../../packages/account/deepseek-auth/src/index.ts)

<a id="ctxsystemnotifier--systemnotifier"></a>

### `ctx.systemNotifier` — `SystemNotifier`

Shows system notifications; the Desktop Host provides it as `ctx.systemNotifier`.

```ts cordis-catalog
/**
 * Show one notification unless the application's window is in front.
 * @param notification - title and text.
 * @returns whether it was shown.
 */
notify(notification: SystemNotification): Promise<boolean>
```

Source: [`packages/account/bob-notify/src/types.ts`](../../packages/account/bob-notify/src/types.ts)

<a id="deepseek-account-events"></a>

### `deepseek-account/*` events

<a id="deepseek-accountmodel-sign-in-required--emit"></a>

#### `deepseek-account/model-sign-in-required` — emit

An account model request requires the user to sign in.

```ts cordis-catalog
/** An account model request requires the user to sign in.
 * @mode emit
 */
'deepseek-account/model-sign-in-required'(): void
```

Source: [`packages/account/deepseek-account/src/types.ts`](../../packages/account/deepseek-account/src/types.ts)

<a id="deepseek-accountsession-expired--emit"></a>

#### `deepseek-account/session-expired` — emit

Server rejection removed the current account credential; this notification is not replayed.

```ts cordis-catalog
/** Server rejection removed the current account credential; this notification is not replayed.
 * @mode emit
 */
'deepseek-account/session-expired'(): void
```

Source: [`packages/account/deepseek-account/src/types.ts`](../../packages/account/deepseek-account/src/types.ts)

<a id="deepseek-accountsigned-out--emit"></a>

#### `deepseek-account/signed-out` — emit

Local grant removal has completed. After the listeners return, the `revoked` signal of that grant's request credentials aborts.

```ts cordis-catalog
/** Local grant removal has completed. After the listeners return, the `revoked` signal of that grant's request credentials aborts.
 * @mode emit
 */
'deepseek-account/signed-out'(): void
```

Source: [`packages/account/deepseek-account/src/index.ts`](../../packages/account/deepseek-account/src/index.ts)
<!-- END GENERATED cordis-surface -->

账号服务定义提供 getState、getProfile、getBalance、getNotifications、getNotificationContent、reportNotificationEvent、startSignIn、cancelSignIn、signOut、watch 及仅限 Host 的 resolveRequestCredential、registerRunningTaskReport 和 getPlatformSession。平台提供者使用 AuthorizationFlow 和私有 GrantRecord 实现这些操作。AccountView 区分本地存在与服务器验证；尝试 ID 将取消绑定到单次本地流程。AccountUpdate 的 state 携带完整 AccountView，type 为 snapshot 时表示首次或进度更新，为 credentials-changed 时表示凭据写入或删除。待发送的凭据变化优先于进度更新。参见[账号包](../../packages/account/deepseek-account/README.zh.md)。

`AccountClientMetadata` 携带调用方 `DSH_CLIENT_VERSION` 提供的 `version`、当前界面 `locale`，以及操作发起时采样的 `timezoneOffsetSeconds`。偏移为本地时间减 UTC 的秒数：UTC+8 对应 `28800`。其中不含凭证。登录申请在兑换及取消期间保留发起时的元数据；退出操作为撤销重试保留其元数据。
