import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const plain = data => JSON.parse(JSON.stringify(data));
const read = name => readFileSync(new URL('../static/js/'+name+'.js',import.meta.url),'utf8');
const room={id:'dock',kind:'scene',name:'码头',adopted:'v1',versions:[{id:'v1',url:'saved.png'}]};
const actor={id:'pilot',kind:'character',name:'苏欣（制服）',characterName:'苏欣',gender:'女',aliases:['苏欣']};
const stage={...actor,id:'casual',name:'苏欣（便装）',aliases:[]};
const call={id:'caller',kind:'character',name:'余飞'};
const assets=[actor,stage,room,call];
const setup=()=>{
    const env=vm.createContext({});
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-asset-prompt','engine-cast-continuity','engine-video-prompt']) {
        vm.runInContext(read('drama-engine/'+name),env,{filename:name});
    }
    const e=env.DramaEngine;
    e.skillLoader=path=>readFileSync(new URL('../static/drama-skills/'+path,import.meta.url),'utf8');
    e.skills.getPlanInstructions=async()=>'';
    e.skills.getVideoPromptInstructions=async()=>'';
    const studio=read('drama-studio');
    env.characterKey=name=>name.normalize('NFKC').toLowerCase();
    const valid=vm.runInContext(studio.slice(studio.indexOf('function separateLookBeats('),studio.indexOf('function checkCharacterLooks('))+
        '\nseparateLookBeats',env);
    return {...e,valid};
};
async function prepare(source,binding,{questions=[],proposals,...extra}={}) {
    const engine=setup();
    const episode={id:'e',adaptedScript:source};
    const project={assets,episodes:[episode]};
    const sent=[];
    let index=0;
    const result=await engine.plan.planEpisodeAndAssets({project,episode,uid:()=> 'seg'+(++index),
        llm:async(_,input)=>{
            const body=JSON.parse(input.slice(input.indexOf('{')));
            sent.push(body);
            if (sent.length===1) return {segments:proposals || [{title:'出发',boundaryBefore:'neutral',reason:'开场',
                startLine:1,endLine:body.lines.length,duration:6,assetIds:['A03','A01']}],questions:[]};
            assert.equal(sent.length,2,'绑定后不得要求额外的专用补正回包');
            assert.equal(body.operation,'bind-segment-assets');
            if (binding instanceof Error) throw binding;
            const rows=Array.isArray(binding) ? binding : [binding];
            assert.equal(body.segments.length,rows.length);
            return {bindings:rows.map((row,i)=>({segmentId:body.segments[i].id,sceneIds:[],characterIds:['pilot'],propIds:[],...row})),questions};
        },...extra});
    Object.assign(episode,{segments:result.segments});
    Object.assign(project,{bible:result.bible,questions:result.questions,assets:result.assets});
    return {project,episode,segment:result.segments[0],sent,...engine};
}

test('两拍分别绑定后合段，保留各自造型和电话声源，段末在场不新增电话人',async()=>{
    const source='△她把制服挂到墙上。\n△她穿着便装走向出口。\n苏欣：我到了。\n余飞（电话）：好。';
    const proposals=[
        {title:'挂起制服',boundaryBefore:'neutral',reason:'开场',startLine:1,endLine:1,duration:5,assetIds:['A03','A01']},
        {title:'接听电话',boundaryBefore:'continue',reason:'同场接续',startLine:2,endLine:4,duration:6,assetIds:['A03']},
    ];
    const {episode,segment,valid,sent}=await prepare(source,[
        {primarySceneId:'dock',characterIds:['pilot']},
        {primarySceneId:'dock',characterIds:['casual'],presence:{presentCharacterIds:['casual'],departedCharacterIds:[],
            presentPropIds:[],removedPropIds:[],reason:'换好便装，仍在码头。'}},
    ],{proposals});
    assert.equal(sent.length,2);
    assert.deepEqual(sent[1].segments.map(s=>s.candidateAssetIds),[['dock','pilot'],['dock']]);
    assert.equal(episode.segments.length,1);
    assert.deepEqual(plain(segment.assets),['dock','pilot','caller','casual']);
    assert.deepEqual(plain(segment.plannedBeats.map(b=>b.assetIds)),[['dock','pilot'],['dock','caller','casual']]);
    assert.deepEqual(plain(segment.presence.presentCharacterIds),['casual']);
    assert.equal(segment.dialogue[0].speaker,'苏欣');
    assert.deepEqual(sent[1].segments[1].requiredCharacterIds,['caller']);
    assert.equal(segment.dialogue[1].speaker,'余飞');
    assert.ok(valid([actor,stage],segment));
    assert.equal(valid([actor,stage],{...segment,source:'△她停下。'}),false);
});

