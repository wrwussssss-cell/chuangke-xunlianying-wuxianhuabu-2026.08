// node tests/drama-system-capture.mjs
// 仅执行本机静态代码。工作台不初始化，所有 fetch 都在发包前截停，不提供任何模型回包。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '../static');
const pack = path.join(root, 'drama-skills');
const source = name => fs.readFileSync(path.join(root, 'js', name), 'utf8');
const scripts = ['aifisher-core.js', 'engine-skills.js', 'engine-script.js', 'engine-bible.js',
    'engine-plan.js', 'engine-cast-continuity.js', 'engine-asset-prompt.js', 'engine-video-prompt.js']
    .map(filename => new vm.Script(source('drama-engine/' + filename), { filename }));
const studio = source('drama-studio.js');
const startup = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.ok(startup.test(studio), '请核对工作台初始化入口');
const studioScript = new vm.Script(studio.replace(startup, 'return {llm, episodeCuts};})();'),
    { filename: 'drama-studio.js' });

export function sandbox() {
    const context = vm.createContext({ window: {}, TextEncoder });
    for (const script of scripts) script.runInContext(context);
    const engine = context.window.DramaEngine;
    const loaded = [];
    engine.skillLoader = async name => {
        const file = fs.realpathSync(path.resolve(pack, name));
        assert.ok(file.startsWith(pack + path.sep) && name !== 'README.md', '越界加载 ' + name);
        loaded.push(name);
        return fs.readFileSync(file, 'utf8');
    };
    return { context, engine, loaded };
}

const plan = 'minimax-drama-prompt/references/plan-reading.md';
const shared = 'shared-assets/SKILL.md';
const live = '真人写实', cartoon = '3D 漫剧';
const gpt = { imageRoute: 'gpt-image' };
export const assetRoutes = [
    ['写实人物', 'character', live, { comfySingleStage: true }, 2935, ['studio-character-assets/SKILL.md']],
    ['GPT 写实人物', 'character', live, gpt, 2193, ['gpt-live-action-character-sheet/SKILL.md']],
    ['写实场景', 'scene', live, {}, 4532, ['studio-scene-assets/SKILL.md']],
    ['写实物品', 'prop', live, {}, 12284, [shared, plan]],
    ['3D 人物', 'character', cartoon, {imageRoute:'rh-cn'}, 39616, ['studio-assets-3d/SKILL.md']],
    ['GPT 3D 人物', 'character', cartoon, gpt, 8187, ['manju-character-design/SKILL.md',
        ...['设计法则', '出稿规范', '提示词模板', '质检清单'].map(n => 'manju-character-design/references/' + n + '.md')]],
    ['GPT 3D 场景', 'scene', cartoon, gpt, 2129, ['gpt-3d-drama-assets/SKILL.md', 'gpt-3d-drama-assets/references/scene.md']],
    ['仙宫 3D 场景', 'scene', cartoon, { useXianGong3dScene: true, imageRoute:'rh-cn' }, 39616, ['studio-assets-3d/SKILL.md']],
    ['3D 物品', 'prop', cartoon, {}, 12284, [shared, plan]],
];

// Exercise the live entry points through both transports. Keep the original
// no-segment first pass and cover the separate xj suffixes after division.
const assetStyles = [
    ['写实', live, {}], ['GPT 写实', live, gpt],
    ['3D ', cartoon, {imageRoute:'rh-cn'}], ['GPT 3D ', cartoon, gpt],
];
const firstPass = (e,c) => {
    c.episode.segments = [];
    return e.bible.buildOrMergeProjectBible({...c,segments:[]});
};
const rescan = (e,c) => e.plan.reextractEpisodeAssets(c);
function missingScene(c) {
    c.segment.assets = ['c'];
    c.segment.sceneId = '';
    c.segment.missingAssets = [{kind:'scene',name:'客厅'}];
}
export const stages = [
    ['分集', (e, c) => c.episodeCuts(c.novelText, c.project.title)],
    ['改编', (e, c) => e.script.adaptEpisodeScript({ ...c, kind: '小说' })],
    ['改编（带大纲）', (e, c) => e.script.adaptEpisodeScript({ ...c, kind: '小说',
        outlineEntry: { originalSource: c.novelText, summary: '林青关窗，听着脚步声远去。' } })],
    ['整理', (e, c) => e.script.adaptEpisodeScript({ ...c, kind: '剧本',
        outlineEntry: { originalSource: '客厅 白天\n林青走进客厅，关上窗户。\n林青（内心）：他走了。' } })],
    ['精修', (e, c) => e.script.tightenEpisodeScript({ ...c, script: c.scriptText.repeat(6) })],
    ...assetStyles.map(([name,style,options])=>[name+'提取',firstPass,style,options]),
    ...assetStyles.map(([name,style,options])=>[name+'带段提取',(e,c)=>e.bible.buildOrMergeProjectBible(c),style,options]),
    ['正式拆段', (e, c) => e.plan.planEpisodeAndAssets(c)],
    ['绑定', (e, c) => e.plan.bindEpisodeSegmentsPass(c)],
    ...assetStyles.map(([name,style,options])=>[(name==='写实'?'':name)+'重新识别',rescan,style,options]),
    ['跨集缺场景重新识别', (e,c)=>{
        missingScene(c);
        c.project.episodes.push({id:'other',title:'第二集',script:'字'.repeat(30001)});
        return rescan(e,c);
    }],
    ['场景单段补资', (e,c)=>{
        missingScene(c);
        return e.bible.buildOrMergeProjectBible({...c,kinds:['scene'],repairSegmentId:c.segment.id});
    }],
    ['镜头规划', (e, c) => e.videoPrompt.createCameraBatch(c).plan(c)],
    ['视频编排', (e, c) => e.videoPrompt.composeSegmentVideoPrompt(c)],
    ...assetRoutes.map(([name, kind, style, options]) => [name, (e, c) =>
        e.assetPrompt.buildAssetImagePrompt({ ...c, asset: c.assets.find(a => a.kind === kind) }), style, options]),
];

