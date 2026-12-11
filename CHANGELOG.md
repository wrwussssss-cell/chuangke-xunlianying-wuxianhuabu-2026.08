# 无限画布更新日志

所有版本更新都记录在这里。`mac/` 是 Apple Silicon（M 系列）Mac 独立发布包，Windows 版本仍在仓库根目录。

## 2026-12-11 - v2026.12.11

- 修复 Windows 外部版「训练营内部端口」图生图。旧画布保存的本机参考图地址会直接读取原文件，临时链接失效时优先使用画布保存的原图，经 T8 官方接口上传后再提交生成。
- 保留训练营 T8 模型与 1K 设定，以及原有宽高比映射。
- 在隔离的 Windows 外部版中用发布包自带的训练营配置提交两张参考图，实际生成并取回 1086×1448 的 3:4 图片。

## 2026-12-10 - v2026.12.10

Windows 外部版修复更新后无法正确调用中文名称启动器的问题。安装完成后确认新服务和运行版本，再刷新页面。训练营 T8 使用官方上传接口，图生图已通过 Windows 画布任务接口实测，失败信息会区分上游拒绝和参考图上传失败。

## 2026-12-09 - v2026.12.09.2

本次上传的是 Windows 外部版，日常更新通过画布更新入口安装。

- 修复训练营 T8 图生图：改接官方 POST /v1/files/upload，使用同一 T8 Key 上传；检查实际图片内容后再提交官方签名直链。
- 撤销 2026.12.09.1 的第三方图床方案：实测 Temp.sh 返回 HTML 页面，不能作为图生图输入。
- 恢复 T8 比例换算，支持 9:16、3:4 和像素尺寸转比例。保留训练营固定模型与 1K 设置。
- 同步 Windows 外部版启动器及端口检查依赖，默认 3001，打开浏览器后服务窗口可见。
- 应用信息区分磁盘版本和运行中版本，可识别尚未重启的旧服务。

验证：官方上传返回 200 image/png；真实图生图任务 SUCCESS，结果图取回 941×1672，实际 Windows 外部版启动器启动 3001 健康接口 HTTP 200。另一台电脑待用户复测。详细记录见 docs/T8-image-reference-upload-fix.md。

## 2026-12-09 - v2026.12.09.1

- 修复训练营内部 T8 图生图参考图上传：本地图片先转为公网 HTTP(S) 地址再提交，支持 0～5 张可选图；不上传时继续按文生图处理。
- 保留 T8 已修复的宽高比映射，继续按接口支持格式发送画幅比例。
- 参考图采用现有临时公网图床通道，上传失败会明确提示，不再把 base64 或本地地址误发给 T8。

## 2026-12-01 ? v2026.11.22.4

- Windows external edition and ModelScope Studio incremental source update.
- Chenyu H3: zero to five optional reference images and execution-order diagnostics.
- Training camp: fixed T8 1K generation. Chinese prompt library import, script production and video archive updates.
- First-run password setup, reconnection messages and Windows update normalization.

## 2026-11-22 · v2026.11.22.3

- 一键更新等新进程就绪后再刷新页面，并重新加载平台配置。训练营内部端口在 Kie.ai 后面显示，分辨率固定为 1K。
- 从 GitHub 更新的客户端会保留共享端口配置，或从魔塔获取已公开的共享 Key。GitHub 仓库继续只同步代码。
- 修复画布保存返回 500。素材库的画布资产支持批量删除，画布节点和原文件保留。

## 2026-11-22 · v2026.11.22.2

### Mac 外部版 · Apple Silicon

- Mac 源码同步到 GitHub 的 mac/ 目录，自带 arm64 Python 3.12，以后一键更新读取该目录。
- 首次使用只需设置并确认密码，已有用户名和密码的账号可以继续使用。
- 新增 Kie.ai 和「训练营内部端口」，支持 GPT Image 2.6、2.5、2 及参考图上传。训练营端口固定为 1K，宽高比仍可选。
- 通过 GitHub 获取的 Mac 版需要自行填写 API Key。由魔塔发布渠道分发的共享额度仍在魔塔维护。
- 修复画布缓存和更新下载重试。Mac 版一键更新读取对应的 Mac 文件。左下角 B 站图标打开训练营视频。
- 适用 Apple 芯片 Mac（arm64）。

### 仓库源码

- 同步此前发布到魔塔的登录、训练营端口、1K 限制、更新入口和 Windows 启动修复。
- 画布、账号、历史、API 配置和素材保存在本地。

## 2026-11-05

### Mac 版首次发布

- 新增 `mac/` 独立 Mac 版本，包含相对路径启动脚本和内置 `python-mac` 运行环境。
- 保留 Mac 启动、权限修复、配置教程和使用说明。
- 排除个人画布、历史记录、输入/输出素材、真实 API Key、账号文件和备份目录。
- 新安装用户首次启动后，需要在网页中自行注册账号并配置自己的 API Key。
- 适用范围：Apple Silicon（M 系列）Mac；Intel Mac 待确认。

### 外部版功能更新

- 增加本地用户名和密码注册、登录、退出。
- 画布按账号隔离，未登录用户不能访问画布和 API。
- 修复 Mac `.command` 脚本的换行兼容问题。
- 画布 JSON 读取兼容 UTF-8 BOM。
- 修复 VIP-GPT 图生图参考图的上传兼容逻辑。

## 发布规则

- 日常更新只推送 GitHub 主分支的代码、版本号和更新说明。Windows 读取仓库根目录，Mac 读取 mac/。用户通过画布左下角版本号检查并安装更新。
- 每次发布前增加一个日期版本条目，写清新增、修复和已知限制。
- 不上传个人画布、历史记录、生成素材、真实 API Key、`auth_users.json` 或 `auth_secret.txt`。
- Mac 版和 Windows 外部版分开测试，不能用个人版数据覆盖发布包。
