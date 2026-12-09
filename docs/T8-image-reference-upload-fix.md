# T8 训练营参考图修复复测（2026-12-09）

用户反馈：Windows 另一台电脑显示 2026.12.09.1，图生图仍报 images must contain public HTTP(S) URLs。版本显示已更新，不能归因于用户未更新。

上次修复的缺陷：只检测 URL 前缀，第三方 temp.sh 链接 GET 返回 text/html；原图床上传路径不可用。官方文档已核实 T8 自有 POST /v1/files/upload，multipart 字段 file，使用 T8 Key，返回顶层 url，24 小时有效。

修正：参考图片统一读取并校验实际图片字节，上传至当前 T8 的 /v1/files/upload，以返回的签名直链提交生成。图生图不会使用 Kie 或第三方临时图床。画幅恢复文本比例与像素尺寸换算。图片数量上限保持画布现有配置，不套用晨羽视频 5 张限制。

另查实：前次 GitHub 启动器落后于本地外部版，缺少 static/desktop/check-canvas-port.ps1；此次同步实际外部版启动器及依赖。Mac 不属于本次 Windows 复测范围。

复测状态待追加真实结果。不能以版本文件存在或模拟测试通过宣称真实生成成功。


### 实际复测结果（2026-12-09）

- 复现：上一版第三方 Temp.sh 返回 200 text/html，而不是图片。T8 官方上传接口 /v1/files/upload 实传返回 200，签名直链 GET 返回 image/png，字节校验通过。
- 实际生成：任务 task_rKIJJYpn7MPvRkpB64kRbg9mLBYL3Pox 已 SUCCESS，结果图片取回 HTTP 200，尺寸 941×1672。上游回执模型 zhenzhen-image-g-v2.5-lowprice，resolution=1k，size=9:16，images 为 1 张 T8 官方上传图片直链。测试使用合成色块图，计费 ¥0.044624。
- 模拟/参数复测：2048×1152→16:9，768×1024→3:4，576×1024→9:16，wide→16:9，显式 3:4 均通过。
- Windows 外部版实际启动：通过真实启动服务.bat 启动，监听 3001，健康接口 /api/auth/status 返回 HTTP 200；内部版 3000 原进程未中断。启动脚本 UTF-8 无 BOM、标准 CRLF，端口检查依赖一并同步。
- 另一台 Windows 电脑的更新安装和图生图操作由用户复测，尚不能宣称该设备已通过。当前尚未取得该设备“更新不了”的具体报错；已核实其截图显示 2026.12.09.1。
