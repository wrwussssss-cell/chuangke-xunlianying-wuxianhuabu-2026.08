import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKILLS_DIR = path.join(ROOT, 'static', 'drama-skills');
const ENGINE_DIR = path.join(ROOT, 'static', 'js', 'drama-engine');

function createEngineSandbox() {
    const sandbox = { window: {}, globalThis: null, console };
    sandbox.globalThis = sandbox.window;
    const files = [
        'engine-skills.js',
        'engine-script.js',
        'engine-bible.js',
        'engine-plan.js',
        'engine-asset-prompt.js',
        'engine-video-prompt.js',
    ];
    for (const f of files) {
        vm.runInNewContext(fs.readFileSync(path.join(ENGINE_DIR, f), 'utf8'), sandbox, { filename: f });
    }
    const eng = sandbox.window.DramaEngine;
    eng.skillLoader = async (relPath) => fs.readFileSync(path.join(SKILLS_DIR, relPath), 'utf8');
    return eng;
}

test('3.0.9 Skill pack completeness and 训练营 rebranding', async () => {
    const eng = createEngineSandbox();
    const required = [
        'novel-to-script/SKILL.md',
        'novel-to-script/references/hooks.md',
        'script-normalize/SKILL.md',
        'minimax-drama-prompt/references/plan-reading.md',
        'minimax-drama-prompt/references/prompt-contract.md',
        'minimax-drama-prompt/references/approved-format-example.md',
        'gpt-live-action-character-sheet/SKILL.md',
        'gpt-3d-drama-assets/SKILL.md',
        'gpt-3d-drama-assets/references/character.md',
        'gpt-3d-drama-assets/references/scene.md',
        'studio-scene-assets/SKILL.md',
        'studio-character-assets/SKILL.md',
        'shared-assets/SKILL.md',
        'manju-character-design/SKILL.md',
        'closed-drama/SKILL.md',
        'closed-fight-wild/SKILL.md',
        'closed-fight-stable/SKILL.md',
        'minimax-fight-assets/SKILL.md',
    ];
    for (const rel of required) {
        const text = await eng.skills.loadSkillFile(rel);
        assert.ok(text.length > 100, `${rel} should load non-empty content`);
        assert.equal(/aifisher/i.test(text), false, `${rel} should have no leftover AIFISHER brand`);
    }
});

test('engine-script routes 小说 to novel-to-script and 剧本 to script-normalize', async () => {
    const eng = createEngineSandbox();
    const seenSystems = [];
    const mockLlm = async (sys) => {
        seenSystems.push(sys);
        return {
            script: '1-1、饭店包间 夜 内\n\n人物：颜枫、顾倾\n\n△顾倾端起酒杯。\n\n顾倾：还忘不了她？',
            summary: '包间试探',
            droppedText: [],
            adaptedVoiceovers: [],
        };
    };

    await eng.script.adaptEpisodeScript({
        episode: { id: 'e1', title: '第1集' },
        outlineEntry: { originalSource: '小说原文：包间里灯火通明，顾倾端着酒杯问他还忘不了她吗。' },
        kind: '小说',
        project: { episodes: [], assets: [] },
        llm: mockLlm,
    });
    assert.match(seenSystems[0], /小说转剧本 Skill/);

    await eng.script.adaptEpisodeScript({
        episode: { id: 'e2', title: '第2集' },
        outlineEntry: { originalSource: '### 第一场 内景·包间·夜\n**顾倾** 还忘不了她？' },
        kind: '剧本',
        project: { episodes: [], assets: [] },
        llm: mockLlm,
    });
    assert.match(seenSystems[1], /剧本整理 Skill/);
});