export async function capture(name, invoke, style = live, options = {}, separateSystem = false) {
    const { context, engine, loaded } = sandbox();
    const novel = '林青走进客厅，关上窗户。她望向窗外，听着楼下逐渐远去的脚步声。她想，他走了。';
    const script = '1-1、客厅 日 内\n人物：林青\n△林青走进客厅，关上窗户。\n林青内心声：他走了。';
    const assets = [{ id: 's', name: '客厅', kind: 'scene' }, { id: 'c', name: '林青', kind: 'character' },
        { id: 'c2', name: '林青（少年）', characterName: '林青', kind: 'character' },
        { id: 'p', name: '信封', kind: 'prop' }];
    const segment = { id: 'seg', title: '关窗', source: script, assets: ['s', 'c'], sceneId: 's',
        dialogue: [{ speaker: '林青', mode: 'inner', text: '他走了。' }] };
    const episode = { id: 'ep', title: '第一集', originalSource: novel, adaptedScript: script, segments: [segment] };
    const project = { title: '离线检查', style, assets, episodes: [episode] };
    const stop = Object.assign(new Error('已截获'), { name: 'AbortError' });
    const calls = [];
    const planner = separateSystem ? ['openai', 'gpt-4o'] : ['deepseek', 'deepseek-flash'];
    Object.assign(context, {
        location: { hash: '' }, AbortController, setTimeout, clearTimeout,
        document: { getElementById: id => id === 'planner' ? { value: JSON.stringify(planner) } : {} },
        async fetch(url, request) {
            calls.push({ url, request });
            throw stop;
        },
    });
    const { llm, episodeCuts } = studioScript.runInContext(context);
    try {
        await invoke(engine, { llm, episodeCuts, episode, project, assets, segment, segments: episode.segments,
            scriptText: script, novelText: novel, ...options });
    } catch (err) {
        if (err !== stop) throw err;
    }
    // 绑定等入口可能捕获中止异常，仍逐一核验实际到达 fetch 的 POST 包。
    assert.equal(calls.length, 1, name + ' 未准确截获一次请求');
    const [{ url, request }] = calls;
    assert.equal(url, '/api/canvas-llm');
    assert.equal(request.method, 'POST');
    const body = JSON.parse(request.body);
    assert.deepEqual([body.provider, body.model], planner);
    if (separateSystem) {
        assert.ok(body.system_prompt?.trim() && body.message?.trim(), name + ' 缺少独立 system 或 user');
        return { name, system: body.system_prompt, user: body.message, loaded, body };
    }
    assert.equal(body.system_prompt, '');
    assert.deepEqual(body.messages, []);
    const parts = body.message.split('\n\n【任务输入】\n\n');
    assert.equal(parts.length, 2, name + ' DeepSeek 消息结构变更');
    const [system, user] = parts;
    assert.ok(system.trim() && user.trim(), name + ' 请求为空');
    return { name, system, user, loaded, body };
}

export function captureSystems() {
    return Promise.all(stages.map(args => capture(...args)));
}

if (import.meta.main) {
    for (const { name, system, loaded } of await captureSystems()) {
        console.log([name, system.length, loaded.join('、') || '仅契约'].join('\t'));
    }
}
