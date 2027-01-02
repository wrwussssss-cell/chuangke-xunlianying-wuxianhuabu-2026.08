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
const look = '黑色长发轻拢耳后，脸颊细长，深棕瞳，浅灰棉衬衫，藏青亚麻长裤，黑色皮鞋，左耳铜发卡。'.repeat(5);

test('跨集同名人物换装、同地昼夜共用别名时独立入库和绑定，回读保留各自的卡片与版本',async()=>{
    const {engine:{bible,plan}} = load();
    const raw = {characters:[
        {name:'江雨（通勤）',aliases:['江雨'],baseCharacter:'江雨',appearance:'灰色外套'},
        {name:'江雨（礼服）',aliases:['江雨'],baseCharacter:'江雨',appearance:'蓝色礼服'},
    ],scenes:[
        {name:'档案馆（日）',aliases:['档案馆']},
        {name:'档案馆（夜）',aliases:['档案馆']},
    ]};
    const data = bible.mergeBibleIncremental(null,raw,'第一集');
    let seq=0;
    const create=spec=>({...spec,id:'asset'+(++seq),versions:[]});
    const cards=plan.mergeExtractedAssets([],data,create);
    cards[0].versions.push({id:'first'}); cards[1].versions.push({id:'second'});
    const saved=JSON.parse(JSON.stringify(cards));
    const second=bible.mergeBibleIncremental(data,raw,'第二集');
    const assets=plan.mergeExtractedAssets(saved,second,create);
    assert.deepEqual(assets.map(a=>a.name),['江雨（通勤）','江雨（礼服）','档案馆（日）','档案馆（夜）']);
    assert.deepEqual(assets.map(a=>a.id),saved.map(a=>a.id));
    assert.deepEqual(assets.slice(0,2).map(a=>a.versions[0].id),['first','second']);
    assert.equal(bible.findBibleEntry({bible:second},assets[1]).appearance,'蓝色礼服');
    const episode={id:'ep',adaptedScript:'1-1、档案馆 夜 内\n△江雨推开档案馆的门。\n江雨：请开灯。'};
    let request;
    const result=await plan.planEpisodeAndAssets({
        project:{assets},episode,uid:()=> 's',newAsset:create,
        llm:async(_,text)=>{
            if (!text.startsWith('{')) return {segments:[{startLine:1,endLine:3,assetIds:['A02','A04']}]};
            request=JSON.parse(text);
            return {bindings:[{segmentId:'s',primarySceneId:'asset4',sceneIds:[],characterIds:['asset2'],propIds:[]}]};
        },
    });
    assert.deepEqual(request.segments[0].candidateAssetIds,['asset2','asset4']);
    // 两套造型同用江雨这一别名，正式绑定前不能凭初选推定是哪一套。
    assert.deepEqual(request.segments[0].requiredCharacterIds,[]);
    assert.deepEqual(Array.from(result.segments[0].assets),['asset4','asset2']);
});

test('同一造型和同一场景可按明确别名合并，不合并共用第三个别名的两人',()=>{
    const {engine:{bible,plan}}=load();
    const initial=bible.mergeBibleIncremental(null,{
        characters:[{name:'顾琳（工作装）',aliases:['小顾']},{name:'秦茜',aliases:['班长兰姐']}],
        scenes:[{name:'候车厅（夜）',aliases:['车站大厅']}],
    });
    const next=bible.mergeBibleIncremental(initial,{
        characters:[{name:'小顾（工作装）'},{name:'张兰',aliases:['班长兰姐']}],
        scenes:[{name:'车站大厅（夜）'}],
    });
    assert.deepEqual(Array.from(next.characters,c=>c.name),['顾琳（工作装）','秦茜','张兰']);
    assert.deepEqual(Array.from(next.scenes,s=>s.name),['候车厅（夜）']);
    const create=spec=>({...spec,id:spec.name,versions:[]});
    const assets=plan.mergeExtractedAssets(plan.mergeExtractedAssets([],initial,create),next,create);
    assert.equal(assets.length,4);
});