test('engine-asset-prompt routes 3.0.9 skills by kind × style × imageRoute (manju-3d vs gpt-3d topFace)', async () => {
    const eng = createEngineSandbox();
    const seen = [];

    // 1) 3D 漫剧 + 常规生图（ComfyUI/晨羽） -> manju-character-design（《药泥藏玉面》四视图+三锚点+负面词）
    const charManju = { id: 'c_manju', kind: 'character', name: '柳翠娘', gender: '女', description: '右颊暗红胎记的农家少妇' };
    const pManju = await eng.assetPrompt.buildAssetImagePrompt({
        asset: charManju,
        episode: { title: '第1集', segments: [] },
        project: { style: '3D 漫剧', assets: [charManju] },
        imageRoute: 'comfyui',
        llm: async (sys) => {
            seen.push(sys);
            return {
                prompt: '柳翠娘，约二十出头，清瘦柔弱的农家少妇，右半边脸覆着狰狞的暗红胎记，左肩靛蓝旧布披肩、右腕缠两道粗布条，左右剪影强烈不对称，高饱和暗红色只出现在右颊胎记一处。'.repeat(8),
            };
        },
    });
    assert.match(seen[0], /漫剧人物设计/);
    assert.equal(charManju.promptRule, 'manju-3d');
    assert.match(pManju, /画面左侧是超大人物脸部胸像正面特写正视镜头/);
    assert.match(pManju, /45°侧面全身/);
    assert.match(pManju, /负面提示词：/);
    assert.equal(/梦幻/.test(pManju), false, '3D manju character prompt should not inject live-action 梦幻 tail');

    // 2) 3D 漫剧 + GPT 生图 -> gpt-3d-drama-assets（中文 prompt + 英文 topFace imagePrompt）
    const charGpt3d = { id: 'c1', kind: 'character', name: '陈惜玉', gender: '女', description: '武侠女主' };
    const pGpt3d = await eng.assetPrompt.buildAssetImagePrompt({
        asset: charGpt3d,
        episode: { title: '第1集', segments: [] },
        project: { style: '3D 漫剧', assets: [charGpt3d] },
        imageRoute: 'gpt-image',
        llm: async (sys) => {
            seen.push(sys);
            return {
                prompt: '陈惜玉是一位美丽清冷的年轻女性，二十二岁上下，身高约一米六八，身形修长挺拔，面容精致，肤色白皙透亮，眉形平直利落，杏眼深棕瞳仁清亮有神，乌黑长发半束高马尾，穿深青色立领长袍外搭暗银单肩轻甲，腰系赤红丝带，下着同色长裤与黑色短靴，整体线条利落，充满古典武侠气质。'.repeat(5),
                named: true,
                topFace: {
                    gender: 'FEMALE',
                    faceShape: 'EA_CLEAR',
                    irises: 'deep brown',
                    contrast: 'CLEAR',
                    profile: 'COOL',
                    makeup: 'GENERAL',
                    casting: 'She is Chen Xiyu, a 22-year-old East Asian woman, lead of a martial arts drama.',
                    styling: 'Styling: long jet-black hair in a high half-ponytail, slender 168 cm build, deep teal mandarin-collar robe with dark silver single shoulder armor, dark trousers and black boots.',
                    complexion: '',
                },
            };
        },
    });
    assert.match(seen[1], /GPT 3D 漫剧资产生成/);
    assert.equal(charGpt3d.promptRule, 'gpt-3d');
    assert.match(pGpt3d, /16:9 横版高精度 3D CG 漫剧角色设定图/);
    assert.ok(charGpt3d.topFace, 'topFace should be attached on GPT 3D character asset');
    assert.match(charGpt3d.imagePrompt, /One landscape 16:9 character sheet/);

    // 3) 真人写实人物 -> gpt-live-action-character-sheet + ComfyUI LoRA 梦幻尾缀
    const charLive = { id: 'c2', kind: 'character', name: '颜枫', gender: '男', description: '男主' };
    const pLive = await eng.assetPrompt.buildAssetImagePrompt({
        asset: charLive,
        episode: { title: '第1集', segments: [] },
        project: { style: '真人写实', assets: [charLive] },
        llm: async (sys) => {
            seen.push(sys);
            return { prompt: '开机前的定妆照，二十八岁中国男演员。'.repeat(40) };
        },
    });
    assert.match(seen[2], /真人电影角色定妆图/);
    assert.match(pLive, /梦幻，$/);

    // 4) 真人写实场景 -> studio-scene-assets（不含梦幻）
    const sceneLive = { id: 's1', kind: 'scene', name: '饭店包间（夜）', description: '中餐厅包间' };
    const pScene = await eng.assetPrompt.buildAssetImagePrompt({
        asset: sceneLive,
        episode: { title: '第1集', segments: [] },
        project: { style: '真人写实', assets: [sceneLive] },
        llm: async (sys) => {
            seen.push(sys);
            return { prompt: '一幅写实摄影风格的当代都市中餐厅包间夜景空镜，圆桌铺着米白桌布，三层水晶吊灯垂挂中央。'.repeat(30) };
        },
    });
    assert.match(seen[3], /场景生图提示词/);
    assert.equal(/梦幻/.test(pScene), false, 'Scene prompt must never contain 梦幻');

    // 5) 武戏 fight-wild 加载导演手册 directing-manual.md
    const fightWildInst = await eng.skills.getVideoPromptInstructions('fight-wild');
    assert.match(fightWildInst, /导演|分镜|动作/);
    assert.ok(fightWildInst.length > 10000, 'fight-wild should include directing-manual.md');
});

