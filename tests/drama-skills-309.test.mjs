import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { assetRoutes, capture, sandbox, stages } from './drama-system-capture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKILLS_DIR = path.join(ROOT, 'static', 'drama-skills');
const ENGINE_DIR = path.join(ROOT, 'static', 'js', 'drama-engine');

function createEngineSandbox() {
    const sandbox = { window: {}, globalThis: null, console };
    sandbox.globalThis = sandbox.window;
    const files = [
        'aifisher-core.js',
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

function outputSchema(contract) {
    const match = contract.match(/^本次只输出一个完整 JSON 对象，不要解释或 Markdown：(\{.*\})/mu);
    assert.ok(match, '未读到原版输出示例');
    return JSON.parse(match[1]);
}

test('3.0.9 分集、改编、整理和精修的首包分别使用原有章节和结构化输出', async () => {
    const calls = {};
    for (const name of ['分集', '改编', '改编（带大纲）', '整理', '精修']) {
        const {system} = await capture(...stages.find(row => row[0] === name));
        calls[name] = system;
        if (name === '分集') {
            assert.deepEqual(Object.keys(outputSchema(system).episodes[0]),
                ['title', 'startLine', 'endLine', 'hookLine', 'summary', 'payoff', 'hookType', 'hook', 'skippable']);
            continue;
        }
        const schema = outputSchema(system);
        assert.deepEqual(Object.keys(schema), name === '精修' ? ['scenes', 'questions'] : ['scenes', 'removed', 'questions']);
        const scene = schema.scenes[0];
        assert.deepEqual(Object.keys(scene), ['place', 'time', 'side', 'cast', 'lines']);
        assert.deepEqual(scene.lines.map(line => line.type), ['action', 'dialogue', 'inner', 'narration', 'sound']);
        assert.deepEqual(scene.lines.filter(line => 'source' in line).map(line => line.type),
            name === '整理' ? ['dialogue', 'inner', 'narration'] : []);
    }
    assert.match(calls.分集, /# 二十一、单集四拍/);
    assert.doesNotMatch(calls.分集, /# 〇、完整改编/);
    assert.match(calls.改编, /# 〇、完整改编/);
    assert.match(calls.改编, /### 参考文件：references\/hooks\.md/);
    assert.doesNotMatch(calls.改编, /reference 是分集时定下的参考/);
    assert.match(calls['改编（带大纲）'], /reference 是分集时定下的参考/);
    assert.match(calls.整理, /# 剧本整理 Skill/);
    assert.match(calls.精修, /# 二十四之二、加快节奏/);
    assert.doesNotMatch(calls.精修, /### 参考文件：references\/hooks\.md/);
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
                    styling: 'Styling: long jet-black hair in a high half-ponytail, slender 168 cm build, deep teal mandarin-collar robe with dark silver single shoulder armor, dark trousers and black boots. The front overlaps neatly at her collarbone and the narrow silk belt cinches her waist. The robe falls just below her knees and reveals the tucked trousers, the clean boot shafts and the single silver clasp keeping her long hair in place.',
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
        imageRoute: 'comfyui',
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
        blocking: '闪回（白曦家门口·日）：午后暖阳斜照旧楼道，深棕木门在画面右，小颜枫抱空碗站在门外。闪回（白曦家小客厅·日）：日光透窗落在木桌上，白曦站在桌边。',
        shots: [
            {
                sceneId: 's_ld',
                action: '全景，低机位斜拍旧楼道，暖金日光斜切门前水泥地，小颜枫抱空碗抬头望向半掩的门缝。音效：楼道轻风与远处车声。',
                dialogue: [{ characterId: 'c_yf', text: '爸妈忙…只留零钱。', voiceover: true }],
            },
            {
                sceneId: 's_kt',
                action: '中近景，稳定机位位于木桌一侧，少女白曦把盛着半碗白米饭的碗推到小颜枫面前，微笑开口。音效：搪瓷碗轻磕木桌。',
                dialogue: [{ characterId: 'c_bx', text: '快吃吧，凉了就不好吃了。', voiceover: false }],
            },
            {
                sceneId: 's_ld',
                action: '近景，平视机位对准门口，白曦牵着小颜枫送出门口。音效：木门轻响。',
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
            { subject: 1, characterId: 'c_yf', text: '爸妈忙，只留零钱。', voiceover: true },
            { subject: 3, characterId: 'c_bx', text: '快吃吧，凉了就不好吃了。', voiceover: false },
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
            { subject: 1, characterId: 'c_yf', text: '爸妈忙，只留零钱。', voiceover: true },
            { subject: 3, characterId: 'c_bx', text: '快吃吧，凉了就不好吃了。', voiceover: false },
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
        llm: async (sys,user) => {
            calls += 1;
            if (calls === 1) {
                return { blocking: '包间圆桌左侧。', shots: [{ sceneId: 's1', action: '中景，颜枫沉默看表。音效：杯盘声。', dialogue: [] }], endState: '' };
            }
            assert.match(user, /你上一版的回复没有通过程序校验/);
            return {
                blocking: '夜晚饭店包间，暖白吊灯照亮圆桌，机位沿圆桌轴线一侧，颜枫坐在左侧。',
                shots: [{ sceneId: 's1', action: '中景，稳定机位正对颜枫，他放下茶杯看向对面，表情认真。音效：瓷杯轻碰桌面。', dialogue: [{ characterId: 'c1', text: '明早合同要签，别迟到。', voiceover: false }] }],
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

    // 3) AIFISHER iht line-number segmentation: deterministic continuous slicing, dialogue extraction, and heading-to-scene binding!
    const ihtScript = [
        '2-1、老面馆 夜 内',
        '人物：颜枫、陈夕',
        '△张叔端着两碗热气腾腾的牛肉面走到桌边。',
        '陈夕：我是他女朋友。',
        '颜枫内心声：她太像她妈妈了。',
        '2-2、学校教学楼走廊 日 内',
        '△刘老师叫住颜枫。',
        '颜枫：谢谢老师。',
    ].join('\n');
    const aYf = { id: 'a_yf', kind: 'character', name: '颜枫', versions: [] };
    const aCx = { id: 'a_cx', kind: 'character', name: '陈夕', versions: [] };
    const aMg = { id: 'a_mg', kind: 'scene', name: '老面馆（夜）', versions: [] };
    const aZl = { id: 'a_zl', kind: 'scene', name: '学校教学楼走廊（日）', versions: [] };
    const aBj = { id: 'a_bj', kind: 'scene', name: '饭店包间（夜）', versions: [] };
    const planned = await eng.plan.planEpisodeAndAssets({
        episode: { id: 'e2', title: '第2集' },
        scriptText: ihtScript,
        project: { style: '真人写实', genreMode: 'drama', assets: [aYf, aCx, aMg, aZl, aBj] },
        uid: () => 'id_' + Math.random().toString(36).slice(2, 8),
        newAsset: (s) => ({ id: 'a_' + Math.random().toString(36).slice(2, 8), versions: [], ...s }),
        llm: async (_,input) => {
            const data=JSON.parse(input.slice(input.indexOf('{')));
            if (data.lines) return {
                synopsis:'面馆试探与走廊嘱托',
                segments:[
                    {title:'面馆自称女友',startLine:1,endLine:5,duration:13,assetIds:['A01','A02','A05']},
                    {title:'走廊嘱托',startLine:6,endLine:8,duration:10,boundary:'break',assetIds:['A01']},
                ],
            };
            assert.equal(data.operation,'bind-segment-assets');
            assert.equal(data.segments.length,2);
            return {bindings:[
                {segmentId:data.segments[0].id,primarySceneId:'a_mg',sceneIds:[],characterIds:['a_yf','a_cx'],propIds:[]},
                {segmentId:data.segments[1].id,primarySceneId:'a_zl',sceneIds:[],characterIds:['a_yf'],propIds:[]},
            ]};
        },
    });
    assert.equal(planned.segments.length, 2);
    assert.equal(planned.segments[0].sceneId,'a_mg');
    assert.equal(planned.segments[1].sceneId,'a_zl');
    assert.equal(planned.segments[0].dialogue[0].voiceover, false);
    assert.equal(planned.segments[0].dialogue[1].voiceover, true);

    // 4) AIFISHER Omt bidirectional backfill: character in projectAssets appearing on-screen in shot.action auto-attaches to compiledRefs & syncedAssetIds (fixes S-02!)
    const backfillCompiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_bf', sceneId: 'a_mg' },
        references: [
            { id: 'a_yf', subject: 1, kind: '人物', name: '颜枫', englishName: 'Yan Feng', definition: '深色外套', voice: '男中低音' },
            { id: 'a_mg', subject: 2, kind: '场景', name: '老面馆（夜）' },
        ],
        storyboard: {
            blocking: '夜晚老面馆暖白灯光下，颜枫坐左侧，陈夕坐右侧。',
            shots: [{ sceneId: 'a_mg', action: '中景，稳定机位沿桌子轴线拍，颜枫愣住，右侧的陈夕低头拌面。音效：汤锅咕嘟声。', dialogue: [] }],
            endState: '两人相对坐着。',
        },
        mappedDialogue: [],
        projectAssets: [
            { id: 'a_yf', kind: 'character', name: '颜枫', englishName: 'Yan Feng', description: '深色外套', voice: '男中低音' },
            { id: 'a_cx', kind: 'character', name: '陈夕', englishName: 'Chen Xi', description: '蓝色校服少女', voice: '清冷少女声' },
            { id: 'a_mg', kind: 'scene', name: '老面馆（夜）' },
        ],
    });
    assert.match(backfillCompiled.prompt, /Chen Xi是陈夕/, 'On-screen 陈夕 missing from initial refs must auto-backfill from projectAssets');
    assert.ok(Array.from(backfillCompiled.syncedAssetIds || []).includes('a_cx'));

    // 5) A missing scene remains a question until an asset actually exists.
    const normScript = eng.script.normalizeEpisodeHeadingNumbers('1-1、老面馆 夜 内\n人物：颜枫\n△吃面。\n1-2、颜枫家客厅 夜 内\n△开门。', 3);
    assert.match(normScript, /^3-1、老面馆 夜 内/mu);
    assert.match(normScript, /^3-2、颜枫家客厅 夜 内/mu);

    async function sceneAfterBinding(number,adaptedScript,scene) {
        const episode={id:'e'+number,title:'第'+number+'集',adaptedScript};
        const old={id:'old',kind:'scene',name:'饭店包间（夜）',timeOfDay:'夜',adopted:'still',versions:[{id:'still'}]};
        const project={style:'真人写实',episodes:[episode],assets:[old],bible:{
            characters:[{name:'颜枫',description:'深色外套'},{name:'陈夕',description:'蓝校服'}],scenes:[old],props:[]}};
        const newAsset=s=>({...s,id:'x_'+s.name,versions:[]});
        const sent=[];
        const initial=await eng.bible.buildOrMergeProjectBible({project,episode,newAsset,
            llm:async()=>{sent.push('assets');return {assets:[]};}});
        assert.deepEqual(sent,['assets']);
        assert.deepEqual(Array.from(initial.bible.scenes,s=>s.name),[old.name]);
        const result=await eng.plan.planEpisodeAndAssets({project:{...project,...initial},episode,newAsset,uid:()=>'current',
            llm:async(_,input)=>{
                const data=JSON.parse(input.slice(input.indexOf('{')));
                sent.push(data.operation || 'segments');
                if (!data.operation) return {segments:[{startLine:1,endLine:3,assetIds:[]}]};
                assert.equal(data.operation,'bind-segment-assets');
                return {bindings:[{segmentId:'current',primarySceneId:null,sceneIds:[],characterIds:[],propIds:[],
                    ...(scene && {missingAssets:[scene]})}],questions:['缺少主场景。']};
            }});
        assert.deepEqual(sent,['assets','segments','bind-segment-assets']);
        assert.equal(result.assets.find(a=>a.id===old.id).adopted,'still');
        return result;
    }
    const noodleScene={kind:'scene',name:'老面馆（夜）'};
    const pendingRoom=await sceneAfterBinding(2,'2-1、老面馆 夜 内\n人物：颜枫、陈夕\n△吃面。',noodleScene);
    assert.ok(!pendingRoom.bible.scenes.some(s=>s.name===noodleScene.name));
    assert.equal(pendingRoom.segments[0].missingAssets[0].name,noodleScene.name);
    assert.deepEqual(Array.from(pendingRoom.segments[0].assets),[]);

    // 6) Keep every explicitly extracted role regardless of occupation or numbering.
    const bExtra = eng.bible.mergeBibleIncremental(null, {
        characters: [
            { name: '柳翠娘', gender: '女', description: '右半边脸暗红胎记' },
            { name: '同事', gender: '男', description: '办公室同事' },
            { name: '路人', gender: '无', description: '过客' },
            { name: '村民甲', gender: '男', description: '撑油纸伞的围观村民' },
            { name: '村民乙', gender: '男', description: '戴草帽的围观村民' },
            { name: '婆子甲', gender: '女', description: '粗壮婆子' },
            { name: '围观群众', gender: '无', description: '人群' },
        ],
    }, '第1集');
    assert.deepEqual(Array.from(bExtra.characters, c => c.name), ['柳翠娘','同事','路人','村民甲','村民乙','婆子甲','围观群众']);
    assert.equal(eng.skills.isExcludedGenericExtra('张叔'), false);
    assert.equal(eng.skills.isExcludedGenericExtra('男保安'), false);

    // 7) A question alone or an explicit missing asset both leave a visible gap.
    const homeScript='3-2、颜枫家客厅 夜 内\n人物：颜枫、陈夕\n△颜枫推开门打开顶灯，客厅沙发上搭着外套，阳台立着一盆高大的仙人掌。';
    for (const reply of [null,{kind:'scene',name:'颜枫家客厅（夜）'}]) {
        const unresolved=await sceneAfterBinding(3,homeScript,reply);
        assert.deepEqual(Array.from(unresolved.assets.filter(a=>a.kind==='scene'),a=>a.id),['old']);
        assert.deepEqual(Array.from(unresolved.bible.scenes,s=>s.name),['饭店包间（夜）']);
        assert.ok(!unresolved.segments[0].sceneId);
        assert.equal(unresolved.segments[0].visualPlan.sceneMode,'missing');
        assert.ok(unresolved.questions.some(q=>q.includes('主场景')));
    }

    // 8) Inline negative block stripped from prop prompts
    assert.equal(
        eng.assetPrompt.stripCharacterNegativeBlock('一盆仙人掌，产品展示图，浅灰纯色背景，负面提示词：手，人物，人脸。'),
        '一盆仙人掌，产品展示图，浅灰纯色背景'
    );

    // 9) All explicitly extracted items survive the local merge.
    const bProps = eng.bible.mergeBibleIncremental(null, {
        props: [
            { name: '仙人掌', description: '高大仙人掌' },
            { name: '手机', description: '黑色智能手机' },
            { name: '新棉被', description: '崭新棉被' },
            { name: '燕麦片', description: '袋装燕麦片' },
        ],
    }, '第3集');
    assert.deepEqual(Array.from(bProps.props, p => p.name), ['仙人掌','手机','新棉被','燕麦片']);

    // 10) Q-07 blocking on-screen character backfill + Q-08 phone caller resolution & off-screen sound-source Subject
    const phoneParsed = eng.script.parseScriptLines(
        '3-4、颜枫家客厅 深夜 内\n' +
        '电话里（中年女声）：喂？是小枫吗？\n' +
        '电话里（中年女声）：我是小夕的表姨妈，孩子到你那边了吧？\n' +
        '电话里（表姨妈）：书本费补课费很难负担。'
    );
    const phoneLines = phoneParsed.filter(l => l.mode === 'phone');
    assert.equal(phoneLines.length, 3);
    assert.deepEqual(Array.from(phoneLines, l => l.speaker), ['表姨妈', '表姨妈', '表姨妈']);

    const q78ProjAssets = [
        { id: 'c_yf', kind: 'character', name: '颜枫', englishName: 'Yan Feng', description: '深灰西装', voice: '男中低音' },
        { id: 'c_gq', kind: 'character', name: '顾倾', englishName: 'Gu Qing', description: '酒红针织衫配黑西装', voice: '女声清脆' },
        { id: 'c_by', kind: 'character', name: '表姨妈', englishName: 'Biao Yima', description: '中年女性', voice: '四十多岁中年女声，偏亮带客套' },
        { id: 's_off', kind: 'scene', name: '公司办公区（日）' },
        { id: 's_liv', kind: 'scene', name: '颜枫家客厅（深夜）' },
    ];
    // Q-07: 顾倾 appears visibly in shot.action -> MUST backfill into compiledRefs & syncedAssetIds;
    // meanwhile a character ONLY mentioned in blocking (never in any shot) MUST NOT be pulled in (AIFISHER J0e / Q-06!)
    const q7Compiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_q7', sceneId: 's_off' },
        references: [
            { id: 'c_yf', subject: 1, kind: '人物', name: '颜枫', englishName: 'Yan Feng', definition: '深灰西装', voice: '男中低音' },
            { id: 'c_by', subject: 2, kind: '人物', name: '表姨妈', englishName: 'Biao Yima', definition: '中年女性', voice: '四十多岁中年女声' },
            { id: 's_off', subject: 3, kind: '场景', name: '公司办公区（日）' },
        ],
        storyboard: {
            blocking: '白天开放办公区，冷白顶灯明亮。颜枫在左侧工位，顾倾穿酒红针织站在右后方；表姨妈背景待在门外未入镜。',
            shots: [{ sceneId: 's_off', action: '中景，稳定机位正对颜枫，他低头翻文件，右后方工位前的顾倾转头看过来。音效：翻纸声。', dialogue: [] }],
            endState: '颜枫合上文件。',
        },
        mappedDialogue: [],
        projectAssets: q78ProjAssets,
    });
    assert.ok(q7Compiled.compiledRefs.some(r => r.name === '顾倾'), 'Q-07: 顾倾 visible in shot.action must backfill into compiledRefs');
    assert.ok(q7Compiled.syncedAssetIds?.includes('c_gq'), 'Q-07: 顾倾 must sync back to segment visual refs');
    assert.equal(q7Compiled.compiledRefs.some(r => r.name === '表姨妈'), false, 'Q-06/J0e: character only in blocking and in 0 shots must be pruned');

    // Q-08: 表姨妈 speaks only over phone -> sound-source header + off-screen voiceover + NOT in visual syncedAssetIds
    const q8Mapped = eng.videoPrompt.mapDialogueToSubjects(
        [{ speaker: '表姨妈', text: '喂，是小枫吗？', voiceover: true, mode: 'phone', phoneOnly: true }],
        [{ id: 'c_yf', subject: 1, kind: '人物', name: '颜枫', englishName: 'Yan Feng', definition: '深灰西装', voice: '男中低音' }],
        q78ProjAssets
    );
    assert.equal(q8Mapped[0].inlineExtra, false);
    assert.equal(q8Mapped[0].characterId, 'c_by');
    const q8Compiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_q8', sceneId: 's_liv' },
        references: [
            { id: 'c_yf', subject: 1, kind: '人物', name: '颜枫', englishName: 'Yan Feng', definition: '深灰西装', voice: '男中低音' },
            { id: 'c_by', subject: 2, kind: '人物', name: '表姨妈', englishName: 'Biao Yima', definition: '中年女性', voice: '四十多岁中年女声' },
            { id: 's_liv', subject: 3, kind: '场景', name: '颜枫家客厅（深夜）' },
        ],
        storyboard: {
            blocking: '深夜颜枫家客厅，暖白主灯亮着，颜枫独自坐在沙发上接听电话。',
            shots: [{ sceneId: 's_liv', action: '近景，稳定机位正对颜枫侧脸，他把手机贴在耳边。音效：听筒电流声。', dialogue: [{ characterId: 'c_by', text: '喂，是小枫吗？', voiceover: true }] }],
            endState: '颜枫皱眉听着电话。',
        },
        mappedDialogue: q8Mapped,
        projectAssets: q78ProjAssets,
    });
    assert.match(q8Compiled.prompt, /<Subject2>表姨妈是画外声音来源。本段仅闻其声，该人物始终不出镜。/);
    assert.match(q8Compiled.prompt, /<Subject 2> \(S2\) says in an off-screen voiceover: <d>\[Chinese\]喂，是小枫吗？<\/d>/);
    assert.equal(q8Compiled.syncedAssetIds?.includes('c_by'), false, 'Q-08: phone-only caller must NOT be attached as a visual portrait ref');

    // 11) Real-world P10/P11 wording ("表姨妈只以电话听筒里的声音出现" + "陈夕仍留在卧室内") must keep 表姨妈 voiceOnly & exclude closed-door 陈夕
    const q8RealCompiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_q8_real', sceneId: 's_liv' },
        references: [
            { id: 'c_yf', subject: 1, kind: '人物', name: '颜枫', englishName: 'Yan Feng', definition: '深灰西装', voice: '男中低音' },
            { id: 'c_by', subject: 2, kind: '人物', name: '表姨妈', englishName: 'Biao Yima', definition: '中年女性', voice: '四十多岁中年女声' },
            { id: 's_liv', subject: 3, kind: '场景', name: '颜枫家客厅（深夜）' },
        ],
        storyboard: {
            blocking: '承接上段末帧：陈夕仍留在卧室内抱着新被子，卧室木门轻合未锁；深夜客厅内只有颜枫一人，表姨妈只以电话听筒里的声音出现，暖白小灯亮着。',
            shots: [{ sceneId: 's_liv', action: '近景，稳定机位正对颜枫侧脸，他把手机贴在耳边。音效：听筒电流声。', dialogue: [{ characterId: 'c_by', text: '喂，是小枫吗？', voiceover: true }] }],
            endState: '颜枫听着电话。',
        },
        mappedDialogue: q8Mapped,
        projectAssets: [...q78ProjAssets, { id: 'c_cx', kind: 'character', name: '陈夕', englishName: 'Chen Xi', description: '低马尾校服', voice: '清冷女声' }],
    });
    assert.match(q8RealCompiled.prompt, /<Subject2>表姨妈是画外声音来源。本段仅闻其声，该人物始终不出镜。/);
    assert.equal(q8RealCompiled.compiledRefs.some(r => r.name === '陈夕'), false, 'Closed-door 陈夕 must NOT be pulled into living room refs');

    // 12) Gender + generic-role-alias collision guard: 颜枫(男, alias 老板) + 顾倾(女, alias 老板) must NEVER merge!
    const bGender = eng.bible.mergeBibleIncremental(null, {
        characters: [
            { name: '颜枫', gender: '男', aliases: ['小枫', '枫哥', '老板'], description: '二十八岁男性' },
            { name: '顾倾', gender: '女', aliases: ['顾姐', '老板'], description: '二十六岁女性' },
        ],
    }, '第4集');
    assert.deepEqual(Array.from(bGender.characters, c => c.name), ['颜枫', '顾倾']);
    const mergedNoCollide = eng.plan.mergeExtractedAssets([], {
        characters: bGender.characters,
        scenes: [],
        props: [],
    }, s => ({ id: 'a_' + s.name, versions: [], ...s, gender: s.gender === '男' ? '男性' : s.gender === '女' ? '女性' : '' }));
    assert.deepEqual(Array.from(mergedNoCollide, a => a.name), ['颜枫', '顾倾']);
    // Cross-episode dedupe MUST still match 男性 === 男 and 女性 === 女 without creating duplicate cards!
    const mergedEp2 = eng.plan.mergeExtractedAssets(mergedNoCollide, {
        characters: [
            { name: '颜枫', gender: '男', description: '二十八岁男性' },
            { name: '顾倾', gender: '女', description: '二十六岁女性' },
        ],
        scenes: [],
        props: [],
    }, s => ({ id: 'a2_' + s.name, versions: [], ...s, gender: s.gender === '男' ? '男性' : '女性' }));
    assert.deepEqual(Array.from(mergedEp2, a => a.name), ['颜枫', '顾倾'], '男性/男 and 女性/女 must deduplicate cleanly across episodes');

    // 13) AIFISHER 3.0.9 aifisher-core.js: closeDroppedBrackets, literal newlines, plain-text prompt salvage, checkedCall repair-retry, DP merge
    const core = eng.core;
    assert.ok(core, 'DramaEngine.core must be loaded');
    assert.equal(core.parseModelObject('{"shots":[{"action":"中景，稳拍。音效：风声。","dialogue":[]}'), undefined);
    const repairedInner = core.parseModelObject('{"shots":[{"action":"中景，稳拍。音效：风声。","dialogue":[}]}');
    assert.ok(Array.isArray(repairedInner?.shots), 'closeDroppedBrackets must repair dropped inner ]');
    const rawNewlineJson = '{"prompt":"第一段人物定妆描写。\n\n第二段服装与光线细节。",}';
    assert.match(core.parseJsonStrict(rawNewlineJson).prompt, /第一段[\s\S]*第二段/);
    const plainEssay = '真人电影定妆摄影，七岁女孩白曦站在明亮通透的浅米白无缝棚拍底前，扎着两条细小麻花辫，穿洗得发白的浅蓝碎花棉布衫与深蓝长裤，脚穿黑色布鞋，画面采用16:9横幅左半幅胸腰以上转头近景、右半幅近正面与正背面等高全身。'.repeat(2);
    const salvaged = core.parseJsonStrict(plainEssay, { allowPlainPromptFallback: true });
    assert.equal(salvaged.prompt, plainEssay);
    let ccCalls = 0;
    const ccRes = await core.checkedCall({
        input: '{"task":"demo"}',
        maxRepairs: 1,
        ask: async (usr) => {
            ccCalls += 1;
            if (ccCalls === 1) return { text: '{"broken": ', finish_reason: 'length' };
            assert.match(usr, /你上一版的回复没有通过程序校验/);
            return { text: '{"ok":true}', finish_reason: 'stop' };
        },
        parse: (resp) => core.parseJsonStrict(resp.text, { finishReason: resp.finish_reason }),
    });
    assert.equal(ccCalls, 2);
    assert.equal(ccRes.ok, true);
    const dpMerged = core.mergeShortEpisodesDP([
        { title: '第一集', source: '字'.repeat(1200), summary: '第一集摘要。', payoff: '冲突升级。' },
        { title: '碎集', source: '字'.repeat(400), summary: '碎集反转。', payoff: '悬念。' },
    ], true);
    assert.equal(dpMerged.length, 1);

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
        blocking: '电梯口夜晚，冷白楼道灯照亮水泥地。',
        shots: [{ sceneId: 's1', action: '中景，稳定机位正对电梯口，围观邻居缩肩低语。邻居甲（声源在画面中或画外，四十岁男声，低沉）：“真少见。”音效：雨声。', dialogue: [] }],
        endState: '电梯口安静。',
    };
    const okExtraCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 'seg_e3', sceneId: 's1' }, references: refs, storyboard: okExtraBoard, mappedDialogue: [] });
    const okExtraCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: okExtraBoard, compiled: okExtraCompiled, mappedDialogue: [], seconds: 12, paceMode: 'dialogue' });
    assert.equal(okExtraCheck.ok, true, JSON.stringify(okExtraCheck.errors));

    // Q-01 & Q-04 & Q-06 pollution cleanup guards:
    // 1) Registered character using inline voice syntax `颜枫（画面中…）：“…”` MUST be rejected (fixes P5 double-write!)
    const dblWriteBoard = {
        blocking: '夜晚电梯口，冷白灯光。',
        shots: [{ sceneId: 's1', action: '近景，稳定机位正对颜枫。颜枫（画面中，年轻男声平稳）：“别动。”音效：雨声。', dialogue: [{ characterId: 'c1', text: '别动。', voiceover: false }] }],
        endState: '颜枫站定。',
    };
    const dblWriteCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 'seg_dbl', sceneId: 's1' }, references: refs, storyboard: dblWriteBoard, mappedDialogue: [{ subject: 1, text: '别动。', voiceover: false }] });
    const dblWriteCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: dblWriteBoard, compiled: dblWriteCompiled, mappedDialogue: [{ subject: 1, text: '别动。', voiceover: false }], seconds: 12, paceMode: 'dialogue' });
    assert.equal(dblWriteCheck.ok, false);
    assert.match(dblWriteCheck.errors.join(' '), /行内台词|双写/);

    // 2) Placeholder `说话人（…）` and post-SFX trailing inline voice MUST be rejected (fixes Q-04!)
    const badExtraBoard = {
        blocking: '夜晚电梯口，冷白灯光。',
        shots: [{ sceneId: 's1', action: '中景，稳定机位拍围观者。音效：雨声，说话人（声源在画面中，男声）：“快看。”', dialogue: [] }],
        endState: '电梯口安静。',
    };
    const badExtraCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 'seg_bx', sceneId: 's1' }, references: refs, storyboard: badExtraBoard, mappedDialogue: [] });
    const badExtraCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: badExtraBoard, compiled: badExtraCompiled, mappedDialogue: [], seconds: 12, paceMode: 'dialogue' });
    assert.equal(badExtraCheck.ok, false);
    assert.match(badExtraCheck.errors.join(' '), /说话人/);
    assert.match(badExtraCheck.errors.join(' '), /音效/);

    // 3) Hidden prop inside clothes (`把揣着休书的手往怀里按`) MUST NOT be pulled into compiledRefs (fixes Q-06!)
    const hiddenPropCompiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_hp', sceneId: 's1' },
        references: [
            ...refs,
            { id: 'p_xs', subject: 3, kind: 'prop', name: '休书' },
        ],
        storyboard: {
            blocking: '夜晚电梯口，冷白灯光，颜枫站在门边。',
            shots: [{ sceneId: 's1', action: '特写，稳定机位正对颜枫，他下意识把揣着休书的手往怀里按了按。音效：雨声。', dialogue: [] }],
            endState: '颜枫收手。',
        },
        mappedDialogue: [],
    });
    assert.equal(hiddenPropCompiled.compiledRefs.some(r => r.name === '休书'), false, 'Hidden prop inside clothes must not be attached as visual ref');

    // 4) AIFISHER 5-15s duration & shot budget parity: deterministic SS(slice) yields 5s for brief scene and 8s for ~7s scene (never clamped up to 10s!)
    const shortPlan = await eng.plan.planEpisodeAndAssets({
        episode: { id: 'ep_short', title: '第2集' },
        scriptText: '2-1、后山密林 夜 外\n△暴雨骤降，一道闪电劈开密林夜空。\n2-2、偏房 夜 内\n△雨势骤大，沈清徽端着热水跨进偏房门槛，放下铜盆解开外衣，一阵晕眩袭来，直挺挺栽倒在矮榻上。\n沈清徽内心声：给王嫂接生两个时辰，这身子怕是撑不住了，头沉得像灌了铅。',
        project: { style: '3D 漫剧', genreMode: 'drama', assets: [{ id: 's_ml', kind: 'scene', name: '后山密林（夜）', versions: [] }, { id: 's_pf', kind: 'scene', name: '偏房（夜）', versions: [] }] },
        enableTwoStepBinding: false,
        uid: () => 'seg_' + Math.random().toString(36).slice(2, 6),
        newAsset: s => ({ id: 'a_' + s.name, versions: [], ...s }),
        llm: async () => ({
            synopsis: '暴雨与虚脱',
            segments: [
                { title: '暴雨预兆', startLine: 1, endLine: 2, duration: 5, assetIds: ['A01'] },
                { title: '虚脱栽倒', startLine: 3, endLine: 5, duration: 8, assetIds: ['A02'] },
            ],
        }),
    });
    assert.equal(shortPlan.segments[0].seconds, 5, '5s segment must stay 5s (not clamped to 10s)');
    assert.equal(shortPlan.segments[1].seconds, 8, '8s segment must compute 8s via deterministic SS(slice)');
    const fiveSecBoard = {
        blocking: '后山密林深夜，冷白闪电劈亮漆黑树影与暴雨。',
        shots: [
            { sceneId: 's_ml', action: '全景，高机位俯拍暴雨中的后山密林，闪电劈亮山谷。音效：炸雷与暴雨倾盆。', dialogue: [] },
            { sceneId: 's_ml', action: '近景，平视机位推拍被暴雨打弯的树枝与泥水。音效：狂风卷雨声。', dialogue: [] },
        ],
        endState: '电光退去，密林重归暗青雨幕。',
    };
    const fiveSecCompiled = eng.videoPrompt.compileSegmentPrompt({ segment: { id: 's5', sceneId: 's_ml' }, references: [{ id: 's_ml', subject: 1, kind: '场景', name: '后山密林（夜）' }], storyboard: fiveSecBoard, mappedDialogue: [] });
    const fiveSecCheck = eng.videoPrompt.validateCompiledPrompt({ storyboard: fiveSecBoard, compiled: fiveSecCompiled, mappedDialogue: [], seconds: 5 });
    assert.equal(fiveSecCheck.ok, true, JSON.stringify(fiveSecCheck.errors));
});

