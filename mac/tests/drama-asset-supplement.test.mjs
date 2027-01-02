import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const person = (id,name,other={})=>({id,name,kind:'character',...other});
const room = (name,other={})=>({kind:'scene',name,...other});
const plain = value=>JSON.parse(JSON.stringify(value));

function setup() {
    const env = vm.createContext({});
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-asset-prompt','engine-cast-continuity','engine-video-prompt']) {
        const url = new URL('../static/js/drama-engine/'+name+'.js',import.meta.url);
        vm.runInContext(readFileSync(url,'utf8'),env,{filename:name});
    }
    const {bible,plan,script,skills} = env.DramaEngine;
    skills.getAssetPlanningInstructions = async ()=>'';
    skills.getPlanInstructions = async ()=>'';
    let serial = 0;
    const newAsset = a=>({...a,id:'card'+(++serial),versions:[]});
    const extract = async(episode,replies,project={assets:[],episodes:[episode]})=>{
        const sent = [];
        const result = await bible.buildOrMergeProjectBible({project,episode,newAsset,
            llm:async(sys,user)=>{
                sent.push(JSON.parse(user.slice(user.indexOf('{'))));
                assert.ok(sent.length<=replies.length,'unexpected request');
                return replies[sent.length-1];
            }});
        return {...plain(result),sent};
    };
    return {bible,plan,script,extract,castContinuity:env.DramaEngine.castContinuity,videoPrompt:env.DramaEngine.videoPrompt};
}

test('写实场景不从旧 prompt 推断别名，不触发第二次提取，清晨与夜场不串用',async()=>{
    const {plan,script,extract} = setup();
    const episode = {id:'e',adaptedScript:'1-1、天文台观测广场 次日清晨 外\n△她打开箱子。\n1-2、天文台观测广场 夜 外\n△星光闪动。'};
    const rows = [
        room('观星平台·次日清晨',{prompt:'横版空镜，天文台观测广场，次日清晨。镜面朝向天空。'}),
        room('天文台观测广场（夜）'),
    ];
    for (const assets of [rows,rows.slice().reverse()]) {
        const result = await extract(episode,[{assets}]);
        assert.equal(result.assets.length,2);
        const [morning,night] = script.extractScriptHeadings(episode.adaptedScript);
        assert.equal(plan.findSceneForHeading(result.assets,morning),null);
        assert.equal(result.assets.find(a=>a.name===rows[0].name).prompt,'');
        assert.equal(plan.findSceneForHeading(result.assets,night)?.name,rows[1].name);
        assert.equal(plan.findSceneForHeading([result.assets.find(a=>a.name===rows[0].name)],night),null);
    }
    const again = await extract(episode,[{assets:rows}]);
    const saved = await extract(episode,[{assets:[room('天文台观测广场（次日清晨）')]}],{...again,episodes:[episode]});
    assert.deepEqual(saved.assets.slice(0,2),again.assets);
    assert.equal(saved.assets[2].name,'天文台观测广场（次日清晨）');
});

test('同一场所时段字段、括号、分隔符三种写法可复用，换时、不同空间不合并',()=>{
    const {bible}=setup();
    const draft=bible.mergeBibleIncremental(null,{scenes:[
        room('北区·会议室·清晨'),room('北区·会议室（清晨）'),room('北区·会议室',{timeOfDay:'清晨'}),
        room('北区·会议室·夜'),room('北区·培训室·清晨'),
    ]});
    assert.deepEqual(plain(draft.scenes.map(s=>s.name)),['北区·会议室·清晨','北区·会议室·夜','北区·培训室·清晨']);
});

