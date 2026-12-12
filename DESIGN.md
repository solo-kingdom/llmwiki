# DESIGN

## 视觉体系：Warm Paper（浅色）× Deep Graphite（深色）

- **基底**：在 `quiet-inset` 壳层（固定一屏 `h-dvh` 外壳 + 0px 占位覆盖式滚动条 `ScrollRegion`）之上，定制了编辑感知识库工作台色板与统一几何规范（定义见 `web/src/styles/theme.css` 与 `web/src/styles/ui-enhancements.css`）。
- **浅色（Warm Paper）**：暖中性侧栏壳 `--app-shell: oklch(0.958 0.005 88)`、纯白内容画布 `--background: oklch(1 0 0)`、深暖墨正文 `--foreground: oklch(0.21 0.008 75)`、单一靛蓝主强调色 `--primary: oklch(0.51 0.165 274)`。
- **深色（Deep Graphite）**：三层石墨阶梯 `--app-shell: oklch(0.155 0.011 262)` → `--background: oklch(0.188 0.012 262)` → `--card: oklch(0.222 0.013 262)` / `--popover: oklch(0.242 0.014 262)`，暗色校准靛蓝主强调色 `--primary: oklch(0.72 0.135 274)`（配深色前景 `--primary-foreground: oklch(0.15 0.02 274)` 保障 WCAG AA 对比度）。
- **Flow Atlas 与蓝图画布融合**：`web/src/styles/flow-atlas.css` 外层画布、悬浮 HUD、工具栏、侧板、弹窗和卡片表面全部映射到 `theme.css` 语义变量（`--background` / `--card` / `--popover` / `--muted` / `--border` / `--primary` / `--menu-active`），仅保留图谱节点内部语义辨识色（`entity` / `config` / `process` / `hub` / `milestone` / `svc`）。

## 几何与圆角阶梯（两级规范）

基础控件半径 `--radius: 0.5rem`（8px），卡片与容器严格收敛为两级圆角 token（不再混用 `10px` / `0.625rem` / `9px` 临时值）：

| 层级 | Token | 尺寸 | 适用对象 |
| --- | --- | --- | --- |
| Tier 1（主框架与主面板） | `var(--radius-xl)` / `rounded-xl` | `12px` | `AppShell` 嵌套画布（`SidebarInset`）、`Panel`、`DataTable` 边框容器、`LogView`、Flow Atlas 外壳（`.fa-shell` / `.fa-hud-*`）、拖拽上传蒙层 |
| Tier 2（嵌套卡片与内联块） | `var(--radius-lg)` / `rounded-lg` | `8px` | 看板空间卡/待处理条/健康卡、Wiki 主题域与类型卡、Chat 快捷场景卡、`DiffViewer`、Markdown Callout、`wikilink` 补全浮层、蓝图概览/径向图/接口与血缘卡片、分段筛选栏 |

## 信息架构、侧栏与快捷键

- **侧栏结构**（`web/src/root.tsx`，适配 768–800px 笔记本屏纵向密度）：
  - **顶栏（`SidebarHeader`）**：品牌标识 → **空间切换器（Workspace Switcher）**（展示当前空间名、共享/只读标识与挂载数，内置「当前空间设置 `/space/settings`」与管理员「管理全部空间 `/settings/spaces`」）→ 常驻紧凑全局搜索触发条（`⌘K` / `Ctrl+K`）。
  - **导航分组**：顶部「看板（`/`）」 → 「知识库」（蓝图[按空间 `mirror_enabled` 显隐] / 知识 / 档案 / 图谱 / 体检）→ 「工作台」（对话 / 评审[待审数徽标] / 任务）→ 「系统」（时间线 / 日志 / 设置 / 帮助）。
  - **底栏（`SidebarFooter`）**：仅保留 3 行——主题切换、折叠侧边栏（tooltip 提示 `⌘B` / `Ctrl+B`）、用户菜单（含快捷键速查与账号/登出）。