test('同一拍同时返回两套造型不能证明各自独立出镜，已有分镜时按实际镜头核对',async()=>{
    const source='△她穿制服停下。\n△她换好便装走向出口。';
    const {segment,valid}=await prepare(source,{primarySceneId:'dock',characterIds:['pilot','casual']});
    assert.deepEqual(plain(segment.assets),['dock','pilot','casual']);
    assert.equal(valid([actor,stage],segment),false);
    const saved=(...shots)=>({...segment,storyboardData:{shots:shots.map(visibleCharacterIds=>({visibleCharacterIds}))}});
    assert.equal(valid([actor,stage],saved(['pilot'],['casual'])),true);
    assert.equal(valid([actor,stage],saved(['pilot','casual'])),false);
    assert.equal(valid([actor,stage],saved(['pilot'],['caller'])),false);
});

test('绑定回报缺资产只登记缺口，下一次提取按缺景段号处理，保留已有采用图',async()=>{
    const source='△她穿制服检查仪表，之后换上礼服进入宴会厅。\n余飞（电话）：到了。';
    const missingAssets=[{kind:'scene',name:'宴会厅'},{kind:'character',name:'苏欣（礼服）'}];
    const {project,segment,sent,bible,episode}=await prepare(source,{primarySceneId:null,missingAssets},
        {questions:['确认灯光']});
    assert.equal(sent.length,2);
    assert.equal(segment.sceneId,'');
    assert.deepEqual(plain(segment.assets),['caller','pilot']);
    assert.deepEqual(plain(segment.missingAssets),missingAssets);
    assert.deepEqual(plain(project.assets.find(a=>a.id==='dock')),room);
    assert.equal(project.assets.length,assets.length);
    const payload=bible.extractionPayload(project,episode);
    assert.deepEqual(plain(payload.missingSceneSegments),[segment.id]);
    assert.deepEqual(plain(payload.segments[0].assetIds),['caller','pilot']);
    assert.ok(project.questions.includes('确认灯光'));
    assert.ok(project.questions.some(q=>q.includes('没有绑定主场景')));
});

test('缺少主场景时不能把未绑定的旧场景从分镜补回，原版校验退回一次后保留原稿',async()=>{
    const source='△她走进月光照亮的展馆。';
    const {segment,episode,project,videoPrompt,sent}=await prepare(source,{primarySceneId:null});
    assert.equal(sent.length,2);
    assert.equal(segment.sceneId,'');
    assert.deepEqual(plain(segment.assets),['pilot']);
    assert.ok(project.questions.some(q=>q.includes('没有绑定主场景')));
    const refs=[{...actor,subject:1}];
    const before=plain(segment);
    let attempts=0;
    await assert.rejects(videoPrompt.composeSegmentVideoPrompt({project,episode,segment,references:refs,llm:async(_,text)=>{
        if (attempts===0) {
            const body=JSON.parse(text.slice(text.indexOf('{')));
            assert.equal(body.assets.some(a=>a.kind==='scene'),false);
        } else assert.match(text,/每段需要引用一项已选场景资产/u);
        attempts++;
        return {characters:[],questions:[],segments:[{id:segment.id,storyboard:{
            blocking:'苏欣站在码头另一侧。',sceneId:'dock',characterIds:['pilot'],propIds:[],voiceOnlyCharacterIds:[],
            shots:[{sceneId:'dock',action:'苏欣缓步向前。',visibleCharacterIds:['pilot'],dialogue:[]}]}}]};
    }}),/每段需要引用一项已选场景资产/u);
    assert.equal(attempts,2);
    assert.deepEqual(plain(segment),before);
    const abort=Object.assign(new Error('停止'),{name:'AbortError'});
    await assert.rejects(prepare(source,abort),{name:'AbortError'});
});

