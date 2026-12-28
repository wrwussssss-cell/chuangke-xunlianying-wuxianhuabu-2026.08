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
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-cast-continuity','engine-video-prompt']) {
        vm.runInContext(read('drama-engine/'+name),env,{filename:name});
    }
    const e=env.DramaEngine;
    e.skills.getPlanInstructions=async()=>'';
    e.skills.getVideoPromptInstructions=async()=>'';
    const studio=read('drama-studio');
    env.characterKey=name=>name.normalize('NFKC').toLowerCase();
    const valid=vm.runInContext(studio.slice(studio.indexOf('function separateLookBeats('),studio.indexOf('function checkCharacterLooks('))+
        '\nseparateLookBeats',env);
    return {...e,valid};
};
async function prepare(source,binding,answer,extra={}) {
    const engine=setup();
    const episode={id:'e',adaptedScript:source};
    const project={assets,episodes:[episode]};
    let calls=0;
    const sent=[];
    const result=await engine.plan.planEpisodeAndAssets({project,episode,uid:()=> 'seg',
        newAsset:a=>({...a,id:'added'+a.name}),llm:async(_,input)=>{
            const body=JSON.parse(input.slice(input.indexOf('{')));
            sent.push(body);
            if (++calls===1) return {segments:[{startLine:1,endLine:body.lines.length,assetIds:['dock','pilot']}]};
            if (calls===2) return {bindings:[{segmentId:'seg',characterIds:['pilot'],...binding}]};
            if (answer instanceof Error) throw answer;
            return {segments:[{segmentId:'seg',...answer}]};
        },...extra});
    Object.assign(episode,{segments:result.segments});
    Object.assign(project,{bible:result.bible,questions:result.questions,assets:result.assets});
    return {project,episode,segment:result.segments[0],sent,...engine};
}

test('后一次绑定用独立动作纠正初始候选，换装后按正确阶段发声，不把电话声带入画面',async()=>{
    const source='△她把制服挂到墙上。\n△她穿着便装走向出口。\n苏欣：我到了。\n余飞（电话）：好。';
    const changed={primarySceneId:'dock',characterIds:['pilot','casual'],
        looks:[{assetId:'pilot',evidence:'把制服挂到墙上'},{assetId:'casual',evidence:'穿着便装走向出口'}]};
    const {segment,valid,sent}=await prepare(source,changed);
    assert.ok(!sent[1].segments[0].candidateAssetIds.includes('casual'));
    assert.equal(sent.length,2);
    assert.deepEqual(plain(segment.assets),['pilot','casual','dock']);
    assert.equal(segment.dialogue[0].characterId,'casual');
    assert.ok(valid([actor,stage],segment));
    assert.equal(valid([actor,stage],{...segment,source:'△她停下。'}),false);
    assert.equal(valid([actor,stage],{...segment,storyboardData:{shots:[{visibleCharacterIds:['pilot','casual']}]}}),false);
    const wrong=await prepare(source,{...changed,looks:[changed.looks[0],{assetId:'casual',evidence:'我到了。'}]});
    assert.ok(!wrong.segment.assets.includes('casual'));
});

test('首稿漏拍已核实造型，导演重排可在独立镜头中恢复，禁止随意补入未绑定的人物',async()=>{
    const source='△她穿制服停下。\n△她换好便装走向出口。';
    const changed={primarySceneId:'dock',characterIds:['pilot','casual'],
        looks:[{assetId:'pilot',evidence:'穿制服停下'},{assetId:'casual',evidence:'换好便装走向出口'}]};
    const {segment,project,episode,videoPrompt,skills}=await prepare(source,changed);
    segment.seconds=11;
    const refs=segment.assets.map((id,i)=>({...assets.find(a=>a.id===id),subject:i+1}));
    const shot=(id,action)=>({action,sceneId:'dock',visibleCharacterIds:[id],dialogue:[]});
    const first=shot('pilot','她穿制服停下。');
    const draft={blocking:'苏欣站在码头。',sceneId:'dock',characterIds:['pilot'],
        shots:[first,shot('pilot','她整理衣袖。')],endState:'她低头。'};
    const run=id=>videoPrompt.composeSegmentVideoPrompt({project,episode,segment,references:refs,cameraDirection:true,
        llm:async(system,text)=>{
            if(system===skills.RUNTIME_RULES.CAMERA_PLAN)return {segments:[{id:'seg',plan:['她停下','她离开']}]};
            if(system===skills.RUNTIME_RULES.CAMERA_REVIEW){
                const row=JSON.parse(text.slice(text.indexOf('{'))).segments[0];
                assert.ok(row.characters.casual);
                assert.ok(row.checks.some(s=>s.includes('casual')));
                return {segments:[{id:'seg',endState:'她走向出口。',recut:[first,shot(id,'她换好便装走向出口。')]}]};
            }
            return {storyboard:draft};
        }});
    const result=await run('casual');
    assert.ok(result.compiledRefs.some(a=>a.id==='casual'),JSON.stringify(result.questions));
    assert.equal(result.checks.some(q=>q.includes('casual')),false);
    const wrong=await run('caller');
    assert.ok(!wrong.compiledRefs.some(a=>a.id==='caller'));
});

