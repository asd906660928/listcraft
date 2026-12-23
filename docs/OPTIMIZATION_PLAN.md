# Listcraft 综合优化执行方案（Claude Execution Spec）

> **用途说明**：本文档综合了代码深度安全/规则审计与多视口浏览器/模拟接口实测结果，已去重并统一优先级，可直接作为任务规格书交给 Claude（如 Claude Code）按阶段执行与验收。
>
> **目标仓库**：`asd906660928/listcraft`（基线分支 `main`，commit `0359c84`）

---

## 0. 给执行 Agent（Claude）的总指令与架构红线

在修改任何代码前，请先完整阅读本节约束，并严格遵守：

1. **保持核心架构不变（严禁过度工程化）**：
   - 保持**单个 Go 二进制 + `embed.FS` 内嵌模板与静态资源 + 零前端打包构建链 + 零外部 CDN/字体/统计脚本 + 零外部数据库**架构。
   - 保持低内存特征（`GOMEMLIMIT=64MiB`，无冗余重量级依赖；Go 测试仅用标准库 `testing` / `net/http/httptest`，JS 测试仅用 Node 内置 `node:test` / `node:assert`）。
2. **保持安全基线不降级**：
   - 保持严格 CSP（`script-src 'self'; style-src 'self'`），**禁止**新增任何内联 `<script>` 或内联 `style="..."` 属性。
   - 保持配置向后兼容：旧版 `config.json` 不改也能正常启动。
3. **保持视觉与文案风格一致**：
   - 沿用现有 Apple 风格 CSS 变量体系、深浅色自适应、简体中文克制文案和无障碍（a11y）属性。
   - 保留支持页在禁用 JS 时的原生表单降级可用性。
4. **测试与成本安全**：
   - 所有测试禁止请求真实 Anthropic API，统一使用 `httptest.Server` 配合 `ANTHROPIC_BASE_URL` 进行本地模拟。
   - 按 **Phase 1 → Phase 2 → Phase 3 → Phase 4** 顺序推进；每个 Phase 完成后必须跑通该阶段验收命令，再进入下一阶段（如使用 git，建议按 Phase 拆分清晰 commit）。
5. **非目标（本轮不做）**：
   - 不引入 React/Vue/Tailwind/Vite/SQLite/Redis。
   - 不改动 AI SDK 选型（如需扩展 OpenAI 兼容多模型协议，放到后续独立迭代）。

---

## Phase 1：后端安全止血与数据可靠性（P0）

### T1.1 修复管理后台防爆破绕过与登录双扣配额
- **涉及文件**：`api.go`（`adminAuthorized` L261-277）、`limiter.go`、`web/static/js/admin.js`（`load` L46-48）
- **现状问题**：
  1. `adminAuthorized` 先执行 `subtle.ConstantTimeCompare` 校验口令，失败后才调 `adminLimit.allow(ip)`。即使 IP 已被 429 锁定，只要猜中口令仍会直接放行，实际未锁定。
  2. `admin.js` 登录时 `Promise.all` 并发请求 `/api/admin/stats` 和 `/api/admin/messages?n=200`，输错一次口令会扣 2 次配额。
- **改造要求**：
  1. 在 `limiter.go` 中为“失败次数锁定”场景提供显式方法：
     - `blocked(key string) (bool, time.Duration)`：只检查当前窗口是否已达到上限，不增加计数。
     - `record(key string) (blockedNow bool, wait time.Duration)`：记录一次失败并递增计数。
  2. 在 `adminAuthorized` 中**先调用 `a.adminLimit.blocked(ip)`**：若已超限直接返回 `429`（不再比较口令）；未超限时再比较 `AdminToken`，仅在失败时调用 `a.adminLimit.record(ip)`。
  3. 在 `admin.js` 的 `load()` 中改为先请求 `/api/admin/stats` 验证口令，成功后再请求 `/api/admin/messages?n=200`，确保输错 1 次只记 1 次失败。