test('正式绑定保留长目录末项，缺景仅记缺口和待核对问题，不用模型编号增建卡',async()=>{
    const {extract,plan,bible}=setup();
    const ep={id:'e',adaptedScript:'1-1、试车场 日 外\n△引擎启动。\n1-2、车棚 夜 内\n△灯亮。'};
    const first=[room('试车场（日）',{id:'A01',prompt:'构图'.repeat(8000)}),person('A02','唐允'),{id:'A03',kind:'prop',name:'调度指令单'}];
    const initial=await extract(ep,[{assets:first}]);
    assert.equal(initial.sent.length,1);
    assert.equal(initial.assets.length,3);
    const track=initial.assets.find(a=>a.kind==='scene');
    const sent=[];
    let seq=0;
    const result=await plan.planEpisodeAndAssets({episode:ep,project:{...initial,episodes:[ep]},uid:()=>['race','shed'][seq++],
        newAsset:spec=>({...spec,id:'local-'+spec.name,versions:[]}),
        llm:async(_,input)=>{
            const data=JSON.parse(input.slice(input.indexOf('{')));
            sent.push(data);
            if (!data.operation) return {segments:[
                {startLine:1,endLine:2,assetIds:['A02']},{startLine:3,endLine:4,boundary:'break',assetIds:[]}]};
            assert.equal(data.operation,'bind-segment-assets');
            return {bindings:[
                {segmentId:'race',primarySceneId:track.id,sceneIds:[],characterIds:[],propIds:[]},
                {segmentId:'shed',primarySceneId:null,sceneIds:[],characterIds:[],propIds:[],
                    missingAssets:[{kind:'scene',name:'车棚（夜）'}]}],questions:['shed 缺少车棚（夜）']};
        }});
    assert.deepEqual(sent.map(x=>x.operation),[undefined,'bind-segment-assets']);
    assert.deepEqual(sent[1].assets.map(x=>x.name),['试车场（日）','唐允','调度指令单']);
    assert.ok(sent[1].assets.every(x=>!x.prompt && x.kind && x.id));
    assert.deepEqual(Array.from(result.assets,a=>a.id),initial.assets.map(a=>a.id));
    assert.deepEqual(Array.from(result.segments,s=>s.sceneId || ''),[track.id,'']);
    assert.deepEqual(plain(result.segments[1].missingAssets),[{kind:'scene',name:'车棚（夜）'}]);
    assert.ok(result.questions.includes('shed 缺少车棚（夜）'));
    const payload=bible.extractionPayload(result,ep,ep.adaptedScript,result.segments);
    assert.deepEqual([...payload.missingSceneSegments],['shed']);
    assert.deepEqual(plain(payload.segments[0].assetIds),[track.id]);
});

test('空目录照常逐拍核对，缺图不造卡，复提时排除正在生成或已删除的段',async()=>{
    const {extract,plan,bible}=setup();
    const episode={id:'e',adaptedScript:'1-1、潮汐站 日 内\n△测量员推开控制台前的座椅。'};
    const initial=await extract(episode,[{assets:[]}]);
    const operations=[];
    const result=await plan.planEpisodeAndAssets({episode,project:{...initial,episodes:[episode]},
        uid:()=>'p',newAsset:()=>assert.fail('缺图不能自动造卡'),llm:async(_,input)=>{
            const data=JSON.parse(input.slice(input.indexOf('{')));
            operations.push(data.operation || 'segments');
            if (!data.operation) return {segments:[{startLine:1,endLine:2,assetIds:[]}]};
            assert.deepEqual(data.assets,[]);
            return {bindings:[{segmentId:'p',primarySceneId:null,sceneIds:[],characterIds:[],propIds:[],
                missingAssets:[{kind:'scene',name:'潮汐站（日）'}]}],questions:['潮汐站（日）缺少主场景']};
        }});
    const seg=result.segments[0];
    assert.deepEqual(operations,['segments','bind-segment-assets']);
    assert.equal(result.assets.length,0);
    assert.ok(!seg.sceneId);
    assert.ok(result.questions.includes('潮汐站（日）缺少主场景'));
    assert.equal(seg.missingAssets[0].name,'潮汐站（日）');
    const payload=bible.extractionPayload(result,{...episode,segments:[
        seg,{...seg,id:'busy',task:'t'},{...seg,id:'gone',deletedAt:1},
    ]});
    assert.deepEqual([...payload.missingSceneSegments],['p']);
    assert.deepEqual(Array.from(payload.segments,s=>[s.id,s.generating]),[['p',false],['busy',true]]);
});