test('16 个 Skill 目录的 Markdown 能从对应读取入口加载，按相对路径区分同名文件', async () => {
    const { engine: { skills }, loaded } = sandbox();
    const docs = fs.readdirSync(SKILLS_DIR, {recursive: true})
        .map(file => file.split(path.sep).join('/')).filter(file => file.endsWith('.md') && file !== 'README.md');
    assert.equal(docs.filter(file => file.endsWith('/SKILL.md')).length, 16);
    await skills.getScriptInstructions('小说');
    await skills.getScriptInstructions('剧本');
    await skills.getPlanInstructions('drama');
    await skills.getVideoPromptInstructions('drama');
    await skills.getVideoPromptInstructions('drama-30s');
    await skills.getVideoPromptInstructions('fight-stable');
    for (const sourceText of ['剑客', '纸伞', '凤凰', '雷龙']) {
        await skills.getVideoPromptInstructions('fight-wild', {sourceText});
    }
    await skills.getAssetPromptInstructions('character', '3D 漫剧', {genreMode: 'fight-wild'});
    for (const [, kind, style, options] of assetRoutes) {
        await skills.getAssetPromptInstructions(kind, style, options);
    }
    await skills.getMidjourneyAssetInstructions();
    await skills.getManjuDesignExtras();
    await skills.getIpScoutInstructions();
    const read = new Set(loaded.filter(file => file.endsWith('.md')));
    assert.deepEqual(read, new Set(docs));
});

