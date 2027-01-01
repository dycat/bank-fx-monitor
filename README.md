# Bank FX Monitor (Cloudflare Worker)

基于 **Cloudflare Workers + Static Assets + D1 + Cron Triggers** 的银行结售汇牌价监控与预警系统，原生支持 **中国银行**、**兴业银行** 与 **兴业寰宇人生卡（5 折点差优惠测算）**，提供实时比价看板、历史走势图、规则配置与 **Bark / SMTP** 双推送通道，支持 **Cloudflare Access** 零信任登录。

> 详细架构设计与实施计划见 [docs/plans/2027-01-01-bank-fx-monitor-plan.md](./docs/plans/2027-01-01-bank-fx-monitor-plan.md)。

## 功能亮点

- **三渠道实时结售汇牌价**
  - **中国银行 (`boc`)**：解析中行官方牌价表（现汇买/卖、现钞买/卖、中行折算价）。
  - **兴业银行 (`cib`)**：抓取兴业个人网银官方牌价 JSON 接口。
  - **兴业寰宇人生卡 (`cib_global`)**：依据兴业寰宇人生借记卡官方 5 折购汇/结汇交易费率规则，以兴业牌价中点价为基准实时测算折后现汇/现钞买卖价，并在看板直观展示每 1 万外币对比兴业标准牌价的节省金额。
- **网页看板与多行比价**
  - 支持「每 100 外币 / 每 1 外币」一键切换，高亮同币种最优结汇（最高现汇买入）与最优购汇（最低现汇卖出）。
  - 内置交互式 SVG 历史走势图（`24H / 7D / 30D / 90D`），自动叠加已启用的监控目标虚线。
- **灵活监控与防骚扰策略**
  - 支持 `≥`、`≤`、`24h 涨幅 ≥ %`、`24h 跌幅 ≥ %` 四类条件，支持 **冷却重复提醒** 与 **边缘穿越触发** 两种模式，以及北京时间静默免打扰时段。
- **Bark + SMTP 双通道推送**
  - **Bark**：支持官方 `https://api.day.app` 与自建 Bark Server（JSON `POST /push`），点击通知直达看板。
  - **SMTP**：基于 Cloudflare Workers 原生 TCP Socket (`cloudflare:sockets` / `worker-mailer`)，支持 **465 (SMTPS/TLS)** 与 **587 (STARTTLS)**，兼容 QQ、163、Gmail、Outlook 及自建邮局（自动拦截 Workers 禁用的 25 端口）。
  - 所有 Bark Device Key 与 SMTP 密码使用 Web Crypto **AES-256-GCM** 加密后存储于 D1，并提供「测试推送」一键排障。
- **强认证保护（Fail-Closed）**
  - **推荐**：原生校验 **Cloudflare Access** `Cf-Access-Jwt-Assertion` RS256 JWT（自动拉取与轮换 JWKS）。
  - **备选**：内置管理密码登录（`HttpOnly; Secure; SameSite=Strict` HMAC-SHA256 签名 Cookie），便于无自定义域名或本地测试时使用。

## 本地开发

```bash
# 1. 安装依赖（需 Node.js >= 22.18）
pnpm install

# 2. 复制环境变量模板并填写本地密钥
cp .env.example .dev.vars
# 建议在 .dev.vars 中设置 ENCRYPTION_KEY 与 ADMIN_PASSWORD（或 DEV_AUTH_BYPASS=true）

# 3. 执行本地 D1 迁移
pnpm run db:migrate:local

# 4. 启动本地 Worker + Vite 开发服务器
pnpm run dev
```

可在浏览器打开 `/cdn-cgi/local/explorer` 查看本地 D1 数据并手动触发测试 Cron（`*/5 * * * *`）。

## 生产部署（Cloudflare）

```bash
# 1. 登录 Cloudflare CLI
npx cf auth login

# 2. 创建 D1 数据库并应用远程迁移
npx cf d1 create bank-fx-monitor-db
pnpm run db:migrate:remote

# 3. 配置必填加密密钥（32+ 位随机字符串，用于加密 D1 中的 Bark Key / SMTP 密码）
npx wrangler secret put ENCRYPTION_KEY --name bank-fx-monitor

# 4. 部署 Worker + 静态看板 + Cron Triggers
pnpm run deploy
```

### 配置登录认证（二选一，推荐 Cloudflare Access）

#### 方式 A：Cloudflare Access（推荐）
1. 在 Cloudflare Zero Trust 控制台创建 Self-hosted Application，绑定你的 Worker 自定义域名并配置允许访问的邮箱/身份策略。
2. 复制应用的 **AUD Tag** 与你的 Team Domain（`https://<your-team>.cloudflareaccess.com`）。
3. 在 `cloudflare.config.ts` 中填入 `CF_ACCESS_TEAM_DOMAIN` 与 `CF_ACCESS_AUD` 后重新执行 `pnpm run deploy`。

#### 方式 B：内置管理密码登录
```bash
npx wrangler secret put ADMIN_PASSWORD --name bank-fx-monitor
npx wrangler secret put SESSION_SECRET --name bank-fx-monitor
```

### 定时采集配置（兼容 Cloudflare Free 5 Cron 限额）

为避免占用 Cloudflare Free 账户仅有的 5 个 Cron Trigger 配额，项目默认通过 **GitHub Actions 定时任务**（`.github/workflows/sync.yml`，每 5 分钟执行一次）调用带密钥认证的 `POST /api/cron/sync` 接口（并在每日 UTC 03:00–03:09 自动清理超期历史数据）：

1. 在 Cloudflare Worker 设置 `CRON_SECRET` Secret；
2. 在 GitHub 仓库 Settings → Secrets → Actions 设置同值的 `FX_CRON_SECRET`（以及可选的 `FX_MONITOR_URL`）。

## 测试与校验

```bash
pnpm test          # 运行单元测试（适配器、规则引擎、加密、Bark/SMTP、Access JWT）
pnpm run typecheck # TypeScript 严格类型检查
pnpm run build     # 校验并构建 Worker + Static Assets（.cloudflare/output/v1/）
```