test('背景提及、时段冲突和多候选均不能靠开头描述强认同一空间',async()=>{
    const {extract,plan,script}=setup();
    const ep={id:'e',adaptedScript:'1-1、钟楼前庭 清晨 外\n△晨光洒下。'};
    const [heading]=script.extractScriptHeadings(ep.adaptedScript);
    const intro='横版，钟楼前庭，清晨。红砖围墙。';
    for (const first of [
        [room('剧院·清晨',{prompt:'剧院，清晨。远景，钟楼前庭，清晨。'})],
        [room('剧院·夜',{prompt:intro})],
        [room('东侧月台·清晨',{prompt:intro}),room('西侧月台·清晨',{prompt:intro})],
    ]) {
        const initial=await extract(ep,[{assets:first}]);
        assert.equal(initial.sent.length,1);
        assert.equal(plan.findSceneForHeading(initial.assets,heading),null);
        const sent=[];
        const result=await plan.planEpisodeAndAssets({episode:ep,project:{...initial,episodes:[ep]},uid:()=>'dawn',
            newAsset:spec=>({...spec,id:'courtyard',versions:[]}),llm:async(_,input)=>{
                const data=JSON.parse(input.slice(input.indexOf('{')));
                sent.push(data);
                if (!data.operation) return {segments:[{startLine:1,endLine:2,assetIds:[]}]};
                assert.equal(data.operation,'bind-segment-assets');
                return {bindings:[{segmentId:'dawn',primarySceneId:null,sceneIds:[],characterIds:[],propIds:[],
                    missingAssets:[{kind:'scene',name:'钟楼前庭（清晨）'}]}],questions:['缺晨光中的前庭']};
            }});
        assert.deepEqual(sent.map(x=>x.operation),[undefined,'bind-segment-assets']);
        assert.ok(!result.segments[0].sceneId);
        assert.equal(result.segments[0].missingAssets[0].name,'钟楼前庭（清晨）');
        assert.equal(plan.findSceneForHeading(result.assets,heading),null);
        assert.equal(result.assets.length,first.length);
    }
});

test('已有暂称被再次上报时，不把同一张旧卡当作第二位候选，保留用户图和声线',async()=>{
    const {extract,plan}=setup();
    const old=person('existing','蒙面人',{gender:'女',adopted:'still',versions:[{id:'still'}],voice:'清澈'});
    const ep={id:'e',adaptedScript:'△蒙面人真名是夏雨。'};
    const project={episodes:[{id:'old',segments:[{assets:[old.id]}]},ep],assets:[old]};
    const original=structuredClone(project);
    const rows=[person('a','蒙面人',{gender:'女'}),person('b','夏雨',{gender:'女'})];
    for (const assets of [rows,rows.slice().reverse()]) {
        const result=await extract(ep,[{assets}],project);
        assert.equal(result.assets.length,2);
        assert.equal(plan.findAssetByName(result.assets,'character','夏雨')?.id,result.assets[1].id);
        assert.deepEqual(result.assets[0].versions,old.versions);
        assert.equal(result.assets[0].adopted,'still');
        assert.equal(result.assets[0].voice,'清澈');
        assert.deepEqual(project,original);
    }
    for (const alt of [{description:'男性'},{description:'十年后'}]) {
        const result=await extract(ep,[{assets:[rows[0],{...rows[1],...alt}]}],project);
        assert.equal(result.assets.length,2);
    }
});

test('疑问根据独立的原文落点传给对应段，收件人登场不等于物品登场，歧义仅留面板',()=>{
    const {bible}=setup();
    const segments=[
        {id:'s1',assets:['c'],source:'△方川走进展厅。'},
        {id:'s2',assets:['c'],source:'△方川打开信封，取出磁带和通行证。'},
        {id:'s3',assets:['c'],source:'△方川在码头递出信封，转身离开。'},
        {id:'s4',assets:[],source:'△老舵手逆光挥手。'},
    ];
    const ep={id:'e',segments,adaptedScript:segments.map(s=>s.source).join('\n')};
    const assets=[person('c','方川')];
    const questions=['通行证被方川收下，是否需要独立资产？','信封交给方川，是否需要独立资产？',
        '“老舵手/船长”身份待核对。','方川的配饰要变化吗？'];
    const project={assets,questions,bible:bible.recordAssetQuestions({},ep,assets,questions)};
    const read=()=>segments.map(s=>plain(bible.segmentAssetQuestions(project,ep,s)));
    assert.deepEqual(read(),[[],[questions[0]],[],[questions[2]]]);
    assert.equal(project.questions.length,4);
    project.questions=[];
    assert.deepEqual(read(),[[],[],[],[]]);
});