test('compileSegmentPrompt deterministically compiles multi-scene cuts, dialogue, voiceover, pruning, and endState', () => {
    const eng = createEngineSandbox();
    const references = [
        { id: 'c_yf', subject: 1, kind: 'character', name: '颜枫', englishName: 'Yan Feng', definition: '年轻男性，黑色短发，深藏青夹克', voice: '28岁男性，中低音温润偏沉' },
        { id: 'c_cx', subject: 2, kind: 'character', name: '陈夕', englishName: 'Chen Xi', definition: '蓝白校服少女', voice: '16岁少女，轻柔克制' },
        { id: 'c_bx', subject: 3, kind: 'character', name: '白曦', englishName: 'Bai Xi', definition: '白衬衫长发少女', voice: '22岁女性，温柔清亮' },
        { id: 's_dt', subject: 4, kind: 'scene', name: '电梯厅（夜）' },
        { id: 's_ld', subject: 5, kind: 'scene', name: '白曦家门口（回忆·日）' },
        { id: 's_kt', subject: 6, kind: 'scene', name: '白曦家小客厅（回忆·日）' },
    ];
    // Pure flashback segment: c_cx and s_dt are NEVER used in shots -> should be pruned and remaining subjects renumbered 1..4!
    const storyboard = {
        blocking: '闪回（白曦家门口·日）：深棕木门在画面右，小颜枫抱空碗站在门外。闪回（白曦家小客厅·日）：木桌在窗下，白曦站在桌边。',
        shots: [
            {
                sceneId: 's_ld',
                action: '全景，旧楼道暖金日光斜切门前水泥地，小颜枫抱空碗抬头望向半掩的门缝。音效：楼道轻风与远处车声。',
                dialogue: [{ characterId: 'c_yf', text: '爸妈忙…只留零钱。', voiceover: true }],
            },
            {
                sceneId: 's_kt',
                action: '中近景，少女白曦把盛着半碗白米饭的碗推到小颜枫面前，微笑开口。音效：搪瓷碗轻磕木桌。',
                dialogue: [{ characterId: 'c_bx', text: '快吃吧，凉了就不好吃了。', voiceover: false }],
            },
            {
                sceneId: 's_ld',
                action: '近景，白曦牵着小颜枫送出门口。音效：木门轻响。',
                dialogue: [],
            },
        ],
        endState: '小颜枫攥着零钱站在暖光楼道口，白曦在门内微笑目送。',
    };

    const compiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg1', sceneId: 's_ld' },
        references,
        storyboard,
        mappedDialogue: [
            { subject: 1, text: '爸妈忙，只留零钱。', voiceover: true },
            { subject: 3, text: '快吃吧，凉了就不好吃了。', voiceover: false },
        ],
    });

    // Ghost references c_cx & s_dt must be pruned!
    assert.deepEqual(compiled.prunedAssetIds, ['c_yf', 'c_bx', 's_ld', 's_kt']);
    assert.match(compiled.prompt, /<Subject1>Yan Feng是颜枫/);
    assert.match(compiled.prompt, /<Subject2>Bai Xi是白曦/);
    assert.match(compiled.prompt, /<Subject 3>是白曦家门口（回忆·日）场景。/);
    assert.match(compiled.prompt, /<Subject 4>是白曦家小客厅（回忆·日）场景。/);
    assert.equal(compiled.prompt.includes('陈夕'), false);
    // Automatic scene switch & return directives!
    assert.match(compiled.prompt, /\[Shot 2\]\n画面切到<Subject 4>白曦家小客厅（回忆·日）场景。/);
    assert.match(compiled.prompt, /\[Shot 3\]\n画面切回<Subject 3>白曦家门口（回忆·日）场景。/);
    // Ellipsis sanitized & voiceover vs spoken formatted accurately!
    assert.match(compiled.prompt, /<Subject 1> \(S1\) says in an off-screen voiceover: <d>\[Chinese\]爸妈忙，只留零钱。<\/d>/);
    assert.match(compiled.prompt, /<Subject 2> \(S2\) says:\n<d>\[Chinese\]快吃吧，凉了就不好吃了。<\/d>/);
    // endState must be kept strictly in compiled.endState hidden metadata (matching AIFISHER 3.0.9 pk()), NEVER in prompt body!
    assert.equal(compiled.endState, '小颜枫攥着零钱站在暖光楼道口，白曦在门内微笑目送。');
    assert.equal(compiled.prompt.includes('末帧状态：'), false, '末帧状态 must never appear in compiled video prompt body');
    assert.match(compiled.prompt, /【禁止项】/);
    assert.match(compiled.prompt, /【强制声明】/);

    const check = eng.videoPrompt.validateCompiledPrompt({
        storyboard,
        compiled,
        mappedDialogue: [
            { subject: 1, text: '爸妈忙，只留零钱。', voiceover: true },
            { subject: 3, text: '快吃吧，凉了就不好吃了。', voiceover: false },
        ],
        seconds: 13,
        paceMode: 'dialogue',
    });
    assert.equal(check.ok, true, JSON.stringify(check.errors));
});