- **响应式与可访问性约定**：
  - 移动端主侧栏触发器使用 `MenuIcon`，二级树/蓝图侧栏触发器使用 `FolderTreeIcon`，会话/审阅/设置列表抽屉触发器使用 `PanelLeftOpenIcon`，均带清晰 `aria-label` 与 `title`。
  - 页头面包屑在 `@lg/header` 以下折叠为紧凑「← 上级目录」返回芯片而非消失。
  - `<Page>` / `<PageHeader>` 支持 `headingAs="span"`，正文已渲染主 `<h1>` 时（Wiki 阅读器、Markdown 档案预览）页头降为 `<span>`，确保全页严格唯一 `<h1>`。
- **全局快捷键体系**（`web/src/lib/shortcuts.ts`、`web/src/components/shortcuts-dialog.tsx`，按平台自动适配 `⌘` / `Ctrl`）：
  - `⌘K` / `Ctrl+K`：全局三域联合搜索与命令面板
  - `⌘B` / `Ctrl+B`：展开 / 收起主侧边栏
  - `?`：非输入态唤起快捷键速查弹窗
  - `E` / `⌘S`：Wiki 页面进入编辑与保存（含并发版本冲突保护）
  - `+` / `-` / `0` / `/` / `Esc`：Flow Atlas 画布缩放、复位、概念搜索与清空/退出全屏

## 全量路由表

| 路由 | 布局模式 | 职责与交互要点 |
| --- | --- | --- |
| `/` | dashboard | 行动驾驶舱：多空间切换横条（右侧渐隐溢出指示 + 7/30/90 天变更增量）、顶部待处理行动条（待评审/失败任务/逾期复核/待同步档案一键直达）、三域覆盖概览、健康度指标、90 天贡献热力图与柱图、近期变更（深链 `/timeline?change=<id>`）与「运行与待关注」多 Tab 面板（有待评审时默认聚焦 `reviews`，4 Tab 右上角链接精确对应） |
| `/wiki`、`/wiki/folder/*`、`/wiki/:id` | split tree + reader / editor | 左树目录导航（支持增删改移、拖拽与过滤）+ 全局/目录总览 + 阅读器（正文主 `<h1>`、右侧目录滚动跟踪、GitHub Alerts/Mermaid/KaTeX/代码块行号与复制、`[[blueprint:...]]` 胶囊与悬浮预览卡）+ 分屏在线 Markdown 编辑器（`E` 编辑、`⌘S` 保存、`[[` 双向链接与蓝图自动补全、乐观锁冲突处理） |
| `/wiki/graph` | split + canvas | 三域知识图谱（Wiki + 蓝图 + 档案可选叠加、支持 `?orphans=1` 孤立页高亮、入/出度详情与跳数聚焦） |
| `/archives`、`/archives/folder/*`、`/archives/:id` | split tree + reader | 原始档案文件树：多级目录管理、拖拽上传、在线预览（Markdown/HTML 沙箱/图片/音视频 Range/PDF/文本编辑）、增量同步状态横幅及关联 Wiki/蓝图双向跳转 |
| `/mirror`、`/mirror/:category`、`/mirror/item/:id` | split tree + canvas / registry | 系统蓝图（1 空间 = 1 蓝图，`mirror_enabled` 控制）：2 类 Flow Atlas 交互画布（`architecture`/`flows`，支持所见即所得分屏编辑、拖拽调位与下钻）+ 5 类结构化字典（`entities`/`enums`/`configs`/`data`/`interfaces`，含多级存储链路、字段血缘 SVG 与径向影响拓扑） |
| `/lint` | governance workbench | 三域知识体检工作台：支持 `?code=<rule>` 深链过滤、按严重度/域/问题码多维筛选、一键定位目标页、勾选多条问题发起 AI 整理会话，以及档案目录对称整理预演/应用（`reconcile-plan`） |
| `/space/settings` | settings form | 当前空间设置：空间定位、专属规则与策略覆写（入口位于侧栏顶部空间切换器下拉菜单） |
| `/chat`、`/chat/:id` | list-detail conversation | 会话分栏 + 流式对话工作台：多模式切换（问答/整理/摄入）、引用来源芯片、单条助手回答「沉淀到 Wiki」闭环、排除归档与深度整理归档 |
| `/reviews`、`/reviews/:id` | list-detail workflow | 左右分栏归档评审工作台（选中同步 `/reviews/:id`）：左侧状态筛选 + 搜索 + 勾选批量批准/拒绝；右侧 `plan_json` 结构化变更清单与 Markdown 双视图、历史计划版本切换、清晰主次审批按钮（批准 `default` / 反馈 `secondary` / 重规划 `outline` / 拒绝 `destructive`）及 `session_id`/`change_set_id` 直达深链 |
| `/jobs` | fill + DataTable + Sheet | 摄入任务管理：消费 `?job=<id>` 与 `?status=<status>` 深链、失败行内单行错误摘要 + 行尾重试/忽略快捷按钮、工具栏「批量忽略失败」、`<ScrollRegion>` 详情抽屉显式展示 `remediation` 修复指引与 `missing_dependency` |
| `/timeline` | DataTable + Sheet | 变更时间线：消费 `?change=<id>` 与 `?date=YYYY-MM-DD` 深链，抽屉内展示受影响 Wiki 链接与 Unified/Split `<DiffViewer>` 及回滚操作；兼容旧 `/timeline?review=<id>` 重定向至 `/reviews` |
| `/logs` | fill + virtualized LogView | 活动日志：`Page layout="fill"` + `ScrollRegion` 虚拟化日志流，无硬编码视口高度，支持分类/级别筛选、自动换行、尾部跟随与 JSON 导出 |
| `/settings`、`/settings/:section` | section-nav settings | 10 分区：模型与 Harness / 摄入与检索 / 全局通用规则 / 存储 / 外部集成 / 空间管理 / 用户管理 / 访问控制 / 接口统计 / 个人账号 |
| `/help`、`/help/:section` | section-nav docs | 中英文双语内嵌帮助中心，页头提供语言切换与快捷键速查入口 |

