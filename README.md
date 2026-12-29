# Listcraft：亚马逊 Listing 生成与优化工具

一个给亚马逊卖家用的轻量网站：生成标题、五点描述、产品描述和后台搜索词，检查现有 Listing 是否符合字数和用词规则，并提供支持中心与在线留言。

整个网站编译成**一个程序文件**，页面、样式、脚本都内嵌在里面，不需要数据库、Node.js、PHP 或 Docker。

## 资源占用

实测数据（压测 2 万次请求）：

| 项目 | 数值 |
| --- | --- |
| 常驻内存 | 约 20 MB（压测期间峰值约 23 MB） |
| 程序文件 | 约 15 MB |
| 每个页面传输大小 | 2–5 KB（gzip 后），整站脚本和样式合计约 30 KB |
| 外部依赖 | 无。不加载任何 CDN、字体或统计脚本，国内访问不受影响 |

systemd 配置里还设了 64 MB 的软上限和 160 MB 的硬上限，在 1 核 1G 的服务器上不会挤占其他服务。

## 功能

| 页面 | 地址 | 说明 |
| --- | --- | --- |
| 首页 | `/` | 产品介绍，带一个可以直接输入的标题检查器 |
| Listing 生成 | `/generate` | 模板生成（浏览器内完成、免费不限次）；AI 生成支持中文输入、10 个站点语言，访客可以用自己的 Claude、GPT 或 Gemini Key |
| 检查与优化 | `/optimize` | 粘贴现有 Listing，逐条标出问题，格式类问题可一键全部修复，每一步都能撤销；也可以交给 AI 整体改写 |
| 规则指南 | `/guide` | 标题、五点、描述、搜索词、主图规则整理 |
| 支持中心 | `/support` | 邮箱、微信（可放二维码）、QQ、Telegram、WhatsApp、电话、常见问题、在线留言 |
| 隐私政策 / 使用条款 | `/privacy` `/terms` | |
| 后台 | `/admin` | 查看留言、运行状态、当天的 AI 次数和 Token 用量，口令登录 |

检查规则包括：标题 200 字符、禁用字符 `! $ ? _ { } ^ ¬ ¦`、同一词最多 2 次、促销用语、全大写、主关键词是否在前 80 字符；五点的长度、表情和装饰符号、联系方式；描述的 2000 字符和 HTML；后台搜索词的 249 字节（日本站 500 字节）、重复词、与标题重复的词、品牌名、ASIN；以及抗菌驱虫类（EPA）和医疗功效类宣称。非英语站点只做通用检查，当地语言的违禁词表还没有。

页面显示的“格式评分”只反映这些检查项；命中抗菌驱虫或医疗功效类宣称时，不论分数多高都会先提示核实资质。

## 目录结构

```
listcraft/
├── main.go              启动、路由、安全响应头
├── config.go            配置读取（config.json + 环境变量）
├── assets.go            页面预渲染、gzip 预压缩、缓存
├── api.go               留言、AI、后台接口
├── ai.go                AI 生成/改写 Listing：提示词、调用 Claude、整理结果
├── providers.go         访客自带 Key：服务商列表、调用 GPT 和 Gemini、错误说明
├── store.go             留言存储（JSONL 文件）和通知（Webhook、邮件）
├── limiter.go           按 IP 限流
├── usage.go             每日 AI 额度和 Token 统计（落盘，重启不清零）
├── *_test.go            Go 测试
├── web/templates/       页面模板
├── web/static/          样式、脚本、图标
│   ├── js/rules.js      检查规则（改规则看这个文件）
│   └── js/*.test.mjs    前端测试（不会打包进程序）
├── deploy/              systemd、Nginx 配置和一键安装脚本
├── config.example.json  配置示例
├── .env.example         密钥示例
├── .github/workflows/   提交后自动运行测试
└── build.sh             打包脚本
```

## 部署到服务器

以下步骤适用于常见的 Linux 服务器（Ubuntu、Debian、CentOS、Alibaba Cloud Linux 等）。

### 1. 打包

在任意装了 Go 1.25 以上版本的电脑上执行：

```bash
./build.sh
```

会生成 `dist/listcraft-linux-amd64.tar.gz`（大多数服务器）和 `dist/listcraft-linux-arm64.tar.gz`（ARM 服务器）。如果拿到的是已经打好的压缩包，跳过这一步。

### 2. 上传并安装

把压缩包上传到服务器，然后：

```bash
tar -xzf listcraft-linux-amd64.tar.gz
```

```bash
cd listcraft-linux-amd64 && sudo bash deploy/install.sh
```