test('composeSegmentVideoPrompt retries when validator catches dropped dialogue and succeeds on retry', async () => {
    const eng = createEngineSandbox();
    let calls = 0;
    const refs = [
        { id: 'c1', subject: 1, kind: 'character', name: '颜枫', englishName: 'Yan Feng', definition: '深藏青夹克', voice: '28岁男中低音' },
        { id: 's1', subject: 2, kind: 'scene', name: '饭店包间（夜）' },
    ];
    const res = await eng.videoPrompt.composeSegmentVideoPrompt({
        segment: {
            id: 'seg_retry', title: '包间问答', seconds: 12, sceneId: 's1',
            source: '颜枫：明早合同要签，别迟到。',
            dialogue: [{ speaker: '颜枫', text: '明早合同要签，别迟到。', voiceover: false, mode: 'spoken' }],
        },
        episode: { title: '第1集', segments: [{ id: 'seg_retry', sceneId: 's1' }] },
        references: refs,
        project: { style: '真人写实', genreMode: 'drama', ratio: '9:16', assets: [] },
        llm: async (sys) => {
            calls += 1;
            if (calls === 1) {
                return { blocking: '包间圆桌左侧。', shots: [{ sceneId: 's1', action: '中景，颜枫沉默看表。音效：杯盘声。', dialogue: [] }], endState: '' };
            }
            assert.match(sys, /上次分镜校验未通过/);
            return {
                blocking: '夜晚饭店包间，圆桌居中，颜枫坐在左侧。',
                shots: [{ sceneId: 's1', action: '中景，颜枫放下茶杯看向对面，表情认真。音效：瓷杯轻碰桌面。', dialogue: [{ characterId: 'c1', text: '明早合同要签，别迟到。', voiceover: false }] }],
                endState: '颜枫手搭桌沿，目光直视前方。',
            };
        },
    });
    assert.equal(calls, 2);
    assert.match(res.prompt, /<Subject 1> \(S1\) says:\n<d>\[Chinese\]明早合同要签，别迟到。<\/d>/);
    assert.equal(res.endState, '颜枫手搭桌沿，目光直视前方。');
});