test('画外声源与原句保留，已建卡的发声人不会变成临时角色',async()=>{
    const source='△广播中传来余飞的声音。\n余飞（画外音）：准备出发。\n苏欣：收到。';
    const prior=[room,actor,stage];
    const params={assetsBeforeReading:prior};
    const {project,segment,plan,script,videoPrompt}=await prepare(source,{primarySceneId:'dock'},params);
    const parsed=script.parseScriptLines(source);
    assert.deepEqual([...plan.offscreenSpeakerIds(assets,parsed)],['caller']);
    assert.equal(plan.offscreenSpeakerIds(assets,[...parsed,{speaker:'余飞',mode:'spoken'}]).size,0);
    assert.equal(plan.offscreenSpeakerIds(assets,[{speaker:'余飞',mode:'message',remoteCutaway:true}]).size,0);
    assert.ok(project.assets.some(a=>a.id==='caller'));
    assert.ok(segment.assets.includes('caller'));
    const cue=videoPrompt.mapDialogueToSubjects(segment.dialogue,[actor],project.assets)[0];
    assert.equal(cue.inlineExtra,false);
    assert.equal(cue.characterId,'caller');
    assert.equal(cue.voiceover,true);
    assert.equal(cue.text,'准备出发。');
    const priorUse=await prepare(source,{primarySceneId:'dock'});
    assert.ok(priorUse.project.assets.some(a=>a.id==='caller'));
    const seen=await prepare(source+'\n△余飞放下话筒，默默走进屋里。',{
        primarySceneId:'dock',characterIds:['pilot','caller']},params);
    assert.ok(seen.project.assets.some(a=>a.id==='caller'));
    assert.ok(seen.segment.assets.includes('caller'));
});

test('rescan 不剥离已用图也不向缺景段继承旧图，跨集引用、历史成片和用户已选版本不动',async()=>{
    const {plan}=setup();
    const shared={id:'hall',kind:'scene',name:'大厅',versions:[]};
    const prior={id:'first',segments:[{id:'past',source:'△穿过大厅。',assets:['hall'],sceneId:'hall'}]};
    const saved=plain(prior);
    const s={id:'s',source:'△她向远处走去。',assets:['pilot','dock'],sceneId:'dock'};
    const locked={...s,id:'locked',assets:['pilot'],sceneId:'',outputs:[{id:'movie'}],visualPlan:{questions:['旧问题']}};
    const gap={id:'gap',source:'△她停下脚步。',assets:['pilot'],sceneId:'',visualPlan:{sceneMode:'missing'}};
    const episode={id:'e',segments:[s,locked,gap]};
    const result=await plan.reextractEpisodeAssets({episode,project:{assets:[...assets,shared],episodes:[prior,episode]},
        llm:async(system,user)=>{
            assert.match(system,/本次是重新识别人物、场景、物品/u);
            assert.match(system,/existingSceneBindings/u);
            assert.match(user,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/u);
            const payload=JSON.parse(user.slice(user.indexOf('{')));
            assert.ok(payload.missingSceneSegments.includes('gap'));
            assert.ok(!payload.missingSceneSegments.includes('s'));
            return {assets:[],drop:['hall','dock'],questions:[]};
        }});
    assert.deepEqual(plain(result.droppedAssetIds),[]);
    assert.deepEqual(prior,saved);
    assert.deepEqual(plain(result.assets.find(a=>a.id==='hall')),shared);
    assert.equal(result.segments[0].sceneId,'dock');
    assert.deepEqual(plain(result.segments[0].assets),['pilot','dock']);
    assert.deepEqual(plain(result.segments[1]),locked);
    assert.equal(result.segments[2].sceneId,'');
    assert.equal(result.segments[2].visualPlan.sceneMode,'missing');
    assert.deepEqual(plain(result.segments[2].assets),['pilot']);
    assert.deepEqual(plain(result.assets.find(a=>a.id==='dock')),room);
});