test('只有夜景时不按场头捏造日景，绑定缺景保留疑问，复提标记对应小段',async()=>{
    const {engine:{bible,plan,script}}=load();
    const scriptText='1-1、图书馆 日 内\n△一束日光照亮门厅。\n1-2、图书馆 夜 内\n△深夜闭馆。';
    const [heading]=script.extractScriptHeadings(scriptText);
    const scene={kind:'scene',name:'图书馆（夜）',description:'闭馆后的夜间图书馆。'};
    assert.equal(bible.sceneCoversHeading([scene],heading),false);
    const episode={id:'ep',title:'白昼',adaptedScript:scriptText};
    const project={assets:[],style:'真人写实',episodes:[episode]};
    const newAsset=spec=>({...spec,id:spec.name,versions:[]});
    let calls=0;
    const initial=await bible.buildOrMergeProjectBible({project,episode,newAsset,
        llm:async()=>{calls++;return {assets:[scene]};}});
    assert.equal(calls,1);
    assert.deepEqual(Array.from(initial.assets,a=>a.name),[scene.name]);
    assert.equal(plan.findSceneForHeading(initial.assets,heading),null);
    const sent=[];
    let n=0;
    const result=await plan.planEpisodeAndAssets({project:{...project,...initial},episode,newAsset,uid:()=>['day','night'][n++],
        llm:async(_,input)=>{
            const data=JSON.parse(input.slice(input.indexOf('{')));
            sent.push(data);
            if (!data.operation) return {segments:[
                {startLine:1,endLine:2,assetIds:[]},{startLine:3,endLine:4,boundary:'break',assetIds:['A01']}]};
            assert.equal(data.operation,'bind-segment-assets');
            return {bindings:[
                {segmentId:'day',primarySceneId:null,sceneIds:[],characterIds:[],propIds:[],missingAssets:[{kind:'scene',name:'图书馆（日）'}]},
                {segmentId:'night',primarySceneId:scene.name,sceneIds:[],characterIds:[],propIds:[]}],questions:['day 缺图书馆（日）']};
        }});
    assert.deepEqual(sent.map(x=>x.operation),[undefined,'bind-segment-assets']);
    assert.doesNotMatch(sent[1].segments[0].sourceText,/深夜闭馆/u);
    assert.deepEqual(Array.from(result.segments,s=>s.sceneId || ''),['',scene.name]);
    assert.equal(result.assets.length,1);
    assert.ok(result.questions.includes('day 缺图书馆（日）'));
    assert.equal(result.segments[0].missingAssets[0].name,'图书馆（日）');
    const payload=bible.extractionPayload({...project,...result},episode,scriptText,result.segments);
    assert.deepEqual([...payload.missingSceneSegments],['day']);
    assert.equal(plan.findSceneForHeading(result.assets,heading),null);
});

test('不按物件名称过滤提取结果，普通物件与已有线索随目录保留',()=>{
    const {engine:{bible,plan}}=load();
    const data=bible.mergeBibleIncremental(null,{props:[
        {name:'手机',visibleText:['证据已上传']},
        {name:'钥匙',role:'取出后打开证物箱的唯一钥匙'},
        {name:'酒杯',description:'桌上普通酒杯'},
    ]});
    assert.deepEqual(Array.from(data.props,p=>p.name),['手机','钥匙','酒杯']);
    const assets=plan.mergeExtractedAssets([],data,spec=>({...spec,id:spec.name}));
    assert.deepEqual(assets.map(a=>a.name),['手机','钥匙','酒杯']);
    assert.deepEqual([...assets[0].visibleText],['证据已上传']);
    assert.equal(assets[1].role,'取出后打开证物箱的唯一钥匙');
});