### T1.2 为 `AI_ACCESS_CODE` 增加独立防爆破限流
- **涉及文件**：`main.go`、`api.go`（`handleAI` L223-228）、`limiter.go`
- **现状问题**：访问码校验在 `aiLimit.allow(ip)` 之前且无独立失败限流，可被无限速穷举。
- **改造要求**：
  1. 在 `app` 中新增 `aiCodeLimit *limiter`（例如每 IP 每小时最多 10 次失败）。
  2. 当 `a.cfg.AI.AccessCode != ""` 时，先检查 `a.aiCodeLimit.blocked(ip)`（超限返回 `429`），口令不匹配时调用 `a.aiCodeLimit.record(ip)` 并返回 `403`（`field: "code"`）。

### T1.3 加固限流器满容量淘汰策略与 IP 限额退还
- **涉及文件**：`limiter.go`、`api.go`（`handleAI` L230-255）
- **现状问题**：
  1. `limiter.allow` 在 `len(l.entries) >= maxLimiterEntries`（20000）时直接重建空 map，攻击者刷满 2 万个 IP 即可清空所有活跃封禁。
  2. `handleAI` 调用上游失败时只退还了全局 `aiDaily`，未退还用户每小时的 `aiLimit`。
  3. `newLimiter` 启动的后台 `time.NewTicker` 协程无退出机制。
- **改造要求**：
  1. 满容量时先执行 `sweepLocked(now)` 清理过期条目；若清理后仍满，淘汰 `start` 最早的一批条目（如 10% 或最早条目），严禁整表清空。
  2. 新增 `limiter.refund(key string)`：在未过期窗口内将 `count` 减 1（不低于 0）。当 `a.ai.run` 因上游 5xx / 超时 / 网络错误 / 返回格式异常或客户端取消而失败时（排除 `422` 拒答等明确内容违规），同时退还 `aiLimit` 与 `aiDaily`。
  3. 给 `limiter` 增加 `close()`（停止 ticker 协程）以便单元测试和进程退出无泄漏。

### T1.4 修复留言防垃圾时钟误杀、消除虚假成功编号、修复 CSP 与 CSRF
- **涉及文件**：`api.go`（`handleContact` L76-168、`contactFormResult` L171-177、`validEmail` L179-190）、`main.go`、`web/templates/support.html`、`web/static/js/support.js`
- **现状问题**：
  1. `handleContact` 用 `time.Since(time.UnixMilli(in.TS)) < 2*time.Second` 判断机器人：若用户电脑系统时钟比服务器快几秒或几分钟，正常填写很久的留言会被**静默丢弃并伪造成功响应与留言编号**；反之机器人不传 `ts`（`ts=0`）可直接绕过。
  2. `contactFormResult` 输出了内联 `<p style="...">`，违反全局 CSP `style-src 'self'`。
  3. `/api/contact` 表单 POST 缺少跨站请求伪造（CSRF）防护。
  4. `validEmail` 允许 `a@@b.com`、`a@b..com` 等非法地址。
- **改造要求**：
  1. **防垃圾与确认收件彻底解耦**：
     - 在 `support.js` 记录页面打开时刻 `openedAt = Date.now()`，提交时发送相对停留时长 `elapsed_ms: Math.max(0, Date.now() - openedAt)`（不再依赖客户端绝对时钟与服务器时钟同步；若仍收到旧字段 `ts`，仅在 `ts <= serverNow` 且差值 `< 2s` 时判定，绝不因客户端时钟超前误杀）。
     - 若检测到提交过快（`elapsed_ms > 0 && elapsed_ms < 2000`），返回 `400 Bad Request` 和友好可重试提示（如“提交过快，请确认内容后稍候再点发送。”），**保留用户输入，严禁返回 200 或假编号**。
     - 蜜罐字段 `website` 非空时拒绝保存（可返回 `400` 或不含 `id` 的空响应），**绝对保证只有 `a.store.add(m)` 成功落盘后才生成并返回留言编号 `id`**。
     - `support.js` 成功提示改用独立 `<span id="sent-id">` 展示编号（不要用 `p.textContent += ...` 拼接），并提供“再发一条留言”按钮恢复表单并重置 `openedAt`。
  2. **修复无 JS 错误页 CSP 违规**：`contactFormResult` 去掉内联 `style` 属性，改为引用预构建样式 `<link rel="stylesheet" href="/static/css/app.css?v=...">` 并使用现有语义 class（如 `.notfound` / `.wrap`）。
  3. **启用 CSRF 保护**：使用 Go 1.25 标准库 `http.NewCrossOriginProtection()`（或等价的 `Sec-Fetch-Site` / `Origin` 同源校验）包裹写接口（`/api/contact`、`/api/ai`）。
  4. **收紧 `validEmail`**：使用 `net/mail.ParseAddress` 结合严格域名校验（单一 `@`、无连续 `.`、非首尾 `.`、顶级域至少 2 字符）。