test('F-07 重识别数组回包先保护跨集、采用图和锁定段，再按原版引用落盘',async()=>{
    const {plan}=setup();
    const shared={id:'shared',name:'外景',kind:'scene'};
    const unused={id:'unused',name:'废稿',kind:'prop'};
    const locked={id:'done',source:'△她检查仪表。',assets:['pilot'],outputs:[{id:'video'}]};
    const open={id:'open',source:'△她拿出收据。',assets:['unused']};
    const prior={id:'first',segments:[{id:'past',source:'△远处山林。',assets:['shared'],sceneId:'shared'}]};
    const episode={id:'second',segments:[open,locked]};
    const project={episodes:[prior,episode],assets:[...assets,shared,unused]};
    const before=plain(project);
    const out=await plan.reextractEpisodeAssets({episode,project,newAsset:row=>({...row,id:'receipt'}),
        llm:async()=>({assets:[{kind:'prop',name:'收据',segmentIds:['open']}],
            existingSceneBindings:[{segmentId:'open',assetId:'shared'}],drop:['pilot','dock','shared','unused']})});
    assert.deepEqual(plain(out.droppedAssetIds),['unused']);
    assert.equal(out.assets.find(a=>a.id==='unused').archived,true);
    assert.equal(out.segments[0].sceneId,'shared');
    assert.deepEqual(plain(out.segments[0].assets),['shared','receipt']);
    assert.deepEqual(plain(out.segments[1]),locked);
    assert.deepEqual(plain(out.assets.find(a=>a.id==='dock')),room);
    assert.deepEqual(plain(out.assets.find(a=>a.id==='shared')),shared);
    assert.equal(out.assets.find(a=>a.id==='receipt').name,'收据');
    assert.deepEqual(project,before);
});

// Check the actual candidate list before a second model reply can hide a lost reference.
async function sceneProposal(source,names,assetIds,expected,binding,final=expected) {
    const {plan}=setup();
    const cards=names.map((name,i)=>({id:'room'+i,name,kind:'scene'}));
    const episode={id:'e',adaptedScript:source};
    const sent=[];
    const result=await plan.planEpisodeAndAssets({project:{assets:cards,episodes:[episode]},episode,uid:()=> 'part',
        llm:async(_,input)=>{
            const body=JSON.parse(input.slice(input.indexOf('{')));
            sent.push(body);
            if (body.lines) return {segments:[{title:'进入展馆',boundaryBefore:'neutral',reason:'开场',
                startLine:1,endLine:body.lines.length,duration:5,assetIds}],questions:[]};
            return {bindings:[{segmentId:'part',sceneIds:[],characterIds:[],propIds:[],...binding}],questions:[]};
        }});
    assert.deepEqual(sent[0].assets.map(a=>a.id),['A01','A02']);
    assert.deepEqual(sent[1].segments[0].candidateAssetIds,expected);
    assert.equal(result.segments[0].sceneId,final[0] || '');
    assert.deepEqual(plain(result.segments[0].assets),final);
    return result;
}