test('物品的原稿文字经提取、存档、单卡重写仍完整，不让稿外内容进入逐字字段',async()=>{
    const {engine}=load();
    const label='附录'.repeat(153)+'陈夕';
    const line='△她把印着“'+label+'”的一页纸交给了老师。';
    const episode={id:'e',title:'证据',adaptedScript:line};
    const project={style:'真人写实',episodes:[episode],assets:[]};
    const prop={kind:'prop',name:'交接凭证',description:'折角的白纸，中央黑墨印着“'+label+'”。'};
    const artwork='一页纤薄的白纸，折角压在左下方，侧光显出边角压痕和纸面短纤维。中央黑墨逐字印着“'+label+'”，纸张平铺在浅灰背景上，四周留白，微距镜头俯拍。\n\n负面提示词：人物，多余标记。';
    const state=await engine.bible.buildOrMergeProjectBible({project,episode,
        newAsset:({name,kind,description})=>({name,kind,description,id:'p',versions:[]}),
        llm:async()=>({assets:[{...prop,prompt:artwork}]})});
    assert.equal(state.assets.length,1);
    const saved=JSON.parse(JSON.stringify(state));
    const [asset]=saved.assets;
    assert.equal(asset.prompt,artwork);
    for (const row of [saved.bible.props[0],asset]) {
        assert.deepEqual(row.visibleText,[label]);
        assert.deepEqual(row.storyEvidence,{kind:'text',text:[label]});
    }
    const summary=engine.bible.catalogEntry(asset,episode.id);
    assert.deepEqual(Object.keys(summary).sort(),['description','id','kind','name']);
    assert.ok(summary.description.includes(label));
    const unchecked={kind:'prop',name:'手机',description:'手机上显示“分数九十九”。'};
    const {props}=engine.bible.extractionGroups({assets:[unchecked]},project,episode,line,[]);
    assert.equal(props[0].visibleText,undefined);
    assert.equal(props[0].storyEvidence,undefined);
    const restored={id:'e',title:'证据',segments:[{assets:['p'],source:line},{archived:true,source:'删除的旧稿'}]};
    let calls=0;
    const output=await engine.assetPrompt.buildAssetImagePrompt({asset,episode:restored,project:{...project,...saved,episodes:[restored]},
        llm:async(_,user)=>{
            calls++;
            const {target,episodes}=JSON.parse(user.slice(user.indexOf('{')));
            assert.deepEqual(target.visibleText,[label]);
            assert.deepEqual(target.storyEvidence,asset.storyEvidence);
            assert.equal(episodes[0].script,line);
            assert.doesNotMatch(user,/分数九十九/);
            return {prompt:artwork};
        }});
    assert.equal(calls,1);
    assert.equal(output,artwork);
    for (const lock of [{versions:[{id:'v'}],adopted:'v'},{imageRequest:{key:'k'}},{imageTask:{id:'t'}}]) {
        const existing={...asset,...lock};
        const [retained]=engine.plan.mergeExtractedAssets([existing],{props:[{name:asset.name,role:'其他任务',
            visibleText:['另一页纸'],storyEvidence:{kind:'card',text:['另一页纸']}}]},()=>assert.fail('应沿用已有卡片'));
        assert.deepEqual([...retained.visibleText],[label]);
        assert.deepEqual(retained.storyEvidence,asset.storyEvidence);
        assert.equal(retained.description,asset.description);
    }
});

test('行号划段不接收目录外新建卡，普通物品在动作行出现不覆盖明确选图',async()=>{
    const {engine:{plan}}=load();
    const assets=[{kind:'scene',name:'教室',id:'room'},{kind:'prop',name:'成绩单',id:'sheet'},
        {kind:'prop',name:'交接凭证',id:'key'}];
    const episode={id:'e',adaptedScript:'1-1、教室 日 内\n△她经过挂着成绩单的墙，取出有签字的纸。'};
    let calls=0;
    const result=await plan.planEpisodeAndAssets({project:{assets},episode,uid:()=> 's',
        newAsset:()=>assert.fail('行号模式只允许引用已提供的卡片'),
        llm:async(_,user)=>{
            calls++;
            if(!user.startsWith('{')) return {segments:[{startLine:1,endLine:2,assetIds:['A01','A03']}]};
            assert.deepEqual(JSON.parse(user).segments[0].candidateAssetIds,['room','key']);
            return {bindings:[{segmentId:'s',primarySceneId:'room',sceneIds:[],characterIds:[],propIds:['key']}]};
        }});
    assert.equal(calls,2);
    assert.deepEqual([...result.segments[0].assets],['room','key']);
    assert.equal(result.assets.length,3);
});

