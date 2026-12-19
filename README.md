# AOH_Plugins

Agent-On-HTML（单文件 AI Agent）的第三方插件库。

## 这是什么

这里存放可供 Agent-On-HTML 加载的 JS 插件。插件运行在主页面同源作用域内，通过 `AgentAPI.defineTool` 注册工具给模型调用。

## 怎么用

1. 打开你的 Agent-On-HTML 页面。
2. 进入「插件」页，在插件库地址填入本仓库的 raw 地址：
   `https://raw.githubusercontent.com/QiuJunawa/AOH_Plugins/main/index.json`
3. 点「刷新插件库」，即可看到下面的插件卡片，点安装即可。

## 开发文档

完整的插件开发指南（`defineTool` / AgentAPI / VFS / onUnload / 新建页面 / 往设置页注入 / 排错对照表）见 [develop_docs_for_v2.md](develop_docs_for_v2.md)。

\*若想访问旧版插件开发文档，请见[develop.md](develop.md)

## AI Router 路由说明

`ai-router` 让 Agent 把批量子任务派发到已保存的 AI 预设；每条任务可独立选择目标模型，`preset=self/current/active` 或省略时路由当前预设。

| 工具 | 作用 |
|---|---|
| `router_list_profiles` | 列出可用预设、当前激活项与配置完整度，不返回 API Key |
| `router_dispatch` | 批量派发子任务到指定预设，并行返回各模型结论；支持共享背景与并发数 |
| `router_status` | 查看最近一批任务的排队 / 运行中 / 完成 / 失败状态与耗时 |

- 单批最多 8 个子任务，默认并发 4 路，整批超时 90 秒。
- 子任务直接请求对应 OpenAI-compatible 端点，不修改当前对话的激活预设；工具结果不包含 API Key。
- 适合多模型并行调研、多方案并行设计、分章节并行写作；返回的多份结论需要主 Agent 核对合并。

## PTD 模式（先规划，后执行）

`ptd-mode` 不接管工具调用，整体流程与原版一致，只在宿主原有流程上加三段：

- 在第一条系统提示词后追加一条 PTD 约定：先给出计划，再立即执行。
- 在「设置 → PTD 模式」里分别选择「规划模型」和「执行模型」（选项来自已保存的 AI 预设）。规划阶段使用规划模型，规划产出后自动切到执行模型；只覆盖单次请求，不修改当前激活预设，也不影响并发的其它对话。
- 关闭 PTD 后，正在运行的对话继续按 PTD 跑完；直到该对话的下一条消息发出前，才通知模型「此前的约定作废，请按正常流程运行」，之后恢复普通流程。

| 工具 | 作用 |
|---|---|
| `ptd_status` | 查看 PTD 开关、规划/执行模型配置和各对话当前状态 |

需要宿主支持 `beforeSend` 钩子、`beforeRequest` 的 `topSystem` 注入和 `profile` 单次请求模型覆盖（Agent-On-HTML v2 已提供）。

## mcbridge 桥接说明