### T1.5 优雅停机等待异步通知 & 可配置受信任代理网段
- **涉及文件**：`main.go`、`api.go`（`clientIP` L35-52）、`config.go`、`config.example.json`
- **改造要求**：
  1. 在 `app` 中增加 `notifyWG sync.WaitGroup`，`handleContact` 触发 `a.notifier.send` 前 `Add(1)`、完成后 `Done()`；`main()` 收到停机信号后先 `srv.Shutdown(ctx)`，再在剩余超时内等待 `notifyWG` 完成，避免重启丢通知。
  2. 在 `Config` 中新增可选字段 `TrustedProxies []string`（`json:"trusted_proxies"`），当 `trust_proxy: true` 且 `trusted_proxies` 为空时默认信任 `127.0.0.1/8` 和 `::1/128`（兼容旧配置）；配置了自定义 CIDR（如 Docker 网桥、内网 Nginx、Cloudflare）时按 CIDR 匹配，防止非回环反代下全站共享同一个 IP 限流。

---

## Phase 2：规则引擎准确性、品牌保护与防误删（P0）

### T2.1 首页标题检查器上下文隔离，与 `/optimize` 保持一致
- **涉及文件**：`web/static/js/home.js`、`web/templates/index.html`
- **现状问题**：`home.js` L13 将 `ctx` 写死为 `{ brand: 'Trailmate', keywords: 'insulated water bottle' }`，访客粘贴自己的商品标题（如台灯）时仍会提示缺少 `insulated water bottle`。
- **改造要求**：
  1. 默认使用空上下文 `makeContext({ marketplace: 'US', brand: '', keywords: '' })`，确保同一标题在首页和 `/optimize`（无品牌/关键词）下检查结果完全一致。
  2. 默认示例标题本身仍包含超词频、`BEST` 全大写/主观词、`!` 禁用符等典型问题，足以演示实时标尺与评分变化。
  3. 在首页标尺区底部增加一个便捷入口链接（如“带此标题去检查完整 Listing”），点击后将当前标题写入 `lc:opt-listing` 并跳转至 `/optimize`。

### T2.2 将总分定位为“格式评分”，分离“待核实合规风险”
- **涉及文件**：`web/static/js/rules.js`（L219-240、L389-437）、`web/static/js/editor.js`（L238-257）、`web/static/js/home.js`、`web/templates/index.html`、`web/templates/optimize.html`
- **现状问题**：命中 `antibacterial`（EPA 抗菌宣称）等高危合规警告时仍得 92 分，摘要直接展示“可以发布”，存在明显合规误导。
- **改造要求**：
  1. 在 `rules.js` 的 `issue(sev, msg, fix, meta)` 中为需资质核验的宣称（`PESTICIDE`、`MEDICAL`）标记 `verify: true`；`checkListing` 返回 `counts.verify` 与首个待核实字段定位信息。
  2. 页面文案将“标题得分 / 总分”明确标注为 **“格式评分”**。
  3. 调整评级与摘要逻辑：
     - 存在任意 `error` 时：维持最高 74 分，提示“请先修改必须修改项”。
     - 无 `error` 但存在 `verify > 0` 时：**禁止显示“可以发布”和绿色 `good` 状态**；摘要主标题优先展示 `有 N 项宣称需核实`（点击可平滑滚动到对应字段），评分颜色降为 `mid`（琥珀色）。
     - 无任何 `error`/`warn`/`verify` 时：将“可以发布”改为更审慎的 **`当前检查项未发现问题`**（说明仅代表已覆盖的格式与词表检查通过，不替代亚马逊官方审核）。