test('重新识别仅凭原版 drop 归档无图误建卡，有采用图的物品和已有引用保留',async()=>{
    const {engine:{plan}}=load();
    const assets=[{id:'sheet',kind:'prop',name:'成绩单',versions:[{id:'v'}],adopted:'v'}];
    const episode={id:'e',segments:[{id:'s',source:'△她经过挂着成绩单的墙。',assets:['sheet'],dialogue:[]}]};
    for (const protectedImage of [true,false]) {
        const rows=protectedImage ? assets : [{...assets[0],versions:[],adopted:''}];
        const result=await plan.reextractEpisodeAssets({project:{assets:rows,episodes:[episode]},episode,
            llm:async()=>({assets:[],drop:['sheet']})});
        assert.deepEqual([...result.segments[0].assets],protectedImage ? ['sheet'] : []);
        assert.equal(result.assets[0].adopted,protectedImage ? 'v' : '');
        assert.equal(Boolean(result.assets[0].archived),!protectedImage);
        assert.deepEqual(episode.segments[0].assets,['sheet']);
    }
});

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
            assert.ok(sys.includes(engine.skills.RUNTIME_RULES.SCENE_WRITING));
            assert.ok(!sys.includes(engine.skills.RUNTIME_RULES.SCENE_SKILL_WRAP));
            for (const rule of ['SINGLE_CHARACTER_LOCK','FLASHBACK_AND_SCREEN_SCENES']) {
                assert.equal(sys.split(engine.skills.RUNTIME_RULES[rule]).length,2);
            }
            assert.match(sys,/同一人物只建一个人物资产/);
            assert.doesNotMatch(sys,/baseCharacter 填原名|assetLinks/);
            assert.match(user,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/);
            const obj = JSON.parse(user.slice(user.indexOf('{')));
            assert.deepEqual(obj, {title:'剧',videoRatio:'9:16',episode:{title:'正篇',script:episode.adaptedScript},
                requiredCast:[],otherEpisodes:[{title:'前',script:'前文'},{title:'后',script:'后文'}],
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

test('3D 各线路用同一规则选择器，人物版式只由 GPT-3D 添加，不给道具拼英文尾',async()=>{
    for (const imageRoute of ['comfyui','gpt-image','rh-cn','chenyu']) {
        const {engine,loads} = load();
        const episode = {id:'a',title:'正篇',adaptedScript:'△林澈手里拿着铜刻印章。'};
        const project = {title:'剧',style:'3D 漫剧',episodes:[episode],assets:[]};
        const gpt=['comfyui','gpt-image'].includes(imageRoute);
        const body=gpt ? look : '单人胸像竖幅，'+look;
        const output = await engine.bible.buildOrMergeProjectBible({project,episode,imageRoute,newAsset:spec=>({...spec,id:spec.name}),
            llm:async sys=>{
                const rules = engine.skills.RUNTIME_RULES;
                assert.ok(sys.includes(rules.PROP_3D_PREFIX));
                assert.equal(sys.includes(rules.GPT_3D_CY.scene),gpt);
                assert.equal(sys.includes(rules.GPT_3D_CY.character),gpt);
                assert.equal(sys.includes(rules.GPT_3D_SHORT_LOOK_NOTE),gpt);
                assert.equal(sys.includes(rules.SCENE_SKILL_WRAP),!gpt);
                assert.equal(sys.includes('统一角色与场景资产模板'),!gpt);
                return {assets:[{kind:'character',name:'林澈',description:'黑发，窄脸，铜发卡，浅灰衬衫。',prompt:body},
                    {kind:'prop',name:'铜刻印章',prompt:'铜制印章，方底圆钮。'}],questions:[]};
            }});
        assert.equal(loads.includes('shared-assets/SKILL.md'),!gpt);
        assert.equal(loads.includes('studio-assets-3d/SKILL.md'),!gpt);
        assert.equal(loads.includes('manju-character-design/SKILL.md'),gpt);
        const who = output.assets.find(a=>a.kind==='character');
        assert.equal(who.description,'黑发，窄脸，铜发卡，浅灰衬衫。');
        assert.equal(who.promptRule,gpt?'gpt-3d':'3d');
        assert.doesNotMatch(who.prompt,/梦幻，$/);
        if (gpt) {
            assert.match(who.prompt,/45°侧面全身/);
            assert.match(who.prompt,/负面提示词/);
            assert.doesNotMatch(who.prompt,/竖幅/u);
            assert.equal(engine.assetPrompt.withoutGpt3dSheet(who.prompt),body);
        } else assert.equal(who.prompt,body);
        assert.equal(output.assets.find(a=>a.kind==='prop').prompt,'铜制印章，方底圆钮。');
    }
});

test('yWe 同项目按种类分流，混合线路的覆盖说明限新版技能对应的种类',async()=>{
    for (const kind of ['character','scene']) {
        const {engine,loads}=load();
        const other=kind==='character'?'scene':'character';
        const options={settings:{imageConnection:'rh-cn',imageRoutes:{[kind]:'gpt-image-2.6'}}};
        const doc=await engine.skills.getAssetPlanningInstructions('3D 漫剧',options);
        const rules=engine.skills.RUNTIME_RULES;
        assert.ok(doc.includes(rules.GPT_3D_VMT[kind]));
        assert.ok(!doc.includes(rules.GPT_3D_VMT[other]));
        assert.equal(engine.skills.resolveAssetPromptRule(kind,'3D 漫剧',options),'gpt-3d');
        assert.equal(engine.skills.resolveAssetPromptRule(other,'3D 漫剧',options),'3d');
        assert.ok(loads.includes('studio-assets-3d/SKILL.md'));
        assert.equal(loads.includes('manju-character-design/SKILL.md'),kind==='character');
        assert.equal(loads.includes('gpt-3d-drama-assets/SKILL.md'),kind==='scene');
    }
});

test('GPT 人物单卡沿用 WEt 与 jEt，旧英文副本清空，短稿只提示，非人按 nonhuman 选择',async()=>{
    const {engine}=load(),service=engine.assetPrompt;
    const char={...actor,imagePrompt:'原英文稿'};
    let tries=0;
    const warnings=[];
    const prompt=await service.buildAssetImagePrompt({asset:char,project:{style:'3D 漫剧',assets:[char]},imageRoute:'gpt-image',warnings,
        llm:async (sys,user)=>{
            tries++;
            assert.match(sys,/"nonhuman":false/u);
            assert.doesNotMatch(sys,/"appearance"|"topFace"|"named"/u);
            const input=JSON.parse(user.slice(user.indexOf('{')));
            assert.equal(input.ratio,'16:9');
            assert.deepEqual(input.target,{name:actor.name});
            return {prompt:'深棕眼，短发。',nonhuman:false,questions:['发型待确认','发型待确认']};
        }});
    assert.equal(tries,1);
    assert.equal(warnings.length,2);
    assert.equal(warnings[0],'发型待确认');
    assert.match(warnings[1],/的长相只有 5 个汉字/u);
    assert.equal(char.imagePrompt,'');
    assert.equal(service.withoutGpt3dSheet(prompt),'深棕眼，短发。');
    assert.equal(service.wrapGpt3dCharacterSheet(prompt),prompt);
    assert.equal(service.gpt3dCharacterLook('第一行\r\n  \r\n第二行'),'第一行\n\n第二行');
    assert.throws(()=>service.formatAssetPromptResult({prompt:''},actor,'gpt-3d'),/没有写长相/);
    const nonhuman=service.formatAssetPromptResult({prompt:'非人存在，蓝色结晶体。',nonhuman:true},actor,'gpt-3d').prompt;
    assert.match(nonhuman,/non-human entity turnaround sheet/);
    assert.equal(service.wrapGpt3dCharacterSheet(nonhuman),nonhuman);
    assert.equal(service.withoutGpt3dSheet(nonhuman),'非人存在，蓝色结晶体。');
});

test('单卡 WEt 不截掉后集、同类资产，3D 原稿未写英文则不补词，保留负面词，LoRA 仅给写实 ComfyUI 人物',async()=>{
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
    assert.equal(prompt,'街口白墙。'.repeat(15)+'\n负面提示词：杂乱。');
    const raw={prompt:'白衬衫与黑长裤。'};
    for (const route of ['api','comfyui','gpt-image']) {
        const result=engine.assetPrompt.formatAssetPromptResult(raw,actor,'gpt-realistic',{imageRoute:route});
        assert.equal(result.prompt.endsWith(engine.assetPrompt.CHAR_LORA_TAIL),route==='comfyui');
    }
});

test('一个场头覆盖多个实际空间时不强补总图，段落也不按列表顺序强选其中一张',async()=>{
    const {engine:{bible,plan,script}}=load();
    const scriptText='1-1、音乐厅 夜 内\n△她从音乐厅后台走到音乐厅舞台。';
    const [heading]=script.extractScriptHeadings(scriptText);
    const scenes=[{name:'音乐厅后台（夜）'},{name:'音乐厅舞台（夜）'}];
    let calls=0;
    const result=await bible.buildOrMergeProjectBible({
        project:{assets:[],style:'真人写实'},scriptText,episode:{title:'首演'},
        newAsset:spec=>({...spec,id:spec.name,versions:[]}),
        llm:async()=>{calls++;return {assets:scenes.map(a=>({...a,kind:'scene'})),questions:[]};},
    });
    assert.equal(calls,1);
    assert.equal(result.assets.length,2);
    assert.equal(bible.sceneCoversHeading(scenes,heading),true);
    assert.equal(plan.findSceneForHeading(result.assets,heading),null);
    assert.equal(plan.findSceneForHeading(result.assets.slice().reverse(),heading),null);
    assert.equal(bible.sceneCoversHeading(scenes,{sceneName:'候车室',timeOfDay:'夜'}),false);
});
