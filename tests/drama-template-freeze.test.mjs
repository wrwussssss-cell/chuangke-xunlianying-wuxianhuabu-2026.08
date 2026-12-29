// 提交前先跑 node --test tests/drama-template-freeze.test.mjs
// AIFISHER_309_DIR 可指向明文目录做额外的逐字节复核。没有原档的机器使用同一组冻结摘要。
// 第 2 步清理完后把 STRICT_FIELDS 改为 true。提前试验可用 DRAMA_FREEZE_STRICT=1。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const STRICT_FIELDS = false;
const root = path.resolve(import.meta.dirname, '../static');
const pack = path.join(root, 'drama-skills');
const js = path.join(root, 'js');
const engines = path.join(js, 'drama-engine');
const reference = process.env.AIFISHER_309_DIR;
const read = file => fs.readFileSync(file, 'utf8');
const lf = text => text.replaceAll('\r\n', '\n');
const brand = text => text.replaceAll('AIFISHER', '训练营').replaceAll('一键下沉剧', '一键短剧');
const digest = bytes => createHash('sha256').update(bytes).digest('base64');

// 仅从 3.0.9 明文生成，SHA-256(UTF-8(brand(原文)))。保留 BOM、空格、换行和末尾字节。
const manifest = {
    "closed-drama/SKILL.md": "RDTDjIPprPLUH9AVT+i9i9r8/AH69qFokZeyrU7wZ9Q=",
    "closed-drama/agent-skill.json": "fg+BhTdFnenEBtWsapWtqwGsfJrCHPKNAEqa3nAhi2k=",
    "closed-drama/agents/openai.yaml": "0H/UBBhVhYnfbFKt6K0BjuaAD/uPqtwVO0xHM69lXDY=",
    "closed-drama/references/approved-format-example.md": "OOG9I+SocygYm/a9k9r37Ue1fa9nKxQBvl309aySQ/A=",
    "closed-drama/references/emotion-performance-library.md": "yJQbd3vcG9prKhrv+V3p4Dpze5slmDr04f55zTmlMoE=",
    "closed-fight-stable/SKILL.md": "09mvekEdJh8pAVCaVD8qFxFG/SEEjYmd3ESYv5mLZU4=",
    "closed-fight-wild/SKILL.md": "tw/8dNnvP3PrI9CXVd5ppLC6jNYwIRlTtHYmfq74xJo=",
    "closed-fight-wild/agent-skill.json": "3YaXnnb+SOJq25RMCxHpEZIe6cg9GW4LcTlYnW0kFFE=",
    "closed-fight-wild/agents/openai.yaml": "EankbgFqRymhoPLTOk7bB0DKDoO3aC0nJ0JLKJ4IAsI=",
    "closed-fight-wild/references/action-patterns.md": "th7+VTfFyR4qI2cVdghMeWhJs17PO9IvTLv8U+seTZY=",
    "closed-fight-wild/references/cases/00-original-style-excerpts.md": "+iGY+iia+KdxxGWD/RkTohfwcwoc7Yz2RQiYEnr4efw=",
    "closed-fight-wild/references/cases/01-coin-swordsman.md": "W1n8ZoqnJP7Z7zM66PdmPc7b/X5eqDiyqRuEeCRLNrc=",
    "closed-fight-wild/references/cases/02-blood-umbrella.md": "yKXfuuMzEUdKXKvP1q202KVG0QyO4vugUNMTrvLQPJ8=",
    "closed-fight-wild/references/cases/03-phoenix-buddha.md": "77mNqc/gTYtDKBH0sAodp2JyGvvRBqGXVlb228cmXnc=",
    "closed-fight-wild/references/cases/04-taoist-dragon.md": "8Pu9utuuy1zE6cGfxKDvqrc6v+skC3I9//jH7DelDNM=",
    "closed-fight-wild/references/cases/index.md": "FI3dKVCX/+fRlbKLoETYZbewyCkY0EBAElD/1QN9rAE=",
    "closed-fight-wild/references/directing-manual.md": "oJHqwgzsY3SEZd6h9+jSNfEU/lr7Y3AeA2Qcn8EZTP4=",
    "closed-fight-wild/references/prompt-template.md": "uiOWLH/0LNXdkuNi4q10SyNodvNxZ9NGpORJVS8nXcU=",
    "closed-fight-wild/references/revision-checklist.md": "XAOYh1NWI0X87QKCgm8mw3KZu0WDDi9XH40aIzbrJjw=",
    "closed-fight-wild/references/style-contract.md": "GNoN6+PCuWYCQwDq2xRa4RzR0z0msqlwz+7C0TwBK9E=",
    "closed-mj-assets/SKILL.md": "8ZEBjsn2hMVroz29fAgCZQ3JHFJgX6JXsN4hN5tFnvk=",
    "closed-mj-assets/agent-skill.json": "xo7RPWJAxJ+PNsVFJkKXoyjbm2OoUliU9cRGXn9pqdM=",
    "closed-mj-assets/references/approach-matrix.md": "JlEgMX/ZMb8uSWfBtkQuo+ueRcftAwefLEZvH6M3C9g=",
    "closed-mj-assets/references/construction-method.md": "y34hp4SBdM/nPA5wE6qsAcMA8/pmiTzfVokuTveHswI=",
    "closed-mj-assets/references/failure-modes.md": "sJcRZO3haMYT6nCbXaoOIh7eyK4oUc5gIVNsR7JVGks=",
    "closed-mj-assets/references/grading-rubric.md": "344xzzN/xgIJlkQwdThavbcBKIyYDopdFwG3j016ycU=",
    "closed-mj-assets/references/model-parameters.md": "EeUzoUNTQkI99MBWoJYtVlC3LXVwCoujVIgUKDhGYJA=",
    "closed-mj-assets/references/params-shared.md": "+kNSthDKC7MMsyyCRKNUwxg2Hp8ZawXZwpTNRTPQFnY=",
    "closed-mj-assets/references/translation-zh.md": "eQ6J7/AAPs4RYMFwxef/lDew0r2CbdChi1CcK88yipU=",
    "closed-mj-assets/references/vocabulary.md": "xLuEovYTo+gGeqwtsLXkysQvK8IFx7ISwIcOdgXh1uM=",
    "drama-ip-scout/SKILL.md": "Oic2vD4hG8oppENIMehc6ZewT8sLhGElVc0ab9x+buM=",
    "gpt-3d-drama-assets/SKILL.md": "E0ebaeKFTgFVNpeyFr3UwJbUyxoUxnLh9SeZN5GBNHw=",
    "gpt-3d-drama-assets/references/character.md": "z0vZctpOcohP9osRF1OsqNorS/YIZsyqvtFPGgNeFXM=",
    "gpt-3d-drama-assets/references/scene.md": "5reaZ1XukKC36V5BbsPQINDzgT0gQ5RxL00YdyE4dxk=",
    "gpt-live-action-character-sheet/SKILL.md": "DdF7/HbYD6hgkEkP139E1E5XAvL2eGEYGx4YsQtckKc=",
    "manju-character-design/SKILL.md": "0OwRCiYvCSJuAZLqFjTYR1v8SKxTG8EWTMSV3hu6KsM=",
    "manju-character-design/assets/示例-单人卡-陈师元.txt": "wNlMSsPUAUnAYHZe2p8D2CKfuSHS7cVpc/d9RMyKLJM=",
    "manju-character-design/references/出稿规范.md": "Pft3m96hqxbU1HgxsGIrq8dClwVkUCyC5vFBEVDTC68=",
    "manju-character-design/references/已定稿人物.md": "OXaipkFCq/Y5CBe8qrMc4922eqz0Ru7cA2IZUjUnJIY=",
    "manju-character-design/references/提示词模板.md": "I6d4Ibxz05asoEgCGx73QWw7WlJ42V8y15dznT3TdsU=",
    "manju-character-design/references/设计法则.md": "yp2IsODUTl8GMbYXnzGJcSxtJtqecUs0xSQ4hVvQiok=",
    "manju-character-design/references/质检清单.md": "urrBKjfTuS14DMHR0MPJ418QpGkpjwCYhD3t4xiVVbk=",
    "manju-character-design/references/项目设定总表.md": "SRgBtpF4lRKGZTccxmFsFkfF+Bk7exh7dncaWAUgzW4=",
    "minimax-drama-prompt/SKILL.md": "hhixnNQH5663Fsk+0YS+weJQtkLVz/pKJ2KUuX1RsnY=",
    "minimax-drama-prompt/agent-skill.json": "g0WsxNhn776uNow8w9WtXzgwJLmgD3/PPttE6nHBmCE=",
    "minimax-drama-prompt/agents/openai.yaml": "AkRtmsffs24CglIG0dLgq/Gu4eZdu73b/0FnGxCcqDs=",
    "minimax-drama-prompt/references/approved-format-example.md": "2hqDFCQCMPWQTpCj9pksAlprsTc0kOSiBEpcUd5mkTA=",
    "minimax-drama-prompt/references/plan-reading.md": "7vQVQrGWKNfoFHjDzGIHZsXkYgIlSFwprWmFIhylScA=",
    "minimax-drama-prompt/references/prompt-contract.md": "vkegtfemNqoeosXtLqcowAgXmZBgp+Yn4qPbEVLR5lU=",
    "minimax-drama-prompt/references/script-asset-workflow.md": "30MNsrU3dbiZsUuHlebpnweUwu/zhY3TlFbibV+bxeA=",
    "minimax-drama-prompt/references/single-image-flow.md": "MhOrkro1me6u7TCkh/CQstKj7ZtZoohyTCd+eZkn2hA=",
    "minimax-drama-prompt/scripts/count_dialogue_budget.py": "UJ2AycqopSWNeZ2y4f7zMzvy+Kb56RdnfUo+JnvpArI=",
    "minimax-drama-prompt/scripts/validate_prompt_contract.py": "9Y+FOwbNpEtDmmBoT/z2NtcVKJCYUKQV/UEov4ssuKw=",
    "minimax-fight-assets/SKILL.md": "PUExiLJoyTj766gVpIIhGsCtXyfELliOL09+sBa+gYY=",
    "novel-to-script/SKILL.md": "il17ML86RM+Z1UwLRdU/vEd6P5b0FnwxumfdjCECqhw=",
    "novel-to-script/agent-skill.json": "2Ps5lvcMn4UzRuaQuDHWQhH2arY1sNBwOtkl5JrsIBE=",
    "novel-to-script/references/hooks.md": "gGuUE1pulF/BWwgThzg8C9h7AbCwJjoqGj5gUYQp1Rk=",
    "script-normalize/SKILL.md": "cZB7stlTKyDs93QH2Xq94XLj83aechn1Bbgi8bi+xik=",
    "script-normalize/agent-skill.json": "bf8bn0ebJaLVkUfTpgYfoM5l6wT7jqr5Ugfs3l736ZY=",
    "shared-assets/SKILL.md": "qc3wtFJi58Ds0M4vQJUJLU55yFcF9FAKrr71d5nYxFs=",
    "studio-assets-3d/SKILL.md": "hhv/9lZN2YejKbsmMuR04Wn8Nvv85HSbn3J2U30FaH0=",
    "studio-character-assets/SKILL.md": "gDtojY3DCs7Dri+eNeZgbzSHZ6qoX+6x0PRmEPB2mcE=",
    "studio-scene-assets/SKILL.md": "nHOfEdrmO58UzapIFBlBP2OJUDVMuI3MYqoCIkkZCnc=",
};