### T2.3 修复高危一键修复数据丢失、品牌保护与修复失效
- **涉及文件**：`web/static/js/rules.js`（L173-215、L250-275、L342-374）、`web/static/js/editor.js`（L166-190）
- **现状问题**：
  1. **无空格/日文搜索词一键修复直接清空整段**：`trimToBytes` 按 `\s+` 拆词，首词超 249 字节时直接返回 `""` 并覆盖保存。
  2. **品牌名含禁用符号被误删**：品牌填 `AC!ME` 时，`checkTitle` 报错且 `FIXES.forbidden` 删掉品牌内的 `!`。
  3. **小写品牌触发死循环**：品牌填 `eufy` 时，`checkTitle` 持续报 `titlecase` 提示，但 `FIXES.titlecase` 保持品牌不变，点击永远提示“没有需要修改的内容”。
  4. **带逗号搜索词导致修复失效**：自带示例中的 `Trailmate,`、`the,` 在 `FIXES.brand` / `FIXES.stopwords` / `FIXES.dedupe` / `FIXES.titleWords` 中因未剥离标点而无法删除。
  5. **手动修复不可撤销**：直接赋值 `ta.value` 破坏浏览器 `Ctrl+Z`。
- **改造要求**：
  1. **安全字节截断 `trimToBytes(s, max, marketplace)`**：
     - 优先按空格或 `Intl.Segmenter`（日文）词边界截断；若首词本身超过 `max` 或全文无空格，回退为按 Unicode 字符（`[...s]`）逐字累加直到下一个字符会超出 `max` 字节。
     - **兜底保护**：在 `editor.js` 的 `applyFix` 中，若原值非空而修复结果为空串，**严禁覆盖原值**，提示用户手动精简。
  2. **截断类修复先预览再确认 + 全局撤销栈（Undo）**：
     - 对会删减正文内容的截断修复（`trimTitle`、`trimBullet`、`trimDesc`、`trimBytes`），先展示将被删除的片段摘要并确认后再应用（可使用轻量内联确认条，避免粗暴阻塞）。
     - 在 `ListingEditor` 中实现历史快照栈（`history` 数组，最多保留 20 步）：每次执行单个修复、一键全修、多行五点拆分、AI 改写前均入栈，在顶部操作区提供统一的 **“撤销”** 按钮。
  3. **品牌名范围保护**：
     - 新增辅助函数定位标题中 `ctx.brand` 的精确区间（大小写不敏感匹配）。`checkTitle` 的 `FORBIDDEN_TITLE` 检测与 `FIXES.forbidden` 均跳过品牌区间内的字符。
     - `checkTitle` 的 `lowerWords` 检查排除 `ctx.brandWords`（消除小写品牌死循环）；同时检查标题首个单词若为小写停用词（如 `for ...`）也应给出 `titlecase` 提示。
  4. **搜索词修复与检查统一分词/去标点逻辑**：
     - `FIXES.brand`、`FIXES.stopwords`、`FIXES.dedupe`、`FIXES.titleWords` 比较词项时，先剥离首尾标点再小写比对（与 `checkSearchTerms` L352 完全一致），移除后顺带清理多余分隔符与连续空格，确保无论用户以何种顺序点击修复都能生效。

