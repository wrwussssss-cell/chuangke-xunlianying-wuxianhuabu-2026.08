import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load() {
    const env = vm.createContext({window:{}});
    const loads = [];
    for (const file of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-asset-prompt','engine-bible']) {
        vm.runInContext(readFileSync(new URL('../static/js/drama-engine/' + file + '.js', import.meta.url),'utf8'),env,{filename:file});
    }
    const engine = env.window.DramaEngine;
    engine.skillLoader = path => {
        loads.push(path);
        return readFileSync(new URL('../static/drama-skills/' + path, import.meta.url),'utf8');
    };
    return {engine,loads};
}
const actor = {name:'林澈',kind:'character',gender:'女',id:'c'};
const face = {
    gender:'female', faceShape:'EA_CLEAR', contrast:'CLEAR', profile:'COOL', makeup:'GENERAL',
    irises:'dark brown', casting:'Lin Che, a 26-year-old East Asian woman and lead of a modern drama',
    styling:'Long straight black hair falls over one shoulder, held behind the ear by a small copper pin with a narrow dark enamel centre. The side part begins over her left eyebrow. A pale cotton blouse is tucked into deep blue straight-leg linen trousers. A short matching jacket hangs open with plain brass buttons. Small flat leather shoes are buckled at the sides.',
    complexion:'',
};
const look = '黑色长发轻拢耳后，脸颊细长，深棕瞳，浅灰棉衬衫，藏青亚麻长裤，黑色皮鞋，左耳铜发卡。'.repeat(5);

test('assets 按当前集、已整理的相邻剧本和可见资产发包，排除内存及媒体数据',async()=>{
    const {engine,loads} = load();
    const episode = {id:'a',title:'正篇',adaptedScript:'△林澈握着钥匙。'};
    const project = {title:'剧',ratio:'9:16',style:'真人写实',episodes:[
        {id:'b',title:'前',adaptedScript:'前文'},episode,{id:'c',title:'后',script:'后文'},
        {id:'d',title:'草稿',pendingPlan:true,script:'不应入包'}],
        assets:[{...actor,description:'人物',prompt:'已有定妆',versions:[{url:'private-media'}]},
            {id:'x',kind:'scene',name:'旧场景',archived:true}]};
    const result = await engine.bible.buildOrMergeProjectBible({project,episode,imageRoute:'comfyui',
        newAsset:spec=>({...spec,id:'new'}),llm:async (sys,user,context)=>{
            assert.equal(context,'');
            assert.ok(sys.includes(engine.skills.RUNTIME_RULES.CHAR_WRITING_LIVE));
            assert.ok(sys.includes(engine.skills.RUNTIME_RULES.SCENE_SKILL_WRAP));
            for (const rule of ['SINGLE_CHARACTER_LOCK','FLASHBACK_AND_SCREEN_SCENES']) {
                assert.equal(sys.split(engine.skills.RUNTIME_RULES[rule]).length,2);
            }
            assert.match(sys,/baseCharacter 填原名/);
            assert.doesNotMatch(sys,/同一人物只建一个人物资产/);
            assert.match(user,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/);
            const obj = JSON.parse(user.slice(user.indexOf('{')));
            assert.deepEqual(obj, {title:'剧',videoRatio:'9:16',episode:{title:'正篇',script:episode.adaptedScript},
                otherEpisodes:[{title:'前',script:'前文'},{title:'后',script:'后文'}],
                existingAssets:[{id:'c',kind:'character',name:'林澈',description:'人物'}]});
            return {assets:[],questions:[]};
        }});
    assert.ok(loads.includes('shared-assets/SKILL.md'));
    assert.equal(result.assets[0].prompt,'已有定妆');
});

test('跨集剧本只取整集，按距离优先并按集序恢复，同距优先后集',()=>{
    const {engine} = load();
    const episodes = [10,20000,1,10000,2].map((n,i)=>({id:String(i),title:String(i),adaptedScript:'文'.repeat(n)}));
    const collect = () => Array.from(engine.bible.otherEpisodeScripts({episodes},episodes[2]),a=>a.title);
    assert.deepEqual(collect(),['1','3']);
    episodes[1].adaptedScript += '文';
    assert.deepEqual(collect(),['3']);
});