function files(dir) {
    return fs.readdirSync(dir, { recursive: true })
        .filter(name => fs.statSync(path.join(dir, name)).isFile())
        .map(name => name.split(path.sep).join('/')).sort();
}

function report(t, issues, warning = false) {
    for (const item of issues) t.diagnostic((warning ? '警告 ' : '红灯 ') + item);
    if (!warning && issues.length) assert.fail('发现 ' + issues.length + ' 项偏差，详见逐项诊断');
}

test('1 / 3.0.9 的 63 份模板逐字节冻结', t => {
    const keys = Object.keys(manifest).sort();
    assert.equal(keys.length, 63);
    if (reference) assert.deepEqual(files(reference), keys, '3.0.9 明文文件集不符');
    const actual = new Set(files(pack));
    actual.delete('README.md'); // 画布的根目录说明，不是第 64 份 Skill。
    const issues = [];
    let eol = 0, equal = 0;
    for (const name of keys) {
        const expected = reference && Buffer.from(brand(read(path.join(reference, name))));
        if (expected && digest(expected) !== manifest[name]) issues.push('明文基线已漂移 ' + name);
        if (!actual.delete(name)) {
            issues.push('缺文件 ' + name);
            continue;
        }
        const bytes = fs.readFileSync(path.join(pack, name));
        if (digest(bytes) === manifest[name] && (!expected || bytes.equals(expected))) {
            equal++;
            continue;
        }
        // 换行归一化只用于标注失败原因，不能把不相同的字节判为通过。
        if (digest(lf(bytes.toString()).replaceAll('\n', '\r\n')) === manifest[name]) {
            eol++;
            issues.push('仅换行不同 ' + name);
        } else {
            issues.push('内容不同 ' + name);
        }
    }
    for (const name of actual) issues.push('未登记 ' + name);
    t.diagnostic('字节一致 ' + equal + '/63，仅换行 ' + eol + '，其余不一致或缺失 ' + (63 - equal - eol));
    report(t, issues);
});