test('增量补正只接收当前段的动作证据，保留已用卡，禁用无关人物及错误段落',async()=>{
    const source='△她穿制服检查仪表，之后换上礼服进入宴会厅。\n余飞（电话）：到了。';
    const fix={scene:{name:'宴会厅',description:'吊灯下铺着地毯。',evidence:'进入宴会厅'},
        looks:[{baseId:'pilot',assetId:'pilot',evidence:'穿制服检查仪表'},
            {baseId:'pilot',name:'苏欣（礼服）',description:'深蓝礼服',evidence:'换上礼服'},
            {baseId:'caller',assetId:'caller',evidence:'进入宴会厅'}]};
    const binding={primarySceneId:null,missingLook:true,questions:['确认灯光']};
    const {project,segment,sent,bible,episode}=await prepare(source,binding,fix);
    assert.equal(sent.length,3);
    assert.deepEqual(sent[2].segments[0].reviewIds,['pilot']);
    assert.ok(!sent[2].assets.some(a=>a.id==='caller'));
    assert.equal(segment.sceneId,'added宴会厅');
    assert.deepEqual(plain(segment.assets),['pilot','added苏欣（礼服）','added宴会厅']);
    assert.deepEqual(plain(project.assets.find(a=>a.id==='dock')),room);
    assert.equal(project.assets.length,assets.length+2);
    assert.equal(project.assets.at(-1).gender,'女');
    assert.equal(project.bible.scenes[0].name,'宴会厅');
    assert.deepEqual(plain(bible.segmentAssetQuestions(project,episode,segment)),['确认灯光']);
    for(const invalid of [{...fix,segmentId:'other'},{scene:{...fix.scene,evidence:'到了。'}},
        {looks:[{...fix.looks[1],name:'余飞（礼服）'}]}]){
        const rejected=await prepare(source,binding,invalid);
        assert.equal(rejected.segment.sceneId,'');
        assert.equal(rejected.project.assets.length,assets.length);
    }
});

test('补正失败仍可用文字场景编排，旧地点不从站位或镜头自动回填，段号疑问只进入相应段落',async()=>{
    const binding={primarySceneId:null,questions:['落地地点待补']};
    const source='△她走进月光照亮的展馆。';
    const {segment,episode,project,videoPrompt,sent,bible}=await prepare(source,binding,new Error('断开'));
    assert.equal(sent.length,3);
    const refs=[{...actor,subject:1}];
    let attempts=0;
    const result=await videoPrompt.composeSegmentVideoPrompt({project,episode,segment,references:refs,llm:async(_,text)=>{
        const body=JSON.parse(text.slice(text.indexOf('{')));
        assert.equal(body.assets.some(a=>a.kind==='scene'),false);
        assert.equal(body.direction.seg.sceneMode,'missing');
        assert.ok(body.direction.seg.assetQuestions.includes('落地地点待补'));
        attempts++;
        return {storyboard:{blocking:'苏欣站在码头另一侧。',sceneId:'dock',characterIds:['pilot'],
            shots:[{sceneId:'dock',action:'苏欣缓步向前。',visibleCharacterIds:['pilot'],dialogue:[]}],endState:'停步。'}};
    }});
    assert.equal(attempts,1);
    assert.deepEqual(plain(result.compiledRefs.map(r=>r.id)),['pilot']);
    assert.equal(result.syncedSceneId,'');
    assert.equal(result.storyboard.shots[0].sceneId,'');
    const other={id:'other',source,assets:['pilot']};
    episode.segments.push(other);
    assert.deepEqual(plain(bible.segmentAssetQuestions(project,episode,other)),[]);
    const none=await prepare(source,{...binding,sceneMode:'none'});
    assert.equal(none.sent.length,2);
    const abort=Object.assign(new Error('停止'),{name:'AbortError'});
    await assert.rejects(prepare(source,binding,abort),{name:'AbortError'});
});

