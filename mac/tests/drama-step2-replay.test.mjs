// 第 2 步离线门禁。原档只读，不把项目资料、图像或模型回包放进程序仓库。
// DRAMA_FENG_REPLAY_DIR 指向同批的改编、请求005、返回005 所在目录。
// DRAMA_SERIES_EXPORT_DIR 指向含提取清单、剧本、图片提示词、视频提示词的修订 551 导出。
// DRAMA_BEATS_REPLAY_DIR 指向 1656 批次的资产项目、请求与返回 005/006。缺原档直接失败。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {projection} from './helpers/exit-plan.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
const feng = process.env.DRAMA_FENG_REPLAY_DIR || path.join(root, 'output', '短剧交付',
    '凤面倾城_第002章_GPT独立实测_20261227_2246', '发布版全章复测');
const series = process.env.DRAMA_SERIES_EXPORT_DIR || path.join(root, '..', '被攻略的竟是我自己_第001-011章_提示词');
const beats = process.env.DRAMA_BEATS_REPLAY_DIR || path.join(root, 'output', '短剧交付',
    '凤面倾城_第002章_双机合并版独立验收_20261227_1656');

function requireArchive(folder, variable, files) {
    for (const file of files)
        assert.ok(fs.existsSync(path.join(folder, file)), '缺原档 ' + file + '，请设置 ' + variable + '，本项未通过');
}

function engine() {
    const context = vm.createContext({});
    for (const name of ['aifisher-core', 'engine-skills', 'engine-script', 'engine-plan',
        'engine-bible', 'engine-cast-continuity', 'engine-asset-prompt']) {
        const file = path.join(root, 'static/js/drama-engine', name + '.js');
        vm.runInContext(read(file), context, {filename: name});
    }
    const e = context.DramaEngine;
    e.skillLoader = async name => read(path.join(root, 'static/drama-skills', name));
    return e;
}

const newCard = () => {
    let n = 0;
    return row => ({ ...row, id: 'card-' + (++n), versions: [] });
};

function input(system, user) {
    assert.ok(system.trim() && user.includes('{'));
    const fields = (system + '\n' + user).match(/\b(?:inventory|assetLinks|evidence|sceneUse|movementEvidence|missingLook|voiceChoices)\b/gu);
    assert.deepEqual([...new Set(fields)], [], '离线请求含第 2 步违禁字段');
    return JSON.parse(user.slice(user.indexOf('{')));
}

test('凤面倾城 · 以真实 005 请求对应的剧本重放原包，15 景无附加字段，重入沿用原卡', async t => {
    requireArchive(feng, 'DRAMA_FENG_REPLAY_DIR', ['改编.json', '请求005.json', '返回005.txt']);
    const {bible} = engine(), newAsset = newCard();
    const file = path.join(feng, '返回005.txt');
    assert.equal(sha(file), 'af2f29478d331a16fc98f0759277adfcd3a4edb9228a1e49ab77ef4442feaef2');
    const raw = JSON.parse(read(file));
    const scenes = raw.assets.filter(a => a.kind === 'scene');
    assert.equal(scenes.length, 15);
    assert.ok(scenes.every(a => !Object.hasOwn(a, 'inventory')));
    const project = JSON.parse(read(path.join(feng, '改编.json')));
    const episode = project.episodes[0];
    const {message} = JSON.parse(read(path.join(feng, '请求005.json')));
    const start = message.lastIndexOf('请提取这一集的资产');
    assert.ok(start >= 0);
    const original = JSON.parse(message.slice(message.indexOf('{', start)));
    assert.equal(original.episode.script, episode.adaptedScript);
    assert.equal(episode.adaptedScript.length, 4263);
    let ids;
    for (let i = 0; i < 2; i++) {
        let calls = 0;
        const result = await bible.buildOrMergeProjectBible({project, episode, newAsset, llm: async (system, user) => {
            assert.equal(++calls, 1);
            const data = input(system, user);
            assert.deepEqual(data.episode, original.episode);
            assert.equal(data.existingAssets.length, i ? 35 : 0);
            if (i) {
                for (const scene of scenes) {
                    const reused = data.existingAssets.find(a => a.kind === 'scene' && a.name === scene.name);
                    assert.ok(reused?.description.includes(scene.description), '重入时应传递原场景描述');
                }
            }
            return structuredClone(raw);
        }});
        assert.equal(calls, 1);
        assert.equal(result.assets.length, 35);
        const next = copy(result.assets.map(a => [a.kind, a.name, a.id]));
        if (ids) assert.deepEqual(next, ids);
        ids = next;
        Object.assign(project, copy({assets: result.assets, bible: result.bible}));
    }
    assert.equal(project.bible.scenes.length, 15);
    const synthesized = project.bible.scenes.filter(a => Object.hasOwn(a, 'inventory')).length;
    t.diagnostic('真实原包 35 项，场景 15，重入无额外建卡，总表补写 inventory 数量 ' + synthesized);
    assert.equal(synthesized, 0);
});