const engineFiles = files(engines).filter(f => f.endsWith('.js'));
const sources = new Map(engineFiles.map(f => [f, lf(read(path.join(engines, f)))]));
const studio = lf(read(path.join(js, 'drama-studio.js')));

function sandbox() {
    const context = vm.createContext({ window: {} }); // 不提供 fetch、require 或任何平台配置
    const order = ['aifisher-core.js', 'engine-skills.js', 'engine-script.js', 'engine-bible.js',
        'engine-plan.js', 'engine-cast-continuity.js', 'engine-asset-prompt.js', 'engine-video-prompt.js'];
    for (const file of order) vm.runInContext(sources.get(file), context, { filename: file });
    const engine = context.window.DramaEngine;
    const loaded = [];
    engine.skillLoader = async name => {
        assert.ok(Object.hasOwn(manifest, name), '越界加载 ' + name);
        loaded.push(name);
        return read(path.join(pack, name));
    };
    return { engine, loaded };
}

const drama = 'minimax-drama-prompt/';
const plan = drama + 'references/plan-reading.md';
const shared = 'shared-assets/SKILL.md';
const section3 = '## 3. 划分 10–15 秒单元：先装满，再切分';
const live = '真人写实', cartoon = '3D 漫剧';
const gpt = { imageRoute: 'gpt-image' };
const assetRoutes = [
    ['写实人物', 'character', live, { comfySingleStage: true }, 2824, ['studio-character-assets/SKILL.md']],
    ['GPT 写实人物', 'character', live, gpt, 2030, ['gpt-live-action-character-sheet/SKILL.md']],
    ['写实场景', 'scene', live, {}, 4420, ['studio-scene-assets/SKILL.md']],
    ['写实物品', 'prop', live, {}, 11861, [plan, shared]],
    ['3D 人物', 'character', cartoon, {}, 8015, ['manju-character-design/SKILL.md',
        ...['出稿规范', '设计法则', '提示词模板', '质检清单'].map(n => 'manju-character-design/references/' + n + '.md')]],
    ['GPT 3D 人物', 'character', cartoon, gpt, 4912, ['gpt-3d-drama-assets/SKILL.md', 'gpt-3d-drama-assets/references/character.md']],
    ['GPT 3D 场景', 'scene', cartoon, gpt, 1942, ['gpt-3d-drama-assets/SKILL.md', 'gpt-3d-drama-assets/references/scene.md']],
    ['仙宫 3D 场景', 'scene', cartoon, { useXianGong3dScene: true }, 39386, ['studio-assets-3d/SKILL.md']],
    ['3D 物品', 'prop', cartoon, {}, 5350, [plan]],
];

