# ADR-0001: Mirror 自由画布（`canvas`）递归模块实体与零依赖交互架构

- **状态**: 已落地（Accepted）
- **日期**: 2026-12-24

## 背景与动机

蓝图（Mirror）既有 2 类交互图谱（`architecture` / `flows`，基于 Flow Atlas 泳道范式）与 5 类结构化字典（`entities` / `enums` / `configs` / `data` / `interfaces`）。当需要梳理单个或多个项目的完整业务逻辑、允许业务模块在多个视角间复用、原位嵌套展开并递归下钻探索时，现有泳道图谱与固定父子树（单 `parent_flow_id`）无法满足：

1. 节点需要是独立持久化实体，单点修改在所有引用与嵌套画布中即时生效；
2. 同一模块可能同时被多个项目或上游画布引用（DAG 多父复现，而非单父树）；
3. 阅读探索与自由排布编辑需要在零新增第三方 npm 依赖的前提下兼顾可读性与可维护性。

## 决定

### 1. 融入蓝图（Mirror）首位维度 `canvas`（画布 / Canvas），不新建第四域

- 在 `mirror_items` / `mirror_folders` 中新增 `category = 'canvas'`（Migration v27），排序 `order: 1`，置于 `architecture` 之前。
- 复用 `mirror_folders` 支持按项目/业务域多级分组，同时在 `placement_policy` 中显式允许 `canvas` 条目使用空 `folder_path` 作为顶层跨项目全景入口（非空路径仍遵循空间目录约束）。
- 与 `architecture` / `flows` / 5 类字典共用双向 `mirror_links`、体检（Lint）、全局搜索与空间权限边界。

### 2. 统一递归模块实体 + 双形态放置（`card` / `nested`）+ 动态漫游路径

- 每个 `canvas` 条目既承载自身结构化业务逻辑（`payload.logic`：综述、触发器、输入输出、规则清单、执行步骤、伪代码），又可选承载一张自由画布（`payload.canvas`：分组框、节点、连线）。
- 画布上的模块节点仅在布局层切换展示形态：`card`（紧凑引用卡片 + 下钻）与 `nested`（原位渲染子画布，深度上限 2 层），数据真相源始终唯一。
- 为防止原位嵌套无限展开，服务端在 `POST`/`PATCH`/批量导入路径对 `displayMode === 'nested'` 边执行 3 色 DFS 成环检测并拒绝回环；普通引用（`card`）与连线允许任意业务依赖。
- 针对 DAG 多父复用场景，下钻导航不依赖静态单父指针，而是通过 URL 查询参数 `?trail=id1,id2` 记录动态漫游面包屑，并结合 `canvas_hydrated.used_by` 提供上游引用切换器。

### 3. 零外部依赖自研 HTML+SVG 自由画布与双生产通道

- 前端在 `web/src/components/free-canvas/` 实现分层自由画布（CSS transform 世界坐标系 + SVG 贝塞尔连线层 + HTML 模块/嵌套节点层），默认进入「探索」模式并按需浮出右侧业务逻辑抽屉，切换「编辑」模式支持 12px 网格拖拽、尺寸缩放、四向端口拖拽连线、服务端自动排布、撤销/重做与乐观锁保存（`expected_version`，缺失返回 `428`）。
- 同步提供 Agent 批量声明式接口（`POST /api/v1/mirror/canvas/layout`、`/import`）、MCP 工具（`mirror_layout_canvas`、`mirror_import_canvas`）及内置 Skill `llmwiki-canvas-atlas`。

## 备选方案与取舍

- **引入 React Flow / Excalidraw 等第三方画布库**：虽可缩短基础拖拽开发周期，但违背仓库零新增重依赖约束，且难以统一 Warm Paper / Deep Graphite 主题变量与原生多级嵌套交互；故采用轻量自研实现。
- **独立为第四顶层域**：会割裂与既有蓝图字典实体及 `mirror_links` 双向影响面分析的复用关系，维护双套搜索/权限/体检逻辑；故作为 Mirror 首位维度整合。

## 验收与落点

- 后端契约、防环、自动排布、水合、Lint 与批量导入：`src/mirror/canvas_*.ts`、`src/api/mirror.ts`、`src/mcp/mirror_tools.ts`（`npm run test` 100/100 通过）。
- 前端工作台与回归：`web/src/components/free-canvas/`、`web/src/pages/mirror.tsx`、`web/tests/free-canvas.e2e.ts`（TypeScript、ESLint、Vitest 与 Playwright E2E 全量通过）。