function exportCards() {
    const cards = new Map();
    for (const [kind, folder] of [['scene', '场景图'], ['prop', '物品图']]) {
        const directory = path.join(series, '图片提示词', folder);
        for (const file of fs.readdirSync(directory).filter(f => f.endsWith('.txt'))) {
            const name = file.replace(/^\d+_/u, '').slice(0, -4);
            const image = path.join('图片', folder, file.replace(/\.txt$/u, '.png'));
            assert.ok(fs.statSync(path.join(series, image)).size > 0);
            cards.set(kind + ':' + name, {image, kind, name, prompt: read(path.join(directory, file)).trim()});
        }
    }
    return cards;
}

// 原导出没有首轮模型 JSON。仅取原图卡及各段 Subject 的实际景物引用，不臆造绑定或额外字段。
function exportEpisode(i) {
    const id = '第' + i + '集';
    const scripts = path.join(series, '剧本', '当前剧本');
    const script = fs.readdirSync(scripts).find(f => f.startsWith(id + ' ') && f.endsWith('.txt'));
    const dir = path.join(series, '视频提示词', id);
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.txt')).sort((a,b) => a.localeCompare(b, 'zh', {numeric:true}));
    const refs = files.map(f => Array.from(read(path.join(dir, f)).matchAll(/^<Subject ?\d+>是(.+?)(场景|道具)。/gmu),
        ([, name, type]) => (type === '场景' ? 'scene:' : 'prop:') + name));
    return {episode: {id, title: script.slice(0, -4), adaptedScript: read(path.join(scripts, script)).trim()}, refs};
}

const cardKey = a => a.kind + ':' + a.name;
const savedCard = ({id, adopted, versions, name, kind}) => copy({id, adopted, versions, name, kind});