test('rescan 保留经核对的独立声源和有效在场 ID，保护未锁段、已编排段和其他集',async()=>{
    const {plan,videoPrompt}=setup();
    const child=person('child','程乐（幼年）',{characterName:'程乐',voice:'童声'});
    const adult=person('adult','程乐',{voice:'低沉'});
    const assets=[child,adult,room('走廊',{id:'hall'}),person('extra','无关角色')];
    const source='△孩子走过走廊。\n程乐内心声：我记得这里。';
    const dialogue=[{mode:'inner',voiceover:true,speaker:'程乐',text:'我记得这里。'}];
    // 历史项目保存的独立声源仍受跨集保护。新绑定合同没有供模型选音色的字段。
    const seed={id:'s',source,dialogue,assets:['child','hall'],sceneId:'hall',
        presence:{presentCharacterIds:['child'],reason:'旧状态',
            voiceSources:[{cue:1,characterId:'adult',speaker:dialogue[0].speaker,text:dialogue[0].text}]}};
    assert.deepEqual(plain(seed.assets),['child','hall']);
    for (const mode of ['open','locked','other']) {
        const original={id:'e',segments:[mode==='locked' ? {...seed,prompt:'已编排'} : seed]};
        const other={id:'f',segments:[{id:'else',source:'△门关上了。',assets:['hall'],sceneId:'hall'}]};
        const episode=mode==='other' ? other : original;
        const project={assets,episodes:[original,other]};
        const before=plain(project);
        const res=await plan.reextractEpisodeAssets({episode,project,llm:async(system,user)=>{
            assert.match(system,/本次是重新识别人物、场景、物品/u);
            assert.match(user,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/u);
            const request=JSON.parse(user.slice(user.indexOf('{')));
            assert.equal(request.otherEpisodesComplete,true);
            assert.deepEqual(request.segments.map(s=>s.id),episode.segments.map(s=>s.id));
            return {assets:[],drop:['adult','extra'],questions:[]};
        }});
        assert.deepEqual(plain(res.droppedAssetIds),['extra']);
        const seg=mode==='other' ? seed : res.segments[0];
        assert.deepEqual(plain(seg.presence.voiceSources),plain(seed.presence.voiceSources));
        assert.equal(videoPrompt.mapDialogueToSubjects(dialogue,[child],res.assets,{presence:seg.presence})[0].characterId,'adult');
        assert.ok(!seg.assets.includes('adult'));
        if (mode==='open') {
            assert.deepEqual(plain(seg.presence.presentCharacterIds),['child']);
            assert.equal(seg.presence.departedCharacterIds,undefined);
        }
        if (mode==='locked') assert.equal(seg,original.segments[0]);
        assert.deepEqual(plain(project),before);
    }
    // Selecting the non-default voice must survive even an omitted binding.
    const selected={...seed.presence.voiceSources[0],characterId:'child'};
    for (const [rows,expected] of [[[selected],'child'],[[{...selected,text:'旧句'}],'adult'],
        [[selected,selected],'adult'],[[{...selected,characterId:'extra'}],'adult']]) {
        const episode={id:'e',segments:[{...seed,presence:{voiceSources:rows}}]};
        const result=await plan.reextractEpisodeAssets({episode,project:{assets,episodes:[episode]},
            llm:async()=>({assets:[],drop:['extra'],questions:[]})});
        const [seg]=result.segments;
        assert.equal(videoPrompt.mapDialogueToSubjects(dialogue,[child],result.assets,{presence:seg.presence})[0].characterId,expected);
        assert.deepEqual(plain(result.droppedAssetIds),['extra']);
        if (expected==='adult') assert.equal(seg.presence,undefined);
    }
});