test('3.0.9 辅助读取器与既有精修、上下文、绑定、重识别和编排模拟回归', async () => {
    const eng = createEngineSandbox();

    // 2) Skill loaders for newly wired skills: closed-drama, minimax-fight-assets, closed-fight-wild cases, closed-mj-assets, drama-ip-scout, tighten
    const tightenInst = await eng.skills.getTightenInstructions();
    assert.match(tightenInst, /二十四之二|二十五|压实|节奏/);

    const drama30sInst = await eng.skills.getVideoPromptInstructions('drama-30s');
    assert.match(drama30sInst, /closed-drama|30秒|情绪表演|emotion/i);

    const fightWildCaseInst = await eng.skills.getVideoPromptInstructions('fight-wild', { sourceText: '女巫血脉觉醒，在云海仙殿展开剑阵决战。' });
    assert.match(fightWildCaseInst, /01-女巫觉醒|00-original-style-excerpts|风格母本|觉醒/);

    const fightAssetInst = await eng.skills.getAssetPromptInstructions('character', '3D 漫剧', { genreMode: 'fight-wild' });
    assert.match(fightAssetInst, /minimax-fight-assets|战斗|武戏/);

    const mjCharInst = await eng.skills.getAssetPromptInstructions('character', '真人写实', { imageRoute: 'midjourney' });
    assert.match(mjCharInst, /Midjourney|MJ|midjourney/i);

    const ipScoutInst = await eng.skills.getIpScoutInstructions();
    assert.ok(ipScoutInst.length > 100);

    // 3) A2: tightenEpisodeScript (normal pass + 50% safety guard rejecting over-truncated output)
    const baseScript = [
        '1-1、饭店包间 夜 内',
        '人物：颜枫、顾倾',
        '△包间里暖白吊灯照在圆桌上，桌布上摆着残酒与茶杯，顾倾慢慢把酒杯往颜枫手边推了半寸，目光一直停在他脸上，像是在等一个早已心里有数的答案。',
        '顾倾：都这么多年了，你还忘不了她？',
        '△颜枫盯着酒杯里的倒影沉默了两秒，慢慢抬起眼，喉结微动，把半杯凉茶推回原位。',
        '颜枫：没有，只是顺路碰见一个很像她的人。',
    ].join('\n\n');
    const tightenedOk = await eng.script.tightenEpisodeScript({
        script: baseScript,
        epNum: 1,
        episode: { id: 'e1', title: '第1集' },
        llm: async (sys) => {
            assert.match(sys, /加快节奏|第二十四之二/);
            return { script: baseScript.replace('盯着酒杯里的倒影沉默了两秒，慢慢抬起眼', '指节收紧，抬眼看她') };
        },
    });
    assert.equal(tightenedOk.paced, true);
    assert.match(tightenedOk.script, /指节收紧，抬眼看她/);
    const tightenedGuard = await eng.script.tightenEpisodeScript({
        script: baseScript,
        epNum: 1,
        episode: { id: 'e1', title: '第1集' },
        llm: async () => ({ script: '1-1、包间\n顾倾：走吧。' }),
    });
    assert.equal(tightenedGuard.paced, false);
    assert.equal(tightenedGuard.script, baseScript, 'tightenEpisodeScript must discard outputs shorter than 50% of original');

    // 4) A3: collectKnownPlaces + collectCharacterNotes + childhood age-stage dedupe (小白曦 <-> 白曦（童年）)
    const projCtx = {
        assets: [
            { id: 'c1', kind: 'character', name: '颜枫', description: '深藏青夹克', voice: '男中低音' },
            { id: 'c2', kind: 'character', name: '白曦（童年）', gender: '女', description: '七岁小女孩，麻花辫，碎花棉布衫', voice: '清脆童声' },
            { id: 's1', kind: 'scene', name: '老面馆（夜）', description: '街角老式面馆' },
        ],
        episodes: [
            {
                id: 'e1', title: '第1集',
                adaptedScript: '1-1、老面馆 夜 内\n人物：颜枫\n△颜枫把银行卡拍在桌上，语气冷硬。',
                droppedText: [{ text: '颜枫：28岁，身高182，性格克制冷硬，常穿深灰西装，对白曦心怀愧疚。', reason: '人物小传' }],
            },
            { id: 'e2', title: '第2集', adaptedScript: '2-1、公寓楼道 夜 内\n人物：颜枫\n△颜枫上楼。' },
        ],
    };
    const knownPlaces = eng.script.collectKnownPlaces(projCtx, projCtx.episodes[1]);
    assert.ok(knownPlaces.includes('老面馆'), 'knownPlaces should collect established places');
    const charNotes = eng.script.collectCharacterNotes(projCtx, projCtx.episodes[1], ['颜枫']);
    assert.ok(charNotes.some(n => n.includes('颜枫') && /28岁/.test(n)), 'characterNotes should extract author bios from droppedText');

    const bChild = eng.bible.mergeBibleIncremental(
        { characters: [{ name: '白曦（童年）', gender: '女', description: '七岁女孩，麻花辫' }], scenes: [], props: [] },
        { characters: [{ name: '小白曦', gender: '女', description: '童年白曦，穿旧棉袄' }], scenes: [], props: [] },
        '第2集'
    );
    assert.equal(bChild.characters.length, 1, '小白曦 and 白曦（童年） must merge in bible');
    const mergedChildAssets = eng.plan.mergeExtractedAssets(
        [{ id: 'a_bx_child', kind: 'character', name: '白曦（童年）', gender: '女性', aliases: [], description: '七岁女孩', versions: [] }],
        { characters: [{ name: '小白曦', gender: '女', description: '童年白曦' }], scenes: [], props: [] },
        s => ({ id: 'new_' + s.name, versions: [], ...s })
    );
    assert.equal(mergedChildAssets.length, 1, '小白曦 and 白曦（童年） must dedupe in project.assets');

    // 5) A1: 2-step iht line segmentation + dedicated D0e/B0e bindEpisodeSegmentsPass
    const aYf = { id: 'a_yf', kind: 'character', name: '颜枫', versions: [] };
    const aCx = { id: 'a_cx', kind: 'character', name: '陈夕', versions: [] };
    const aMg = { id: 'a_mg', kind: 'scene', name: '老面馆（夜）', versions: [] };
    const aCard = { id: 'a_card', kind: 'prop', name: '银行卡', versions: [] };
    let twoStepCalls = 0;
    const twoStepPlan = await eng.plan.planEpisodeAndAssets({
        episode: { id: 'e2', title: '第2集' },
        scriptText: '2-1、老面馆 夜 内\n人物：颜枫、陈夕\n△陈夕把银行卡推到桌沿。\n陈夕：这是你的卡。',
        project: { style: '真人写实', genreMode: 'drama', assets: [aYf, aCx, aMg, aCard] },
        enableTwoStepBinding: true,
        uid: () => 'seg_fixed_1',
        newAsset: s => ({ id: 'a_' + s.name, versions: [], ...s }),
        llm: async (sys, user) => {
            twoStepCalls += 1;
            if (twoStepCalls === 1) {
                return { synopsis: '退还银行卡', segments: [{ title: '退还银行卡', startLine: 1, endLine: 4, duration: 12, assetIds: ['A01', 'A03'] }] };
            }
            const parsedUser = JSON.parse(user);
            assert.equal(parsedUser.operation, 'bind-segment-assets');
            return {
                bindings: [{
                    segmentId: parsedUser.segments[0].id,
                    primarySceneId: 'a_mg',
                    sceneIds: [],
                    characterIds: ['a_yf', 'a_cx'],
                    propIds: ['a_card'],
                }],
            };
        },
    });
    assert.equal(twoStepCalls, 2, '2-step mode must invoke Pass 2 bindEpisodeSegmentsPass');
    assert.ok(twoStepPlan.segments[0].assets.includes('a_card'), 'Pass 2 D0e/B0e binding must attach prop 银行卡');

    // 6) A5: reextractEpisodeAssets rescan + drop (drops unused extra, preserves other-episode asset)
    const dropRes = await eng.plan.reextractEpisodeAssets({
        episode: {
            id: 'e1', title: '第1集',
            segments: [{ id: 's1', title: '开场', source: '1-1、老面馆 夜 内\n颜枫：来碗面。', assets: ['a_yf', 'a_mg', 'a_junk', 'a_other'] }],
        },
        project: {
            style: '真人写实',
            assets: [
                aYf,
                aMg,
                { id: 'a_junk', kind: 'prop', name: '误拆道具', versions: [] },
                { id: 'a_other', kind: 'character', name: '跨集角色', versions: [] },
            ],
            episodes: [
                { id: 'e1', segments: [{ id: 's1', assets: ['a_yf', 'a_mg', 'a_junk', 'a_other'] }] },
                { id: 'e2', segments: [{ id: 's2', assets: ['a_other'] }] },
            ],
        },
        newAsset: s => ({ id: 'new_' + s.name, versions: [], ...s }),
        llm: async () => ({
            assets: {
                characters: [{ name: '颜枫', description: '深色夹克' }],
                scenes: [{ name: '老面馆（夜）', description: '老面馆' }],
                props: [],
            },
            drop: ['a_junk', 'a_other'],
            bindings: [{ segmentId: 's1', scene: '老面馆（夜）', scenes: ['老面馆（夜）'], characters: ['颜枫'], props: [] }],
        }),
    });
    assert.deepEqual(Array.from(dropRes.droppedAssetIds), ['a_junk'], 'Only unused 误拆道具 may be dropped; 跨集角色 used in e2 must be protected');
    assert.equal(dropRes.assets.some(a => a.id === 'a_junk'), false);
    assert.equal(dropRes.assets.some(a => a.id === 'a_other'), true);

    // 7) A3 precedingSceneText + A4 scenePhotoLayouts + cameraPlan + A5 reviseDramaTarget
    const epLong = {
        id: 'e1',
        adaptedScript: '1-1、老面馆 夜 内\n人物：颜枫、陈夕\n△前戏铺垫：颜枫刚把碗放下，神色微滞。\n颜枫：你怎么在这？\n△紧接本段：陈夕把银行卡推过去。\n陈夕：这是你的卡。',
        segments: [
            { id: 'seg0', sceneId: 'a_mg', source: '1-1、老面馆 夜 内\n人物：颜枫、陈夕\n△前戏铺垫：颜枫刚把碗放下，神色微滞。\n颜枫：你怎么在这？' },
            { id: 'seg1', sceneId: 'a_mg', source: '△紧接本段：陈夕把银行卡推过去。\n陈夕：这是你的卡。' },
        ],
    };
    const prec = eng.videoPrompt.extractPrecedingSceneText(epLong, 1, epLong.segments[1]);
    assert.match(prec, /前戏铺垫/);

    const sceneWithLayout = { id: 'a_mg', kind: 'scene', name: '老面馆（夜）', adopted: 'v1', versions: [{ id: 'v1', url: '/x.png', photoLayout: '左墙白瓷砖，中央深棕木方桌，右侧传菜窗。' }] };
    const layouts = eng.videoPrompt.collectScenePhotoLayouts(
        [{ id: 'a_mg', kind: '场景', name: '老面馆（夜）' }],
        { assets: [sceneWithLayout] }
    );
    assert.ok(layouts && layouts['老面馆（夜）'], 'collectScenePhotoLayouts should map scene name to layout string');
    assert.match(layouts['老面馆（夜）'], /传菜窗/);

    // Verbatim AIFISHER `Cmt` (unquoteSpokenWords) + `_mt` (autoDistributeLongDialogue + offScreen auto-voiceover)
    const cmtShots = [
        { sceneId: 'a_mg', action: '中近景，正对陈夕，她把银行卡平推至桌中，表情平静，口中念着“这是你的卡”。音效：卡片轻滑。', dialogue: [{ characterId: 'a_cx', text: '这是你的卡，里面一分都没动，现在还给你。', voiceover: false }] },
        { sceneId: 'a_mg', action: '近景，正对颜枫低头看向桌面的银行卡。音效：汤锅轻响。', dialogue: [] },
    ];
    eng.videoPrompt.unquoteSpokenWords(cmtShots);
    assert.equal(cmtShots[0].action.includes('“这是你的卡”'), false, 'Cmt must strip echoed dialogue quotes from shot.action');
    eng.videoPrompt.autoDistributeLongDialogue(cmtShots, [{ id: 'a_cx', name: '陈夕', englishName: 'Chen Xi' }]);
    assert.equal(cmtShots[1].dialogue.length, 1, '_mt must split >15-char dialogue into adjacent silent reaction shot');
    assert.equal(cmtShots[1].dialogue[0].voiceover, true, '_mt must mark split dialogue voiceover=true on reaction shot where speaker is off-screen');

    let reboardCalls = 0;
    const reboardRes = await eng.videoPrompt.composeSegmentVideoPrompt({
        segment: { id: 'seg_cam', title: '递卡', seconds: 12, sceneId: 'a_mg', source: '陈夕：这是你的卡。', dialogue: [{ speaker: '陈夕', text: '这是你的卡。', voiceover: false, mode: 'spoken' }] },
        episode: { id: 'e1', title: '第1集', adaptedScript: epLong.adaptedScript, segments: [{ id: 'seg_cam', sceneId: 'a_mg', source: '陈夕：这是你的卡。' }] },
        references: [
            { id: 'a_cx', subject: 1, kind: 'character', name: '陈夕', englishName: 'Chen Xi', definition: '蓝白校服', voice: '清冷女声' },
            { id: 'a_mg', subject: 2, kind: 'scene', name: '老面馆（夜）' },
        ],
        project: { style: '真人写实', genreMode: 'drama', ratio: '9:16', assets: [aCx, sceneWithLayout] },
        llm: async (sys) => {
            reboardCalls += 1;
            assert.match(sys, /不把完整提示词降级为概述/);
            return {
                blocking: '夜晚老面馆暖白顶灯下，白瓷砖在左，深棕木方桌居中，陈夕坐右侧。',
                shots: [{ sceneId: 'a_mg', action: '中近景，稳定平视机位偏左斜对陈夕，她将银行卡平推至桌中。音效：塑料卡摩擦木桌面。', dialogue: [{ characterId: 'a_cx', text: '这是你的卡。', voiceover: false }] }],
                endState: '银行卡停在桌中央，陈夕收回右手。',
            };
        },
    });
    assert.equal(reboardCalls, 1, 'Pure AIFISHER reboard must run in 1 single LLM call (no invented cameraPlan pass)');
    assert.match(reboardRes.prompt, /这是你的卡。/);

    const revAsset = await eng.videoPrompt.reviseDramaTarget({
        targetKind: 'asset',
        target: { id: 'a_cx', name: '陈夕', kind: 'character', description: '蓝白校服', prompt: '原提示词' },
        instruction: '把发型改成高马尾',
        project: { style: '真人写实', ratio: '9:16' },
        llm: async (sys) => {
            assert.match(sys, /只修改|targets/);
            return { assets: [{ id: 'a_cx', kind: 'character', name: '陈夕', prompt: '高马尾版定妆提示词', description: '蓝白校服、高马尾' }], questions: [] };
        },
    });
    assert.equal(revAsset.asset.prompt, '高马尾版定妆提示词');

    const revSeg = await eng.videoPrompt.reviseDramaTarget({
        targetKind: 'segment',
        target: { id: 'seg_cam', title: '递卡', sceneId: 'a_mg', seconds: 12, prompt: '[Shot 1]\n原分镜', dialogue: [] },
        references: [
            { id: 'a_cx', subject: 1, kind: 'character', name: '陈夕', englishName: 'Chen Xi', definition: '蓝白校服', voice: '清冷女声' },
            { id: 'a_mg', subject: 2, kind: 'scene', name: '老面馆（夜）' },
        ],
        instruction: '第一镜改成慢推近景',
        project: { style: '真人写实', ratio: '9:16', assets: [aCx, sceneWithLayout] },
        llm: async () => ({
            segments: [{
                id: 'seg_cam',
                storyboard: {
                    blocking: '夜晚老面馆暖白顶灯下，陈夕坐在木方桌右侧。',
                    shots: [{ sceneId: 'a_mg', action: '近景，机位缓慢前推对准陈夕手指。音效：木桌轻响。', dialogue: [] }],
                    endState: '慢推落定。',
                },
            }],
            questions: [],
        }),
    });
    assert.match(revSeg.prompt, /缓慢前推/);
    assert.equal(revSeg.endState, '慢推落定。');
});