test('被攻略 · 修订 551 前八集导出，逐集重载后检查 50 段的 65 处景物引用与单集重识别保护', async t => {
    requireArchive(series, 'DRAMA_SERIES_EXPORT_DIR', ['提取清单.md', '剧本/当前剧本', '视频提示词', '图片提示词', '图片']);
    const {bible, plan} = engine(), newAsset = newCard();
    const manifest = read(path.join(series, '提取清单.md'));
    assert.match(manifest, /revision 551\b/u);
    const cards = exportCards(), saved = new Map();
    let project = {assets: [], episodes: [], style: '真人写实'};
    let total = 0, links = 0, reused = 0, kept = 0;
    for (let i = 1; i <= 8; i++) {
        const {episode, refs} = exportEpisode(i);
        const requested = refs.flat();
        links += requested.length;
        reused += requested.filter(key => saved.has(key)).length;
        total += refs.length;
        const oldScripts = project.episodes.map(({title, adaptedScript}) => ({title, script: adaptedScript}));
        project.episodes.push(episode);
        // 用导出中当集所有景物（含重复出现的旧卡）检验去重，不事先剔除跨集引用。
        const rows = Array.from(new Set(requested), key => {
            const {name, kind, prompt} = cards.get(key);
            return {name, kind, prompt};
        });
        let calls = 0;
        const result = await bible.buildOrMergeProjectBible({project, episode, newAsset, llm: async (system, user) => {
            assert.equal(++calls, 1);
            const data = input(system, user);
            assert.equal(data.episode.script, episode.adaptedScript);
            assert.deepEqual(data.otherEpisodes, oldScripts);
            assert.deepEqual(data.existingAssets.map(a => a.id).sort(), [...saved.values()].map(a => a.id).sort());
            return {assets: rows};
        }});
        assert.equal(calls, 1);
        project.assets = result.assets;
        project.bible = result.bible;
        for (const asset of project.assets) {
            const key = cardKey(asset);
            if (saved.has(key)) {
                assert.deepEqual(savedCard(asset), saved.get(key));
                kept++;
            } else {
                assert.ok(requested.includes(key), '不可根据场头另造卡');
                // 版本编号仅为内存里的项目状态，路径直接取自本次导出的成图。
                const url = cards.get(key).image;
                asset.versions = [{id: asset.id + '-v1', url}];
                asset.adopted = asset.versions[0].id;
                saved.set(key, savedCard(asset));
            }
        }
        assert.equal(project.assets.length, saved.size);
        episode.segments = refs.map((keys, j) => {
            const ids = keys.map(key => {
                const matches = project.assets.filter(a => cardKey(a) === key);
                assert.equal(matches.length, 1);
                assert.equal(matches[0].id, saved.get(key).id);
                return matches[0].id;
            });
            return {id: i + '-' + j, assets: ids, sceneId: ids[keys.findIndex(k => k.startsWith('scene:'))]};
        });
        project = copy(project);
    }
    const scenes = project.assets.filter(a => a.kind === 'scene').length;
    assert.deepEqual([total, links, reused, scenes, project.assets.length - scenes, kept], [50, 65, 14, 18, 4, 79]);
    t.diagnostic('8 集 50 段 18 景 4 物，65 处引用含跨集 14 处，保留旧卡与采用版 79 次');

    // 故障注入。剥离往集采用图保护，向合同允许的 drop 提交全部卡。
    // 本集独用三卡分别为未锁定、已采用、显式不用图，防止全忽略 drop 导致假通过。
    const episode = project.episodes.at(-1);
    const past = new Set(project.episodes.slice(0, -1).flatMap(ep => ep.segments.flatMap(seg => seg.assets)));
    const current = new Set(episode.segments.flatMap(seg => seg.assets));
    const shared = [...current].find(id => past.has(id));
    const [exclusive, adopted, text] = [...current].filter(id => !past.has(id));
    assert.ok(shared && exclusive && adopted && text);
    for (const a of project.assets) {
        if (a.id === adopted) continue;
        if (a.id === text) a.referenceMode = 'text';
        a.adopted = '';
        a.versions = [];
    }
    const rescan = [];
    const result = await plan.reextractEpisodeAssets({project, episode, newAsset, llm: async (system, user) => {
        rescan.push([system, user]);
        assert.equal(rescan.length, 1);
        return {assets: [], drop: project.assets.map(a => a.id), questions: []};
    }});
    assert.equal(rescan.length, 1);
    assert.deepEqual(copy(result.droppedAssetIds), [exclusive]);
    for (const id of past) assert.ok(result.assets.some(a => a.id === id));
    assert.ok(result.segments.every(s => !s.assets.includes(exclusive) && s.sceneId !== exclusive));
    const keptImage = result.assets.find(a => a.id === adopted);
    assert.deepEqual(savedCard(keptImage), saved.get(cardKey(keptImage)));
    assert.equal(result.assets.find(a => a.id === text)?.referenceMode, 'text');
    t.diagnostic('重识别故障注入，保护往集引用 ' + past.size + ' 张、已采用和明确不用图各 1 张，本集未锁定卡按指定删除 1 张');
    const data = input(...rescan[0]);
    assert.equal(data.existingAssets.length, 22);
    assert.equal(data.otherEpisodes.length, 7);
});