安装脚本会：创建 `listcraft` 系统用户；把程序装到 `/opt/listcraft`；生成 `config.json` 和带随机后台口令的 `.env`；注册并启动 systemd 服务（开机自启）。程序默认只监听本机的 `127.0.0.1:8080`；改过 `listen` 时，脚本会按新地址检查服务是否启动，Nginx 里的 `proxy_pass` 也要改成同一个地址。

### 3. 修改配置

```bash
sudo nano /opt/listcraft/config.json
```

至少改这几项：`site_name`（站点名）、`site_url`（完整域名，用于搜索引擎）、`contact` 里的联系方式、`icp`（国内服务器的备案号）。改完重启：

```bash
sudo systemctl restart listcraft
```

### 4. 配置域名访问

**用 Nginx：** 把 `deploy/nginx.conf` 复制到 `/etc/nginx/conf.d/listcraft.conf`，把里面的 `example.com` 换成你的域名，然后：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

申请免费 HTTPS 证书：

```bash
sudo certbot --nginx -d 你的域名
```

HTTPS 稳定运行后，可以按 `deploy/nginx.conf` 里的注释开启 HSTS。

**用宝塔面板：** 新建一个站点（纯静态即可），在站点设置里添加“反向代理”，目标 URL 填 `http://127.0.0.1:8080`，再在 SSL 里申请证书。

**不用 Nginx：** 把 `config.json` 的 `listen` 改成 `":80"`，并取消 `/etc/systemd/system/listcraft.service` 里 `AmbientCapabilities` 那一行的注释，然后执行 `sudo systemctl daemon-reload && sudo systemctl restart listcraft`。这种方式没有 HTTPS，只建议临时使用。

### 常用命令

| 操作 | 命令 |
| --- | --- |
| 查看状态 | `systemctl status listcraft` |
| 查看日志 | `journalctl -u listcraft -n 100 --no-pager` |
| 重启 | `systemctl restart listcraft` |
| 查看后台口令 | `sudo grep ADMIN_TOKEN /opt/listcraft/.env` |
| 查看内存占用 | `systemctl status listcraft \| grep Memory` |
| 升级 | 上传新压缩包，解压后再运行一次 `sudo bash deploy/install.sh`（保留配置和数据） |
| 备份留言 | 复制 `/opt/listcraft/data/messages.jsonl` |

## 配置说明

`config.json` 里没写的项都使用默认值。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `listen` | `127.0.0.1:8080` | 监听地址 |
| `site_name` | `Listcraft` | 站点名称，显示在导航、标题和页脚 |
| `site_tagline` | | 首页标题后缀 |
| `site_url` | 空 | 完整域名，填了才会输出 canonical 链接和 `sitemap.xml` |
| `icp` / `police_beian` | 空 | ICP 备案号 / 公安备案号，显示在页脚并链接到查询页 |
| `contact.*` | | 邮箱、微信、微信二维码、QQ、QQ 群、Telegram、WhatsApp、电话、服务时间、回复时效。留空的不显示 |
| `data_dir` | `data` | 数据目录：留言 `messages.jsonl`、当天的 AI 用量 `ai-usage.json` |
| `public_dir` | `public` | 自定义文件目录，以 `/public/` 对外提供（例如微信二维码） |
| `trust_proxy` | `true` | 请求来自受信任的反向代理时，按代理头识别用户 IP |
| `trusted_proxies` | 空 | 受信任代理的 IP 或 CIDR 列表。留空时只信任本机，适合 Nginx 和程序在同一台机器的情况。Nginx 在 Docker、另一台内网机器，或前面有 Cloudflare 时，填它们的网段，如 `["172.17.0.0/16"]`，否则所有访客会共用一份频率限制。填了之后只认列表里的地址，并以 `X-Forwarded-For` 为准 |
| `memory_limit_mb` | `64` | Go 运行时软内存上限 |
| `ai.model` | `claude-opus-5-5` | Claude 使用的模型，站点的 Key 和访客的 Key 都用它 |
| `ai.effort` | `medium` | 思考深度：`low` / `medium` / `high` |
| `ai.per_ip_per_hour` | `10` | 使用站点的 Key 时，每个 IP 每小时的 AI 次数 |
| `ai.daily_limit` | `300` | 使用站点的 Key 时，全站每天的 AI 总次数（北京时间 0 点重置，重启不清零），用来控制成本。调用失败或用户取消时会退还次数 |
| `ai.concurrency` | `3` | 使用站点的 Key 时，同时进行的 AI 请求数 |
| `ai.user_key` | `true` | 是否允许访客填写自己的 API Key。`false` 表示只能用站点的 Key |
| `ai.user_key_per_ip_per_hour` | `60` | 访客用自己的 Key 时，每个 IP 每小时的次数，防止服务器被刷 |
| `ai.openai_model` / `ai.gemini_model` | `gpt-6.2-sol` / `gemini-3.8-flash` | GPT 和 Gemini 使用的模型。填空字符串 `""` 则不提供这一家 |
| `ai.base_url` / `ai.openai_base_url` / `ai.gemini_base_url` | 空 | 中转地址，留空则直连官方接口。OpenAI 的写到 `/v1` 为止，中转服务要支持 Responses API（`/v1/responses`） |
| `notify.webhook_type` | `wecom` | 留言推送格式：`wecom`（企业微信）、`dingtalk`（钉钉）、`feishu`（飞书）、`generic` |
| `notify.smtp.*` | | 留言邮件通知，`port` 为 465（SSL）或 587（STARTTLS） |
| `limits.contact_per_ip_per_hour` | `5` | 每个 IP 每小时可提交的留言数 |