test('rescan 不靠时段猜测换景，明确 drop 才移除旧场景，缺景可用 existingSceneBindings 补回',async()=>{
    const {plan}=setup();
    const source='1-1、靶场 下午 外\n△小程架好器械。';
    const wrong=room('靶场（上午）',{id:'am'}),right=room('靶场（下午）',{id:'pm'});
    const actor=person('c','小程');
    for (const extra of [[],[right]]) {
        const episode={id:'e',segments:[{id:'s',source,assets:['c','am'],sceneId:'am'}]};
        const project={assets:[actor,wrong,...extra],episodes:[episode]};
        const keep=await plan.reextractEpisodeAssets({episode,project,llm:async()=>({assets:[],drop:[]})});
        assert.equal(keep.segments[0].sceneId,'am');
        assert.deepEqual(plain(keep.segments[0].assets),['c','am']);
        const result=await plan.reextractEpisodeAssets({episode,project,llm:async()=>({assets:[],drop:['am']})});
        assert.deepEqual(plain(result.droppedAssetIds),['am']);
        assert.equal(result.assets.find(a=>a.id==='am').archived,true);
        assert.equal(result.segments[0].sceneId,'');
        assert.deepEqual(plain(result.segments[0].assets),['c']);
        if(extra.length){
            const gap={...episode,segments:result.segments};
            const repaired=await plan.reextractEpisodeAssets({episode:gap,project:{...project,episodes:[gap],assets:result.assets},
                llm:async(_,user)=>{
                    assert.deepEqual(JSON.parse(user.slice(user.indexOf('{'))).missingSceneSegments,['s']);
                    return {assets:[],drop:[],existingSceneBindings:[{segmentId:'s',assetId:'pm'}]};
                }});
            assert.equal(repaired.segments[0].sceneId,'pm');
            assert.deepEqual(plain(repaired.segments[0].assets).sort(),['c','pm']);
        }
    }
    const episode={id:'e',segments:[{id:'s',source:source+'\n△（闪回）早上训练。',assets:['c','am'],sceneId:'am'}]};
    const result=await plan.reextractEpisodeAssets({episode,project:{assets:[actor,wrong,right],episodes:[episode]},
        llm:async()=>({assets:[],drop:[]})});
    assert.equal(result.segments[0].sceneId,'am');
});

test('追加章节：异名卡不擅自合并，原卡定妆及订单不受影响',async()=>{
    const {extract,plan}=setup();
    const original=room('港区档案室（日·内）',{id:'saved',prompt:'保留原提示词',adopted:'picture',
        versions:[{id:'picture',url:'/assets/old.jpg'}]});
    const episode={id:'e8',title:'下一章',adaptedScript:'8-1、港区档案室 白天 内\n△两人进门。'};
    let state={assets:[original],episodes:[{id:'e1',segments:[{assets:['saved']}]},episode]};
    for(const incoming of [room('港区档案室（白天）'),room('港区档案室'),room('港区档案室·日')]){
        const result=await extract(episode,[{assets:[{...incoming,prompt:'需忽略的改写'}]}],plain(state));
        assert.equal(result.assets.length,state.assets.length+1);
        assert.equal(result.assets.at(-1).name,incoming.name);
        assert.equal(result.assets.at(-1).prompt,'');
        const [card]=result.assets;
        assert.equal(card.id,original.id);
        assert.equal(card.prompt,original.prompt);
        assert.equal(card.adopted,original.adopted);
        assert.deepEqual(card.versions,original.versions);
        assert.equal(result.sent.length,1);
        state={...state,assets:result.assets,bible:result.bible};
    }
    for(const name of ['港区档案室（日·外）','港区档案室（夜）','港区档案室（日·大雨）','港区档案室（回忆·日）','港区另一间档案室（日）']){
        assert.equal(plan.findMergeTarget(state.assets,name,[],{kind:'scene'}),null,name);
    }
});
test('原场头、位置与动作不能取代返回的场景名称',async()=>{
    const {extract}=setup();
    const saved=room('北港库房（白天）',{id:'past',adopted:'p1',versions:[{id:'p1'}],description:'盐仓内墙为石砌。'});
    const source='2-1、盐仓 白天 内\n△老周回到北港库房，关上铁门。';
    const ep={id:'e2',adaptedScript:source};
    const asset=room('盐仓',{timeOfDay:'白天',intExt:'内'});
    const run=(adaptedScript,prior=[saved])=>extract({...ep,adaptedScript},[{assets:[asset]}],{assets:prior,episodes:[ep]});
    const found=await run(source);
    assert.equal(found.assets.length,2);
    assert.equal(found.assets[0].adopted,'p1');
    assert.equal(found.assets[0].aliases,undefined);
    assert.equal(found.assets[1].name,asset.name);
    assert.equal((await run(source.replace('北港库房','另一座库房'))).assets.length,2);
    assert.equal((await run(source,[{...saved,name:'北港库房（夜）'}])).assets.length,2);
    assert.equal((await run(source,[saved,{...saved,id:'other'}])).assets.length,3);
});
test('同一场头返回不同长短名时，各自进总表，不覆写旧卡的描述和采用图',async()=>{
    const {extract,plan,script}=setup();
    const previous={id:'old',title:'入馆',adaptedScript:'1-1、北岸展厅 日 内\n△日光透入。'};
    const ep={id:'next',title:'展柜',adaptedScript:'2-1、展柜前 日 内\n△她在北岸展厅的展柜前，俯身查看铜铭牌。'};
    const [heading]=script.extractScriptHeadings(ep.adaptedScript);
    const prior=await extract(previous,[{assets:[room('北岸展厅',{timeOfDay:'日',intExt:'内'})]}]);
    const [card]=prior.assets;
    Object.assign(card,{adopted:'original',versions:[{id:'original',url:'original.jpg'}]});
    const project={...prior,episodes:[previous,ep]};
    for (const name of [heading.sceneName,heading.fullLabel]) {
        const result=await extract(ep,[{
            assets:[room(name,{description:'展柜前固定铜铭牌。'})],
        }],plain(project));
        assert.equal(result.assets.length,2);
        assert.equal(result.assets[0].id,card.id);
        assert.equal(result.assets[0].adopted,card.adopted);
        assert.deepEqual(result.assets[0].versions,card.versions);
        assert.deepEqual(result.bible.scenes.map(a=>a.name),[card.name,name]);
        assert.ok(result.bible.scenes[1].description.includes('铜铭牌'));
        assert.equal(plan.findSceneForHeading(result.assets,heading)?.id,result.assets[1].id);
    }
});