### T2.4 修复高频词库误报并实现按站点差异化规则
- **涉及文件**：`web/static/js/rules.js`、`web/static/js/editor.js`、`web/templates/guide.html`
- **改造要求**：
  1. **消除已复现的词库/正则误报**：
     - `MEDICAL`：移除单独的 `'treats'`（防止宠物零食 `Dog Treats` / `Cat Treats` 全量误报），改为匹配医疗语境短语（如 `treats pain`、`treats acne`、`treats arthritis`、`treats inflammation`、`treats disease`、`treats infection`）。
     - `SUBJECTIVE`：移除易误伤正常商品描述的 `'hot'`（冷热保温杯等；促销词 `hot sale`/`hot item`/`hot selling` 已由 `PROMO` 覆盖）；对 `'top'` / `'new'` 避免误伤常见复合词（如 `table top`、`roll top`、`crop top`、`newborn`）。
     - `PHONE`：收紧正则，避免将 12–13 位 UPC/EAN 条码或连续年份（`2020 2021 2022 2023 2024`）误判为电话号码（要求符合区号/国际号段或典型 `3-3-4` 电话分隔格式，排除纯 12-13 位条码和连续 4 位年份序列）。
     - 全大写检查：覆盖 3 字母全大写词（如 `NEW`、`HOT`、`TOP`、`BUY`），同时扩充 `ACRONYMS` 白名单（加入常见跨境合规/材质/技术缩写如 `FCC`、`ROHS`、`ASTM`、`PTFE`、`HDPE`、`LDPE`、`UPF`、`SATA`、`NVME`、`VGA`、`DVI`、`ATX`、`USB` 等）并豁免 `ctx.brandWords`。
  2. **按站点差异化上限与语言停用词**：
     - 新增 `getLimits(marketplace)`：`JP` 站点 `searchBytes` 为 **500**，其他站点为 **249**；`editor.js` 计数与进度条动态读取 `getLimits(ctx.marketplace).searchBytes`。
     - 新增多语种停用词表 `STOP_BY_MARKET`（至少覆盖 `DE` 德语 `und/für/mit/von/aus/der/die/das/den/dem/ein/eine/im/in/am/an/auf/zu/zum/zur/oder/als`、`FR` 法语 `de/du/des/la/le/les/et/ou/pour/avec/en/au/aux/par/sur/dans/un/une`、`ES`/`MX` 西语 `de/del/la/el/los/las/y/o/en/para/con/por/un/una/al`、`IT` 意语 `di/del/della/la/il/lo/i/gli/le/e/o/per/con/in/da/su/un/una`），修复德语 `und`/`für` 出现 3 次被判“必须修改”的问题。
     - 日文站（`JP`）在 `words(s, ctx)` 中使用 `Intl.Segmenter('ja', { granularity: 'word' })`（有兼容性降级）改善分词。
  3. **明确标明各站点实际检查范围**：
     - 在 `rules.js` 导出 `RULE_META`（如复核日期、每站点支持范围）；在非英语站点下，编辑器摘要下方展示一行温和提示，明确当前站点仅做通用长度/字符/本地停用词检查，本地违禁词表仍在补充中，以卖家后台为准。

### T2.5 完整清理草稿、禁止持久化访问码、取消防抖竞态
- **涉及文件**：`web/static/js/core.js`、`web/static/js/generate.js`、`web/static/js/optimize.js`、`web/templates/privacy.html`
- **改造要求**：
  1. 在 `core.js` 的 `debounce(fn, ms)` 返回函数上附加 `.cancel()` 方法，并新增 `store.available()` 检测 `localStorage` 是否可用。
  2. 白名单化 `lc:gen-form` 和 `lc:opt-form` 允许持久化的字段，**严禁保存 `code`（AI 访问码）**；页面初始化读取旧草稿时自动删除历史遗留的 `code` 字段并回写。
  3. **完整清空语义**（与 `privacy.html` 承诺一致）：
     - `/generate` 点“清空”：先 `saveDraft.cancel()`，再清空表单并删除 `lc:gen-form` **以及** `lc:gen-result`，重置右侧编辑器回到空态。
     - `/optimize` 点“清空”：先 `saveForm.cancel()` 与 `editor.debounced.cancel()`，清空正文及表单（或提供“清空本页”与“清空全部本地草稿”两级操作），删除 `lc:opt-listing` 与 `lc:opt-form`，同步清空撤销栈。
  4. 若 `store.available()` 为 `false`，在生成页点击“在检查工具中打开”跨页跳转前提示用户先复制或下载，避免数据丢失。