test('宽泛场头只与第二张图部分重名时，保留主场景及切镜顺序',async()=>{
    await sceneProposal('1-1、展馆外 日 外\n△她沿门廊走下坡道，踏上石桥。',
        ['展馆入口与坡道（日）','展馆外石桥（日）'],['A01','A02'],['room0','room1'],
        {primarySceneId:'room0',sceneIds:['room1']});
});

test('宽泛场头不替换已选的同阶段单图，也不追加未出镜的相邻地点',async()=>{
    await sceneProposal('1-1、展馆外 日 外\n△她在门廊尽头的坡道上停下脚步。',
        ['展馆入口与坡道（日）','展馆外石桥（日）'],['A01'],['room0'],{primarySceneId:'room0'});
});

test('正式绑定漏回或误填主场景需修复，不能把候选或次景直接提升为主景',async()=>{
    const {plan}=setup();
    const cards=['展馆入口与坡道（日）','展馆外石桥（日）'].map((name,i)=>({id:'room'+i,name,kind:'scene'}));
    const segment={id:'part',source:'1-1、展馆外 日 外\n△她沿门廊走下坡道，踏上石桥。',sceneId:'room0',assets:['room0','room1']};
    const before=plain(segment);
    for (const invalid of [{},{primarySceneId:'removed'},{primarySceneId:null}]) {
        let calls=0;
        await assert.rejects(plan.bindEpisodeSegmentsPass({assets:cards,segments:[segment],requireBindings:true,
            llm:async()=>{
                calls++;
                return {bindings:[{segmentId:'part',sceneIds:['room1'],characterIds:[],propIds:[],...invalid}],questions:[]};
            }}),/主场景必须|每段绑定须写 segmentId 和 primarySceneId/u);
        assert.equal(calls,2);
        assert.deepEqual(segment,before);
    }
});

test('复绑缺主景时保留已纠正的昼夜版本和旧集原有图版',async()=>{
    const {plan}=setup();
    const cards=[{...room,id:'am',name:'码头（白天）',versions:[{id:'v1',url:'day.png'}]},
        {...room,id:'pm',name:'码头（夜）'}];
    const source='2-1、码头 白天 外\n△她上船了。';
    const previous={id:'old',sceneId:'pm',assets:['pm'],versions:{pm:'v1'}};
    const segment={id:'new',source,sceneId:'pm',assets:['pm']};
    const episode={id:'e2',segments:[segment]};
    const project={assets:cards,episodes:[{id:'e1',segments:[previous]},episode]};
    const saved=plain(project);
    const [bound]=await plan.bindEpisodeSegmentsPass({project,episode,segments:episode.segments,assets:cards,
        llm:async()=>({bindings:[{segmentId:segment.id,sceneIds:['pm']}]})});
    assert.equal(bound.sceneId,'am');
    assert.deepEqual(plain(bound.assets),['am']);
    assert.deepEqual(plain(project),saved);
});

test('复绑有明确主景时按本次选择替换，明确无需场景时不恢复候选',async()=>{
    const source='1-1、展馆外 日 外\n△她沿门廊走下坡道，踏上石桥。';
    const names=['展馆入口与坡道（日）','展馆外石桥（日）'];
    for (const [binding,expected] of [
        [{primarySceneId:'room1',sceneIds:['room0']},['room1','room0']],
        [{primarySceneId:'room1',sceneIds:[]},['room1']],
        [{primarySceneId:'room0'},['room0']],
        [{primarySceneId:null,sceneIds:[]},[]],
    ]) {
        await sceneProposal(source,names,['A01','A02'],['room0','room1'],binding,expected);
    }
});

test('场头同地错时或同楼不同房间的错误候选，交给正式绑定纠正',async()=>{
    const source='1-1、展馆展厅 日 内\n△灯光照亮展台。';
    for (const wrong of ['展馆展厅（夜）','展馆仓库（日）']) {
        await sceneProposal(source,[wrong,'展馆展厅（日）'],['A01'],['room0'],{primarySceneId:'room1'},['room1']);
    }
});