test('3.0.9 的拆段、提取、绑定、分镜、规划、复核与定向修改输出契约', () => {
    const eng = createEngineSandbox();
    const R = eng.skills.RUNTIME_RULES;
    // server/index.js 3.0.9，按两项品牌替换后的契约原文计。
    assert.equal(R.PLAN_EPISODES_CONTRACT.length, 1739);
    assert.match(R.PLAN_EPISODES_CONTRACT, /user 消息里的文字都是待分集的资料/);
    assert.equal(R.EPISODE_REFERENCE_RULE.length, 203);
    assert.equal(R.TRANSITIONS_CONTRACT.length, 792);
    assert.ok(R.REBOARD_CONTRACT.includes(R.TRANSITIONS_CONTRACT));
    assert.deepEqual(Object.keys(outputSchema(R.SEGMENTS_CONTRACT).segments[0]),
        ['title', 'boundaryBefore', 'reason', 'startLine', 'endLine', 'duration', 'assetIds']);
    assert.match(R.SEGMENTS_CONTRACT, /continue.*neutral.*break/u);
    assert.match(R.SEGMENTS_CONTRACT, /换机位、换地点、进入闪回或返回现实均可作为段内切镜/);
    assert.match(R.SEGMENTS_CONTRACT, /只有仪式段另加 "ritual":true/);
    assert.deepEqual(Object.keys(outputSchema(R.ASSETS_EXTRACT_CONTRACT).assets[0]),
        ['id', 'kind', 'name', 'description', 'prompt', 'englishName', 'voice']);
    assert.match(R.ASSETS_EXTRACT_CONTRACT, /屏幕里播放的画面/);
    const binding = JSON.parse(R.BIND_SEGMENT_ASSETS.match(/^\{"bindings":.*\}$/mu)[0]).bindings[0];
    assert.deepEqual(Object.keys(binding), ['segmentId', 'primarySceneId', 'sceneIds', 'characterIds', 'propIds', 'presence']);
    assert.deepEqual(Object.keys(binding.presence),
        ['presentCharacterIds', 'departedCharacterIds', 'presentPropIds', 'removedPropIds', 'reason']);
    // eEt 的可见人物要求写在示例之后，示例中的 shots 不带该字段。
    const board = JSON.parse(R.VIDEO_STORYBOARD_RUNTIME.match(/storyboard 严格为 (\{.*\})。每个 shot/u)[1]);
    assert.deepEqual(Object.keys(board), ['propIds', 'characterIds', 'voiceOnlyCharacterIds', 'sceneId', 'blocking', 'shots']);
    assert.equal(board.blocking, '明确起始站位、机位轴线、姿态、视线和道具状态');
    assert.deepEqual(board.shots.map(Object.keys), [['action', 'dialogue'], ['sceneId', 'action', 'dialogue']]);
    assert.deepEqual(board.shots.map(s => s.dialogue[0].voiceover), [false, true]);
    assert.match(R.VIDEO_STORYBOARD_RUNTIME, /每个 shot 同时给 visibleCharacterIds/);
    assert.match(R.VIDEO_STORYBOARD_RUNTIME, /单人场景也不改成画内自语/);
    for (const field of ['requestedSegmentIds', 'requiredDialogue', 'plannedBeats', 'dialogueRefs', 'voiceover', 'neighbours', 'lastShot']) {
        assert.ok(R.REBOARD_CONTRACT.includes(field), field);
    }
    const plan = JSON.parse(R.CAMERA_PLAN.match(/返回 (\{"segments":.*\})。/u)[1]);
    const review = JSON.parse(R.CAMERA_REVIEW.match(/返回 (\{"segments":.*\})。/u)[1]);
    assert.deepEqual(Object.keys(plan.segments[0].shots[0]), ['visible', 'event', 'sound']);
    assert.deepEqual(Object.keys(review.segments[0].edits[0]), ['shot', 'action', 'sceneId']);
    assert.match(R.REVISE_CONTRACT, /仅修改 targets 指定的对象/);
});