test('composeSegmentVideoPrompt supports fight-wild and fight-stable 3.0.9 skills', async () => {
    const eng = createEngineSandbox();
    const seenSystems = [];
    const refs = [
        { id: 'c1', subject: 1, kind: 'character', name: '白衣剑修', englishName: 'Bai Yi', definition: '白袍长剑', voice: '清冷男声' },
        { id: 's1', subject: 2, kind: 'scene', name: '云海悬崖（日）' },
    ];
    for (const mode of ['fight-wild', 'fight-stable']) {
        const res = await eng.videoPrompt.composeSegmentVideoPrompt({
            segment: { id: 'f1', title: '云海斗法', seconds: 15, sceneId: 's1', source: '剑修御剑斩妖龙。' },
            episode: { title: '第1集', segments: [{ id: 'f1', sceneId: 's1' }] },
            references: refs,
            project: { style: '3D 漫剧', genreMode: mode, ratio: '9:16', assets: [] },
            llm: async (sys) => {
                seenSystems.push(sys);
                return { prompt: '[镜头1] 0—3秒：白衣剑修并指成诀，剑光破开云海。', endState: '剑修凌空而立，妖龙震退十丈。' };
            },
        });
        assert.match(res.prompt, /<Subject1>Bai Yi是白衣剑修/);
        assert.equal(res.endState, '剑修凌空而立，妖龙震退十丈。');
        assert.equal(res.prompt.includes('末帧状态：'), false, 'Fight prompt body must also keep endState hidden');
        assert.match(res.prompt, /【强制声明】/);
    }
    assert.match(seenSystems[0], /武戏导演：连续动作与大场面提示词/);
    assert.match(seenSystems[1], /30秒一镜到底 · 角色战斗视频提示词/);
});