---

## Phase 3：生成与检查核心交互体验升级（P1）

### T3.1 检查页（`/optimize`）首屏防误报与移动端站点前置
- **涉及文件**：`web/templates/optimize.html`、`web/static/css/app.css`、`web/static/js/editor.js`
- **改造要求**：
  1. **消除空白首屏的红色报错**：当 `r.empty === true` 时，`editor.js` 不在标题/五点下方渲染“必须修改：还没有填写”的红字警告，仅在总分栏显示“等待内容，粘贴或填写后会自动检查”；当用户开始在任意字段输入后，再对缺失字段给出提示。
  2. **移动端站点选择前置**：在 `optimize.html` 中把站点选择（及紧凑的“填入示例”入口）放在标题输入框上方或通过布局使移动端（`<= 980px`）首屏第一眼即可看到并切换站点；品牌、关键词、访问码归入可折叠的“检查设置”面板，减少来回滚动。

### T3.2 生成页（`/generate`）流程与联动修复
- **涉及文件**：`web/templates/generate.html`、`web/static/js/generate.js`
- **改造要求**：
  1. 将“填入示例”入口前移至页面顶部工具栏或产品名称附近；将“规格”“人群与包装”等非必填分组设为可展开项（或默认折叠空项、填入示例时自动展开），缩短移动端首屏距离。
  2. **桌面与移动端统一的生成后聚焦**：`showResult` 取消 `max-width: 980px` 限制，只要结果摘要不在当前视口内（`rect.top < 56 || rect.top > window.innerHeight * 0.7`），就平滑滚动到结果顶部并将焦点移至结果摘要区（`tabindex="-1"`），同时提供“返回修改资料”快捷按钮。
  3. **上下文变更实时重检**：在 `#gen-form` 的 `input`/`change` 事件中，当编辑器已展示且 `marketplace`/`brand`/`keywords` 变更时，立即调用 `editor.recheck()`（不覆盖右侧已编辑正文）。
  4. 从 AI 模式切回模板模式时若非英语站点被自动重置为 `US`，弹出 toast 明确告知用户。

### T3.3 模板生成缺品名残句修复
- **涉及文件**：`web/static/js/template-engine.js`
- **改造要求**：
  1. 仅填写卖点、未填产品名和关键词时，禁止生成空主语（`" is designed for everyday use."`）和残句（`"Package includes: 1 x ."`）：
     - 缺 `product` 时，描述首段直接从卖点切入，并生成一条明确 `note` 提示卖家补充产品名称。
     - 缺 `package` 时，**省略** `Package includes` 段落，不再拼接 `1 x `。
  2. 移除 `What You Get` 填充句中自动添加的 `"plus responsive customer support if you have any questions"`（避免与亚马逊详情页规则指南中“不写店铺/售后承诺”冲突）。
  3. 润色 `Specifications` 填充句（避免对容量写 `"measures 32 oz"` 且缺主语的病句）。

### T3.4 编辑器高频实用能力升级
- **涉及文件**：`web/static/js/editor.js`、`web/static/css/app.css`
- **改造要求**：
  1. **安全的五点多行粘贴（`onBulletPaste`）**：从第 `i` 条粘贴多行时，若会覆盖后面非空条目或总行数超出 5 条，不要静默覆盖或丢弃多余行；弹出轻量内联提示条提供选择（替换后续条目 / 将多余行合并到第 5 条 / 取消拆分原样粘贴当前框），拆分前压入撤销栈。
  2. **每条五点增加独立“复制”按钮**：方便卖家逐条贴进亚马逊后台的 5 个输入框。
  3. **增加“一键修复格式项”按钮**：按确定顺序批量执行所有非破坏性修复（如 `punct` → `lower` → `dedupe` → `stopwords` → `titleWords` → `brand` → `forbidden` → `symbols` → `spaces` → `endPunct` → `capStart`），跳过截断类修复，整个操作记为 1 步撤销快照。
  4. **在编辑器标题区内置 80 字符手机端截断预览**（复用首页逻辑）。
  5. **修复窗口缩放导致的文本框内容裁切**：在 `editor.js` 监听 `ResizeObserver`（或防抖 `window.resize`）重算 `autosize`，移除可能遮挡内容的样式隐患；清理 `app.css` 中未使用的 `.spinner`、`.loading`、`.pass-line` 与重复的 `p` 选择器。