test('既有剧本清理、资产编号、人物外貌与画外音逻辑回归', () => {
    const eng = createEngineSandbox();
    // 3) XG (stripDramaStudioSourceNoise) + Lmt reference + Abe (checkDramaStudioStandardScript)
    const noisyNovel = '《凤面倾城》 作者：青岚\n简介：丑女神医逆袭记。\n卖点：强反差打脸。\n第一章 药泥藏玉面\n雨下得很大，鲁家婆母把木箱踹出门外。\n求收藏！\n作者有话说：感谢大家追读。\n本章完';
    const stripped = eng.script.stripDramaStudioSourceNoise(noisyNovel);
    assert.equal(stripped.text.includes('求收藏'), false);
    assert.equal(stripped.text.includes('作者有话说'), false);
    assert.equal(stripped.text.includes('简介：'), false);
    assert.equal(stripped.text.includes('本章完'), false);
    assert.ok(stripped.dropped.length >= 5);

    const badFmt = eng.script.checkDramaStudioStandardScript('1-1、鲁家门前 日 外\n**鲁家婆母**：滚出去！\n特写镜头拍向木箱。');
    assert.equal(badFmt.ok, false);
    assert.ok(badFmt.issues.some(i => i.reason.includes('**')));

    // 4) VSe (fitStudioProposals + planStudioBeatGroups) resolves A01 short codes -> real asset UUIDs before checking scene/character kinds!
    const assetsUuid = [
        { id: 'uuid-char-1', kind: 'character', name: '柳翠娘' },
        { id: 'uuid-char-2', kind: 'character', name: '沈清徽' },
        { id: 'uuid-char-3', kind: 'character', name: '鲁家婆母' },
        { id: 'uuid-char-4', kind: 'character', name: '沈铁山' },
        { id: 'uuid-char-5', kind: 'character', name: '张叔' },
        { id: 'uuid-char-6', kind: 'character', name: '王婶' },
        { id: 'uuid-scene-1', kind: 'scene', name: '鲁家门前（日）' },
    ];
    const codeMap = new Map(assetsUuid.map((a, i) => ['A0' + (i + 1), a]));
    const shortLines = [
        { line: 1, kind: 'heading', text: '1-1、鲁家门前 日 外', spoken: 0 },
        { line: 2, kind: 'action', text: '△第一拍短动作。', spoken: 0 },
        { line: 3, kind: 'action', text: '△第二拍短动作。', spoken: 0 },
    ];
    // Beat 1 has 3 characters (A01..A03 + scene A07), Beat 2 has 3 different characters (A04..A06 + scene A07) -> 6 characters > 5 limit -> MUST NOT merge!
    const fitted = eng.plan.fitStudioProposals(shortLines, [
        { title: '第一拍', startLine: 1, endLine: 2, duration: 5, assetIds: ['A01', 'A02', 'A03', 'A07'] },
        { title: '第二拍', startLine: 3, endLine: 3, duration: 5, assetIds: ['A04', 'A05', 'A06', 'A07'] },
    ], 15, assetsUuid, codeMap);
    assert.equal(fitted.length, 2, 'VSe must resolve A01..A06 to character UUIDs and block >5-character merge');

    // 5) Unified single-source `<Subject>` appearance: never regex-slices 1,750-char manju-3d prompts, preserves right-cheek birthmark & full outfit
    const liuAsset = {
        id: 'c_liu',
        kind: 'character',
        name: '柳翠娘',
        englishName: 'Liu Cuiniang',
        promptRule: 'manju-3d',
        description: '鲁家被扫地出门的媳妇，约二十出头，表面伏地哭求、内里阴毒算计。',
        appearance: '黑发松散挽成低髻，横插一根骨白色发簪，额前及两颊垂落凌乱碎发。面容清秀，右半边脸自眉骨至下颌覆着一大片暗红色胎记。身穿做旧灰蓝色交领短衫，左肩搭深蓝色旧布，腰系灰褐色布带，右腕缠浅色布条；下着深棕色九分破边长裤与黑布鞋。',
        prompt: eng.assetPrompt.formatManjuCharacterPrompt('柳翠娘，约二十出头，头身比约7.5头身，三庭五眼标准骨相，左颊苹果肌清秀……'.repeat(25)),
        voice: '二十岁出头女性，细软带哭腔',
        versions: [],
        adopted: '',
    };
    const subLook = eng.videoPrompt.resolveCharacterSubjectAppearance(liuAsset);
    assert.equal(subLook, liuAsset.appearance);
    assert.match(subLook, /右半边脸.*暗红色胎记/);
    assert.match(subLook, /黑布鞋/);
    assert.equal(/7\.5头身|三庭五眼/.test(subLook), false);

    // When an adopted image has vision `visualDescription`, it takes top priority (matching AIFISHER mediaVersion.appearance)
    const liuWithImg = {
        ...liuAsset,
        adopted: 'v1',
        versions: [{ id: 'v1', url: '/img.png', visualDescription: '识图反推：黑发低髻骨白簪，右脸暗红胎记，灰蓝短衫配黑布鞋。' }],
    };
    assert.equal(eng.videoPrompt.resolveCharacterSubjectAppearance(liuWithImg), '识图反推：黑发低髻骨白簪，右脸暗红胎记，灰蓝短衫配黑布鞋。');

    // 6) P01 off-screen shout ("门内传出鲁家婆母的画外嘶喊") marks 鲁家婆母 voiceOnlyInSegment and drops her from visual syncedAssetIds
    const pomoAsset = {
        id: 'c_pomo', kind: 'character', name: '鲁家婆母', englishName: 'Mother Lu',
        appearance: '圆脸双下巴农妇，棕粗布短衫。', voice: '五十岁尖利女声',
    };
    const p01Compiled = eng.videoPrompt.compileSegmentPrompt({
        segment: { id: 'seg_p01', sceneId: 's_gate' },
        references: [
            { id: 'c_pomo', subject: 1, kind: '人物', name: '鲁家婆母', englishName: 'Mother Lu', definition: pomoAsset.appearance, voice: pomoAsset.voice },
            { id: 'c_liu', subject: 2, kind: '人物', name: '柳翠娘', englishName: 'Liu Cuiniang', definition: liuAsset.appearance, voice: liuAsset.voice },
            { id: 's_gate', subject: 3, kind: '场景', name: '鲁家大门外（日）' },
        ],
        storyboard: {
            blocking: '暮春细雨鲁家门前，柳翠娘跌坐在湿青石板上。',
            shots: [{
                sceneId: 's_gate',
                action: '中全景，稳定机位正对紧闭的鲁家木门，门内传出鲁家婆母的画外嘶喊，柳翠娘跪坐在门外泥水里低头颤抖。音效：细雨敲门声。',
                dialogue: [{ characterId: 'c_pomo', text: '滚！克夫克畜的丑八怪！', voiceover: true }],
            }],
            endState: '柳翠娘伏在青石板上。',
        },
        mappedDialogue: [{ subject: 1, characterId: 'c_pomo', speaker: '鲁家婆母', text: '滚！克夫克畜的丑八怪！', voiceover: true }],
        projectAssets: [pomoAsset, liuAsset, { id: 's_gate', kind: 'scene', name: '鲁家大门外（日）' }],
    });
    assert.match(p01Compiled.prompt, /鲁家婆母是画外声音来源。本段仅闻其声，该人物始终不出镜。/);
    assert.equal(p01Compiled.syncedAssetIds?.includes('c_pomo'), false, 'Off-screen shouting speaker must not occupy a visual portrait slot');
});