test('regression guards: stripSheetBoilerplate cleans manju 4-view/negative/50mm; bible locks appearance; plan dedupes & merges tiny fragments', async () => {
    const eng = createEngineSandbox();

    // 1) stripSheetBoilerplate cleans manju 4-view header/footer/negative & photo boilerplate
    const dirtyManju = '画面左侧是超大人物脸部胸像正面特写正视镜头，画面右侧水平并排3张全身立绘，依次为正面全身、45°侧面全身，背面全身。纯白色背景，3D次世代动漫渲染，漫剧厚涂质感，精细材质渲染，国漫电影级光影，精致细腻的动漫骨相，非对称剪影设计。\n\n柳翠娘观感二十出头，清瘦柔弱，右半边脸覆着暗红胎记，身穿灰蓝粗布短袄，左肩搭靛蓝旧布披肩。\n\n16:9 横版，四视图同脸、同发型、同衣装鞋饰，左右均以人物自身为准。85mm 人像镜头感，柔和主光；纯白底仅留极轻接触阴影。\n\n负面提示词：写实照片、油光满面、塑料皮肤。';
    const cleaned = eng.videoPrompt.stripSheetBoilerplate(dirtyManju);
    assert.match(cleaned, /柳翠娘观感二十出头/);
    assert.equal(/画面左侧|四视图|负面提示词|85mm/u.test(cleaned), false, 'dirty sheet boilerplate leaked: ' + cleaned);

    // 2) mergeBibleIncremental locks established character description (prevents Episode 2 left/right cheek conflict)
    const b1 = eng.bible.mergeBibleIncremental(null, {
        characters: [{ name: '柳翠娘', gender: '女', description: '右半边脸从眉骨到下颌覆着大片暗红胎记，身穿灰蓝粗布斜襟短袄，左肩搭靛蓝旧布披肩，右腕缠两道粗布条。', voice: '细软带哭腔女声' }],
    }, '第1集');
    const b2 = eng.bible.mergeBibleIncremental(b1, {
        characters: [{ name: '柳翠娘', gender: '女', description: '最高画质，杰作，超精细，左脸暗红胎记，50mm标准镜头' }],
    }, '第2集');
    assert.match(b2.characters[0].description, /右半边脸/);
    assert.equal(/左脸|50mm|最高画质/u.test(b2.characters[0].description), false);

    // 3) planEpisodeAndAssets dedupes identical adjacent segments and merges ultra-tiny same-scene 1-line segments
    const planned = await eng.plan.planEpisodeAndAssets({
        episode: { id: 'e1', title: '第1集' },
        scriptText: '1-1、鲁家门前 日 外\n柳翠娘：滚！\n柳翠娘：清徽，还是你对我最好。\n柳翠娘内心声：凭什么同样丑，村里人都夸她心善能干，却把我踩在脚底！',
        project: { style: '3D 漫剧', genreMode: 'drama', assets: [] },
        uid: () => 'id_' + Math.random().toString(36).slice(2, 8),
        newAsset: (s) => ({ id: 'a_' + Math.random().toString(36).slice(2, 8), versions: [], ...s }),
        llm: async () => ({
            synopsis: '鲁家门前逐媳',
            assets: {
                characters: [{ name: '柳翠娘', gender: '女', description: '右脸暗红胎记' }],
                scenes: [{ name: '鲁家门前（日）', description: '细雨石板' }],
            },
            segments: [
                { title: '第1段', seconds: 13, scene: '鲁家门前（日）', characters: ['柳翠娘'], source: '△柳翠娘被推出门外，重重磕在青石板上，泥水四溅。\n鲁家婆母：滚！克夫克畜的赤斑丑八怪，滚出鲁家！', dialogue: [{ speaker: '鲁家婆母', text: '滚！克夫克畜的赤斑丑八怪，滚出鲁家！', mode: 'spoken' }], boundaryAfter: 'continuous' },
                // Exact duplicate of segment 1 -> must be deduped!
                { title: '第2段', seconds: 13, scene: '鲁家门前（日）', characters: ['柳翠娘'], source: '△柳翠娘被推出门外，重重磕在青石板上，泥水四溅。\n鲁家婆母：滚！克夫克畜的赤斑丑八怪，滚出鲁家！', dialogue: [{ speaker: '鲁家婆母', text: '滚！克夫克畜的赤斑丑八怪，滚出鲁家！', mode: 'spoken' }], boundaryAfter: 'continuous' },
                // Ultra-tiny 1-line segment -> must be merged into next same-scene segment!
                { title: '情谊', seconds: 12, scene: '鲁家门前（日）', characters: ['柳翠娘'], source: '柳翠娘：清徽，还是你对我最好。', dialogue: [{ speaker: '柳翠娘', text: '清徽，还是你对我最好。', mode: 'spoken' }], boundaryAfter: 'continuous' },
                { title: '嫉妒之心', seconds: 12, scene: '鲁家门前（日）', characters: ['柳翠娘'], source: '△柳翠娘扑进怀里痛哭，眼底却闪过嫉妒。\n柳翠娘内心声：凭什么同样丑，村里人都夸她心善能干，却把我踩在脚底！', dialogue: [{ speaker: '柳翠娘', text: '凭什么同样丑，村里人都夸她心善能干，却把我踩在脚底！', mode: 'inner', voiceover: true }], boundaryAfter: 'scene' },
            ],
        }),
    });
    assert.equal(planned.segments.length, 2, 'Duplicate seg + tiny 1-line seg should collapse 4 -> 2');

    // 4) Runtime extra exclusion (AIFISHER Ibe): 村民甲/村民乙/婆子甲/围观群众 must NEVER be registered as character assets!
    const bExtra = eng.bible.mergeBibleIncremental(null, {
        characters: [
            { name: '柳翠娘', gender: '女', description: '右半边脸暗红胎记' },
            { name: '村民甲', gender: '男', description: '撑油纸伞的围观村民' },
            { name: '村民乙', gender: '男', description: '戴草帽的围观村民' },
            { name: '婆子甲', gender: '女', description: '粗壮婆子' },
            { name: '围观群众', gender: '无', description: '人群' },
        ],
    }, '第1集');
    assert.deepEqual(Array.from(bExtra.characters, c => c.name), ['柳翠娘']);

    // 5) AIFISHER 3.0.9 Hpt + kut guard: reject dialogue echoes ("说：…") and leaked <颜枫> (S1) says tags inside shot.action, while allowing sanctioned extra voice lines
    const refs = [
        { id: 'c1', subject: 1, kind: 'character', name: '颜枫', englishName: 'Yan Feng', definition: '深色外套', voice: '男中低音' },
        { id: 's1', subject: 2, kind: 'scene', name: '电梯口（夜）' },
    ];
    const badEchoBoard = {
        blocking: '电梯口夜晚。',
        shots: [{ sceneId: 's1', action: '中景，颜枫开口说：你，你是。音效：电流声。', dialogue: [{ characterId: 'c1', text: '你，你是。', voiceover: false }] }],
        endState: '颜枫站在门外。',
    };
    const badEchoCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 'seg_e1', sceneId: 's1' }, references: refs, storyboard: badEchoBoard, mappedDialogue: [{ subject: 1, text: '你，你是。', voiceover: false }] });
    const badEchoCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: badEchoBoard, compiled: badEchoCompiled, mappedDialogue: [{ subject: 1, text: '你，你是。', voiceover: false }], seconds: 12, paceMode: 'dialogue' });
    assert.equal(badEchoCheck.ok, false);
    assert.match(badEchoCheck.errors.join(' '), /复述了台词/);

    const badTagBoard = {
        blocking: '过道中景。',
        shots: [{ sceneId: 's1', action: '中景，颜枫边走边说：<颜枫> (S1) says: <d>[Chinese]别动。</d> 音效：脚步声。', dialogue: [{ characterId: 'c1', text: '别动。', voiceover: false }] }],
        endState: '颜枫停步。',
    };
    const badTagCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 'seg_e2', sceneId: 's1' }, references: refs, storyboard: badTagBoard, mappedDialogue: [{ subject: 1, text: '别动。', voiceover: false }] });
    const badTagCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: badTagBoard, compiled: badTagCompiled, mappedDialogue: [{ subject: 1, text: '别动。', voiceover: false }], seconds: 12, paceMode: 'dialogue' });
    assert.equal(badTagCheck.ok, false);
    assert.match(badTagCheck.errors.join(' '), /禁止手写/);

    const okExtraBoard = {
        blocking: '电梯口夜晚。',
        shots: [{ sceneId: 's1', action: '中景，围观邻居缩肩低语。音效：雨声。邻居甲（声源在画面中或画外，四十岁男声，低沉）：“真少见。”', dialogue: [] }],
        endState: '电梯口安静。',
    };
    const okExtraCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 'seg_e3', sceneId: 's1' }, references: refs, storyboard: okExtraBoard, mappedDialogue: [] });
    const okExtraCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: okExtraBoard, compiled: okExtraCompiled, mappedDialogue: [], seconds: 12, paceMode: 'dialogue' });
    assert.equal(okExtraCheck.ok, true, JSON.stringify(okExtraCheck.errors));
});