test('2 / 读取器的文件分配、章节标题与字数下限', async t => {
    // 长度以 LF、去 YAML 头后的 JS 字符串计，包含读取器的拼接文字。视频按方案和 1e341ae^ 的完整组合。
    const routes = [
        ['资产总表', s => s.getBibleInstructions(), 11861, [plan, shared]],
        ['拆段默认', s => s.getPlanInstructions('drama'), 5350, [plan]],
        ['正式拆段', s => s.getPlanInstructions('drama', { segmentsOnly: true }), 5350, [plan]],
        ['视频编排', s => s.getVideoPromptInstructions('drama'), 28520, [
            drama + 'SKILL.md', plan, drama + 'references/prompt-contract.md',
            drama + 'references/approved-format-example.md', shared]],
        ...assetRoutes.map(([name, kind, style, options, min, docs]) =>
            [name, s => s.getAssetPromptInstructions(kind, style, options), min, docs]),
    ];
    const issues = [];
    for (const [name, run, min, docs] of routes) {
        const { engine, loaded } = sandbox();
        try {
            const text = lf(await run(engine.skills));
            const headings = docs.flatMap(file => {
                const body = reference ? brand(read(path.join(reference, file))) : read(path.join(pack, file));
                return lf(body).match(/^#{1,3} .+$/gm) || [];
            });
            const lines = new Set(text.split('\n'));
            const planOnly = docs.length === 1 && docs[0] === plan;
            const missing = [...new Set(headings)].filter(h => !lines.has(h) &&
                !(planOnly && h === '## 2. 人物与场景资产'));
            const absent = docs.filter(f => !loaded.includes(f));
            const extra = loaded.filter(f => !docs.includes(f));
            t.diagnostic(name + ' ' + text.length + '/' + min);
            if (text.length < min || missing.length || absent.length || extra.length) {
                issues.push([name + ' ' + text.length + '/' + min, absent.length && '缺文件 ' + absent.join('、'),
                    extra.length && '多载入 ' + extra.join('、'), missing.length && '缺标题 ' + missing.join(' / ')].filter(Boolean).join('，'));
            }
        } catch (err) {
            issues.push(name + ' 读取失败 ' + err.message);
        }
    }
    report(t, issues);
});

// 只拦截引擎真正准备交给 llm 的首包。不给模型回包，也不加载工作台 UI 或用户项目。
async function capture(name, invoke, style = live, options = {}) {
    const { engine } = sandbox();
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
    const llm = async (system, user) => {
        calls.push({ name, system, user });
        throw stop;
    };
    try {
        await invoke(engine, { llm, episode, project, assets, segment, segments: episode.segments,
            scriptText: script, novelText: novel, ...options });
    } catch (err) {
        if (err !== stop) throw err;
    }
    // 旧绑定函数捕获了中止异常，也必须确认确实已抵达调用边界。
    assert.equal(calls.length, 1, name + ' 未准确截获一次请求');
    const call = calls[0];
    assert.ok(call.system?.trim() && call.user?.trim(), name + ' 请求为空');
    return call;
}

function episodeCuts(engine, ctx) {
    // 仅执行分集函数，不运行 drama-studio.js 的页面初始化。
    const functions = ['novelOutlineVolumes', 'episodeCuts'].map(name => {
        const found = studio.match(new RegExp('^(?:async )?function ' + name + '\\([^]*?^\\}', 'm'));
        assert.ok(found, '缺少分集入口 ' + name);
        return found[0];
    });
    return vm.runInNewContext(functions.join('\n') + '\nepisodeCuts(source, title)', {
        requireCleanEngine: () => engine, llm: ctx.llm, planning: null, source: ctx.novelText, title: ctx.project.title,
    });
}

const stages = [
    ['分集', episodeCuts],
    ['改编', (e, c) => e.script.adaptEpisodeScript({ ...c, kind: '小说' })],
    ['整理', (e, c) => e.script.adaptEpisodeScript({ ...c, kind: '剧本', outlineEntry: { originalSource: c.scriptText } })],
    ['精修', (e, c) => e.script.tightenEpisodeScript({ ...c, script: c.scriptText.repeat(6) })],
    ['写实提取', (e, c) => e.bible.buildOrMergeProjectBible(c)],
    ['3D 提取', (e, c) => e.bible.buildOrMergeProjectBible(c), cartoon],
    ['GPT 3D 提取', (e, c) => e.bible.buildOrMergeProjectBible(c), cartoon, gpt],
    ['正式拆段', (e, c) => e.plan.planEpisodeAndAssets(c)],
    ['绑定', (e, c) => e.plan.bindEpisodeSegmentsPass(c)],
    ['重新识别', (e, c) => e.plan.reextractEpisodeAssets(c)],
    ['视频编排', (e, c) => e.videoPrompt.composeSegmentVideoPrompt(c)],
    ...assetRoutes.map(([name, kind, style, options]) => [name, (e, c) =>
        e.assetPrompt.buildAssetImagePrompt({ ...c, asset: c.assets.find(a => a.kind === kind) }), style, options]),
];

const requests = await Promise.allSettled(stages.map(args => capture(...args)));
const calls = requests.filter(r => r.status === 'fulfilled').map(r => r.value);
const code = [...sources, ['drama-studio.js', studio]];
const legacyName = /drama-[\w-]+-rules\.md/;

test('3 / 正式拆段独占划分逻辑，旧规则不得进入请求', t => {
    const issues = [];
    requests.forEach((r, i) => {
        if (r.status === 'rejected') issues.push(stages[i][0] + ' 截获失败 ' + r.reason.message);
    });
    const legacy = fs.readdirSync(root).filter(f => legacyName.test(f)).map(file => {
        const lines = lf(read(path.join(root, file))).trim().split('\n');
        return { file, title: lines[0], intro: lines.find(l => l.length >= 40) };
    });
    for (const [file, source] of code) {
        source.split('\n').forEach((line, i) => {
            if (!line.trim().startsWith('//') && legacyName.test(line)) issues.push(file + ':' + (i+1) + ' 引用了旧规则');
        });
    }
    // 区分原始读取层和请求层（3.0.9 studioDramaReference）。剥掉标题但留下正文也要报警。
    const chapter = lf(read(path.join(reference || pack, plan))).match(/^## 3\. [\s\S]*?(?=^## 4\. )/m);
    assert.ok(chapter?.[0].startsWith(section3), '未找到拆段第 3 节原文');
    const markers = [section3, '### 装段顺序', '先标记硬边界，遇到就在前一行收段', '### 仪式段例外'];
    for (const { name, system, user } of calls) {
        const both = system + '\n' + user;
        if (name === '正式拆段') {
            if (!lf(system).includes(brand(chapter[0].trim()))) issues.push(name + ' 缺少完整第 3 节');
        } else if (markers.some(h => both.includes(h))) {
            issues.push(name + ' 误收拆段第 3 节');
        }
        if (legacyName.test(both)) issues.push(name + ' 请求包含旧规则路径');
        for (const { file, title, intro } of legacy) {
            if (both.includes(title) || (intro && both.includes(intro))) issues.push(name + ' 混入 ' + file);
        }
    }
    t.diagnostic('离线截获 ' + calls.length + '/' + stages.length + ' 个首包，核对旧规则 ' + legacy.length + ' 份');
    report(t, issues);
});

// 方案列明的 7 个字段检查到任意层级。其余键以 12-26 留档的外壳 (b7a15b7)
// 和 3.0.9 整理规则作差异筛查。差集是待核项，不凭旧画布代码断言模板禁止。
const fields = ['inventory', 'assetLinks', 'evidence', 'sceneUse', 'movementEvidence', 'missingLook', 'voiceChoices'];
const forbidden = new RegExp('\\b(?:' + fields.join('|') + ')\\b', 'g');
const userKeys = {
    分集: 'title volume range chapters chaptersAreBlocks target previous recentHookTypes lines',
    改编: 'title episode previousScript reference',
    整理: 'title episode places previousScript',
    精修: 'title episode previousScript',
    提取: 'title videoRatio episode characterNotes otherEpisodes existingAssets missingSceneSegments',
    正式拆段: 'title lines estimate shotList assets',
    绑定: 'operation episodeId episodeTitle episodeScript segments assets',
    重新识别: 'episodeTitle style projectBible existingAssets otherEpisodes segments',
    视频编排: 'sourceScript ratio assets episodes segments reservedIds requestedSegmentIds requiredDialogue requiredSoundLines neighbours scenePhotoLayouts holdFinalFrame',
    生图词: 'title ratio target others episodes characterNotes',
};
const contractKeys = new Set((
    'action assetIds assets bindings blocking casting character characterId characterIds characters complexion contrast ' +
    'description dialogue drop duration endLine endState englishName episodes faceShape gender hook hookLine hookType id irises ' +
    'kind makeup name payoff primarySceneId profile prompt propIds questions reason removed ritual scene sceneId sceneIds script ' +
    'segmentId segments shots skippable startLine storyboard styling summary text title voice voiceover ' +
    'scenes place time side cast lines type speaker'
).split(' '));

test('4 / 自造字段、未登记的契约键和旧硬编码名单', t => {
    const hits = new Map();
    function flag(key, where) {
        if (!hits.has(key)) hits.set(key, new Set());
        hits.get(key).add(where);
    }
    for (const { name, system, user } of calls) {
        for (const field of system.match(forbidden) || []) flag(field, name + '.system');
        const payload = JSON.parse(user.slice(user.indexOf('{')));
        function walk(value) {
            if (!value || typeof value !== 'object') return;
            for (const [key, child] of Object.entries(value)) {
                if (fields.includes(key)) flag(key, name + '.user');
                walk(child);
            }
        }
        walk(payload);
        const stage = name.endsWith('提取') ? '提取' : Object.hasOwn(userKeys, name) ? name : '生图词';
        const allowed = userKeys[stage].split(' ');
        for (const key of Object.keys(payload)) {
            if (!allowed.includes(key) && !fields.includes(key)) flag('user 顶层待核 ' + key, name);
        }
    }
    const rules = sandbox().engine.skills.RUNTIME_RULES;
    for (const [name, rule] of Object.entries(rules)) {
        const value = typeof rule === 'string' ? rule : JSON.stringify(rule);
        for (const field of value.match(forbidden) || []) flag(field, name);
        for (const [, key] of value.matchAll(/"([a-zA-Z_]\w*)"\s*:/g)) {
            if (!contractKeys.has(key) && !fields.includes(key)) flag('契约键待核 ' + name, key);
        }
    }
    // 补查首包可能未触发的条件分支、对象简写和拼接契约。普通局部变量 evidence 不算请求键。
    for (const [file, source] of code) {
        source.split('\n').forEach((line, i) => {
            if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) return;
            const where = file + ':' + (i+1);
            for (const match of line.matchAll(forbidden)) {
                const key = match[0];
                const before = line.slice(0, match.index), after = line.slice(match.index + key.length);
                const property = /(?:^|[{,])\s*["']?$/.test(before) && /^["']?\s*:/.test(after);
                const shorthand = /{\s*$/.test(before) && /^\s*[,}]/.test(after) && !/=>/.test(after);
                const contract = /['"].*[\u4e00-\u9fff].*[\s。；，]$/.test(before);
                if (file === 'engine-skills.js' || property || shorthand || contract || key === 'inventory') flag(key, where);
            }
            // 只查代码中的枚举及物件特判，不能误伤模板示例、画外声或通用屏幕文字保真。
            if (/(?:手机|钱包|棉被|燕麦片|银行卡)(?:\||['"]\s*[,\]])/.test(line) && !/屏幕|听筒/.test(line))
                flag('普通物件名单', where);
            if (/(?:村民|群众|服务员|医生|保安|老板|总裁)(?:\||['"]\s*,)/.test(line) && !/\.dialogueText\.match\(/.test(line))
                flag('群众或职务名单', where);
            if (/matchAll\(|new RegExp\(|\/[^/]*(?:名片|邮件|验收单)[^/]*\/[giu]*\.test\(/.test(line)) {
                for (const item of line.match(/名片|邮件|验收单/g) || []) flag(item + '特判', where);
            }
        });
    }
    const strict = STRICT_FIELDS || process.env.DRAMA_FREEZE_STRICT === '1';
    t.diagnostic((strict ? '强拦截' : '仅警告') + '，共 ' + hits.size + ' 组');
    report(t, Array.from(hits, ([key, locations]) => key + ' → ' + [...locations].join('、')), !strict);
});
