---
name: llmwiki-mirror
description: 操作 llmwiki「魔镜」系统数字孪生域（1 空间 = 1 魔镜）：在固定 9 大维度（架构、实体、标识、枚举、配置、数据、接口、规则、流程）下维护结构化系统资产、一键导入 flow-spec.json 自动去重沉淀并生成支持层级下钻与实时联动的 Flow Atlas 图谱。
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-mirror（魔镜系统数字孪生）

「魔镜」是 llmwiki 中面向大型系统的结构化数字孪生工作台。采用 **1 Space = 1 魔镜** 模型（空间开启 `mirror_enabled: true` 即可使用，通过新建空间管理多个系统）。

## 固定 9 大一级维度

| category | 中文名 | 职责边界 |
| --- | --- | --- |
| `architecture` | 架构 | 系统分层、子域边界、服务/模块名册、代码仓与跨服务依赖 |
| `entities` | 实体 | 核心业务对象、Proto/Struct 领域模型与字段 Schema |
| `identifiers` | 标识 | ID / Key 编码规范、多号换算与领域术语词典 |
| `enums` | 枚举 | 状态码、类型码、常量字典与跨枚举重号警示 |
| `configs` | 配置 | 动态规则、配置表、词表、开关/阈值与真实全量配置正文 |
| `data` | 数据 | 物理存储库表、字段血缘账本、真实样本与组合矩阵 |
| `interfaces` | 接口 | 外部协议与内部 RPC / HTTP / MQ 接口契约 |
| `rules` | 规则 | 跨流程复用的业务规则、算法公式、字段转换与伪代码 |
| `flows` | 流程 | 按 `parent_flow_id` 层级组织的业务流程 + 原生 Flow Atlas 交互图谱 |

> 排障复盘与踩坑经验留在原生 `Wiki`，通过 `POST /api/v1/mirror/items/:id/links`（`target_type: "wiki_document"`）双向互链。

## 推荐工作流

1. 确认目标空间已开启魔镜：`PATCH /api/v1/spaces/:id` 传 `{"mirror_enabled": true}`。
2. 已有 `flow-spec.json` 时优先调用 `POST /api/v1/mirror/flows/import-spec`（先传 `dry_run: true` 预览），自动去重拆解服务/配置/实体/枚举/标识/规则并生成绑定引用的流程页。
3. 层级流程通过 `parent_flow_id` 组织 L0 → L1 → L2 树，并在父流程节点上填写 `drillDownFlowId` 实现画布内点击下钻。
4. 读取流程带 `?resolve=1` 可一次获得最新水合资产、祖先面包屑、子流程列表与双向引用。