test('明确只在画外发声的角色等到正式绑定再判定，保留原句、以往人物和实际露脸的无声角色',async()=>{
    const source='△广播中传来余飞的声音。\n余飞（画外音）：准备出发。\n苏欣：收到。';
    const prior=[room,actor,stage];
    const params={assetsBeforeReading:prior};
    const {project,segment,plan,script,videoPrompt}=await prepare(source,{primarySceneId:'dock'},null,params);
    const parsed=script.parseScriptLines(source);
    assert.deepEqual([...plan.offscreenSpeakerIds(assets,parsed)],['caller']);
    assert.equal(plan.offscreenSpeakerIds(assets,[...parsed,{speaker:'余飞',mode:'spoken'}]).size,0);
    assert.equal(plan.offscreenSpeakerIds(assets,[{speaker:'余飞',mode:'message',remoteCutaway:true}]).size,0);
    assert.equal(project.assets.some(a=>a.id==='caller'),false);
    const cue=videoPrompt.mapDialogueToSubjects(segment.dialogue,[actor],project.assets)[0];
    assert.equal(cue.inlineExtra,true);
    assert.equal(cue.voiceover,true);
    assert.equal(cue.text,'准备出发。');
    const priorUse=await prepare(source,{primarySceneId:'dock'});
    assert.ok(priorUse.project.assets.some(a=>a.id==='caller'));
    const seen=await prepare(source+'\n△余飞放下话筒，默默走进屋里。',{
        primarySceneId:'dock',characterIds:['pilot','caller']},null,params);
    assert.ok(seen.project.assets.some(a=>a.id==='caller'));
    assert.ok(seen.segment.assets.includes('caller'));
});

test('重识别明确缺场景不继承旧图，有历史成片的段落与用户已选版本不动',async()=>{
    const {plan}=setup();
    const s={id:'s',source:'△她向远处走去。',assets:['pilot','dock'],sceneId:'dock'};
    const locked={...s,id:'locked',outputs:[{id:'movie'}],visualPlan:{questions:['旧问题']}};
    const episode={id:'e',segments:[s,locked]};
    const result=await plan.reextractEpisodeAssets({episode,project:{assets,episodes:[episode]},
        llm:async()=>({bindings:episode.segments.map(row=>({segmentId:row.id,scene:null,characters:['苏欣（制服）']}))})});
    assert.equal(result.segments[0].sceneId,'');
    assert.equal(result.segments[0].visualPlan.sceneMode,'missing');
    assert.deepEqual(plain(result.segments[0].assets),['pilot']);
    assert.deepEqual(plain(result.segments[1]),locked);
    assert.deepEqual(plain(result.assets.find(a=>a.id==='dock')),room);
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
            if (body.lines) return {segments:[{startLine:1,endLine:body.lines.length,assetIds}]};
            return {bindings:binding ? [{segmentId:'part',...binding}] : []};
        }});
    assert.deepEqual(sent[0].assets.map(a=>a.id),['A01','A02']);
    assert.deepEqual(sent[1].segments[0].candidateAssetIds,expected);
    assert.equal(result.segments[0].sceneId,final[0] || '');
    assert.deepEqual(plain(result.segments[0].assets),final);
    return result;
}

test('宽泛场头只与第二张图部分重名时，保留主场景及切镜顺序',async()=>{
    await sceneProposal('1-1、展馆外 日 外\n△她沿门廊走下坡道，踏上石桥。',
        ['展馆入口与坡道（日）','展馆外石桥（日）'],['A01','A02'],['room0','room1']);
});

test('宽泛场头不替换已选的同阶段单图，也不追加未出镜的相邻地点',async()=>{
    await sceneProposal('1-1、展馆外 日 外\n△她在门廊尽头的坡道上停下脚步。',
        ['展馆入口与坡道（日）','展馆外石桥（日）'],['A01'],['room0']);
});

test('复绑只回人物、道具或次景时，不把宽泛场头或次景提升为主景',async()=>{
    const source='1-1、展馆外 日 外\n△她沿门廊走下坡道，踏上石桥。';
    const names=['展馆入口与坡道（日）','展馆外石桥（日）'];
    for (const binding of [{characterIds:[],propIds:[]},{sceneIds:['room1']},{sceneIds:[]},
        {primarySceneId:'removed',sceneIds:['room1']}]) {
        const result=await sceneProposal(source,names,['A01','A02'],['room0','room1'],binding);
        assert.ok(result.questions.some(q=>q.includes('主场景')));
    }
    await sceneProposal(source,names,['A01'],['room0'],{characterIds:[]});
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
        [{primarySceneId:null,sceneMode:'none',sceneIds:[]},[]],
    ]) {
        await sceneProposal(source,names,['A01','A02'],['room0','room1'],binding,expected);
    }
});

test('明确场头仍排除同地错时图，并纠正同一建筑中选错的独立房间',async()=>{
    const source='1-1、展馆展厅 日 内\n△灯光照亮展台。';
    for (const wrong of ['展馆展厅（夜）','展馆仓库（日）']) {
        await sceneProposal(source,[wrong,'展馆展厅（日）'],['A01'],['room1']);
    }
});