test('场景提取共用原文语境，普通物件按独立剧情用途及可读文字保留',()=>{
    const eng=createEngineSandbox(),r=eng.skills.RUNTIME_RULES;
    assert.ok(r.ASSETS_EXTRACT_CONTRACT.includes(r.SCENE_WRITING));
    assert.match(r.ASSETS_EXTRACT_CONTRACT.replace(r.SCENE_WRITING,r.GPT_3D_CY.scene), /以随附 gpt-3d-drama-assets 场景规则为准/);
    const assets=[{kind:'prop',name:'钱包',description:'皮质钱包'},{kind:'prop',name:'手机',description:'屏幕写着“清单”'},
        {kind:'character',name:'保安'},{kind:'character',name:'群众'}];
    const book=eng.bible.mergeBibleIncremental(null,{assets});
    assert.deepEqual(Array.from(book.props,a=>a.name),['钱包','手机']);
    assert.deepEqual(Array.from(book.characters,a=>a.name),['保安','群众']);
});

test('KI 原档和单件物品保留第 3、4 节，正式拆段与整集提取按 cEt 过滤', async () => {
    const {skills} = createEngineSandbox();
    const raw = await skills.getBibleInstructions();
    assert.equal(raw.length, 12284);
    assert.match(raw, /<asset-reference>/);
    assert.match(raw, /## 3\. 划分 10–15 秒单元[\s\S]*先标记硬边界[\s\S]*## 4\. 台词预算与动作密度/);
    assert.doesNotMatch(raw, /角色为 9:16 单人完整全身资产/);
    for (const style of ['真人写实', '3D 漫剧']) {
        assert.equal(await skills.getAssetPromptInstructions('prop', style), raw);
    }
    const plan = await skills.getPlanInstructions('drama', {segmentsOnly: true});
    assert.equal(plan.length, 9505);
    assert.equal(await skills.getPlanInstructions(), plan);
    assert.match(plan, /## 2\. 人物与场景资产[\s\S]*## 5\. 将模板大纲交付为计划卡/);
    assert.match(plan, /每段最多 15 秒，在连续的动作和接话之间安排必要镜头。$/);
    const assets = await skills.getAssetPlanningInstructions('真人写实');
    assert.ok(assets.startsWith(plan));
    assert.doesNotMatch(assets, /## 3\. 划分|先标记硬边界|## 4\. 台词预算与动作密度/);
});

test('KI 视频读取清单与 cEt 最终保留的参考章节分别核对', async () => {
    const {engine: {skills}, loaded} = sandbox();
    const board = await skills.getVideoPromptInstructions('drama');
    assert.deepEqual(loaded, [
        'shared-assets/SKILL.md', 'minimax-drama-prompt/SKILL.md', 'minimax-drama-prompt/agent-skill.json',
        ...['script-asset-workflow', 'prompt-contract', 'approved-format-example', 'single-image-flow']
            .map(name => 'minimax-drama-prompt/references/' + name + '.md'),
    ]);
    assert.equal(board.length, 15472);
    assert.deepEqual(board.match(/^### 参考文件：.*$/gm), ['### 参考文件：references/prompt-contract.md']);
    assert.doesNotMatch(board, /## 划分10–15秒单元|## 台词与画外音格式|## 说话名单与声线/);
    for (const part of ['# MiniMax 文戏资产与提示词', '人物站位与连续性', '段间过渡', 'Shot设计',
        '依观众的注意力换取景', '统一角色与场景资产模板', '制作台按原文表演时长分段']) {
        assert.ok(board.includes(part), part);
    }
});