test('1656 批次 · 19 个原始提案按原版估时得到 23 拍后送绑定，旧 18 条绑定仅按其原请求独立回放', async t => {
    requireArchive(beats, 'DRAMA_BEATS_REPLAY_DIR', ['资产.json', '请求005.json', '请求006.json', '返回005.txt', '返回006.txt']);
    const archive = file => JSON.parse(read(path.join(beats, file)));
    const request = file => {
        const {message} = archive(file);
        return JSON.parse(message.slice(message.indexOf('{')));
    };
    const {plan} = engine(), project = archive('资产.json'), episode = project.episodes[0];
    const proposed = archive('返回005.txt'), original = request('请求005.json'), historical = request('请求006.json');
    assert.equal(sha(path.join(beats, '返回005.txt')), 'dc16d9ddc44264b51449cda7807581dbe3a0be6efe6754fbd22676270e2610c6');
    assert.equal(sha(path.join(beats, '返回006.txt')), 'abf10ed02123ba41e4dbb7acaa30d67ca364af305800e355ba6f406623d8187d');
    assert.equal(original.lines.length, 101);
    assert.equal(proposed.segments.length, 19);
    assert.equal(historical.segments.length, 18);
    const slices = proposed.segments.map(s => original.lines.slice(s.startLine - 1, s.endLine).map(l => l.text).join('\n\n'));
    assert.deepEqual(historical.segments.map(s => s.sourceText),
        [...slices.slice(0, 6), slices.slice(6, 8).join('\n\n'), ...slices.slice(8)]);

    // 重切的 23 拍与历史的 18 条绑定不相配，在新绑定请求到达时立即停止，不改编号或补造回包。
    const stopped = Object.assign(new Error('已截获绑定请求'), {name: 'AbortError'});
    let serial = 0, first, binding;
    await assert.rejects(plan.planEpisodeAndAssets({
        episode, project, uid: () => 'beat-' + (++serial), newAsset: newCard(),
        llm: async (system, user) => {
            const data = input(system, user);
            if (!first) {
                first = data;
                return structuredClone(proposed);
            }
            binding = data;
            throw stopped;
        },
    }), error => error === stopped);
    assert.deepEqual(first.lines, original.lines);
    const catalog = data => data.assets.map(({id, kind, name}) => [id, kind, name]);
    assert.deepEqual(catalog(first), catalog(original));
    assert.equal(binding.operation, 'bind-segment-assets');
    assert.equal(binding.episodeScript, historical.episodeScript);
    const ref=projection(read(process.env.AIFISHER_309_SERVER ||
        'F:/AIFISHER最新安装包/AIFISHER/versions/3.0.9/app/server/index.js'));
    const ep={id:episode.id,title:episode.title,script:episode.adaptedScript};
    let n=0;
    ref.UC=()=>String(++n);
    const projected=ref.pj({episodes:[ep],assets:original.assets,segments:[]},
        {operation:'segments',episodeId:ep.id},read(path.join(beats,'返回005.txt')),{divisionBeats:new Map()});
    assert.deepEqual(binding.segments.map(s=>s.sourceText),Array.from(projected.segments,s=>s.sourceText));
    assert.equal(new Set(binding.segments.map(s=>s.id)).size,23);
    t.diagnostic('原文 101 行、25 项资产。19 个原始提案经 3.0.9 计时切出 23 拍，旧请求含 18 拍，新请求未派发');

    // 仅按历史的 18 拍输入原版 SCe 和 bCe。按当前署名补回必需说话人时，
    // 第 3 拍超过 6 项。逐字验证同一拒绝，不能把旧版结果冒充新出口。
    const prior={episodes:[ep],assets:historical.assets,segments:historical.segments.map(s=>({
        ...s,episodeId:ep.id,assetIds:s.candidateAssetIds,
    }))};
    const expected=JSON.parse(ref.SCe(prior,ep.id)[1].content);
    const segments = historical.segments.map(s => ({
        id: s.id, title: s.title, source: s.sourceText, assets: s.candidateAssetIds,
        dialogue: s.requiredCharacterIds.map(characterId => ({characterId})),
    }));
    const response = archive('返回006.txt');
    const before=copy(segments);
    let message;
    assert.throws(()=>ref.bCe(prior,ep.id,response),error=>{
        message=error.message;
        return error.code==='DRAMA_STUDIO_PLAN_INVALID' && /7 个引用/.test(message);
    });
    let calls=0;
    await assert.rejects(plan.bindEpisodeSegmentsPass({
        episode, project, assets: project.assets, segments, requireBindings: true,
        llm: async (system, user) => {
            if (calls++) {
                assert.ok(user.includes(message),'返修须携带原版拒绝原因');
                return structuredClone(response);
            }
            const data = input(system, user);
            assert.deepEqual(data.segments,expected.segments);
            assert.deepEqual(catalog(data),catalog(historical));
            return structuredClone(response);
        },
    }),{message});
    assert.equal(calls,2);
    assert.deepEqual(segments,before);
    assert.throws(()=>plan.applyStudioSegmentBindings(response,segments,project.assets),{message});
    const changed=response.bindings.filter(row=>{
        const ids=[row.primarySceneId,...row.sceneIds,...row.characterIds,...row.propIds].filter(Boolean).sort();
        const previous=historical.segments.find(s=>s.id===row.segmentId);
        return ids.join()!==[...previous.candidateAssetIds].sort().join();
    });
    assert.equal(changed.length,6);
    t.diagnostic('旧回包 18 项完整、6 项改变初选。原版与画布都因补回说话人后达到 7 项引用而拒绝旧回包。');
});

