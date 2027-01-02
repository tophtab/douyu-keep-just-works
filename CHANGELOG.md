# Changelog

All notable changes to this project are documented here.

This project follows a simple Keep a Changelog-style format and uses semantic
version numbers. Docker release tags use the full version, such as `2.1.0`.

## 3.15.2 - 2027-01-02

### 变更

- 性能优化：Docker 服务端新增基于 zlib 的响应压缩与 `/assets` 静态资源 immutable 缓存；WebUI 启动图标由约 233 KB 压缩至约 5.5 KB；送礼任务按并发 4 预取多房间 DID，减少串行等待。
- 缓存与加载：保存任务配置时按任务类型精确失效后端缓存，不再清空无关状态；WebUI 保存任务后直接复用返回结果刷新状态，跳过已加载页面的冗余重拉。
- 清理服务端路由、WebUI 与 `src/core` 重复逻辑，统一异步文件工具、Passport 辅助函数与推送兜底逻辑；迁移弃用 API 并对齐 Node 24 / ES2024 配置，移除死代码、未使用导出与 CSS 规则。

### 修复

- 登录限流在异步密码校验前同步预留名额，避免并发请求绕过失败次数限制。
- 鱼吧关注列表分页增加页数上限、无新增及游标非递增终止保护，避免异常分页响应导致死循环。

## 3.15.1 - 2026-12-31

### 变更

- 性能优化：为斗鱼核心接口与扫码登录请求补充超时（默认 10 秒、通行证接口 15 秒），避免请求无限挂起；任务运行历史改为异步队列落盘。
- 性能优化：送礼类任务按需获取并复用粉丝牌快照，仅在实际送出礼物后计算亲密度增量；双倍任务上限探测优先使用观看历史、无候选时再查关注列表，减少网络请求。
- WebUI 性能与请求协调：合并页面初始加载请求并去除重复的 `/api/config` 拉取，非 Cookie 设置变更不再触发登录态检查；日志列表使用稳定 key 与 `content-visibility`、仅格式化增量日志并分块渲染历史日志；优化调度时间选择器与 cron 预览防抖，抽取共享上海时区格式化与值转换工具并清理死代码。

### 修复

- 推送仅在卡片被渠道拒绝（HTTP 400/413/422 或 `success:false`）时回退文本格式重试；超时、网络异常及服务端 5xx 错误直接短路返回，避免兜底重发导致重复推送。
- 手动触发任务的单次结果推送改为后台异步发送，不再占用任务运行锁等待推送完成。

## 3.15.0 - 2026-12-30

### 新增

- WebUI 无障碍与交互优化：调度时间选择器支持对话框焦点陷阱、内联校验与关闭按钮；新增跳转主内容链接、路由文档标题与单一页面标题；表单错误通过 `aria-describedby` 关联，开关补充 `switch` 语义；数据表补充可滚动区域与行表头语义；日志与二维码状态改为集中式 live 播报，二维码步骤提供图标与文字状态。
- 密码可见性按钮支持键盘聚焦；移动端导航抽屉补充焦点陷阱、对话框 ARIA 语义与滚动定位间距。

### 变更

- WebUI 统一 `:focus-visible` 双环焦点指示并补充 `forced-colors` 回退，保持原有明暗主题配色，主播名称链接保持原始无下划线样式。
- 性能优化：密码哈希与认证文件写入改为异步；Cookie 恢复合并并发请求，粉丝状态与礼物/双倍检测并行请求；背包认证错误快速失败，关注列表与鱼吧分页并发读取；缓存 `Intl.DateTimeFormat`；日志改为异步写入与游标增量轮询，页面隐藏时暂停轮询；WebUI 按需挂载当前标签页并拆分异步组件 chunk。
- CI 外部 Actions 固定到已验证的 commit SHA，并新增仅面向 Stitch 机器人 PR 的受限自动合并工作流。

### 修复

