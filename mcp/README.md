# 用本机画布制作短剧

第三方 Agent 负责改编、提资、拆段和分镜。它向本机画布取规则、提交结构化回答，通过画布已选线路生成图片和视频。先用只读工具验收接入，再授权生成范围。项目内容会提供给所用的 Agent，请选用可信客户端和获准的文字模型。

## 准备

1. 在运行画布的电脑上启动更新后的服务，打开本机网页，用原有密码登录。首次使用先在网页设密。刷新短剧工作台，在「生成线路」确认并保存图片与视频线路。首次打开会尝试同步浏览器里已有的线路。API 密钥只在画布管理。
2. 从客户端的环境确认 `node --version` 可用，建议 Node.js 22 或更新。Windows 用画布自带的 `python/python.exe`，带有 httpx。Mac 把下面两条路径换为本机装有 httpx 的 Python 3.10+ 及画布脚本的绝对路径。无需另装 mcp 或 npm 包。交付时如需检查时长、尺寸和音轨，将 ffprobe 放入 PATH。
3. 将 [drama-canvas-mcp](drama-canvas-mcp/SKILL.md) 整个文件夹复制到下表目录。把示例中两处 `D:/Canvas` 换成自己的安装目录。配置已存在时只合并新服务项，保留已有工具。客户端启动标准输入输出进程，无需新增监听端口。[MCP 协议](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

| 客户端 | 项目内手册目录 | 本地 MCP 配置 |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `.claude/skills/drama-canvas-mcp/` | 项目根目录 `.mcp.json` |
| [Codex](https://developers.openai.com/codex/mcp/) | `.agents/skills/drama-canvas-mcp/` | `~/.codex/config.toml`，用下方 TOML |
| [Antigravity](https://antigravity.google/docs/mcp/) | `.agents/skills/drama-canvas-mcp/` | 项目 `.agents/mcp_config.json` 或 MCP Servers 显示的配置文件 |
| [Cursor](https://cursor.com/docs/context/mcp) | `.cursor/skills/drama-canvas-mcp/` | 项目 `.cursor/mcp.json` |

## 启动与环境变量

只允许本机回环地址。服务默认用 `http://127.0.0.1:43000`，如使用其它端口，同时改环境和示例地址。密码仅通过进程环境变量 `CANVAS_PASSWORD` 传入。不要发给 Agent、写入配置或运行带明文密码的命令。

Windows 可从一个新的 PowerShell 窗口运行以下片段。将最后的 `codex` 换成所用客户端的本地启动命令，如 `claude` 或 `agy`。已有桌面进程请先正常退出，确保新进程继承环境。使用结束后退出该进程。

```powershell
$env:CANVAS_BASE_URL = 'http://127.0.0.1:43000'
$secret = Read-Host '本机画布密码' -AsSecureString
try {
    $env:CANVAS_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
    codex
} finally {
    Remove-Item -LiteralPath Env:CANVAS_PASSWORD -ErrorAction SilentlyContinue
    $secret.Dispose()
}
```

Claude Code、Antigravity 和 Cursor 从 [JSON 模板](mcp-config.example.json) 合并 `mcpServers` 下的 `drama-canvas`。模板依赖客户端向本地子进程传递环境。对于过滤环境的客户端，在其受信任的本地凭据设置里允许转发 `CANVAS_PASSWORD`。Claude Code 可在该服务的 `env` 内添加 `"CANVAS_PASSWORD": "${CANVAS_PASSWORD}"` 由客户端展开。[Claude Code 环境变量](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcp-json)

Codex 使用以下配置，并通过 `env_vars` 传入当前进程里的两个变量。[Codex MCP 配置](https://developers.openai.com/codex/mcp/)

```toml
[mcp_servers.drama-canvas]
command = "D:/Canvas/python/python.exe"
args = ["-B", "-X", "utf8", "D:/Canvas/mcp_drama_server.py"]
env_vars = ["CANVAS_BASE_URL", "CANVAS_PASSWORD"]
tool_timeout_sec = 300
```

## 先只读验证

重启客户端或重新加载这个 MCP 服务，确认发现 16 个工具。可以直接告诉 Agent

> 只读检查无限画布。用 drama_list_projects 和 drama_get_generation_routes 核对项目数量与图片、视频线路，不写入、不派单，不输出凭据。

工具列表可在登录前发现。首次实际调用会通过画布密码登录，会话过期自动重登一次。缺少环境变量或登录失败时检查启动进程和地址，不要重设已有密码。线路为空时重新打开短剧工作台并保存生成线路。修改冲突时重读项目和资产图片总表。断线先查原任务，避免重复生成。具体步骤见[全自动制作手册](drama-canvas-mcp/SKILL.md)。

自动续传由正在运行的 Agent 按手册执行。关闭客户端后不会自行读取下一批，重新连接时先查原单。未安装 ffprobe 时只确认本机视频文件可读且非空，指定了尺寸或必须有音轨时会阻止验收。