## 前端工程守卫（ESLint）

`web/eslint.config.js` 对 `web/src/**/*.{ts,tsx}`（排除 vendored `ui/`、`blocks/` 基础原语）强制执行以下规则，且仓库验收基线要求 **0 error, 0 warning**：

- **TypeScript & React Hooks**：`typescript-eslint` recommended + `eslint-plugin-react-hooks` recommended（含 React 19 `set-state-in-effect`、`exhaustive-deps` 等，严禁 render 期 `setState` 或模块写副作用）。
- **结构安全自定义规则（`web/eslint/ui-template.mjs`）**：
  - `ui-template/no-window-dialogs`：禁止原生 `window.alert/confirm/prompt`，统一使用 `useConfirm()` 与 `notify`。
  - `ui-template/no-raw-internal-links`：禁止内部站内 `<a href="/...">`，统一使用 `<AppLink>` / `<RowLink>`。
  - `ui-template/no-direct-toast`：禁止直接 import `sonner`，统一经 `blocks/notify`。
  - `ui-template/no-viewport-heights`：禁止业务页内容硬编码 `h-screen` / `h-dvh` / `calc(100vh...)`，统一使用 `<Page layout="fill">` + `<ScrollRegion>`。
  - `ui-template/no-raw-scroll-containers`：禁止裸 `<div>` / `<section>` 写 `overflow-y-auto` 等滚动类，滚动区域归 `<ScrollRegion>` 所有。
  - `ui-template/no-adhoc-format`：禁止零散 `toLocaleString` / `new Intl.*`，日期/数字/字节统一经 `blocks/format`（`<Time>`、`<Num>`、`formatBytes`）。

## 领域词表偏离

| 位置 | 偏离内容 | 理由 |
| --- | --- | --- |
| `web/src/lib/vocab.ts` | 补充 job / review / revision / page type / confidence 等领域状态词 | 全站状态徽标与操作提示统一取词表 |
| 阅读页正文宽度 | Wiki/档案阅读器默认不限宽（`full`） | 配合宽屏表格、代码块、Flow Atlas 与右侧目录阅读 |