- `config/auth.json` 损坏、格式错误或不可读时登录校验失败关闭，不再回退默认密码；修正密码修改校验错误导致的登录失败计数与 429 自锁定。
- 移除 URL 查询参数 `web-password` 自动登录，仅清理该参数而不读取或提交密码。
- 推送渠道地址保存时校验协议与目标地址，阻止回环、内网（需显式 `MAGICPUSH_ALLOW_PRIVATE_HOSTS=true`）、云元数据及重定向 SSRF，并对错误信息脱敏。
- 加固 Cookie 解析（忽略损坏的百分号编码项、使用无原型对象）并增加 Express 集中错误处理，避免异常 Cookie 导致 500；认证层补充可配置 `TRUST_PROXY` / `COOKIE_SECURE`、会话与登录失败记录上限及过期清理。

## 3.14.3 - 2026-12-23

### 修复

- 背包列表剩余时间仅在 24 小时内显示小时数，超过 24 小时显示天数。

## 3.14.2 - 2026-12-19

### 变更

- 双倍任务默认 cron 改为每天 22:20、23:20 执行（`0 20 22,23 * * *`）。

### 修复

- 推送渠道与每日汇总默认改为关闭，避免未配置 MagicPush 时默认启用定时推送；已有配置中显式开启的状态保持不变。环境变量回退仍需先在「推送设置」启用推送渠道。

### 文档

- README 修正临期任务描述，并移除已过期的 v3.6.0 WebUI 海报。
- Issue 模板移除不受支持的 `sha-*` 镜像 tag 示例，补充临期任务、推送设置、密码设置与 fnOS 安装包分类。
- CONTRIBUTING 与 PR 模板同步实际发布流程与检查命令：GitHub Release notes 由发布 Workflow 自动生成，`npm test` 已包含 `build:docker`。

## 3.14.1 - 2026-12-15

### 修复

- 主播名称直播间链接保持原始文字颜色与样式，不再显示主题黄色或悬停下划线，仍保留点击跳转。

## 3.14.0 - 2026-12-15

### 新增

- 保活、双倍、临期积分与粉丝牌状态表的「主播名称」列支持点击跳转到对应直播间，链接在新标签页打开。

## 3.13.4 - 2026-12-13

### 修复

- 亲密度上限探测不再要求房间处于直播状态：`blst` 与 `userRoomBuffInfo` 在离线房间同样可用。探测房间优先取观看历史中超过 12 小时未观看的房间，其次取关注列表中 12 小时内未观看过的房间，两组均不再按 `show_status` 过滤。

## 3.13.3 - 2026-12-13

### 变更

- 双倍页移除「立即执行使用已保存配置并会真实赠送礼物」提示。
- 固定数量模式说明精简为「按配置数量赠送；超出亲密度上限的部分不赠送」。

## 3.13.2 - 2026-12-13

### 修复

- 双倍任务「按权重与倍率」改为倍率优先分档：先填满最高亲密度获取倍率房间的剩余容量，达到上限后才分配给下一档倍率，同一倍率内再按填写权重分配；不再把权重乘以倍率后一次性按比例分摊。
- 双倍页三种分配模式的说明精简为规则本身，移除公共裁剪说明与固定模式预览提示。
- 上限分配与赠送失败日志改用「保留」表述，明确未送出的礼物仍留在背包。

## 3.13.1 - 2026-12-13

### 变更

- 双倍任务先以最多 4 个并发检测双倍状态，再读取背包：没有生效房间时不再读取背包或探测上限，并移除预检的固定等待。
- 亲密度上限探测的关注列表、观看历史与粉丝牌今日已获改为并行请求；必需房间缺少今日已获时安全回退原有分配。
- 亲密度获取倍率失败只跳过对应房间，其余房间继续分配；全部房间缺少倍率时中止本次赠送，避免超上限的全量分配。
- 按权重与按权重与倍率的容量分配改用最大余数法：份额只在仍有容量的有效权重房间之间计算，裁剪出的预算继续回补，并保证送礼数与丢弃数守恒。

