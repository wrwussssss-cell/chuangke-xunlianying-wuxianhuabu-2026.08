import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const person = (id,name,other={})=>({id,name,kind:'character',...other});
const room = (name,other={})=>({kind:'scene',name,...other});
const plain = value=>JSON.parse(JSON.stringify(value));

function setup() {
    const env = vm.createContext({});
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-cast-continuity','engine-video-prompt']) {
        const url = new URL('../static/js/drama-engine/'+name+'.js',import.meta.url);
        vm.runInContext(readFileSync(url,'utf8'),env,{filename:name});
    }
    const {bible,plan,script,skills} = env.DramaEngine;
    skills.getAssetPlanningInstructions = async ()=>'';
    skills.getPlanInstructions = async ()=>'';
    skills.resolveAssetPromptRule = ()=>'test';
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
    return {bible,plan,script,extract,videoPrompt:env.DramaEngine.videoPrompt};
}

test('场景短名有唯一完整位置和时段作证，不触发第二次提取，清晨与夜场不串用',async()=>{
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
        assert.equal(plan.findSceneForHeading(result.assets,morning)?.name,rows[0].name);
        assert.equal(plan.findSceneForHeading(result.assets,night)?.name,rows[1].name);
        assert.equal(plan.findSceneForHeading([result.assets.find(a=>a.name===rows[0].name)],night),null);
    }
    const again = await extract(episode,[{assets:rows}]);
    const saved = await extract(episode,[{assets:[room('天文台观测广场（次日清晨）')]}],{...again,episodes:[episode]});
    assert.deepEqual(saved.assets.map(a=>a.id),again.assets.map(a=>a.id));
});

test('同一场所时段字段、括号、分隔符三种写法可复用，换时、不同空间不合并',()=>{
    const {bible}=setup();
    const draft=bible.mergeBibleIncremental(null,{scenes:[
        room('北区·会议室·清晨'),room('北区·会议室（清晨）'),room('北区·会议室',{timeOfDay:'清晨'}),
        room('北区·会议室·夜'),room('北区·培训室·清晨'),
    ]});
    assert.deepEqual(plain(draft.scenes.map(s=>s.name)),['北区·会议室·清晨','北区·会议室·夜','北区·培训室·清晨']);
});