`mcbridge` 是 AOH JS 插件与 NeoForge Java 模组之间的本地桥接：插件只通过 `fetch` 访问模组内嵌 HTTP/JSON 服务，不修改宿主页面，也不直接操作游戏内存。模组源码仓库：[`QiuJunawa/mcbridge-neoforge`](https://github.com/QiuJunawa/mcbridge-neoforge)。

默认端点 `http://127.0.0.1:25580`；配置存在插件私有 VFS 文件 `/mcbridge/config.json`，不写入宿主 `cfg`，也不需要修改 `index.html`。若模组运行在另一台局域网机器上，先调用 `mcbridge_config` 填写地址与 Token。

模组内嵌浏览器打开页面时会携带 `mcbridge=1&real_host=1&side=client&host_os=...&game_version=1.21.1&mod_version=...&layout=...&session=...&bridge=127.0.0.1:25580`。宿主启动层统一解析这些参数并通过 `AgentAPI.runtime` 暴露给插件；`mcbridge=1` 时会自动从官方插件库安装并启用本插件。`bridge` 覆盖默认桥接地址；宿主支持图片输入时可额外携带 `vision=1`，截图工具结果会标记 `visionSupported`。配置 Token 只存插件私有 VFS，不写入 URL 或聊天记录。插件再请求 `/agent/environment` 握手；确认内嵌真机环境后重载一次插件以刷新工具清单。本机文件/CMD 工具沿用模组的工作区、FS 模式、CMD 白名单/黑名单、超时与输出截断策略。

### 自动插件参数

`plugins` 支持逗号分隔多个官方库插件 id 或第三方 `.js` 直链，例如 `plugins=mcbridge,hello`；直链示例：`plugins=mcbridge,https%3A%2F%2Fexample.com%2Fplugin.js`。直链插件不视为官方来源：安装前宿主必须弹出强警告，展示来源 URL、代码摘录和权限风险；用户取消则跳过，不会静默下载执行。

| 工具 | 作用 |
|---|---|
| `mcbridge_health` | 检查模组桥接服务是否在线 |
| `mcbridge_info` | 读取客户端/服务端、监听模式与可用工具清单 |
| `mcbridge_state` | 读取玩家位置、生命、饥饿、维度、背包等状态快照 |
| `mcbridge_overlay_state` | 读取独立的客户端界面元素快照：Actionbar、标题/字幕、Toast、本地聊天条目，不混入聊天历史 |
| `mcbridge_players` | 读取在线或可见玩家列表 |
| `mcbridge_screenshot` | 获取客户端 PNG 截图；仅宿主/模型声明视觉输入支持时可被 AI 直接查看，Base64 尽量写入 VFS |
| `mcbridge_action` | 调用聊天、命令、视角、跳跃、攻击、挖掘方块、使用物品、快捷栏、实体/方块查询等动作 |
| `mcbridge_config` | 配置端点、Token、超时；返回结果不显示 Token 原文 |
| `mcbridge_agent_status` | 读取游戏内 Agent 运行状态、模型来源与当前 FS/CMD 模式；不返回 Key 原文 |
| `mcbridge_sync_credential` | 把当前 AOH 预设推送到模组，供游戏内 `/ai` Agent 使用；响应不回传 Key |
| `mcbridge_host_list_files` | 列出 Agent 工作区一级文件与目录 |
| `mcbridge_host_read_file` | 读取工作区 UTF-8 文本文件，支持行偏移和行数限制 |
| `mcbridge_host_write_file` | 创建或覆盖工作区文本文件 |
| `mcbridge_host_append_file` | 向工作区文件追加文本 |
| `mcbridge_host_edit_file` | 替换文件中第一处精确字面量 |
| `mcbridge_host_create_dir` | 创建目录及父目录 |
| `mcbridge_host_move_path` | 移动或重命名文件/目录 |
| `mcbridge_host_delete_path` | 删除文件或递归删除目录 |
| `mcbridge_host_search_files` | 按文件名/内容子串搜索工作区文件 |
| `mcbridge_host_run_cmd` | 运行宿主终端命令（cmd.exe / bash / zsh / sh），受模组策略、超时和输出截断约束 |

## 投稿规范

- 插件是单个 `.js` 文件，放在仓库根目录。
- 在 `index.json` 的 `plugins` 数组里追加一条记录（字段说明见下）。
- 工具名必须匹配 `/^[a-z][a-z0-9_]{1,40}$/`，且建议加插件前缀避免冲突。
- 注册了定时器 / DOM / 全局监听器的，必须用 `onUnload` 清理。
- **本库插件承诺不向作者服务器发送任何用户数据，不读取 API Key 以外的敏感字段。**

## index.json 字段

顶层结构：

```json
{
  "plugins": [
    {
      "id": "hello",
      "name": "Hello 示例",
      "version": "0.1.0",
      "description": "...",
      "author": "qiujunawa",
      "tags": ["demo"],
      "file": "hello.js",
      "tools": ["hello_greet"],
      "homepage": "https://..."
    }
  ]
}
```

- `id` 必填，匹配 `/^[a-zA-Z0-9_\-.]+$/`。一旦发布不要改。
- `file` 相对仓库根；以 `http(s)://` 开头则原样使用。
- `tools` 仅作文档展示，真实可用与否取决于 `.js` 里是否真的 `defineTool`。

## 注意

- 仓库根目录必须保留 `.nojekyll`，否则 GitHub Pages 的 Jekyll 会忽略 `_` 开头的文件。