环境变量（写在 `/opt/listcraft/.env`）：

| 变量 | 说明 |
| --- | --- |
| `ADMIN_TOKEN` | 后台口令。不设置则后台接口关闭 |
| `ANTHROPIC_API_KEY` | 站点自己的 Claude API 密钥，费用由你承担。不设置时，AI 功能只能由访客填写自己的 Key 使用 |
| `AI_ACCESS_CODE` | AI 访问码。设置后用户需输入访问码才能用站点的 Key；用自己的 Key 不需要 |
| `NOTIFY_WEBHOOK_URL` | 群机器人 Webhook 地址 |
| `SMTP_PASSWORD` | SMTP 密码或授权码 |
| `AI_MODEL`、`AI_DAILY_LIMIT`、`SITE_URL`、`LISTEN`、`PORT` | 覆盖对应的配置项 |

### 放微信二维码

把图片上传到 `/opt/listcraft/public/wechat.png`，在 `config.json` 里设置 `"wechat_qr": "/public/wechat.png"`，重启服务。

### 新留言通知

- 企业微信：群里添加“群机器人”，复制 Webhook 地址填到 `.env` 的 `NOTIFY_WEBHOOK_URL`，`webhook_type` 用 `wecom`。
- 钉钉、飞书：同样添加群机器人，`webhook_type` 分别填 `dingtalk`、`feishu`。钉钉机器人的安全设置选“自定义关键词”，关键词填“新留言”。
- 邮件：在 `config.json` 的 `notify.smtp` 里填服务器、端口、账号、收件人，在 `.env` 里填 `SMTP_PASSWORD`。QQ 邮箱和 163 邮箱需要使用“授权码”而不是登录密码。

不配置通知也没关系，所有留言都能在 `/admin` 后台看到。

## AI 生成

模板生成、检查和一键修复完全在用户浏览器里运行，不依赖 AI，服务器几乎没有负担。AI 功能有两种用法，可以同时开启：

| 用法 | 怎么开启 | 费用 | 限制 |
| --- | --- | --- | --- |
| 访客用自己的 Key（默认） | 不需要配置 | 访客自己承担 | 每个 IP 每小时 60 次 |
| 使用站点的 Key | 在 `.env` 里填 `ANTHROPIC_API_KEY` | 你承担 | 每个 IP 每小时 10 次、全站每天 300 次，可设访问码 |

都不想要时，不填 `ANTHROPIC_API_KEY`，并在 `config.json` 的 `ai` 里设置 `"user_key": false`，页面上就不会出现 AI 功能。

**从旧版本升级时注意**：以前没有配置 `ANTHROPIC_API_KEY` 的网站不显示 AI 功能，升级后默认会显示，由访客填写自己的 Key。不需要的话按上面的方法关闭。

### 访客用自己的 Key

访客在生成页或检查页选择服务商并填写 Key：

