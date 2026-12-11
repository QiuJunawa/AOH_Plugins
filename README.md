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

## mcbridge 桥接说明

`mcbridge` 是 AOH JS 插件与 NeoForge Java 模组之间的本地桥接：插件只通过 `fetch` 访问模组内嵌 HTTP/JSON 服务，不修改宿主页面，也不直接操作游戏内存。模组源码仓库：[`QiuJunawa/mcbridge-neoforge`](https://github.com/QiuJunawa/mcbridge-neoforge)。

默认端点 `http://127.0.0.1:25580`；配置存在插件私有 VFS 文件 `/mcbridge/config.json`，不写入宿主 `cfg`，也不需要修改 `index.html`。若模组运行在另一台局域网机器上，先调用 `mcbridge_config` 填写地址与 Token。

| 工具 | 作用 |
|---|---|
| `mcbridge_health` | 检查模组桥接服务是否在线 |
| `mcbridge_info` | 读取客户端/服务端、监听模式与可用工具清单 |
| `mcbridge_state` | 读取玩家位置、生命、饥饿、维度、背包等状态快照 |
| `mcbridge_players` | 读取在线或可见玩家列表 |
| `mcbridge_plugins` | 读取模组已登记的插件身份清单 |
| `mcbridge_register` | 登记或更新 AOH 插件身份、独立 Token 与动作能力清单 |
| `mcbridge_screenshot` | 获取客户端 PNG 截图；Base64 尽量写入 VFS |
| `mcbridge_action` | 调用聊天、命令、视角、跳跃、攻击、使用物品、快捷栏、实体/方块查询等动作 |
| `mcbridge_config` | 配置端点、Token、超时；返回结果不显示 Token 原文 |
| `mcbridge_agent_status` | 读取游戏内 Agent 运行状态、模型来源与当前 FS/CMD 模式；不返回 Key 原文 |
| `mcbridge_sync_credential` | 把当前 AOH 预设推送到模组，供游戏内 `/ai` Agent 使用；响应不回传 Key |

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