### 修复

- 双倍任务状态卡的房间数与就绪判断改用参与房间与分配房间的交集，仅在有有效参与房间时显示已启动。
- 容量分配与「准备使用双倍卡」日志显示实际计划数量，计划为 0 时不再调用送礼。
- WebUI 双倍页默认关闭状态与服务端一致；按固定数量与按权重模式互切时重置数量/权重并保留勾选，按权重与按权重与倍率互切时保留已填值。
- 双倍页执行按钮文案改为「立即执行」，并说明立即执行使用已保存配置、会真实赠送礼物。

## 3.12.5 - 2026-10-24

### 修复

- 已登录用户打开或刷新 WebUI 时不再先闪一下登录页：服务端按当前会话把登录态注入页面，首帧直接显示已登录界面；页面 HTML 改为 `Cache-Control: no-store`，避免共享缓存复用会话状态。

## 3.12.4 - 2026-10-24

### 变更

- 推送设置与密码设置页统一使用全局样式与设计令牌：密码设置页更名为「密码设置」，状态卡改为「密码状态 / 密码」，推送设置页补充「推送状态」小标题。
- 推送设置页的 Endpoint 令牌输入框支持切换明文；两组操作按钮改用共享的 `ActionBar`，请求期间按钮统一禁用。
- 定时选择器的「时 / 分 / 秒」输入框统一为 100px，弹层宽度贴合内容，左右留白对称。
- 运行日志页的自动刷新按钮样式移入全局样式表，全站不再使用组件级 scoped 样式。

### 修复

- 密码强度与「两次输入的新密码不一致」提示改用主题色变量，亮色主题下不再显示为暗色配色。
- 定时弹层右侧多余空白已移除，左右间距保持一致。

## 3.12.3 - 2026-10-24

### 变更

- 定时设置选择器精简标签提示：「时」保留「多个用,分隔」，移除「分」「秒」的取值区间括号，避免窄列折行错位。

### 修复

- 密码输入框的眼睛按钮改为按当前状态显示图标：隐藏时显示带斜杠的眼睛并提示「显示密码」，明文时显示睁眼并提示「隐藏密码」；登录页与账号安全页文案统一，按钮悬停时不再铺底色。

## 3.12.2 - 2026-10-24

### 修复

- 恢复 `WEB_PASSWORD` 环境变量作为 WebUI 密码的兜底来源：优先使用 `config/auth.json`，其次读取 `WEB_PASSWORD`，都未提供时使用内置默认密码 `password`；在 WebUI 修改密码后写入的 `auth.json` 仍优先，环境变量不再生效。
- 登录页与账号安全页的密码明文切换按钮不再进入 Tab 焦点顺序，Tab 会从密码框直接跳到下一个可输入控件；鼠标或触屏点击仍可切换明文。
- 登录页不再通过 `localStorage` 记忆密码明文显示状态，刷新、重新进入、登录成功或退出后均默认隐藏。

## 3.12.1 - 2026-10-24

### 变更

- WebUI 品牌名统一为 `DOUYU-KEEP`，登录页品牌区改为三列布局，标题居中显示。
- 移动端顶栏操作按钮复用 `TopToolbar`，刷新与退出按钮的尺寸、样式和刷新旋转动效与桌面端保持一致。
- 运行日志页文案调整：「清空今天」改为「清空今日」，「今天（实时）」改为「今日实时」。
- 窄屏下运行日志标题行的操作按钮保持右对齐，日期选择器独占整行并居中。

### 修复

- 登录页品牌图标在窄屏下不再顶出卡片边界。
- 手机端运行日志日期选择器的下拉箭头改为自绘，文字不再因原生箭头占位而偏左。

## 3.12.0 - 2026-10-24

### 新增

