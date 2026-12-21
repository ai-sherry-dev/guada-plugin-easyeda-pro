# guada-plugin-easyeda-pro

GuaDa 的**三方插件**：把嘉立创 EDA 专业版（EasyEDA Pro）桌面客户端内置的命令行客户端（`lceda-pro` / `easyeda-pro`）接进 GuaDa。

插件本体极薄，只做三件事：

1. **注册 1 个技能**：官方 [`easyeda/easyeda-cli-skill`](https://github.com/easyeda/easyeda-cli-skill) 原样打包（`SKILL.md` + `scripts/detect-easyeda-cli.*`，Apache-2.0），注册时在正文前注入 GuaDa 宿主适配说明；
2. **注册 1 个只读工具**：`easyeda_status` —— 定位 CLI、查版本门槛，并探测 `doctor` / `mode query` / `session list`；
3. **PATH 适配**：`onStart` 把检测到的 CLI 目录临时加入宿主进程 `process.env.PATH`（`run_command` 子进程继承它），`onStop` / `onUnload` 还原。

所有执行、多步编排、输出裁剪、后台任务、命令审批都交给宿主已有的 `run_command` + 官方 CLI；插件不下载二进制、不起 daemon、不装 `.eext`、不注册 MCP。

## 前置条件

| 项 | 要求 |
|---|---|
| 客户端 | **嘉立创 EDA 专业版桌面客户端** V4.1.70+（推荐 V4.1.118+；Source API V4.1.83+，落盘等待 V4.1.106+，画布一致性等待 V4.1.118+） |
| 下载 | 国内版 <https://lceda.cn/page/download>，国际版 <https://easyeda.com/page/download> |
| 不支持 | 浏览器 / 在线版没有会话与桥接，不能用 CLI |
| 可执行文件 | 国内版 `lceda-pro`，国际版 `easyeda-pro`；同一 exe 既启 GUI 也跑 CLI，安装器通常已加入 PATH |

> 标准版（`lceda.exe` / `easyeda.exe` 6.x）不是专业版，不在支持范围内。

## 安装

开发期（本地目录）：

```
local:D:/AI/guada_plugins/guada-plugin-easyeda-pro
```

发布后：

```
github:ai-sherry-dev/guada-plugin-easyeda-pro
```

在插件页启用即可；技能 `easyeda-cli` 与工具 `easyeda_status` 会随插件启停。

## 配置

| key | 默认 | 说明 |
|---|---|---|
| `cliPath` | 空 | 留空 = 自动探测；可填 `lceda-pro(.exe)` / `easyeda-pro(.exe)` 的绝对路径（或 PATH 上的命令名）覆盖自动探测结果 |

在插件设置页（manifest `configSchema` 自动表单）填写。

## 你会得到什么

### 技能 `easyeda-cli`

官方 skill 原文（含检测脚本 `scripts/detect-easyeda-cli.{sh,ps1,cmd}`），`skill_learn("easyeda-cli")` 加载后按它的流程走：

1. 检测客户端（`easyeda_status` 或跑检测脚本）；
2. `doctor` / `mode query` 确认桥接与运行模式；
3. 用 `--help` / `--search` / `doc api` / `doc format` 在运行时发现命令与 API（渐进式查询，不要全量 dump）；
4. `open --path <工程.eprj3>` 拿 sessionId；
5. `invoke --session <id> --code-file step.js --args '{...}' --timeout ...` 在编辑器内执行 JS，调用任意 `eda.*` 扩展 API（优先 `SCH_Source*` 等 Source API，并等待落盘/画布屏障）；
6. 保存、DRC、导出网表/BOM/Gerber/STEP/截图；
7. `session close --session <id> --destroy` 关闭自己创建的会话（`origin:user` 的会话不能动）。

技能正文由插件注入的 GuaDa 适配段强调：
- 开工先调 `easyeda_status`；
- 多步编排直接用 `run_command` 跑 CLI/脚本（前台超 60 秒宿主会自动转后台并返回 job id，用 `work_read` / `work_list` / `work_stop` 跟进）；
- Windows PowerShell 可能捕获不到 CLI 的 stdout，遇到空输出改用 Git Bash，或在 PowerShell 里用 `| Out-String` / `Start-Process -Wait -RedirectStandardOutput`；
- 大段 JS 走 `--code-file`；长任务调大 `--timeout`；只关自己开的 `origin: cli` 会话。

### 工具 `easyeda_status`（只读）

只读、计划模式可用，一次返回一段紧凑 JSON：

- 探测结果：`distribution` / `edition` / `product` / `executable` / `installDir` / `version` / `onPath` / `selectedReason` / `ambiguous` / `installations` / `warnings`；
- 版本门槛：`versionGate.minimum`（4.1.70）/ `recommended`（4.1.118）/ `meetsMinimum` / `recommendedMet`；
- 桥接：`bridge.doctor`（`connected` / `endpoint` / `bridgeVersion` / `versionMatch`）、`bridge.mode`、`bridge.sessions`（最多 50 条，`sessionId` / `origin` / `path` / `title`）；
- `notes`（平台注意事项）与 `next`（下一步指引，例如未装客户端、桥接未连接、双发行版、版本过旧）。

参数：`timeout_ms`（可选，默认 15000，1000–60000）。检测逻辑是官方 `scripts/detect-easyeda-cli.{sh,ps1}` 的 Node 移植（PATH / 常见安装目录 / macOS `.app` / Linux `.desktop` 与 AppImage / WSL），不依赖 bash 或 PowerShell。

## 多步编排示例

```bash
# 一次 run_command 完成一整个回合（Git Bash）
S=$(lceda-pro open --path "D:/work/Board/Board.eprj3" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).value.sessionId))")
lceda-pro invoke --session "$S" --code-file tmp/place.js --args '{"batch":1}' --timeout 120000
lceda-pro invoke --session "$S" --code-file tmp/wire.js --timeout 120000
lceda-pro session close --session "$S" --destroy
```

## 安全边界

- **`invoke` 在编辑器内执行任意 JavaScript，默认 `extUuid=eda` 拥有完整权限**（可读写本机文件、访问系统接口）；只应让模型按技能规范、在用户授权范围内操作工程。
- `easyeda_status` 是只读的；实际读写通过 `run_command` 执行，受宿主命令策略 / 审批 / 计划模式管辖（只读/计划模式下 `run_command` 的只读白名单可能拒绝未列出的命令，此时只有 `easyeda_status` 可用）。
- 插件不执行下载、不修改用户 PATH 的持久化值（只改当前宿主进程的 `process.env.PATH`，停用即还原）。
- 技能里的检测脚本只读：不安装、不启动、不关闭编辑器。

## 目录结构

```
manifest.json                 GuaDa 插件清单（id: easyeda-pro，apiVersion: 6）
index.js                      生命周期：注册技能/工具 + PATH 适配
lib/
  config.js                   cliPath 配置读取
  cli.js                      execFile 封装 + JSON 信封解析
  detect.js                   官方检测脚本的 Node 移植（探测/选择/告警）
  skill.js                    SKILL.md frontmatter 解析 + GuaDa 适配段注入
  status.js                   easyeda_status 聚合
skills/easyeda-cli/           官方 easyeda-cli-skill 原样打包（Apache-2.0）
  SKILL.md  README.md  LICENSE
  scripts/detect-easyeda-cli.{sh,ps1,cmd}
test/                         node:test 单测（27 条，不依赖宿主与真实客户端）
```

## 开发

```bash
npm run check     # node --check 全部入口与 lib
npm test          # node --test test/*.test.js
```

测试覆盖：版本比较与 `--help` 解析、候选发现（PATH / cliPath / Windows 安装目录）、探测与选择（PATH 优先、`cliPath` 覆盖、双发行版歧义、旧版本告警、跳过探测）、`easyeda_status` 聚合（就绪 / 未安装 / 桥接断开 / 旧版本 / 缺失 cliPath）、技能解析与注册（内容长度 < 60k 上限）、PATH 注入与还原、manifest 契约。

## 更新上游技能

`skills/easyeda-cli/` 来自 <https://github.com/easyeda/easyeda-cli-skill>（当前 commit `0bbcd31e0903db6b4ca2db35129d8a68fea27bb0`，2026-12-09，Apache-2.0）：

1. 拉取上游最新 `SKILL.md`、`scripts/*`、`LICENSE`；
2. 覆盖 `skills/easyeda-cli/` 内对应文件；
3. 更新 `NOTICE` 里的 commit 与 SHA-256；
4. 跑 `npm test`，升 `manifest.json` / `package.json` 版本并打 `v{version}` tag。

## License

- 插件代码：MIT（见 `LICENSE`）。
- `skills/easyeda-cli/`：Apache-2.0（见 `skills/easyeda-cli/LICENSE` 与 `NOTICE`）。
- 插件图标 `assets/icon.svg` 使用官方 JLCEDA / EasyEDA Pro 品牌图形（矢量取自 <https://prodocs.lceda.cn/storage/logo/logo_cn_light.svg>，与 <https://prodocs.lceda.cn/favicon.ico> 同源），商标归 EasyEDA / JLCEDA 所有，仅用于标识本插件对接的产品。
- 插件不打包、不再分发嘉立创 EDA 专业版客户端或其 CLI。
