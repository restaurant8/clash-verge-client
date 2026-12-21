# Clash Verge Rev 更新对照

2026 年 5 月 30 日至 12 月 20 日 · 北京时间 · MuaCloud 桌面端

**优先关注启动时加载节点、Windows 后台服务和全局模式的实际出口。** 这三项直接影响用户打开软件、选节点和连接网络。当前没有证据能把 Windows 刚启动时点「节点列表」出现的未响应归结到某一项上游修复。

## 项目从什么时候开始

- **5 月 29 日 17:30**，本地历史中首次出现 MuaCloud 客户端、品牌图标、账户与客服页面。项目沿用了上游开发中的 2.5.2 版本号。[首次定制记录](https://github.com/restaurant8/clash-verge-client/commit/a18da41aeb807d9250cab98dde7abbf1f596e6cc)
- **5 月 30 日 01:13**，GitHub 仓库创建。公开记录的 UTC 时间是 5 月 29 日 17:13:17。本文从仓库创建时间开始统计。[GitHub 仓库资料](https://api.github.com/repos/restaurant8/clash-verge-client)
- 双方最后一条共同记录是 [5 月 28 日的 08fd2ce6](https://github.com/clash-verge-rev/clash-verge-rev/commit/08fd2ce68b54239e3233a0bcd6919423f6ca3e10)。当时上游最新正式版是 [2.5.1](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.1)，上游 2.5.2 在 7 月才正式发布。两个项目后来独立编号，版本数字相同也可能包含不同功能。

## 上游更新日历

截至 12 月 20 日，[官方发布记录](https://github.com/clash-verge-rev/clash-verge-rev/releases)可查到这一时期的 **8 个正式版**。下表另外标明开发中的改动和候选版，点击版本或日期可以查看原始记录。

| 时间 | 版本或阶段 | 主要变化 |
| --- | --- | --- |
| 5 月底至 6 月 | [启动与退出](https://github.com/clash-verge-rev/clash-verge-rev/commit/9c639bfcc53dc6ce20c859babffa1353032554e9) | 退出时先清理连接，降低[长时间查看连接的内存占用](https://github.com/clash-verge-rev/clash-verge-rev/commit/45afb1c15af5482ee296871f5e574f0dde83f6c9)，改善[大列表滚动](https://github.com/clash-verge-rev/clash-verge-rev/commit/4ee63b6cf254ea41b66618784e164636759ee85f)，[延后部分启动查询](https://github.com/clash-verge-rev/clash-verge-rev/commit/4ec3a9bf4cefa4615869a0f6bea1373defe173b5)。 |
| 7 月 20 日 | [2.5.2](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.2) | 增加节点筛选、排序、定位和测速，恢复列表位置，减少后台消耗。修复 Windows 管理员启动虚拟网卡多等约 30 秒、窗口异常和部分配置导入失败。网络内核升至 1.19.29。 |
| 7 月至 8 月 | [节点读取](https://github.com/clash-verge-rev/clash-verge-rev/commit/304f5bade925811ba63be6537b39a2ef1191e669) | 整理好节点和分组后一次交给页面，减少重复传输。另有[托盘换节点时卡住](https://github.com/clash-verge-rev/clash-verge-rev/commit/49257a026c471c1d8adff166cfe9daccc484c51f)的修复。 |
| 9 月 17 至 20 日 | [2.5.4 候选版](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.4-rc.2) | 端口冲突时可临时换端口，增加启动失败日志和权限引导，修复重启后选择丢失、节点菜单误选及部分 Windows 关机受阻的问题。 |
| 9 月 22 日 | [2.5.5](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.5) | 修复后台服务重装或启动失败、文件权限不匹配等问题。每份配置分别记住域名解析设置，减少互相覆盖。 |
| 9 月 26 日 | [2.5.6](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.6) | Windows 后台服务已停止时，避免等约两分钟才出现窗口。修复普通用户启动失败、旧服务残留。Mac 后台服务意外退出时恢复网络。 |
| 10 月 3 日 | [2.5.7](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.7) | 改善 Windows 安装服务和虚拟网卡权限判断。修复 Mac 开机网络未就绪时启动失败。保留诊断日志。 |
| 10 月 9 日 | [2.5.8](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.8) | 修复同名节点测速结果错位、节点无法选择、Windows 服务改为手动后启动慢、托盘长时间使用后失灵，以及更新下载卡住。 |
| 11 月 2 日 | [2.5.9](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.9) | 分组展开时显示最新延迟，修复全局分组无法展开、自动备份中断。增加 IP 自动刷新开关、虚拟网卡的域名解析选项，移除行为不一致的托盘测速入口。 |
| 11 月 3 日 | [2.5.10](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.5.10) | 找回全局出口选择，修正部分 SSH 节点和地区规则加载失败、域名解析开关显示错误。Windows 覆盖安装前提示先退出。 |
| 12 月 15 日 | [2.6.0 正式版](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.6.0) | 避免全局模式初次使用时停在直连或拒绝，恢复启动后的模式显示。测速超时自动再测一次。支持按协议筛选连接、从连接详情设置规则、[搜索设置](https://github.com/clash-verge-rev/clash-verge-rev/commit/7fd537af08070defb0ee4236d2fe114422993b0f)。改进 Windows 自启、安装升级及 Mac 断网重连和域名解析恢复。网络内核升至 1.19.35。 |
| 12 月 15 至 20 日 | [2.6.0 之后的开发记录](https://github.com/clash-verge-rev/clash-verge-rev/blob/74031e0d042ccd3e0afcefd8ed7e6a803eb4e06e/Changelog.md) | 可按配置和分组保存代理链，用节点名查找连接，记住排序，试验版内核改为按需下载。配置下载上限由正式版的 4 MiB [调整到 8 MiB](https://github.com/clash-verge-rev/clash-verge-rev/commit/74031e0d042ccd3e0afcefd8ed7e6a803eb4e06e)。这些变化还未进入新的正式版。 |

7 月有[把开发版本号改为 2.5.3 的记录](https://github.com/clash-verge-rev/clash-verge-rev/commit/971dd37965df1cdb4d3aa7eed7f2e4293a53102d)，9 月有 [2.5.4 代码标记](https://github.com/clash-verge-rev/clash-verge-rev/tree/v2.5.4)。本次查询的正式发布列表里没有这两项独立的正式发布记录。每个版本的日期按 GitHub 公开发布时间换算，和写完代码的日期可能不同。

## 你关心的 Windows 未响应

| 触发场景 | 上游改动 | MuaCloud 的情况 |
| --- | --- | --- |
| 刚启动就打开节点列表 | [延后查询](https://github.com/clash-verge-rev/clash-verge-rev/commit/4ec3a9bf4cefa4615869a0f6bea1373defe173b5)和[合并节点读取](https://github.com/clash-verge-rev/clash-verge-rev/commit/304f5bade925811ba63be6537b39a2ef1191e669)减少启动时的工作。 | **优先检查。** 2.5.6 和 2.5.9 都还分别读取节点与来源。3.0 测试版已让同时发起的读取共用结果，并分批处理长列表。仍需在 Windows 实机上检查。 |
| 程序启动很久才显示窗口 | [服务已停止](https://github.com/clash-verge-rev/clash-verge-rev/commit/6a752994cf5f33c85a21ce3a590ff250b80e9846)和[服务改为手动](https://github.com/clash-verge-rev/clash-verge-rev/commit/57c5484080b3d52bc08d0bf35ae7bd0ac6b011a4)是两个不同的等待场景。 | 已处理管理员开启虚拟网卡时的部分等待。2.5.9 也有启动失败后换用备用方式的改动。两个场景仍需分别测试。 |
| 用托盘换节点时卡住 | [8 月的修复](https://github.com/clash-verge-rev/clash-verge-rev/commit/49257a026c471c1d8adff166cfe9daccc484c51f)把刷新通知交回主线程，发给主窗口。代码注释特别提到 Mac。 | 两个版本仍使用全局通知。与刚启动就点左侧列表的触发方式不同，不能认定是同一原因。 |
| 使用很久后托盘失去反应 | [修复 Windows 托盘菜单资源耗尽](https://github.com/clash-verge-rev/clash-verge-rev/commit/4a125681bded38cce47a21156a3d2f8792abc7e5)。 | 可以单独验证长期运行后的托盘响应。这个问题不能直接解释刚启动时的卡顿。 |
| 打开链式代理后突然变慢 | [停止自动测试所有节点](https://github.com/clash-verge-rev/clash-verge-rev/commit/39ea2ceea320df829586949fc3e469f0ed193341)。 | 测试版普通节点页由用户手动测速。原有链式代理页面仍需单独评估。 |

本地用 15,000 个模拟节点测试，旧版首页的节点下拉框曾一次生成约 15,000 行，画面停顿约 5.4 秒。改版后只生成当前可见的一小部分。左侧「节点列表」原本就有按需显示，模拟延迟加载时能反复切页、等到列表出现并选中最后一项。以上是在 Mac 上用 Windows 风格窗口做的模拟，尚未在 Windows 实机复现系统提示的「未响应」。

## 你的版本已经有什么

- **已吸收的上游改动**包括长列表滚动、连接页内存优化和退出清理。MuaCloud 还单独处理了 [Windows 管理员启动虚拟网卡等待](https://github.com/restaurant8/clash-verge-client/commit/a95369df54449745d30f3fc3c5aa1d3fe8c5429f)、[异常退出后后台进程残留](https://github.com/restaurant8/clash-verge-client/commit/5d58e2e3051bbbc5695d0d2918e0556bafd1d842)和[恢复所选节点](https://github.com/restaurant8/clash-verge-client/commit/bb20c7296c9ff40964fd95f304c52a1549c07212)。
- **MuaCloud 自有功能**包括登录后自动同步账户和线路、套餐购买与续费、余额和流量、订单、客服工单、离线入口。上游的更新记录不能替代这些业务功能。
- **本地版本存在分支差异。** 本次界面测试版 3.0.0 从[默认分支 2.5.6](https://github.com/restaurant8/clash-verge-client/tree/913a95e0bc2d0163b6ae1b139b8c662c1902e55f)开始改。另有 [MuaCloud 2.5.9](https://github.com/restaurant8/clash-verge-client/blob/5e600793a34f89983d94c9c9b8ae748836316dad/docs/desktop-release-notes.md)，比这个起点多 7 次提交，涉及 165 个文件。其订单确认、切换账号、网络恢复和备份校验有独立修复，当前测试版尚未全部包含。
- **客服资料的差异。** MuaCloud 2.5.9 的说明明确写到独立客服窗口停止自动传递账号资料。测试版按网站传递邮箱、套餐、到期时间、余额、已用和总流量。真实客服后台收取情况仍待验证。

## 建议怎么安排

1. **先保留自己的修复。** 逐项核对 MuaCloud 2.5.9 与测试版，保留订单、客服、离线和原有网络恢复能力。按你的要求保留现有登录信息存储方式。
2. **优先验证启动和连接。** 在 Windows 冷启动时反复打开节点页，分别测试后台服务正常、已停止、被设为手动，以及大量节点和同名节点。再核验全局模式首次使用时实际流量走向，并保留用户明确选定的出口。[上游出口修复](https://github.com/clash-verge-rev/clash-verge-rev/commit/84bbe790e8fff315d73bdbe6c73f784f66db071e)
3. **接着补日常稳定性。** 逐项验证测速重试、断网重连、关闭虚拟网卡后恢复网络、应用更新中断、配置文件大小与导入兼容性。更新网络内核前先使用常用配置验证。
4. **高级功能按需选用。** 设置搜索值得保留。代理链、复杂规则编辑适合放在高级设置，避免给只想一键连接的用户增加操作。

## 统计方法

以仓库创建时刻为起点，按提交入库时间统计至上游 [12 月 20 日的代码](https://github.com/clash-verge-rev/clash-verge-rev/commit/74031e0d042ccd3e0afcefd8ed7e6a803eb4e06e)，共 **839 次提交**。其中 803 次已进入 [2.6.0](https://github.com/clash-verge-rev/clash-verge-rev/releases/tag/v2.6.0)，之后还有 [36 次开发提交](https://github.com/clash-verge-rev/clash-verge-rev/compare/v2.6.0...74031e0d042ccd3e0afcefd8ed7e6a803eb4e06e)。这些记录包含文档、翻译、测试、依赖更新和合并操作。

比较双方实际修改内容，统计期内有 **39 份相同的代码改动**能在 MuaCloud 2.5.6 和 2.5.9 历史中直接匹配。若从双方 5 月 28 日的共同记录起算，另有两份早于仓库创建的相同改动，共 41 份。改写过或拆分过的修复可能匹配不到，同一改动之后也可能被调整。这些数字不能用来推算缺失的功能数或故障数。本次仅作对照，没有合入上游代码，也没有对外发布。