- 接入 MagicPush 推送：支持每日任务汇总、单次任务结果卡片、日报异常与赠送明细，以及 WebUI「推送设置」页的渠道配置和测试消息。
- WebUI 支持修改登录密码与密码提示；登录页密码框可切换明文查看。
- 应用日志与任务历史落盘，运行日志页支持按日期查看历史日志。
- 移动端适配：侧栏改为抽屉导航，任务页表格转为卡片布局。
- 定时设置新增可视化选择器，可选择每日/每周及具体时、分、秒，仍保留 Cron 表达式直接编辑。
- 任务状态区分「未启动 / 未配置 / 已启动」，根据登录 Cookie、Cron 与房间分配判断任务是否具备运行条件。

### 变更

- 推送设置页重做：状态卡片、每日推送开关与 MagicPush 渠道卡片（标题栏开关），保存按钮统一为「保存并启用」。
- 账号安全页重做：密码状态卡片、三列密码表单，密码来源文案改为「初始密码 / 非初始密码」。
- 运行日志：自动刷新改为标题栏圆形按钮，日期选择器右对齐并按内容自适应宽度。
- 系统主题在首屏绘制前解析，避免暗色偏好下出现主题闪烁。
- 移除 `WEB_PASSWORD` 环境变量，WebUI 密码仅来自 `config/auth.json` 或内置默认密码，并同步更新 compose 示例。

### 移除

- 移除 CookieCloud 同步功能：删除远程 Cookie 抓取/解密、定时同步、WebUI 配置面板，以及仅服务于该功能的 `/api/cookie-source/persist` 与 `/api/cookie-source/effective` 路由。登录凭证仍可通过扫码登录、手填 Cookie、safeAuth 主站刷新与鱼吧 SSO 恢复。旧配置中的 `cookieCloud` 字段在加载时静默忽略，并在下次保存时从文件剥离。

## 3.11.1 - 2026-10-01

### 变更

- 将侧栏原有功能描述替换为 GitHub Star 支持文案，整句以无下划线的链接展示，点击后在新标签页打开项目仓库。

## 3.11.0 - 2026-09-30

### 变更

- 配置统一使用现行格式，继续支持配置规范化、默认值补全、部分更新、主动清空 Cookie 和持久化保存。
- 保活任务中已保存的 cron 表达式会在去掉两端空白后原样保留，包括旧默认值 `0 0 8 */7 * *`；未填写或留空时，仍默认在北京时间每周三 08:00 执行。

### 移除

- **不兼容变更**：移除旧配置自动迁移及字段别名支持，包括 `cookie`、`manualCookies`、`manualPassport`、任务及 CookieCloud 的 `active`、数字形式的 `model`、`send`、分配数量字段 `number`，以及双倍任务中以 `enabled` 对象保存的房间勾选配置。旧字段不再提供配置值，旧格式任务请求也无法通过现行 API 校验。`/api/cookie` 接口仅接受 `mainCookie` 和 `yubaCookie`。
- 完整删除 README 中的“配置升级与回滚”小节。

## 3.10.0 - 2026-07-21

### Changed

- Saved configuration now converges on one canonical shape using
  `loginCookies`, task `enabled` switches, explicit allocation modes, and
  room-allocation entries while continuing to migrate legacy configuration at
  the input boundary.
- The keepalive default now runs every Wednesday at 08:00 in `Asia/Shanghai`;
  the previous default expression is migrated automatically while other custom
  six-field cron expressions are preserved.
- Login Cookie fields and diagnostics now present Passport, main-site, and Yuba
  credentials in their canonical recovery order.

## 3.9.0 - 2026-07-19

### Added

- GitHub tag releases now publish an installable fnOS Docker FPK and checksum
  after the matching amd64/arm64 Docker image manifest is available.

## 3.8.0 - 2026-07-12

### Changed

- Sidebar theme controls now use icon-only light, dark, and system choices,
  with the control anchored to the bottom of the desktop sidebar while
  preserving natural responsive flow and accessible labels.

## 3.7.0 - 2026-07-12

### Changed