---

## Phase 4：启用 AI 前加固、部署脚本修正与自动化测试（P1/P2）

### T4.1 AI 端到端字段透传、完整性校验与等待交互
- **涉及文件**：`ai.go`、`api.go`、`web/static/js/generate.js`、`web/static/js/optimize.js`
- **改造要求**：
  1. **补齐 `synonyms` 字段**：在 `aiRequest` 结构体中新增 `Synonyms string \`json:"synonyms"\``，在 `clamp()` 中截断（600 runes），并在 `buildPrompt` 中以明确标注（如 `Additional backend synonyms/terms (use ONLY in search_terms, not in title)`）传给模型。
  2. **Prompt 防逃逸与站点差异化**：在 `buildPrompt` 中清理/转义用户输入里的 `</product_facts>` 与 `</existing_listing>` 闭合标签；按目标站点动态附加长度与格式指令（`JP`：后台搜索词上限 500 字节、不使用英文首字母大写；`DE`/`FR`/`IT`/`ES`/`MX`：遵循当地语言大小写习惯而非英语 Title Case）。
  3. **最低完整性校验与“部分生成”保护**：
     - 在 `ai.go` 对反序列化与 `normalize()` 后的结果检查：`title` 非空、`len(bullets) >= 5`（至少检查缺项）、`description` 非空、`search_terms` 非空。
     - `/api/ai` 响应结构保持兼容并扩展可选字段：`{"listing": ..., "partial": bool, "missing_fields": [...]}`。
     - 前端（尤其是 `optimize.js` 改写流程）收到 `partial: true` 时：明确标记“部分生成（缺少：…）”，**对缺失字段默认保留原稿不覆盖**，并在提示中允许用户确认或撤销。
  4. **优化 AI 等待期间交互**：请求进行中禁用表单输入与模式切换，并提供显式的 **“取消”** 按钮触发 `AbortController.abort()`。

### T4.2 AI 每日额度持久化、原日期退还与 Token 统计
- **涉及文件**：`limiter.go`、`api.go`、`ai.go`、`main.go`、`web/static/js/admin.js`
- **改造要求**：
  1. 将 `dailyCounter` 持久化到 `<data_dir>/ai-usage.json`（按北京时间 `YYYY-MM-DD` 记录 `day`、`requests`、`input_tokens`、`output_tokens`、`errors`，采用临时文件 + `os.Rename` 原子写入）。服务启动时加载当天计数，确保重启后每日额度不清零。
  2. `take(limit)` 返回 `(day string, ok bool)`；`refund(day string)` 仅当当前 `d.day == day` 时扣减，彻底修复跨零点退还错账。
  3. 在 `aiService.run` 成功返回后记录本次 `InputTokens` / `OutputTokens` 到 `dailyCounter`，在 `/api/admin/stats` 中返回今日 Token 用量与失败次数，并在 `/admin` 面板展示（区分“调用次数”与“实际 Token 消耗”）。

### T4.3 部署与反向代理细节修正
- **涉及文件**：`deploy/install.sh`（L46）、`deploy/nginx.conf`（L10）
- **改造要求**：
  1. `deploy/install.sh` 健康检查前从 `$DEST/config.json` 读取 `listen` 字段（兼容 `:80` → `127.0.0.1:80`，缺失时默认 `127.0.0.1:8080`），避免自定义端口升级时误报失败。
  2. `deploy/nginx.conf` 将 `client_max_body_size` 调整为 `128k`（让超 64KB 的 API 请求进入 Go 的 `MaxBytesReader`，返回友好中文 JSON 错误而非 Nginx HTML 413），并补充 HTTPS 启用后的 HSTS 注释建议。

