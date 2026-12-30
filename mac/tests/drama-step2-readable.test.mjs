// 第 2 步，沿用回放测试的原始请求及回包。仅在内存中检查图片输入和版本选择。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.DRAMA_FENG_REPLAY_DIR || path.join(root, 'output', '短剧交付',
    '凤面倾城_第002章_GPT独立实测_20261227_2246', '发布版全章复测');
const read = (...parts) => readFileSync(path.join(...parts), 'utf8').replace(/^\uFEFF/u, '');

function load(project) {
    const ctx = vm.createContext({projectData:project, location:{hash:''}, crypto:{randomUUID}});
    ctx.window = ctx;
    for (const name of ['aifisher-core', 'engine-skills', 'engine-script', 'engine-bible',
        'engine-plan', 'engine-cast-continuity', 'engine-asset-prompt']) {
        vm.runInContext(read(root, 'static/js/drama-engine', name+'.js'), ctx, {filename:name});
    }
    ctx.DramaEngine.skillLoader = async file => read(root, 'static/drama-skills', file);
    const source = read(root, 'static/js/drama-studio.js');
    const main = /\binit\(\);\s*\}\)\(\);\s*$/u;
    assert.match(source, main);
    return vm.runInContext(source.replace(main, `
        project = projectData;
        return {bible:DramaEngine.bible,newAsset,assetsApproved,segmentAssetsReady,
            splitPropNegativePrompt,formatAssetPrompt,evidenceKey};
    })();`), ctx);
}

test('真实提取的物品仅凭原稿和卡面保留书页文字，沿用实际选择的文字版本', async () => {
    const project = JSON.parse(read(archive,'改编.json'));
    const episode = project.episodes[0];
    const original = JSON.parse(read(archive,'返回005.txt'));
    const book = original.assets.find(a=>a.kind==='prop' && a.name==='《千机医谱》');
    assert.deepEqual(Object.keys(book).sort(), ['description','id','kind','name','prompt']);
    const text = [...episode.adaptedScript.matchAll(/写着“([^”]+)”/gu)].map(m=>m[1])
        .filter(label=>book.description.includes(label));
    assert.equal(text.length, 2);
    const studio = load(project);
    let calls = 0;
    const result = await studio.bible.buildOrMergeProjectBible({
        episode,project,newAsset:studio.newAsset,
        llm:async (system, user)=>{
            assert.equal(++calls, 1);
            assert.equal(JSON.parse(user.slice(user.indexOf('{'))).episode.script,episode.adaptedScript);
            return original;
        },
    });
    assert.equal(calls, 1);
    project.assets = result.assets;
    const prop = project.assets.find(a=>a.kind==='prop' && a.name===book.name);
    assert.ok(prop.storyEvidence.text.every(label=>episode.adaptedScript.includes(label)));
    const prompt = studio.formatAssetPrompt(prop,prop.prompt);
    const route = {providerKind:'comfyui',bind:{negative:'negative'}};
    const image = studio.splitPropNegativePrompt(prompt+'\n负面提示词：污渍',prop,route);
    for (const line of text) {
        assert.ok(prop.visibleText.includes(line) && prop.storyEvidence.text.includes(line));
        assert.ok(image.prompt.includes(line));
    }
    assert.doesNotMatch(image.negativePrompt,/\btext\b/i);
    assert.match(image.negativePrompt,/污渍/u);

    // 测试项目内的图片版本状态，不生成图片，不向模型回包增加字段。
    const seg = {assets:[prop.id],source:episode.adaptedScript};
    const scope = {confirmed:true,assetsConfirmed:true,segments:[seg]};
    prop.versions = [
        {id:'old',sourceKind:'generated',url:'/assets/old.png'},
        {id:'current',sourceKind:'generated',url:'/assets/current.png',evidenceKey:studio.evidenceKey(prop)},
    ];
    prop.adopted = 'current';
    assert.equal(studio.assetsApproved(scope),true);
    seg.versions = {[prop.id]:'old'};
    assert.equal(studio.segmentAssetsReady(scope,seg),false);
    assert.equal(prop.adopted,'current');
});

test('物件名称不强行新增证据图要求或阻塞已核实的分段', () => {
    const studio = load({assets:[]});
    const seg = {assets:[],source:'他递过一张名片，上面印着一行小字。验收单的签名栏尚空。'};
    const episode = {confirmed:true,assetsConfirmed:true,segments:[seg]};
    assert.equal(studio.assetsApproved(episode),true);
    assert.equal(studio.segmentAssetsReady(episode,seg),true);
    assert.deepEqual(seg.assets,[]);
});