- Docker runtime and WebUI internals were reorganized to reduce repeated task,
  resource-loading, and UI composition work while preserving existing behavior.
- Contract tests now run before Docker builds in CI, providing faster feedback
  when behavioral guardrails fail.
- Project documentation and README presentation were refreshed, including
  clearer privacy requirements for screenshots and visual assets.
- The sidebar version is now displayed as a compact upper-right badge attached
  to the `douyu-keep` title.

### Fixed

- The desktop sidebar now stays visible while long pages scroll.

## 3.6.0 - 2026-06-19

### Added

- The login page status card now shows direct validity indicators for live,
  Yuba, and passport cookies using the same cookie diagnostics as the sync and
  check action.

### Changed

- Login cookie diagnostics now refresh when login configuration loads or
  changes, so saved cookie strings are reflected without a separate manual
  check.
- Trellis workflow files, bundled agent skills, project specs, and archived
  task metadata were refreshed to reduce future maintenance and context-loading
  cost.

## 3.5.0 - 2026-06-07

### Added

- Passport QR login now captures browser cookie snapshots and can bridge Douyu
  passport cookies into downstream main-site and Yuba task flows.
- Manual force-refresh controls were added so credential, status, and task
  caches can be refreshed on demand from the Docker WebUI.
- Shared task action, settings section, table section, fan display, backpack
  display, and resource request helpers were added to keep Docker WebUI task
  pages consistent.

### Changed

- Docker build automation now uses faster workflow paths while preserving the
  release image publishing surface.
- Docker runtime task execution, gift allocation, resource loading, Yuba
  helpers, and cookie-source handling were split into smaller focused modules.
- Docker WebUI task pages, login configuration, shell styling, project
  description, icon assets, and shared section layout were simplified for
  denser repeated use.
- Contract test coverage was modernized around config guardrails, route
  guardrails, Passport login, force refresh, and Yuba check-in behavior.

### Fixed

- Douyu QR login now bootstraps the required device cookie, normalizes the main
  login exchange URL, and reports scan status more clearly.
- Yuba login recovery now preserves JWT cookies and can recover Yuba cookies
  from Passport material.
- Force refresh now invalidates status caches correctly, including credential
  and Yuba-related state.
- Cron previews no longer leak future scheduling state before authentication or
  show low-value helper prompts.
- Docker WebUI layout issues were fixed across empty overview table sections,
  run-log action order, manual save button styling, scrollbar styling, and
  cookie input resizing.

## 3.2.0 - 2026-06-02

### Changed

- Docker runtime composition was split into focused modules with clearer
  ownership for startup, CookieCloud synchronization, and task execution.
- Task page and config route plumbing were optimized to reduce cross-module
  coupling while preserving the Docker WebUI deployment surface.
- Dependency and backend type-safety guardrails were hardened.
- Runtime service ownership, credential recovery contracts, and manual
  passport cookie behavior are now documented in project maintenance specs.

### Fixed

- CookieCloud checks no longer expose cookie counts in the check summary.
- CookieCloud-backed credential handling now persists passport cookies and
  retries synchronization after credential failures.
- Manual passport cookie recovery now supports recovery material, uses passport
  cookies for manual recovery, and cleans up manual passport cookie handling.
- CookieCloud persistence and local credential checks are separated so local
  recovery state does not incorrectly imply remote sync state.
- `safeAuth` can recover Douyu cookies from browser snapshot material for
  downstream task flows.

## 3.1.0 - 2026-05-19

### Changed

- Project licensing is now restricted to personal learning, technical
  research, and non-commercial technical exchange.
- Local Trellis templates and project maintenance specs were refreshed,
  including repository analysis and spec bootstrap guidance.

### Fixed

- WebUI task save responses now stay synchronized with the saved task state so
  task pages, resource fans, Yuba settings, and shared task actions reflect the
  persisted configuration consistently.