| 服务商 | 默认模型 | 服务器要能访问 | 创建 Key |
| --- | --- | --- | --- |
| Claude（Anthropic） | `claude-opus-5-5` | `api.anthropic.com` | [platform.claude.com](https://platform.claude.com/settings/keys) |
| GPT（OpenAI） | `gpt-6.2-sol` | `api.openai.com` | [platform.openai.com](https://platform.openai.com/api-keys) |
| Gemini（Google） | `gemini-3.8-flash` | `generativelanguage.googleapis.com` | [aistudio.google.com](https://aistudio.google.com/apikey) |

- **一定要给网站配置 HTTPS**，否则 Key 会以明文经过网络。没有 HTTPS 时，页面会在输入框下方给出警告。
- 请求由你的服务器转发，所以服务器所在地区要被对应服务商支持。连不上的服务商，可以把它的模型名设为 `""` 隐藏，或者填写中转地址。
- 模型名会过期，服务商下线旧模型后，在 `config.json` 里改成新的即可。
- Key 只保存在访客浏览器的当前标签页，随请求发到服务器，用完即丢，不写入文件和日志。如果你在 Nginx 或其他地方开启了请求正文日志，请关闭。
- 同一 IP 一小时内有 10 次无效 Key，会被暂停到该小时结束，防止有人借你的网站试探 Key。
- 后台的次数和 Token 只统计站点的 Key，不包括访客自己的用量。

### 使用站点的 Key

在 [Anthropic Console](https://platform.claude.com/) 创建 API Key，写进 `/opt/listcraft/.env` 的 `ANTHROPIC_API_KEY`，然后重启服务。站点的 Key 只支持 Claude。

- 服务器需要能访问 `api.anthropic.com`，并且所在地区和使用方式要符合 Anthropic 的服务条款。
- 默认模型是 `claude-opus-5-5`（effort 为 `medium`），使用结构化输出直接返回标题、五点、描述、搜索词和给卖家的中文提示。对 Opus 5.5 还开启了服务端拒答回退：如果模型出于安全策略拒绝某次请求，API 会自动换用备用模型重试；如不需要，在 `config.json` 的 `ai` 里加 `"fallbacks": false`。
- 想降低成本，可以把 `ai.model` 改成 `claude-sonnet-5-5` 或 `claude-haiku-5-5`。按官方价格粗略估算，单次生成在 Opus 5.5 上约 0.05–0.1 美元，Haiku 5.5 上不到 0.01 美元，实际以你账户的用量为准。`ai.daily_limit` 可以控制每天的花费。
- 每日上限按“得到结果的次数”算，不是严格的花费上限：上游故障、返回异常或用户取消时次数会退还，但 Anthropic 可能已经按 Token 计费。后台的“今日实际 Token”和“今日 AI 失败或取消”可以看出差距（取消的请求拿不到 Token 数，只计入次数）。需要硬性上限时，请在 Anthropic Console 里设置月度消费限额。
- 模型偶尔没有写全时，页面会标明“部分生成”和缺少的字段；改写时缺少的字段保留原稿。
- 想只给付费客户或熟人用，设置 `AI_ACCESS_CODE`，然后在支持页把访问码发给他们。

## 修改页面和规则

- 页面文字：`web/templates/*.html`
- 样式：`web/static/css/app.css`（顶部的变量控制颜色、圆角等，自动适配深色模式）
- 检查规则、违禁词表：`web/static/js/rules.js`（改完把 `RULE_META.updated` 更新为当天日期，并运行 `node --test web/static/js/*.test.mjs`，需要 Node 22 以上）
- 模板生成逻辑：`web/static/js/template-engine.js`
- AI 提示词：`ai.go` 里的 `systemPrompt`，各站点的特殊要求在 `marketRules`

改完先运行测试（不会访问真实的 AI 接口）：

```bash
go vet ./... && go test -race ./... && node --test web/static/js/*.test.mjs
```

推送到 GitHub 后，`.github/workflows/ci.yml` 会自动运行同样的检查。

通过后重新执行 `./build.sh` 并按“升级”步骤部署。本地预览：

```bash
go run . -config config.example.json
```

然后打开 http://127.0.0.1:8080 。

## 安全说明

- 所有页面带有严格的内容安全策略（只允许本站脚本），禁止被其他网站嵌入。
- 留言、AI、后台接口都有按 IP 的频率限制；留言表单带蜜罐字段和填写时长检查，过滤大部分机器人。被拦下的提交会明确提示没有发送成功，不会给出留言编号。
- 同一 IP 一小时内输错 20 次后台口令，或输错 10 次 AI 访问码、10 次 API Key，会被锁定到该小时结束，期间输对也不放行；口令比较使用常量时间算法。
- 访客的 API Key 只在处理那一次请求时存在于内存中，不会写入文件、日志或用量统计；页面和接口的返回内容里也不会带上它。服务商的地址只能由你在配置文件里指定，访客不能让服务器去请求任意网址。
- 留言和 AI 接口拒绝来自其他网站页面的请求。如果反向代理改写了 `Host`，导致正常提交也提示“请求来自其他网站”，把 `site_url` 填成访客实际访问的地址即可。
- 重启时会先等正在处理的请求和留言通知发完（最多 25 秒）。
- 程序以独立的低权限用户运行，只能写 `/opt/listcraft/data` 目录。
- 本站与 Amazon 无关联，页脚已有说明。请勿在页面中使用 Amazon 的 Logo。
