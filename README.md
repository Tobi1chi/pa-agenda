<div align="center">

<img src="https://raw.githubusercontent.com/Tobi1chi/DSH-OpenPA/main/brand/A-%E9%9D%9B%E8%93%9D%E5%BA%95%E5%A5%B6%E7%99%BD%E7%8C%AB.png" width="56" alt="DSH-OpenPA" />

# pa-agenda

**PA 本地日历与待办：为主 PA 提供工具，为网页「今天」页提供 Cordis 服务**

**简体中文** · [English](README.en.md)

[![Ecosystem](https://img.shields.io/badge/Ecosystem-DSH--OpenPA-4150D6?style=flat-square)](https://github.com/Tobi1chi/DSH-OpenPA)
![Node](https://img.shields.io/badge/Node-%3E%3D24.9-339933?style=flat-square)
![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.5-5B6EE1?style=flat-square)
![Status](https://img.shields.io/badge/Status-Default_Assembly-4150D6?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

[文档总览](https://github.com/Tobi1chi/DSH-OpenPA) · [发行组装](https://github.com/Tobi1chi/pa-app) · [模块文档](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/docs/modules/pa-agenda.md)

</div>

`pa-agenda` 是 PA 的本地日历和待办模块。主 PA 通过 `calendar` 和 `todo` 工具读写日程与待办，网页「今天」页通过 Cordis 的 `paAgenda` 服务共享同一份数据。

## 工作区结构

| 包名 | 路径 | 说明 |
| --- | --- | --- |
| `@pa-agenda/core` | `packages/core` | SQLite 存储、日程展开、重复规则与重叠检查 |
| `@pa-agenda/dsh` | `packages/dsh` | DSH `0.2.2-rc.5` Cordis 插件、`calendar`/`todo` 工具与 `paAgenda` 服务 |

## 安装与配置

需要 **Node.js 24.9** 或更新版本，以及 **DSH 0.2.2-rc.5**。在仓库根目录运行：

```sh
npm ci --ignore-scripts
dsh plugin --profile pa add "$PWD/packages/dsh"
dsh --profile pa
```

在 profile 的 `cordis.patch.yml` 中配置权限与时区：

```yaml
- id: pa-agenda
  config:
    timeZone: Asia/Shanghai
    writers: [pa-main]
    readers: [pa-info]
```

- **权限控制**：省略 `writers`、`readers` 时默认使用上面的会话 ID；设为空数组 `[]` 可取消对应权限。写者可执行全部操作，读者仅可执行 `list`，其他会话的工具列表中不包含这两个工具。若会话已配置工具允许列表，请将 `calendar` 和 `todo` 加入其中。
- **时区解析**：依次取 `timeZone` → 环境变量 `TZ` → `Asia/Shanghai`。
- **数据库路径**：`$PA_DATA_DIR/pa-agenda/agenda.sqlite`；未设置 `PA_DATA_DIR` 时位于 DSH home 下的 `pa/pa-agenda/agenda.sqlite`。SQLite 启用 WAL，`pa-agenda` 目录权限为 `0700`。

## 给主 PA 的工具

| 工具 | 支持操作与说明 |
| --- | --- |
| `calendar` | `list`、`add`、`update`、`remove`。无查询范围时从今天零点起查 7 天。新增时会提示重叠的现有日程。 |
| `todo` | `list`、`add`、`update`、`remove`、`done`。默认只列未完成待办，`includeDone: true` 可看全部。`update` 用 `status: 未完成` 恢复待办。 |

- **时间格式**：支持 `2026-12-03 15:00`、`2026-12-03` 或 `2026-12-03T15:00:00+08:00`。本地时间按配置时区解释，新增和列表输出中的日期均显示星期。
- **空值与清除**：工具会忽略可选参数中的空值；修改时传「无」可清除地点、备注、结束时间、重复规则、重复截止或待办截止等可选字段。
- **重叠检查**：日程新增时，单次日程与重复系列按实际发生时间查重。当双方均无重复截止时，从较晚的开始日期起查一年；存在重叠时仍会保存日程。
- **提醒**：由主 PA 使用 `watch` 设置。

## 给网页「今天」页的服务

在 Cordis 插件中声明依赖 `paAgenda` 后，可通过 `ctx.paAgenda` 或 `ctx.get("paAgenda")` 获取服务实例。`@pa-agenda/dsh` 导出 `PaAgenda`、`AgendaEvent` 和 `Todo` 类型，所有接口均为同步返回：

| 方法 / 属性 | 用途 |
| --- | --- |
| `timeZone` | 当前配置时区 |
| `events({ from, to })` | 返回与半开区间 `[from, to)` 相交的发生，按开始时间排列 |
| `addEvent(event)`、`updateEvent(id, patch)` | 保存日程并返回整组日程 |
| `removeEvent(id, options?)` | 删除整组；传入 `{ occurrence: "2026-12-03" }` 只删指定日期的一次。展开编号支持 `{ occurrence: true }` 直接使用编号里的日期。返回是否删除成功 |
| `todos({ includeDone? })` | 列出待办，可省略参数 |
| `addTodo({ title, notes?, due? })`、`updateTodo(id, patch)` | 保存并返回待办。`updateTodo` 可传 `{ done: true }` 完成或 `{ done: false }` 恢复 |
| `removeTodo(id)` | 删除待办，返回是否删除成功 |
| `onChange(cb)` | 成功写入后触发，返回取消订阅函数 |

- **时间表示**：定时日程和带时刻的待办截止返回 ISO 时间，全天日程和日期截止返回 `YYYY-MM-DD`。全天日程的 `end` 为排他结束日期（省略表示一天）；无结束时间的定时日程在其开始时刻发生。
- **字段与来源**：修改可选字段传 `null` 可清除。新增记录时，工具调用来源记为 `pa`，服务调用来源记为 `user`。
- **重复规则**：支持 `day`、`weekday`（周一到周五）、`week`、`month`、`year`。重复保留当地开始时间、定时日程原经过时长及全天日程原天数；每月 31 日遇到短月落在当月末日，闰日每年重复在平年落到 2 月 28 日。`repeat.until` 包含当天或指定时刻。发生编号形如 `e12@2026-12-03`，普通修改和删除作用于整组。

## 验证

```sh
npm test
npm run typecheck
DSH_BIN=/absolute/path/to/dsh npm run test:smoke
```

冒烟测试（[test/integration/smoke.test.mjs](test/integration/smoke.test.mjs)）会启动本地假模型与独立 DSH home，测试日志路径由运行输出给出。

## 许可

MIT，见 [LICENSE](LICENSE)。