### T4.4 补齐自动化回归测试与 CI 工作流
- **新增文件**：
  - Go 测试：`limiter_test.go`、`api_test.go`、`store_test.go`、`ai_test.go`
  - 前端规则与模板测试：`web/static/js/rules.test.mjs`、`web/static/js/template-engine.test.mjs`
  - CI 配置：`.github/workflows/ci.yml`
- **必测用例清单（全部作为验收门槛）**：

| 模块 | 必须覆盖的自动化测试用例 |
| --- | --- |
| `limiter_test.go` | 失败锁定后 `blocked()` 拦截；超过 `maxLimiterEntries` 优先清理过期项而不清空活跃封禁；`refund()` 生效；`dailyCounter` 落盘重启恢复；跨零点 `refund(prevDay)` 不扣次日额度 |
| `api_test.go` | 后台错误达上限后**输入正确 `ADMIN_TOKEN` 依然返回 429**；`AI_ACCESS_CODE` 连续错误触发 429；留言客户端时钟超前 60s 不误杀且落盘；提交过快（`elapsed_ms < 2000`）返回 400 且不落盘不给编号；蜜罐填写不落盘不给编号；无 JS 表单错误响应不含内联 `style=`；跨源 POST 被拦截；`trusted_proxies` 按 CIDR 生效 |
| `store_test.go` | 写入 JSONL 与 `recent()` 倒序读取；超过 `maxBytes` 返回 `errStoreFull`；超 1MB 文件尾部读取不因截断行报错 |
| `ai_test.go` | 用 `httptest.Server` 模拟 Anthropic API：`synonyms` 进入上游 prompt；上游仅返回 1 条卖点+空描述时返回 `partial: true` 与 `missing_fields`；上游 503 时同时退还 `aiDaily` 与 `aiLimit`；正常响应记录 Token 统计 |
| `rules.test.mjs` | 抗菌/医疗词返回 `verify: true` 且评级不出现“可以发布”；JP 站 252 字节通过且 510 字节无空格日文截断后非空且 `<= 500` 字节；品牌 `AC!ME` 豁免感叹号检查与修复；小写品牌 `eufy` 不与 `titlecase` 死循环；带逗号搜索词（含自带示例）任意顺序修复 `brand`/`stopwords`/`dedupe`/`titleWords` 均生效；`Dog Treats` 不触发医疗误报；`hot cold flask` 不触发主观词误报；EAN 条码与年份序列不触发电话误报；德语 `und`/`für` ×3 在 `DE` 站不报重复错 |
| `template-engine.test.mjs` | 仅填一条卖点（无产品名/品牌/包装）不产出空主语、不产出 `Package includes: 1 x .`、不自动写入售后承诺；标准示例输出零 `error`/零 `warn` |

---

## 验收与交付检查清单（全部通过方可视为完成）

执行完所有 Phase 后，请在仓库根目录依次执行并报告全部结果：

```bash
go vet ./...
go test -race -v ./...
node --test web/static/js/*.test.mjs
./build.sh
```

若环境包含无头浏览器（Chromium/Playwright），补充跑一遍最小端到端核验：
1. 首页粘贴与保温杯无关的标题（如台灯），确认不出现 `insulated water bottle` 或 `Trailmate` 提示。
2. `/optimize` 空白初载无红色“必须修改”；在 390×844 视口中站点选择框位于首屏靠前位置。
3. `/generate` 与 `/optimize` 输入访问码后检查 `localStorage` 不含 `code`；点“清空”并刷新页面后表单与结果均彻底清除。
4. 本地模拟 AI 接口下完成生成、改写、部分生成提示、取消与撤销全流程。