test('补缺按首次结果增量请求，保留长目录末项，拒绝全表重发夹带的无关卡和重用的模型编号',async()=>{
    const {extract}=setup();
    const ep={id:'e',adaptedScript:'1-1、试车场 日 外\n△引擎启动。\n1-2、车棚 夜 内\n△灯亮。'};
    const first=[room('试车场（日）',{id:'A01',prompt:'构图'.repeat(8000)}),person('A02','唐允'),{id:'A03',kind:'prop',name:'调度指令单'}];
    const second=[room('场地新名称（日）',{id:'A01'}),person('A02','唐允（第二版）'),
        room('车棚（夜）',{id:'A01'}),{id:'A04',kind:'prop',name:'无关票据'}];
    const result=await extract(ep,[{assets:first},{assets:second}]);
    assert.equal(result.sent.length,2);
    const retry=result.sent[1];
    assert.deepEqual(retry.missingSceneHeadings,['车棚（夜）']);
    assert.deepEqual(retry.existingAssets.map(x=>x.name),['唐允','试车场（日）','调度指令单']);
    assert.ok(retry.existingAssets.every(x=>!x.prompt && x.kind && x.id));
    assert.deepEqual(result.assets.map(a=>a.name),['唐允','试车场（日）','车棚（夜）','调度指令单']);
    assert.equal(new Set(result.assets.map(a=>a.id)).size,4);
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
        const result=await extract(ep,[{assets:first},{scenes:[room('钟楼前庭（清晨）')]}]);
        assert.equal(result.sent.length,2);
        assert.equal(plan.findSceneForHeading(result.assets,heading)?.name,'钟楼前庭（清晨）');
        assert.equal(result.assets.length,first.length+1);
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
        assert.equal(result.assets.length,1);
        assert.equal(plan.findAssetByName(result.assets,'character','夏雨')?.id,'existing');
        assert.deepEqual(result.assets[0].versions,old.versions);
        assert.equal(result.assets[0].adopted,'still');
        assert.equal(result.assets[0].voice,'清澈');
        assert.deepEqual(project,original);
    }
    for (const alt of [{gender:'男'},{stageLook:'十年后'}]) {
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

test('重识别保留当前台词的独立声源，保护未锁段、已编排段和其他集，旧在场记录不沿用',async()=>{
    const {plan,videoPrompt}=setup();
    const child=person('child','程乐（幼年）',{characterName:'程乐',voice:'童声'});
    const adult=person('adult','程乐',{voice:'低沉'});
    const assets=[child,adult,room('走廊',{id:'hall'}),person('extra','无关角色')];
    const source='△孩子走过走廊。\n程乐内心声：我记得这里。';
    const dialogue=[{mode:'inner',voiceover:true,speaker:'程乐',text:'我记得这里。'}];
    const [seed]=await plan.bindEpisodeSegmentsPass({episode:{id:'e'},assets,
        segments:[{id:'s',source,dialogue,assets:['child','hall'],sceneId:'hall'}],
        llm:async()=>({bindings:[{segmentId:'s',primarySceneId:'hall',characterIds:['child'],
            voiceSources:[{cue:1,characterId:'adult'}],presence:{presentCharacterIds:['child'],reason:'旧状态'}}]})});
    assert.deepEqual(plain(seed.assets),['child','hall']);
    for (const mode of ['open','locked','other']) {
        const original={id:'e',segments:[mode==='locked' ? {...seed,prompt:'已编排'} : seed]};
        const other={id:'f',segments:[{id:'else',source:'△门关上了。',assets:['hall'],sceneId:'hall'}]};
        const episode=mode==='other' ? other : original;
        const project={assets,episodes:[original,other]};
        const before=plain(project);
        const res=await plan.reextractEpisodeAssets({episode,project,llm:async()=>({
            assets:[],drop:['adult','extra'],bindings:[{segmentId:'s',scene:'走廊',characters:['程乐（幼年）'],
                presence:{departedCharacterIds:['child']}}],
        })});
        assert.deepEqual(plain(res.droppedAssetIds),['extra']);
        const seg=mode==='other' ? seed : res.segments[0];
        assert.deepEqual(plain(seg.presence.voiceSources),plain(seed.presence.voiceSources));
        assert.equal(videoPrompt.mapDialogueToSubjects(dialogue,[child],res.assets,{presence:seg.presence})[0].characterId,'adult');
        assert.ok(!seg.assets.includes('adult'));
        if (mode==='open') {
            assert.deepEqual(plain(seg.presence.departedCharacterIds),['child']);
            assert.ok(!seg.presence.reason);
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
            llm:async()=>({assets:[],bindings:[],drop:['extra']})});
        const [seg]=result.segments;
        assert.equal(videoPrompt.mapDialogueToSubjects(dialogue,[child],result.assets,{presence:seg.presence})[0].characterId,expected);
        assert.deepEqual(plain(result.droppedAssetIds),['extra']);
        if (expected==='adult') assert.equal(seg.presence,undefined);
    }
});

test('重识别缺答或只回人物时不恢复同地错误时段，真实插叙仍可保留',async()=>{
    const {plan}=setup();
    const source='1-1、靶场 下午 外\n△小程架好器械。';
    const wrong=room('靶场（上午）',{id:'am'}),right=room('靶场（下午）',{id:'pm'});
    const actor=person('c','小程');
    for (const extra of [[],[right]]) for (const bindings of [[],[{segmentId:'s',characters:['小程']}],
        [{segmentId:'s',characters:['小程'],scene:'靶场（上午）'}]]) {
        const episode={id:'e',segments:[{id:'s',source,assets:['c','am'],sceneId:'am'}]};
        const project={assets:[actor,wrong,...extra],episodes:[episode]};
        const result=await plan.reextractEpisodeAssets({episode,project,llm:async()=>({assets:[],bindings})});
        const [seg]=result.segments;
        assert.equal(seg.sceneId,extra.length?'pm':'');
        assert.deepEqual(plain(seg.assets).sort(),extra.length?['c','pm']:['c']);
    }
    const episode={id:'e',segments:[{id:'s',source:source+'\n△（闪回）早上训练。',assets:['c','am'],sceneId:'am'}]};
    const result=await plan.reextractEpisodeAssets({episode,project:{assets:[actor,wrong,right],episodes:[episode]},
        llm:async()=>({assets:[],bindings:[]})});
    assert.equal(result.segments[0].sceneId,'am');
});
