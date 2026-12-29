import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const promptDir = new URL('../static/drama-prompts/', import.meta.url);
const skillsDir = new URL('../static/drama-skills/', import.meta.url);
const engineDir = new URL('../static/js/drama-engine/', import.meta.url);
const engineFiles = [
    'aifisher-core.js',
    'engine-skills.js',
    'engine-script.js',
    'engine-bible.js',
    'engine-plan.js',
    'engine-asset-prompt.js',
    'engine-video-prompt.js',
];
const promptFiles = [
    '01-剧本整理.md',
    '02-项目资产总表.md',
    '03-拆段与资产绑定.md',
    '04A-人物资产图.md',
    '04B-场景资产图.md',
    '04C-物品资产图.md',
    '05-视频分镜提示词.md',
    '06-题材扩展-动作武侠打猎.md',
];

function loadCleanEngine() {
    const sandbox = {
        window: {},
        globalThis: {},
        console,
        Date,
        Set,
        Map,
        RegExp,
        JSON,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Error,
        Promise,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    for (const file of engineFiles) {
        const src = readFileSync(new URL(file, engineDir), 'utf8');
        runInNewContext(src, sandbox, { filename: file });
    }
    sandbox.DramaEngine.promptLoader = async (name) => readFileSync(new URL(name, promptDir), 'utf8');
    sandbox.DramaEngine.skillLoader = async (rel) => readFileSync(new URL(rel, skillsDir), 'utf8');
    return sandbox.DramaEngine;
}

test('外置提示词全部遵循统一 5 段骨架且精简可读，7 个引擎模块独立、可加载', () => {
    for (const file of promptFiles) {
        const text = readFileSync(new URL(file, promptDir), 'utf8');
        const lines = text.trim().split(/\r?\n/u).length;
        assert.ok(lines >= 20 && lines <= 90, `${file} 应保持精简（当前 ${lines} 行）`);
        assert.match(text, /^## 一、工作目标/mu, `${file} 缺少「一、工作目标」`);
        assert.match(text, /^## 二、输入与依赖/mu, `${file} 缺少「二、输入与依赖」`);
        assert.match(text, /^## 三、执行动作与判定标准/mu, `${file} 缺少「三、执行动作与判定标准」`);
        assert.match(text, /^## 四、输出结构/mu, `${file} 缺少「四、输出结构」`);
        assert.match(text, /^## 五、放行自检/mu, `${file} 缺少「五、放行自检」`);
        assert.doesNotMatch(text, /保持在原稿的 85%/u, `${file} 不应存在自相矛盾的篇幅比例要求`);
    }
    assert.equal(new Set(engineFiles).size,7);
    assert.ok(loadCleanEngine().core.checkedCall);
});

test('真人写实全链路：01整理 → 02增量总表落盘 → 03拆段绑定(逐拍估时) → 04A/B/C分流与LoRA尾句 → 05分镜', async () => {
    const engine = loadCleanEngine();
    const project = { id: 'p_live', title: '人生翻盘', style: '真人写实', ratio: '9:16', assets: [], episodes: [] };
    const uid = () => randomUUID();
    const newAsset = (spec) => ({ id: uid(), versions: [], adopted: '', ...spec });

    // 1. 01-剧本整理
    const adapted = await engine.script.adaptEpisodeScript({
        episode: { id: 'e1', title: '第1集 第十七版' },
        outlineEntry: { originalSource: '凌晨三点四十七分，林昭盯着屏幕右下角跳到3:48。过去三个月她的下班时间越拖越晚。甲方项目总发来消息说立面不够大气。' },
        kind: '小说',
        project,
        llm: async (system) => {
            assert.match(system, /小说转剧本 Skill/u);
            return {
                script: '1-1、写字楼十七层·办公区 深夜 内\n人物：林昭、甲方项目总\n△凌晨三点四十七分，林昭盯着屏幕跳到3:48，桌角十七只咖啡纸杯。\n林昭内心声：三个月，下班从十一点拖到不知道几点。\n甲方项目总（消息画外音）：立面领导还是觉得不够大气，再推敲推敲。',
                summary: '林昭深夜改图遭群聊催改。',
                droppedText: [],
            };
        },
    });
    assert.match(adapted.script, /林昭内心声：/u);

    // 2. 02-项目资产总表（每集增量建档）
    const bibleRes = await engine.bible.buildOrMergeProjectBible({
        episode: { id: 'e1', title: '第1集 第十七版', adaptedScript: adapted.script },
        scriptText: adapted.script,
        project,
        newAsset,
        llm: async (system) => {
            assert.match(system, /文戏读取与计划审核合同/u);
            return {
                characters: [
                    { name: '林昭', englishName: 'Lin Zhao', gender: '女', visualType: 'human', description: '28岁女性建筑工程师，黑色低马尾，浅灰针织开衫', voice: '二十八岁女性，低沉克制' },
                    { name: '甲方项目总', englishName: 'Client Project Director', gender: '男', visualType: 'human', description: '五十岁中年男性，深灰西装', voice: '五十二岁男性，低沉压迫感' },
                ],
                scenes: [{
                    name: '写字楼十七层·办公区（深夜）',
                    timeOfDay: '深夜',
                    lighting: '单盏冷白格栅灯与显示器冷蓝光',
                    inventory: ['十七只结咖啡渍纸杯', '凝油麻辣烫塑料碗', '纸质验收单'],
                    visibleText: ['3:48', '最终方案_v17_FINAL_真正最终版_再改是狗。'],
                    description: '深夜开放办公区，仅一盏顶灯亮着',
                }],
                props: [],
                warnings: [],
            };
        },
    });
    project.bible = bibleRes.bible;
    project.assets = bibleRes.assets;
    assert.equal(project.bible.characters.length, 2);
    assert.equal(project.bible.scenes[0].inventory.length, 3);

    // 3. 03-拆段与资产绑定（带入项目总表）
    const planned = await engine.plan.planEpisodeAndAssets({
        episode: { id: 'e1', title: '第1集 第十七版', adaptedScript: adapted.script },
        scriptText: adapted.script,
        project,
        uid,
        newAsset,
        llm: async (system, user) => {
            assert.match(system, /文戏读取与计划审核合同/u);
            assert.match(system, /每一行恰好在一段里，每拍控制在 15 秒以内/u);
            assert.match(system, /每拍填 boundaryBefore 和 reason/u);
            assert.match(system, /制作台按原文表演时长分段/u);
            assert.doesNotMatch(system, /先标记硬边界|## 4\. 台词预算与动作密度/u);
            const parsed = JSON.parse(user.slice(user.indexOf("{")));
            assert.match(user,/^请划分这一集/u);
            assert.equal(parsed.assets.filter(a=>a.kind==='character').length,2);
            assert.equal(parsed.lines[0].line,1);
            assert.ok(parsed.estimate.naturalSeconds>0);
            return {
                synopsis: '林昭深夜加班并收到群消息催改。',
                assets: { characters: [], scenes: [], props: [] },
                segments: [{
                    title: '深夜三点四十八与群催改',
                    seconds: 12,
                    paceMode: 'dialogue',
                    summary: '林昭深夜改图遭群聊催改，关系转压迫，停在盯屏幕。',
                    boundaryAfter: 'time_short',
                    source: adapted.script,
                    scene: '写字楼十七层·办公区（深夜）',
                    characters: ['林昭', '甲方项目总'],
                    props: [],
                    dialogue: [
                        { speaker: '林昭', text: '三个月，下班从十一点拖到不知道几点。', voiceover: true, mode: 'inner' },
                        { speaker: '甲方项目总', text: '立面领导还是觉得不够大气，再推敲推敲。', voiceover: true, mode: 'message' },
                    ],
                }],
            };
        },
    });
    project.assets = planned.assets;
    project.episodes = [{ id: 'e1', title: '第1集 第十七版', adaptedScript: adapted.script, synopsis: planned.synopsis, segments: planned.segments }];
    assert.equal(planned.segments[0].assets.length, 3);

    // 4. 04A 人物资产图（自动带入总表 + 保障 ComfyUI LoRA 梦幻尾句 + 无负面词）
    const linAsset = project.assets.find(a => a.name === '林昭');
    const linPrompt = await engine.assetPrompt.buildAssetImagePrompt({
        asset: linAsset,
        imageRoute: 'comfyui',
        episode: project.episodes[0],
        project,
        llm: async (system, user) => {
            assert.match(system, /真人电影角色定妆图/u);
            assert.equal(JSON.parse(user.slice(user.indexOf('{'))).target.name, '林昭');
            return {
                prompt: '制作画风：真人写实\n第一眼，二十八岁的中国女性建筑工程师，亚洲面孔，东亚五官，美丽清秀，16:9横版宽幅写实电影定妆参考图，左半幅胸腰以上近景，右半幅近正面与正背面等高全身，纯浅灰摄影棚背景。\n\n负面提示词：不要油光',
            };
        },
    });
    assert.doesNotMatch(linPrompt, /^制作画风：/u);
    assert.doesNotMatch(linPrompt, /负面提示词/u);
    assert.match(linPrompt, /光影层次感，电影质感，艺术氛围，高级的氛围感，梦幻，$/u);
    linAsset.prompt = linPrompt;

    // 4B 场景资产图（自动带入场景总表的整集陈设与文字）
    const sceneAsset = project.assets.find(a => a.kind === 'scene');
    const scenePrompt = await engine.assetPrompt.buildAssetImagePrompt({
        asset: sceneAsset,
        episode: project.episodes[0],
        project,
        llm: async (system, user) => {
            assert.match(system, /场景生图提示词/u);
            const parsed = JSON.parse(user.slice(user.indexOf('{')));
            assert.ok(parsed.target.description.includes('十七只结咖啡渍纸杯'));
            return { prompt: '一幅写实电影质感的现代写字楼十七层开放式办公区深夜空镜，16:9横版宽幅，画面中没有人物或人影，桌面十七只结咖啡渍纸杯与屏幕显示「3:48」。' };
        },
    });
    sceneAsset.prompt = scenePrompt;

    // 5. 05 视频分镜提示词（1-to-1 Subject，遇到越界 <Subject 9> 自动重试）
    const references = planned.segments[0].assets.map((id, i) => {
        const a = project.assets.find(x => x.id === id);
        return {
            id: a.id, subject: i + 1, name: a.name,
            kind: a.kind === 'character' ? '人物' : a.kind === 'scene' ? '场景' : '物品',
            englishName: a.englishName, voice: a.voice, definition: a.description,
        };
    });
    let videoCalls = 0;
    const composed = await engine.videoPrompt.composeSegmentVideoPrompt({
        segment: planned.segments[0],
        episode: project.episodes[0],
        references,
        project,
        llm: async (system, user) => {
            videoCalls++;
            assert.match(system, /MiniMax 10–15秒剧本拆分与提示词合同/u);
            if (videoCalls === 1) {
                return { blocking: '深夜办公区。', shots: [{ sceneId: 's_1', action: '近景，画面出现 <Subject 9> 幽灵编号。', dialogue: [] }], endState: '' };
            }
            assert.match(user, /Subject 9/u);
            return {
                blocking: '深夜写字楼十七层办公区，林昭坐在亮灯工位前，甲方项目总以独立虚化单人近景切入。',
                shots: [
                    {
                        sceneId: references[2].id,
                        action: '近景，机位在林昭左前方，屏幕冷蓝光照亮她的侧脸。音效：空调低鸣、键盘轻响。',
                        dialogue: [{ characterId: references[0].id, text: '三个月，下班从十一点拖到不知道几点。', voiceover: true }],
                    },
                    {
                        sceneId: references[2].id,
                        action: '近景，切到甲方项目总独立近景，背景压暗虚化，他手持手机发消息、嘴唇不动。音效：消息发送提示音、室内低鸣。',
                        dialogue: [{ characterId: references[1].id, text: '立面领导还是觉得不够大气，再推敲推敲。', voiceover: true }],
                    },
                ],
                endState: '林昭盯着发亮的屏幕停住手指，办公室归于寂静。',
            };
        },
    });
    assert.equal(videoCalls, 2);
    planned.segments[0].prompt = composed.prompt;

    // 6. 项目作业区 Markdown + JSON 落盘交付清单包含三张总表 + 分段视频提示词
    const workspaceFiles = engine.bible.renderBibleWorkspaceFiles(project);
    const paths = workspaceFiles.map(f => f.path);
    assert.ok(paths.includes('人物总表.md'));
    assert.ok(paths.includes('场景总表.md'));
    assert.ok(paths.includes('关键物品表.md'));
    assert.ok(paths.includes('bible.json'));
    assert.ok(paths.some(p => p.startsWith('提示词汇总/') && p.endsWith('_分段与视频提示词.md')));
    const epDoc = workspaceFiles.find(f => f.path.startsWith('提示词汇总/')).content;
    assert.match(epDoc, /视频分镜提示词/u);
    assert.match(epDoc, /<Subject 1> \(S1\)/u);
});

test('3D 漫剧路由 04A/04C + 情绪特写表演档（paceMode=performance）独立镜数控制', async () => {
    const engine = loadCleanEngine();
    const project = { id: 'p_3d', title: '顶级替身店', style: '3D 漫剧', ratio: '9:16', assets: [] };
    const uid = () => randomUUID();
    const newAsset = (spec) => ({ id: uid(), versions: [], adopted: '', ...spec });

    const planned = await engine.plan.planEpisodeAndAssets({
        episode: { id: 'e1', title: '第1集' },
        scriptText: '1-1、殡仪馆告别厅 日 内\n人物：陆小满、大姨、十四\n△陆小满指节微微收紧，鞋尖轻点地面，喉结微动、睫毛低垂。\n十四：宿主，倒计时99天。\n大姨：谢谢啊姑娘，你也是小满的朋友？',
        project,
        uid,
        newAsset,
        llm: async () => ({
            synopsis: '陆小满在葬礼上绑定系统十四。',
            assets: {
                characters: [
                    { name: '陆小满', englishName: 'Lu Xiaoman', gender: '女', visualType: 'human', description: '23岁女性，齐耳绯色短发', voice: '年轻女性，清亮' },
                    { name: '十四', englishName: 'Fourteen', gender: '', visualType: 'non_human_icon', description: '青蓝色半透明数据光球', voice: '电子合成音' },
                ],
                scenes: [{ name: '殡仪馆告别厅 日 内', description: '对称白菊追思台与长椅' }],
                props: [{ name: '陆小满遗像相框', description: '黑框黑白遗像，玻璃内侧凝雾显字' }],
            },
            segments: [{
                title: '遗像眨眼与情绪特写',
                seconds: 12,
                paceMode: 'performance',
                source: '△陆小满指节微微收紧，鞋尖轻点地面，喉结微动、睫毛低垂。\n十四：宿主，倒计时99天。\n大姨：谢谢啊姑娘，你也是小满的朋友？',
                scene: '殡仪馆告别厅 日 内',
                characters: ['陆小满', '十四'],
                props: ['陆小满遗像相框'],
                dialogue: [
                    { speaker: '十四', text: '宿主，倒计时99天。', voiceover: false, mode: 'spoken' },
                    { speaker: '大姨', text: '谢谢啊姑娘，你也是小满的朋友？', voiceover: false, mode: 'spoken' },
                ],
            }],
        }),
    });
    project.assets = planned.assets;
    // 03 唯一判定 paceMode = performance
    assert.equal(planned.segments[0].paceMode, 'performance');

    const orb = project.assets.find(a => a.name === '十四');
    const orbPrompt = await engine.assetPrompt.buildAssetImagePrompt({
        asset: orb,
        episode: { title: '第1集', segments: planned.segments },
        project,
        llm: async (system) => {
            assert.match(system, /漫剧人物设计/u);
            return { prompt: '三维动画电影风格的非人角色设定参考图，画面正中悬浮一颗青蓝色半透明能量数据光球，外壳内里悬浮细小冷白光点与两道同心细窄环带，背景为浅灰白向淡青过渡的柔和渐变，无地面、无支架、无人物、无手部、无文字。' };
        },
    });
    // 非人形系统不强加人物 LoRA 尾句
    assert.doesNotMatch(orbPrompt, /梦幻/u);

    const prop = project.assets.find(a => a.kind === 'prop');
    await engine.assetPrompt.buildAssetImagePrompt({
        asset: prop,
        episode: { title: '第1集', segments: planned.segments },
        project,
        llm: async (system) => {
            assert.match(system, /物品按高精度 3D CG 渲染/u);
            assert.match(system, /## 3\. 划分 10–15 秒单元[\s\S]*## 4\. 台词预算与动作密度[\s\S]*AI 绘图提示词模板/u);
            return { prompt: '单幅 16:9 横版 3D CG 物品特写，黑框黑白遗像相框居中放置在干净浅灰背景中，玻璃内侧微凝水雾，画面纯净无手无人物。' };
        },
    });

    // 七个不同视点有独立用途，10 秒也不应为了公式重写。
    const moments=['全景，陆小满立在窗边','侧拍，陆小满抬眼','主观，镜框泛光','近景，陆小满眨眼',
        '俯拍，手指收紧','正面特写，嘴角微颤','远景，陆小满低头停住'];
    const segDlg = planned.segments[0].dialogue?.[0];
    const shots = count => Array.from({ length: count }, (_, idx) => ({
        sceneId: '殡仪馆告别厅 日 内',
        action: moments[idx]+'。音效：布料轻响。',
        dialogue: idx === 0 && segDlg ? [{ characterId: segDlg.speaker, text: segDlg.text, voiceover: Boolean(segDlg.voiceover) }] : [],
    }));
    let calls = 0;
    const res = await engine.videoPrompt.composeSegmentVideoPrompt({
        segment: { ...planned.segments[0], seconds: 10 },
        episode: { title: '第1集', segments: planned.segments },
        references: [{ id: project.assets.find(a => a.kind === 'scene').id, subject: 1, kind: '场景', name: '殡仪馆告别厅 日 内' }],
        project,
        llm: async (_, user) => {
            calls++;
            return { blocking: '白天告别厅内，日光从高窗洒入，陆小满立于大厅中央左侧。', shots: shots(7), endState: '陆小满低头停住。' };
        },
    });
    assert.equal(calls, 1);
    assert.equal((res.body.match(/^\[Shot /gmu) || []).length, 7);
});

test('12 秒内重复同一无声画面 8 次需修正，保留普通节奏参考', async () => {
    const engine = loadCleanEngine();
    const segment = { id: 'p1', title: '出门前', seconds: 12, paceMode: 'dialogue', source: '林青拿起信，走到门边。', dialogue: [] };
    const episode = { title: '第一集', segments: [segment] };
    const shots = count => Array.from({ length: count }, () => ({ sceneId: '', action: '中景，稳定机位侧拍，林青将信放入包内。音效：纸张摩擦。', dialogue: [] }));
    let calls = 0;
    const ctx = { segment, episode, references: [], project: { style: '真人写实' } };
    const result = await engine.videoPrompt.composeSegmentVideoPrompt({
        ...ctx,
        llm: async (system, user) => {
            assert.match(system, /MiniMax 10–15秒剧本拆分与提示词合同/u);
            if (++calls === 1) return { blocking: '清晨门厅内，日光斜照，林青站在门内右侧。', shots: shots(8), endState: '林青握住门把。' };
            assert.match(user, /输出了 8 镜过多/u);
            return { blocking: '清晨门厅内，日光斜照，林青站在门内右侧。', shots: shots(4), endState: '林青握住门把。' };
        },
    });
    assert.equal(calls, 2);
    assert.equal((result.body.match(/^\[Shot /gmu) || []).length, 4);
});

test('T-01：01 跨集整理只带本集正文、前集剧本尾部与分集计划', async () => {
    const engine = loadCleanEngine();
    const project = {
        id: 'p_batch',
        style: '真人写实',
        bible: {
            characters: [{ name: '林昭', aliases: ['林工'], gender: '女', stageLook: '高三造型' }],
            scenes: [{ name: '写字楼十七层·办公区（深夜）', aliases: ['十七层办公区'] }],
            props: [{ name: '纸质验收单', aliases: ['验收单'] }],
        },
        assets: [],
        episodes: [
            { id: 'e1', title: '第1集', adaptedScript:'△林昭深夜拒签验收单后意外重生。' },
            { id: 'e6', title: '第6集', synopsis: '' },
        ],
    };
    let seenPayload = null;
    const res = await engine.script.adaptEpisodeScript({
        episode: project.episodes[1],
        outlineEntry: { originalSource: '林工睁开眼，发现自己坐在高三教室里，手里还攥着验收单的碎片。' },
        kind: '小说',
        project,
        llm: async (system, user) => {
            assert.match(system, /小说转剧本 Skill/u);
            seenPayload = JSON.parse(user.slice(user.indexOf("{")));
            return {
                script: '6-1、高三教室 日 内\n人物：林昭\n△林昭睁开眼，手里攥着纸质验收单碎片。',
                summary: '林昭重生回高三教室。',
                droppedText: [],
                adaptedVoiceovers: [{ speaker: '林昭', line: '我回来了。', sourceEvidence: '她意识到自己重生' }],
            };
        },
    });
    assert.match(seenPayload.episode.text,/林工睁开眼/u);
    assert.match(seenPayload.previousScript,/重生/u);
    assert.equal(seenPayload.existingBible,undefined);
    assert.equal(res.adaptedVoiceovers.length, 1);
});

test('02 与 04A/B/C 定稿联动：多形态 stageLook/spatialAnchors 透传至 05，场景与物品自动剥离人物梦幻尾句', async () => {
    const engine = loadCleanEngine();
    const uid = () => randomUUID();
    const newAsset = (spec) => ({ id: uid(), versions: [], adopted: '', ...spec });
    const project = { id: 'p_align0204', title: '双面重生', style: '真人写实', ratio: '9:16', assets: [], episodes: [] };

    const bibleRes = await engine.bible.buildOrMergeProjectBible({
        episode: { id: 'e1', title: '第1集' },
        scriptText: '1-1、老宅客厅 夜 内\n人物：林昭（整容后）\n△林昭推开北侧红木大门走进客厅。',
        project,
        newAsset,
        llm: async (system) => {
            assert.match(system, /文戏读取与计划审核合同/u);
            return {
                characters: [
                    { name: '林昭', englishName: 'Lin Zhao', gender: '女', visualType: 'human', firstAppearance: '1-1', stageLook: '原始清秀造型', description: '28岁女性，黑发低髻，浅灰短袄', voice: '①二十八岁女性；②清冷低沉；⑤负向边界：禁播音腔' },
                    { name: '林昭（整容后）', baseCharacter: '林昭', englishName: 'Lin Zhao', gender: '女', visualType: 'human', firstAppearance: '1-2', stageLook: '整容变美后形态（第1集后段至第10集）', description: '明艳冷冽，长发披肩，藏青长裙', voice: '清冷低沉' },
                ],
                scenes: [{
                    name: '老宅客厅',
                    timeOfDay: '夜',
                    lighting: '暖黄吊灯',
                    spatialAnchors: '北侧红木大门为唯一入口，南侧落地窗，中央深棕皮沙发',
                    inventory: ['深棕皮沙发', '红木茶几'],
                    visibleText: [],
                    description: '老宅客厅夜戏',
                }],
                props: [{ name: '匿名纸条', role: '核心线索', visibleText: ['今晚十点'], description: '横格手写纸条' }],
                warnings: [],
            };
        },
    });
    project.bible = bibleRes.bible;
    project.assets = bibleRes.assets;

    const files = engine.bible.renderBibleWorkspaceFiles(project);
    const charMd = files.find(f => f.path === '人物总表.md').content;
    const sceneMd = files.find(f => f.path === '场景总表.md').content;
    assert.match(charMd, /首次出场：1-2/u);
    assert.match(charMd, /整容变美后形态/u);
    assert.doesNotMatch(charMd, /①|负向边界/u);
    assert.match(sceneMd, /空间锚点与出入口：北侧红木大门/u);

    // 04A 派生造型通过 bibleEntry.baseCharacter 找到本体 baseProfile
    const derivedAsset = project.assets.find(a => a.name === '林昭（整容后）');
    let seenBaseProfile = null;
    await engine.assetPrompt.buildAssetImagePrompt({
        asset: derivedAsset,
        episode: { title: '第1集', segments: [] },
        project,
        llm: async (system, user) => {
            assert.match(system, /真人电影角色定妆图/u);
            seenBaseProfile = JSON.parse(user.slice(user.indexOf('{'))).target.description;
            return { prompt: '最高画质，杰作，超精细，干净棚拍光线，一位28岁中国女性，亚洲面孔，东亚五官，明艳精致，哑光皮肤质感，无油光，双眼都睁开，对称双眼，身穿藏青长裙与黑布鞋，16:9横版宽幅定妆参考图，左半幅近景肖像，右半幅近正面与正背面全身，干净浅灰棚拍背景，柔和均匀漫射光，50mm标准镜头，正常身材比例。' };
        },
    });
    assert.match(seenBaseProfile, /同一人物 林昭：28岁女性/u);

    // 04B 场景与 04C 物品严禁混入人物「梦幻，」尾句（即使模型误写也会被程序剥离）
    const sceneAsset = project.assets.find(a => a.kind === 'scene');
    const scenePrompt = await engine.assetPrompt.buildAssetImagePrompt({
        asset: sceneAsset,
        episode: { title: '第1集', segments: [] },
        project,
        llm: async (system) => {
            assert.match(system, /1500—2500/u);
            return { prompt: '一幅写实电影质感的老宅客厅夜晚空镜，16:9横版宽幅，北侧红木大门紧闭，中央深棕皮沙发，南侧落地窗与红木茶几清晰可见，画面中没有人物、无人影、无手部、无倒影，光线柔和通透，柯达Vision3 250D胶片质感，35mm镜头自然景深，光影层次感，电影质感，艺术氛围，高级的氛围感，梦幻，' };
        },
    });
    assert.doesNotMatch(scenePrompt, /梦幻/u);

    const propAsset = project.assets.find(a => a.kind === 'prop');
    const propPrompt = await engine.assetPrompt.buildAssetImagePrompt({
        asset: propAsset,
        episode: { title: '第1集', segments: [] },
        project,
        llm: async (system) => {
            assert.match(system, /AI 绘图提示词模板/u);
            return { prompt: '一张从作业本上撕下的横格纸条，产品展示图，纯浅灰明亮背景，纸张泛黄略带陈旧折痕，纸面用蓝色圆珠笔清晰手写「今晚十点」四字，45度角悬浮展示，柔和单侧顶光勾出纸边细节与纤维质感，50mm镜头f/4浅景深，富士Pro 400H胶片质感，光影层次感，电影质感，艺术氛围，高级的氛围感，梦幻，\n\n负面提示词：人物，手，多余文字，水印，污渍。' };
        },
    });
    assert.doesNotMatch(propPrompt, /梦幻/u);
    assert.match(propPrompt, /负面提示词：人物，手/u);

    // 05 视频分镜透传 stageLook / baseCharacter / spatialAnchors、visualTone 默认通透明亮与同场前段站位复用
    let seenVideoPayload = null;
    const prevPrompt = '人物站位：北侧红木大门紧闭，中央深棕皮沙发前林昭站立朝南。\n\n[Shot 1]\n林昭推开北侧大门。\n音效：木门轻响。';
    const videoRes = await engine.videoPrompt.composeSegmentVideoPrompt({
        segment: { id: 'seg2', sceneId: sceneAsset.id, title: '进门后', seconds: 12, paceMode: 'dialogue', source: '林昭走向沙发。', dialogue: [{ speaker: '林昭（整容后）', text: '我回来了。', voiceover: true, mode: 'inner' }] },
        episode: {
            title: '第1集',
            segments: [
                { id: 'seg1', sceneId: sceneAsset.id, title: '归来', seconds: 12, source: '林昭推门进来。', prompt: prevPrompt },
                { id: 'seg2', sceneId: sceneAsset.id, title: '进门后', seconds: 12, source: '林昭走向沙发。', dialogue: [{ speaker: '林昭（整容后）', text: '我回来了。', voiceover: true, mode: 'inner' }] },
            ],
        },
        references: [
            { subject: 1, kind: '人物', name: '林昭（整容后）', englishName: 'Lin Zhao', picture: 'p1', definition: '明艳冷冽，长发披肩，藏青长裙', voice: '清冷低沉' },
            { subject: 2, kind: '场景', name: '老宅客厅', picture: 'p2', definition: '老宅客厅夜戏' },
        ],
        project,
        llm: async (system, user) => {
            assert.match(system, /MiniMax 10–15秒剧本拆分与提示词合同/u);
            seenVideoPayload = JSON.parse(user.slice(user.indexOf("{")));
            return {
                blocking: '承接上段末帧：北侧红木大门合上，中央深棕皮沙发前林昭朝南缓步走近。',
                shots: [
                    { sceneId: sceneAsset.id, action: '中景，林昭缓步走向沙发。音效：脚步轻响。', dialogue: [] },
                    { sceneId: sceneAsset.id, action: '近景，林昭停在茶几旁。音效：衣料摩擦。', dialogue: [{ characterId: '林昭（整容后）', text: '我回来了。', voiceover: true }] },
                ],
                endState: '林昭停在茶几旁，垂眼看着匿名纸条。',
            };
        },
    });
    assert.match(seenVideoPayload.segments[0].prompt, /北侧红木大门紧闭/u);
    assert.equal(seenVideoPayload.assets.find(a=>a.id===derivedAsset.id).baseCharacter, '林昭');
    assert.match(seenVideoPayload.assets.find(a=>a.id===derivedAsset.id).stageLook, /整容变美后形态/u);
    assert.match(seenVideoPayload.assets.find(a=>a.id===sceneAsset.id).spatialAnchors, /北侧红木大门/u);
    // 即使本段无 dialogue，每个人物 <Subject> 仍紧跟固定声线行（与 FISHER 对齐），且 Voice continues+\n<d> 自动修正
    assert.match(videoRes.prompt, /<Subject1>，S1 永远是说话人。S1始终使用一种固定的声音：清冷低沉。/u);
    assert.match(videoRes.prompt, /<Subject 1> \(S1\) says in an off-screen voiceover: <d>\[Chinese\]我回来了。<\/d>/u);
    // 空对白段硬拦截：若模型从 neighbours 偷借下一段画外音，validateCompiledPrompt 必须拦截，compileSegmentPrompt 兜底剥离
    const emptyDlgCompiled = engine.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_empty', sceneId: sceneAsset.id },
        references: [
            { id: 'c_lz', subject: 1, kind: '人物', name: '林昭（整容后）', englishName: 'Lin Zhao', definition: '藏青长裙', voice: '清冷低沉' },
            { id: sceneAsset.id, subject: 2, kind: '场景', name: '老宅客厅' },
        ],
        storyboard: {
            blocking: '老宅客厅夜色，林昭端茶走进门边。',
            shots: [{ sceneId: sceneAsset.id, action: '中景，林昭轻手轻脚走近。音效：脚步声。', dialogue: [{ characterId: 'c_lz', text: '沈家祖上是御医。', voiceover: true }] }],
            endState: '林昭停在榻边。',
        },
        mappedDialogue: [],
    });
    assert.doesNotMatch(emptyDlgCompiled.prompt, /沈家祖上是御医/u, '空对白表段落绝不允许透出越界画外音');
});

test('待办 T-02 多章追加与真人写实 04A/04B/04C 字数下限重试保护', async () => {
    const html = readFileSync(new URL('../static/drama-studio.html', import.meta.url), 'utf8');
    const studioJs = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
    assert.match(html, /id="newEpisodeSplitMode"/u);
    assert.match(studioJs, /async function appendProjectEpisodesBatch/u);
    assert.match(studioJs, /len >= 2600 \? 'auto' : 'single'/u);

    const engine = loadCleanEngine();
    const project = { id: 'p_real_floor', title: '都市真人', style: '真人写实', visualTone: '通透明亮', ratio: '9:16', assets: [], episodes: [] };
    let sceneAttempts = 0;
    const scenePrompt = await engine.assetPrompt.buildAssetImagePrompt({
        asset: { id: 's1', kind: 'scene', name: '公司办公室（日）', description: '长方形独立办公室，大班台与百叶窗' },
        episode: { title: '第1集', segments: [] },
        project,
        llm: async (_sys, user) => {
            sceneAttempts++;
            if (sceneAttempts === 1) return { prompt: '太短的场景描述。' };
            assert.match(user, /提示词过短或为空/u);
            assert.match(user, /太短的场景描述/u);
            return { prompt: '一幅日间公司独立办公室的空镜环境图，16:9 横向宽幅，写实剧场景摄影质感。'.repeat(35) };
        },
    });
    assert.equal(sceneAttempts, 2);
    assert.ok(scenePrompt.length >= 950);
    assert.doesNotMatch(scenePrompt, /梦幻/u);
});

test('闪回视觉化保底与 △ 动作行闪回人物/场景自动补绑（禁通用「的」后缀误绑口头道具）', async () => {
    const engine = loadCleanEngine();
    const project = { id: 'p_flash', title: '回忆验证', style: '真人写实', ratio: '9:16', assets: [], episodes: [] };
    let adaptCalls = 0;
    const adapted = await engine.script.adaptEpisodeScript({
        episode: { id: 'e1', title: '第1集', originalSource: '颜枫眼前恍惚间出现一个温柔背影，回忆起小时候去白曦家蹭饭的日子。' },
        outlineEntry: { source: '颜枫眼前恍惚间出现一个温柔背影，回忆起小时候去白曦家蹭饭的日子。' },
        kind: '小说',
        project,
        llm: async (sys,user) => {
            adaptCalls++;
            if (adaptCalls === 1) {
                return { script: '△颜枫站在窗前深深叹了口气，盯着雨幕出神发呆。\n颜枫内心声：想起了白曦。' };
            }
            assert.match(user, /第一行要是场次标题/u);
            return { script: '1-1、饭店包间 夜 内\n人物：颜枫、白曦\n△（闪切）旧居客厅（回忆·日）：少女白曦递出半碗饭。\n颜枫内心声：白曦是我一生的遗憾。' };
        },
    });
    assert.equal(adaptCalls, 2);
    assert.match(adapted.script, /闪切/u);

    const assets = [
        { id: 'c_yf', kind: 'character', name: '颜枫' },
        { id: 'c_bx', kind: 'character', name: '白曦' },
        { id: 's_room', kind: 'scene', name: '饭店包间（夜）' },
        { id: 's_fb', kind: 'scene', name: '白曦家小客厅（回忆·日）' },
        { id: 'p_note', kind: 'prop', name: '白曦留下的纸条' },
    ];
    // 1) △ 闪回行提及白曦与白曦家小客厅，即使模型漏写也要自动补绑
    const fbBound = engine.plan.bindSegmentAssets(
        { scene: '饭店包间（夜）', characters: ['颜枫'], props: [] },
        [],
        assets,
        '△（闪切）白曦家小客厅里，少女白曦微笑端出米饭。\n颜枫内心声：那几年我们住在一起。'
    );
    assert.ok(fbBound.assets.includes('c_bx'));
    assert.ok(fbBound.assets.includes('s_fb'));

    // 2) 对白中提到「带纸条的零食」，严禁因按「的」截短为「纸条」而误绑「白曦留下的纸条」
    const noLeak = engine.plan.bindSegmentAssets(
        { scene: '饭店包间（夜）', characters: ['颜枫'], props: [] },
        [{ speaker: '颜枫', text: '带纸条的零食我都丢掉了。' }],
        assets,
        '△颜枫摆摆手。\n颜枫：带纸条的零食我都丢掉了。'
    );
    assert.ok(!noLeak.assets.includes('p_note'));
});

test('修复：同行内心声不再污染开口对白、纯闪回自动剔除幽灵参考图并强制多场景切场指令', async () => {
    const engine = loadCleanEngine();
    // 1) 同角色既有内心声又有开口对白，开口句必须保持 voiceover=false, mode='spoken'
    const src = [
        '1-1、学校教室·雨天（日） 日 内',
        '人物：陈夕、薛斓',
        '△陈夕与薛斓并排同桌，陈夕望向窗外大雨。',
        '陈夕内心声：我不讨厌阴天，但我讨厌下雨。',
        '陈夕：你没带伞吗？',
        '薛斓：啊？没带。',
        '陈夕：记得明天还我。',
    ].join('\n');
    const dlg = engine.plan.normalizeDialogueList([
        { speaker: '陈夕', text: '我不讨厌阴天，但我讨厌下雨。', mode: 'inner', voiceover: true },
        { speaker: '陈夕', text: '你没带伞吗？', mode: 'spoken', voiceover: false },
        { speaker: '薛斓', text: '啊？没带。', mode: 'spoken', voiceover: false },
        { speaker: '陈夕', text: '记得明天还我。', mode: 'spoken', voiceover: false },
    ], src);
    assert.equal(dlg[0].voiceover, true);
    assert.equal(dlg[0].mode, 'inner');
    assert.equal(dlg[1].voiceover, false);
    assert.equal(dlg[1].mode, 'spoken');
    assert.equal(dlg[3].voiceover, false);
    assert.equal(dlg[3].mode, 'spoken');

    // 2) 纯闪回段自动剔除未出镜现实角色与现实场景
    const assets = [
        { id: 'c_yf', kind: 'character', name: '颜枫', englishName: 'Yan Feng', description: '男主', voice: '沉稳男声' },
        { id: 'c_bx', kind: 'character', name: '白曦', englishName: 'Bai Xi', description: '白月光', voice: '温软女声' },
        { id: 'c_cx', kind: 'character', name: '陈夕', englishName: 'Chen Xi', description: '少女', voice: '清冷女声' },
        { id: 's_el', kind: 'scene', name: '公寓电梯厅（夜）' },
        { id: 's_door', kind: 'scene', name: '白曦家门口（回忆·日）' },
        { id: 's_room', kind: 'scene', name: '白曦家小客厅（回忆·日）' },
    ];
    const fbBound = engine.plan.bindSegmentAssets(
        { scene: '公寓电梯厅（夜）', scenes: ['公寓电梯厅（夜）', '白曦家门口（回忆·日）', '白曦家小客厅（回忆·日）'], characters: ['颜枫', '白曦', '陈夕'], props: [] },
        [{ speaker: '颜枫', text: '小时候爸妈忙，我天天去白曦家蹭饭。', voiceover: true, mode: 'inner' }],
        assets,
        '△（闪切）[白曦家门口（回忆·日）]：小颜枫攥着零钱敲门。\n△（闪切）[白曦家小客厅（回忆·日）]：白曦端出半碗米饭。\n颜枫内心声：小时候爸妈忙，我天天去白曦家蹭饭。'
    );
    assert.ok(!fbBound.assets.includes('c_cx'), '纯闪回段不应绑定未出镜的陈夕');
    assert.ok(!fbBound.assets.includes('s_el'), '纯闪回段不应绑定未出镜的公寓电梯厅');
    assert.ok(fbBound.assets.includes('c_bx'));
    assert.ok(fbBound.assets.includes('s_door'));
    assert.ok(fbBound.assets.includes('s_room'));

    // 3) 编译器自动根据 shots[].sceneId 生成「画面切到<Subject N>」，并剔除未出镜幽灵参考且重排编号
    const refs = [
        { subject: 1, id: 'c_yf', kind: '人物', name: '颜枫', englishName: 'Yan Feng', definition: '黑发西装', voice: '沉稳男声' },
        { subject: 2, id: 'c_bx', kind: '人物', name: '白曦', englishName: 'Bai Xi', definition: '白衬衫长裙', voice: '温软女声' },
        { subject: 3, id: 'c_cx', kind: '人物', name: '陈夕', englishName: 'Chen Xi', definition: '蓝校服', voice: '清冷女声' },
        { subject: 4, id: 's_door', kind: '场景', name: '白曦家门口（回忆·日）' },
        { subject: 5, id: 's_room', kind: '场景', name: '白曦家小客厅（回忆·日）' },
    ];
    const vRes = await engine.videoPrompt.composeSegmentVideoPrompt({
        segment: { id: 'seg_fb', title: '回忆蹭饭', seconds: 14, sceneId: 's_door', paceMode: 'dialogue', source: '闪回', dialogue: [{ speaker: '颜枫', text: '小时候我去蹭饭。', voiceover: true, mode: 'inner' }] },
        episode: { title: '第1集', segments: [] },
        references: refs,
        project: { style: '真人写实', ratio: '9:16' },
        llm: async () => ({
            blocking: '闪回（白曦家门口·日）：门在右。闪回（白曦家小客厅·日）：木桌居中。',
            shots: [
                {
                    sceneId: 's_door',
                    action: '中景，小颜枫抱碗敲门。音效：敲门声。',
                    dialogue: [{ characterId: 'c_yf', text: '小时候我去蹭饭。', voiceover: true }],
                },
                {
                    sceneId: 's_room',
                    action: '中近景，白曦递出半碗饭。音效：瓷碗轻碰。',
                    dialogue: [],
                },
            ],
            endState: '小颜枫双手接过温热的瓷碗。',
        }),
    });
    assert.deepEqual(vRes.prunedAssetIds, ['c_yf', 'c_bx', 's_door', 's_room']);
    assert.doesNotMatch(vRes.prompt, /陈夕/u);
    assert.match(vRes.prompt, /<Subject 3>是白曦家门口（回忆·日）场景。/u);
    assert.match(vRes.prompt, /\[Shot 2\]\n画面切到<Subject 4>白曦家小客厅（回忆·日）场景。/u);
});

test('行号装段把换场、跨时和闪回落在前段末尾，保留指定边界和同场容量切口',async()=>{
    const {plan}=loadCleanEngine();
    const rooms=['车间','仓库','旧校舍（闪回）'].map((name,i)=>({id:'r'+i,name,kind:'scene'}));
    const rows=['1-1、车间 日 内','△关灯。','1-2、仓库 日 内','△搬运货物。',
        '1-3、仓库 夜 内','△关门。','△（闪回）穿过旧校舍。','△她抬起头。','△离开仓库。'];
    const cuts=[[1,2,0],[3,4,1],[5,6,1],[7,7,2],[8,8,1],[9,9,1]];
    const proposed=cuts.map(([startLine,endLine,id])=>({startLine,endLine,assetIds:['r'+id],boundary:'break'}));
    const run=async segments=>{
        let n=0;
        const result=await plan.planEpisodeAndAssets({episode:{id:'e'},project:{assets:rooms},
            scriptText:rows.join('\n'),uid:()=>String(++n),enableTwoStepBinding:false,llm:async()=>({segments})});
        return Array.from(result.segments,s=>s.boundaryAfter);
    };
    assert.deepEqual(await run(proposed),['scene','time','flashback_in','flashback_out','continuous','continuous']);
    assert.deepEqual(await run(proposed.map((s,i)=>({...s,boundaryAfter:['match','continuous','sound_lead'][i]}))),
        ['match','continuous','sound_lead','flashback_out','continuous','continuous']);
});

test('同一长提案拆成多段只在原末行保留末界，短插镜和同场普通切口不标成闪回',()=>{
    const {script,plan}=loadCleanEngine();
    const rooms=[{id:'a',kind:'scene',name:'车站'},{id:'b',kind:'scene',name:'大厅'}];
    const fit=(rows,proposals)=>Array.from(plan.fitStudioProposals(script.parseScriptLines(rows.join('\n')),proposals,15,rooms),
        s=>[s.endLine,s.boundaryAfter]);
    assert.deepEqual(fit(['△静默 9 秒。','△停顿 9 秒。','△黑场 9 秒。'],
        [{startLine:1,endLine:3,assetIds:['a'],boundaryAfter:'time_long'}]),
        [[1,'continuous'],[2,'continuous'],[3,'time_long']]);
    assert.deepEqual(fit(['1-1、车站 日 内','△停顿 10 秒。','1-2、车站 夜 内','△等车。'],
        [{startLine:1,endLine:4,assetIds:['a'],boundaryAfter:'parallel'}]),[[2,'time'],[4,'parallel']]);
    assert.deepEqual(fit(['△等车。','△（闪切）大厅钟面。','△候车。','△抬头。'],
        ['a','b','a','a'].map((id,i)=>({startLine:i+1,endLine:i+1,assetIds:[id],boundary:'break'}))),
        [[1,'scene'],[2,'scene'],[3,'continuous'],[4,'continuous']]);
    assert.deepEqual(fit(['△等车。','△抬头。'],[{startLine:1,endLine:1,assetIds:['a'],boundaryAfter:'match'},
        {startLine:2,endLine:2,assetIds:['a']}]),[[1,'match'],[2,'continuous']]);
});
