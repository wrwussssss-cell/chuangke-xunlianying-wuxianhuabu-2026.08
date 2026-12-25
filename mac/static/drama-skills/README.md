# 训练营短剧 Skill 规则库（3.0.9 授权版）

本目录完整接入经作者授权的 `3.0.9` 模块化 Skill 规则体系，画布各引擎**按阶段 × 画风 × 题材精确按需加载**，修改对应 `.md` 文件并刷新浏览器即可直接生效。

## 调用映射总表

| 阶段 / 场景 | 条件 | 实际加载的 Skill 文件 | 执行引擎 |
|---|---|---|---|
| **① 原稿整理** | 内容类型 = `小说` | `novel-to-script/SKILL.md` + `novel-to-script/references/hooks.md` | `engine-script.js` |
| **① 原稿整理** | 内容类型 = `剧本` | `script-normalize/SKILL.md` | `engine-script.js` |
| **② 项目资产总表** | 全画风通读建档 | `minimax-drama-prompt/references/plan-reading.md`（资产与信息分流）+ `shared-assets/SKILL.md` | `engine-bible.js` |
| **③ 拆段与资产绑定** | 题材 = `文戏（H3 10–15s）` | `minimax-drama-prompt/references/plan-reading.md` | `engine-plan.js` |
| **④ 人物资产图提示词** | 画风 = `真人写实` | `gpt-live-action-character-sheet/SKILL.md`（本地 ComfyUI 单阶段保留 `梦幻，` 程序尾句适配） | `engine-asset-prompt.js` |
| **④ 人物资产图提示词** | 画风 = `3D 漫剧` | `gpt-3d-drama-assets/SKILL.md` + `gpt-3d-drama-assets/references/character.md`（AI 写纯中文长相 + `topFace`，程序拼装 16:9 四视图与渲染词块） | `engine-asset-prompt.js` |
| **④ 人物资产图提示词** | 漫剧原创人设参考 | `manju-character-design/SKILL.md` + `references/*` | 按需扩展 |
| **④ 场景资产图提示词** | 画风 = `真人写实` | `studio-scene-assets/SKILL.md`（1500–2500 字长版空镜） | `engine-asset-prompt.js` |
| **④ 场景资产图提示词** | 画风 = `3D 漫剧` | `gpt-3d-drama-assets/SKILL.md` + `gpt-3d-drama-assets/references/scene.md` | `engine-asset-prompt.js` |
| **④ 物品资产图提示词** | 全部画风 | `shared-assets/SKILL.md` | `engine-asset-prompt.js` |
| **⑤ 视频分镜提示词** | 题材 = `文戏（H3 10–15s）` | `minimax-drama-prompt/references/prompt-contract.md` + `references/approved-format-example.md` → **AI 输出结构化 JSON → `compileSegmentPrompt` 确定性编译器 + 契约校验器** | `engine-video-prompt.js` |
| **⑤ 视频分镜提示词** | 题材 = `武戏 · 仙侠疯癫多镜` | `closed-fight-wild/SKILL.md` + `references/style-contract.md` + `references/prompt-template.md` + `references/directing-manual.md` + `references/revision-checklist.md` | `engine-video-prompt.js` |
| **⑤ 视频分镜提示词** | 题材 = `武戏 · 30秒一镜到底` | `closed-fight-stable/SKILL.md` | `engine-video-prompt.js` |
| **其他内置 Skill** | 30秒文戏/情绪表演库/纯武戏资产/MJ/选题 | `closed-drama/`、`minimax-fight-assets/`、`studio-character-assets/`、`studio-assets-3d/`、`closed-mj-assets/`、`drama-ip-scout/` | 随时可调阅与二次定制 |