- WebUI brand navigation now links to the project repository.
- Default task configuration is now sourced from the shared task-defaults
  module instead of duplicating defaults in WebUI resource configuration.

## 3.0.0 - 2026-05-15

### Added

- Docker WebUI now builds as a Vue, Vite, and TypeScript application served as
  static Docker assets.
- Vue WebUI pages were added for authentication, navigation, overview,
  collect, Yuba, keepalive, double-card, expiring gifts, login configuration,
  logs, fans, and shared task status views.
- Typed WebUI modules now cover request handling, resource state, task page
  actions, allocation helpers, cron previews, theme mode, toast messages, and
  date/time formatting.
- Contract tests now cover fan/backpack sorting, gift task helpers, Docker
  WebUI build/runtime expectations, request smoothing, and project maintenance
  release gates.

### Changed

- Docker WebUI migrated away from the legacy imperative browser runtime to a
  Vue-only bootstrap path.
- WebUI task pages, resource loading, page actions, navigation, auth shell, and
  styles were split into focused Vue components and TypeScript modules.
- Legacy WebUI bridge globals, render helpers, table renderers, page routers,
  and action assembly scripts were removed.
- Docker runtime task plumbing now uses shared task metadata, shared defaults,
  and smaller task runner modules.
- Gift task helpers, allocation task helpers, and resource request/state logic
  were consolidated for reuse across task types.
- WebUI table layouts now use more consistent column widths and alignment,
  including Yuba status/detail tables.
- WebUI fan-badge related lists now sort by current intimacy progress
  descending, and backpack detail rows sort by quantity descending.
- Local maintenance metadata was updated for Trellis platform templates,
  project specs, ignored generated artifacts, and release documentation.

### Fixed

- Docker builds keep Vite optional native bindings available in the builder
  environment.
- WebUI resource facade and compatibility bridge leftovers were removed so the
  Vue runtime is the maintained WebUI path.
- Unused WebUI logs module and stale source shell files were removed.

## 2.5.0 - 2026-05-13

### Added

- WebUI fan status now loads progressively so large medal lists can refresh
  without blocking the whole page.
- Request smoothing contract tests now cover Douyu API pacing behavior.

### Changed

- Docker runtime now targets Node.js 24 across package metadata, Docker, CI,
  and local maintenance checks.
- Docker runtime, WebUI, and Yuba logic were split into smaller focused modules
  for easier maintenance.
- WebUI refresh behavior now separates status requests from fan sync work and
  avoids unnecessary repeated refreshes.

### Fixed

- WebUI task room lists now autoload immediately and refresh correctly when
  navigating between task tabs.
- WebUI status and fan refresh requests are throttled to reduce request bursts.
- Web password shortcut login works again after authentication redirects.
- Docker CI lockfile metadata is synchronized for reproducible builds.
- Docker WebUI timestamps now use a compact display format.

## 2.4.0 - 2026-05-07

### Added

- Expiring gift task support for releasing limited-time backpack gifts before
  they expire.
- Double-card tasks can now target limited-time backpack gifts, not only glow
  sticks.
- Docker WebUI example configuration now covers expiring gift settings.

### Changed

- Expiring gift allocation now defaults to weighted allocation, with clearer
  room configuration and preview behavior.
- Docker WebUI tables now use tighter, more consistent spacing and improved
  scanability across overview, backpack, keepalive, double-card, and expiring
  gift views.
- README deployment guidance and the WebUI preview poster were refreshed.

### Fixed

- Weighted allocation now treats configured weights as proportions of the
  active room total instead of fixed percentages.
- Backend task failures now preserve upstream error semantics instead of
  looking like ordinary zero-gift states.

## 2.1.0 - 2026-04-30

### Added

- Docker WebUI-focused release line with visible package version metadata.
- Version iteration scripts for local package metadata updates and intentional
  `Vx.y.z` release tags.
- CookieCloud-backed Douyu cookie synchronization and Docker task controls.

### Changed

- The maintained deployment surface is Docker-first.