test('长短名不能越过原文证据、时段、内外景及候选唯一性核对',async()=>{
    const {extract,script}=setup();
    const ep={id:'next',adaptedScript:'2-1、展柜前 日 内\n△她在北岸展厅的展柜前，俯身查看铜铭牌。'};
    const [heading]=script.extractScriptHeadings(ep.adaptedScript);
    const old=room('北岸展厅',{id:'saved',timeOfDay:'日',intExt:'内'});
    const view=room(heading.sceneName,{description:'展柜前固定铜铭牌。'});
    const project={assets:[old],episodes:[ep]};
    for (const [assets,adaptedScript=ep.adaptedScript] of [
        [[view],'△她在北岸展厅的展柜前，俯身查看铜铭牌。'],
        [[{...view,timeOfDay:'夜'}]],
        [[{...view,intExt:'外'}]],
        [[view,room(heading.fullLabel)]],
    ]) {
        const result=await extract({...ep,adaptedScript},[{assets}],plain(project));
        assert.ok(result.assets.length>1);
        const saved=result.assets.find(a=>a.id===old.id);
        assert.ok(!saved.aliases?.length);
        assert.ok(!saved.description?.includes('铜铭牌'));
    }
});

test('已存在同名空卡，仅将新集可修改段复用到之前唯一正确的图，已锁定内容不动',()=>{
    const {castContinuity}=setup();
    const old=room('温室（日）',{id:'original',adopted:'v',versions:[{id:'v'}]});
    const unused=room('温室（日）',{id:'new',versions:[]});
    const seg={id:'p1',assets:['new'],sceneId:'new',chenyuRefs:['new']};
    const project={assets:[old,unused],episodes:[{id:'a',segments:[{assets:['original']}]},
        {id:'b',segments:[seg,{...seg,id:'p2',prompt:'已写'}]}]};
    const result=castContinuity.reconcileEpisode(project,'b').project;
    assert.equal(result.episodes[1].segments[0].sceneId,'original');
    assert.deepEqual(plain(result.episodes[1].segments[0].chenyuRefs),['original']);
    assert.equal(result.episodes[1].segments[1].sceneId,'new');
    assert.equal(project.episodes[1].segments[0].sceneId,'new');
});