test('3D 漫剧按实际路线组合，静态外貌独立，合并新增物品的完整提示词',async()=>{
    for (const imageRoute of ['comfyui','gpt-image']) {
        const {engine,loads} = load();
        const episode = {id:'a',title:'正篇',adaptedScript:'△林澈手里拿着铜刻印章。'};
        const project = {title:'剧',style:'3D 漫剧',episodes:[episode],assets:[]};
        const output = await engine.bible.buildOrMergeProjectBible({project,episode,imageRoute,newAsset:spec=>({...spec,id:spec.name}),
            llm:async sys=>{
                const rules = engine.skills.RUNTIME_RULES;
                assert.ok(sys.includes(rules.PROP_3D_PREFIX));
                assert.ok(sys.includes(rules.GPT_3D_CY.scene));
                assert.equal(sys.includes(rules.GPT_3D_CY.character),imageRoute === 'gpt-image');
                assert.equal(sys.includes(rules.GPT_3D_ASSET_NOTE),imageRoute === 'gpt-image');
                assert.equal(sys.includes(rules.GPT_3D_VMT.scene),imageRoute !== 'gpt-image');
                assert.doesNotMatch(sys,/【胶片型号】|统一角色与场景资产模板/u);
                return {assets:[{...actor,appearance:'黑发，窄脸，铜发卡，浅灰衬衫。',prompt:look,named:true,topFace:face},
                    {kind:'prop',name:'铜刻印章',prompt:'铜制印章，方底圆钮。'}],questions:[]};
            }});
        assert.equal(loads.includes('shared-assets/SKILL.md'),false);
        const who = output.assets.find(a=>a.kind==='character');
        assert.equal(who.appearance,'黑发，窄脸，铜发卡，浅灰衬衫。');
        assert.doesNotMatch(who.prompt,/梦幻，$/);
        if (imageRoute==='comfyui') {
            assert.match(who.prompt,/45°侧面全身/);
            assert.match(who.prompt,/负面提示词/);
        } else {
            assert.match(who.prompt,/严格 90 度侧面/);
            assert.equal(who.imagePrompt.split('\n\n').length,18);
        }
        assert.match(output.assets.find(a=>a.kind==='prop').prompt,/physically based materials/);
    }
});

test('GPT 人物九项校验、18 段输出及一次定点返修，不串用前次无效英文或人物外貌',async()=>{
    const {engine} = load();
    const service = engine.assetPrompt;
    const char = {...actor};
    let tries=0;
    await service.buildAssetImagePrompt({asset:char,project:{style:'3D 漫剧',assets:[char]},imageRoute:'gpt-image',
        llm:async (_sys,user)=>{
            tries++;
            if (tries===1) return {named:true,topFace:{...face,styling:'bad styling'},prompt:look.repeat(2),appearance:'未通过'};
            assert.match(user,/60–90/);
            assert.match(user,/bad styling/);
            return {named:true,topFace:face,prompt:look,appearance:'深棕眼'};
        }});
    assert.equal(tries,2);
    assert.equal(char.appearance,'深棕眼');
    const parts = char.imagePrompt.split('\n\n');
    assert.equal(parts.length,18);
    assert.match(parts[1],/Lin Che/);
    assert.match(parts[5],/dark brown/);
    assert.match(parts[8],/^Styling:/);
    assert.match(parts[15],/16:9/);
    assert.ok(service.checkTopModelFace({...face,casting:'a 16-year-old boy'}).problems.length>=2);
    assert.equal(service.assembleTopFaceEnglishPrompt({...face,irises:'red or blue'}),'');
    assert.equal(service.assembleTopFaceEnglishPrompt({...face,makeup:'EA_MALE'}),'');
    assert.equal(service.assembleTopFaceEnglishPrompt({...face,faceShape:'none'}),'');
    assert.equal(service.assembleTopFaceEnglishPrompt({...face,profile:'none'}),'');
    assert.equal(service.assembleTopFaceEnglishPrompt({...face,contrast:'none'}),'');
    assert.equal(service.assembleTopFaceEnglishPrompt({...face,complexion:'白色'}),'');
    assert.throws(()=>service.formatAssetPromptResult({named:true,topFace:face,prompt:look},{...actor,gender:'男'},'gpt-3d'),/性别/);
    assert.equal(service.formatAssetPromptResult({named:false,prompt:look},char,'gpt-3d').imagePrompt,'');
    const nonhuman=service.wrapGpt3dCharacterSheet('非人存在，蓝色结晶体。');
    assert.match(nonhuman,/non-human entity turnaround sheet/);
    assert.equal(service.wrapGpt3dCharacterSheet(nonhuman),nonhuman);
});

test('单卡 Sht 不截掉后集、同类资产，3D 保留质量尾缀与负面词，LoRA 仅给写实 ComfyUI 人物',async()=>{
    const {engine} = load();
    const target = {kind:'scene',id:'s',name:'街口',description:'白墙'};
    const project = {style:'3D 漫剧',episodes:Array.from({length:8},(_,i)=>({title:String(i),adaptedScript:'正文'})),
        assets:[target,...Array.from({length:16},(_,i)=>({kind:'scene',id:String(i),name:'街区'+i}))]};
    const prompt = await engine.assetPrompt.buildAssetImagePrompt({project,asset:target,llm:async (sys,user)=>{
        assert.match(user,/^请为 target 写生图提示词/);
        const input = JSON.parse(user.slice(user.indexOf('{')));
        assert.equal(input.episodes.length,8);
        assert.equal(input.others.length,16);
        assert.deepEqual(input.target,{name:'街口',description:'白墙'});
        return {prompt:'街口白墙。'.repeat(15)+'\n负面提示词：杂乱。'};
    }});
    assert.match(prompt,/polished 3D animated series background\n\n负面提示词：杂乱。$/u);
    const raw={prompt:'白衬衫与黑长裤。'};
    for (const route of ['api','comfyui','gpt-image']) {
        const result=engine.assetPrompt.formatAssetPromptResult(raw,actor,'gpt-realistic',{imageRoute:route});
        assert.equal(result.prompt.endsWith(engine.assetPrompt.CHAR_LORA_TAIL),route==='comfyui');
    }
});
