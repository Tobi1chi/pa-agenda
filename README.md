# pa-agenda

PA 的本地日历和待办。主 PA 用 `calendar` 和 `todo`，网页「今天」页通过 Cordis 的 `paAgenda` 读写同一份数据。

## 安装

需要 Node.js 24.9 或更新版本，以及 DSH 0.2.2-rc.5。在仓库根目录运行：

```sh
npm ci --ignore-scripts
dsh plugin --profile pa add "$PWD/packages/dsh"
dsh --profile pa
```

以下是 profile 的 `cordis.patch.yml` 配置示例。省略 `writers`、`readers` 时使用这里的会话 ID，设成空数组可以取消对应权限。会话已有工具允许列表时，把 `calendar` 和 `todo` 加进去。

```yaml
- id: pa-agenda
  config:
    timeZone: Asia/Shanghai
    writers: [pa-main]
    readers: [pa-info]
```

写者可以执行所有操作，读者只能执行 `list`。其他会话的工具列表里没有这两个工具。时区依次取 `timeZone`、环境变量 `TZ`、`Asia/Shanghai`。

数据库在 `$PA_DATA_DIR/pa-agenda/agenda.sqlite`。未设置 `PA_DATA_DIR` 时在 DSH home 下的 `pa/pa-agenda/agenda.sqlite`。SQLite 使用 WAL，`pa-agenda` 目录权限为 `0700`。

## 给主 PA 的工具

| 工具 | 操作 |
| --- | --- |
| `calendar` | `list`、`add`、`update`、`remove`。无查询范围时从今天零点起查 7 天。新增时会提示重叠的现有日程。 |
| `todo` | `list`、`add`、`update`、`remove`、`done`。默认只列未完成的待办，`includeDone: true` 可看全部。`update` 用 `status: 未完成` 恢复待办。 |

时间可以写 `2026-12-03 15:00`、`2026-12-03` 或 `2026-12-03T15:00:00+08:00`。本地时间按配置时区解释。新增和列表里的日期都显示星期。工具忽略可选参数中的空值。修改时用「无」清除地点、备注、结束时间、重复规则、重复截止或待办截止等可选字段。

日程新增时，单次日程与重复系列按实际发生时间查重。两组都没有重复截止时，从两者开始日期中较晚的那个起查一年。重叠时仍会保存日程。

## 给网页「今天」页的服务

依赖 `paAgenda` 后可用 `ctx.paAgenda` 或 `ctx.get("paAgenda")`。包 `@pa-agenda/dsh` 导出 `PaAgenda`、`AgendaEvent` 和 `Todo` 类型。接口同步返回：

| 方法或属性 | 用途 |
| --- | --- |
| `timeZone` | 当前配置时区 |
| `events({ from, to })` | 返回与半开区间 `[from, to)` 相交的发生，按开始时间排列 |
| `addEvent(event)`、`updateEvent(id, patch)` | 保存日程并返回整组日程 |
| `removeEvent(id, options?)` | 删除整组，可用 `{ occurrence: "2026-12-03" }` 只删除指定日期的一次。展开编号支持 `{ occurrence: true }`，直接用编号里的日期。返回是否删除成功。 |
| `todos({ includeDone? })` | 列出待办，可省略参数 |
| `addTodo({ title, notes?, due? })`、`updateTodo(id, patch)` | 保存并返回待办。`updateTodo` 可传 `{ done: true }` 完成或 `{ done: false }` 恢复。 |
| `removeTodo(id)` | 删除待办，返回是否删除成功 |
| `onChange(cb)` | 成功写入后调用，返回取消订阅的函数 |

定时日程和带时刻的待办截止用 ISO 时间返回，全天日程和日期截止用 `YYYY-MM-DD` 返回。全天日程的 `end` 是排他的结束日期，省略表示一天。无结束时间的定时日程在其开始时刻发生。给修改的可选字段传 `null` 可以清除。新增时工具来源记为 `pa`，服务调用来源记为 `user`。

重复频率支持 `day`、`weekday`（周一到周五）、`week`、`month`、`year`。重复保留当地开始时间，定时日程保留原经过时长，全天日程保留原天数。每月 31 日遇到短月落在当月末日，闰日每年重复时在平年落到 2 月 28 日。`repeat.until` 包含当天或指定时刻。发生编号形如 `e12@2026-12-03`，普通修改和删除作用于整组。

提醒由主 PA 用 `watch` 设置。

## 验证

```sh
npm test
npm run typecheck
DSH_BIN=/absolute/path/to/dsh npm run test:smoke
```

冒烟测试会启动本地假模型和独立的 DSH home。测试日志路径由测试输出给出。

## 许可

MIT，见 [LICENSE](LICENSE)。