// DRAMA_STEP2_LIVE_DIR 指向本轮真实单集抓包。真实请求 004 缺 requiredCast，原包保留不改。
test('白曦的女儿 · 实跑 004–006 原样回放，正式绑定修正候选后再合段', async t => {
    const dir = process.env.DRAMA_STEP2_LIVE_DIR || path.join(root, 'output', '短剧交付', '第2步_被攻略_白曦的女儿_20261229');
    const ids = ['004','005','006'];
    requireArchive(dir, 'DRAMA_STEP2_LIVE_DIR', ids.flatMap(id=>['请求'+id+'.json','返回'+id+'.txt']));
    const file = name => path.join(dir,name);
    const fingerprints = [
        'f59346b6d1e0ba54f5988afce6b09240d47647c058075b44093f6b6946f4b177',
        'b422076bcabe8b14ec27f4af81a05d33c7a7b4722f4018e3b69d627ba4edfc54',
        '662f1bf4db375e350c1277677a94e7572f3e17f78f1c920f01acaf956de145ae',
    ];
    const requests = ids.map(id=>JSON.parse(read(file('请求'+id+'.json'))).message.split('\n\n【任务输入】\n\n'));
    const [extract,proposal,binding] = requests.map(([system,user])=>input(system,user));
    const {bible,plan,script} = engine();
    const episode = {id:binding.episodeId,title:extract.episode.title,adaptedScript:extract.episode.script,segments:[]};
    const project = {title:extract.title,ratio:extract.videoRatio,style:'真人写实',assets:[],episodes:[episode]};
    let n=0, serial=0;
    const llm = async (system,user) => {
        const i=n++, id=ids[i];
        assert.ok(id, '发生了额外请求');
        assert.equal(system,requests[i][0]);
        if (!i) {
            const {requiredCast,...rest}=input(system,user);
            assert.deepEqual(requiredCast,['颜枫','顾倾','陈夕']);
            assert.deepEqual(rest,extract);
        } else if (i===1) {
            assert.equal(user,requests[i][1], '拟拍正文必须与原始发包一致');
        } else {
            const expected=structuredClone(binding);
            for (const row of expected.segments) row.sourceText=row.sourceText.replaceAll('\n\n','\n');
            assert.deepEqual(JSON.parse(user),expected,'绑定各拍按 3.0.9 用单个换行连接');
        }
        const answer = file('返回'+id+'.txt');
        assert.equal(sha(answer),fingerprints[i]);
        return JSON.parse(read(answer));
    };
    const newAsset = row => {
        const hits = binding.assets.filter(a=>a.name===row.name && a.kind===row.kind);
        assert.equal(hits.length,1);
        return {...row,id:hits[0].id,versions:[],adopted:''};
    };
    const extracted = await bible.buildOrMergeProjectBible({episode,project,newAsset,llm});
    Object.assign(project,{assets:extracted.assets,bible:extracted.bible});
    assert.equal(project.assets.length,10);
    assert.equal(proposal.lines.length,73);
    assert.equal(binding.segments.length,9);
    const uid=()=>binding.segments[serial++].id;
    const {segments} = copy(await plan.planEpisodeAndAssets({episode,project,newAsset,uid,llm}));
    assert.deepEqual([n,serial],[3,9]);
    assert.deepEqual(segments.map(s=>[s.startLine,s.endLine,s.seconds]),
        [[1,6,6],[7,16,13],[17,25,12],[26,31,15],[32,39,15],[40,49,14],[50,59,10],[60,73,13]]);
    const compact = text=>text.replace(/\s/gu,'');
    assert.equal(compact(segments.map(s=>s.source).join('')),compact(episode.adaptedScript));
    const spoken = script.parseScriptLines(episode.adaptedScript).filter(l=>l.speaker && l.dialogueText);
    assert.equal(spoken.length,30);
    assert.deepEqual(segments.flatMap(s=>s.dialogue.map(d=>[d.speaker,d.text])),copy(spoken.map(l=>[l.speaker,l.dialogueText])));
    const last=segments.at(-1), removed=project.assets.find(a=>a.name==='白曦').id;
    assert.ok(binding.segments[7].candidateAssetIds.includes(removed));
    assert.ok(!last.assets.includes(removed));
    assert.deepEqual(last.plannedBeats.map(b=>b.sourceText),binding.segments.slice(7).map(s=>s.sourceText.replaceAll('\n\n','\n')));
    assert.deepEqual(segments.map(s=>s.sceneId),JSON.parse(read(file('返回006.txt'))).bindings
        .filter(b=>segments.some(s=>s.id===b.segmentId)).map(b=>b.primarySceneId));
    t.diagnostic('实跑 004 后补回原版 requiredCast，仅离线核对。005 正文逐字一致，006 各拍改回单换行，9 拍合为 8 段，73 行 / 30 句。');
});
