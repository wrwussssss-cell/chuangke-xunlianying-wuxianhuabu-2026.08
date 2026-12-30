import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKILLS_DIR = path.join(ROOT, 'static', 'drama-skills');
const ENGINE_DIR = path.join(ROOT, 'static', 'js', 'drama-engine');

function createEngineSandbox() {
    const sandbox = { window: {}, globalThis: null, console };
    sandbox.globalThis = sandbox.window;
    const files = [
        'aifisher-core.js',
        'engine-skills.js',
        'engine-script.js',
        'engine-bible.js',
        'engine-plan.js',
        'engine-asset-prompt.js',
        'engine-video-prompt.js',
    ];
    for (const f of files) {
        vm.runInNewContext(fs.readFileSync(path.join(ENGINE_DIR, f), 'utf8'), sandbox, { filename: f });
    }
    const eng = sandbox.window.DramaEngine;
    eng.skillLoader = async (relPath) => fs.readFileSync(path.join(SKILLS_DIR, relPath), 'utf8');
    return eng;
}


const assets=[
    {id:'lead',kind:'character',name:'小晴',englishName:'Xiao Qing',voice:'平和女声',description:'穿灰衣'},
    {id:'friend',kind:'character',name:'阿宁',englishName:'A Ning',voice:'清亮女声'},
    {id:'room',kind:'scene',name:'展厅'},
];
const references=assets.map((a,i)=>({...a,subject:i+1}));
const dialogue=[
    {speaker:'小晴',text:'我昨天把信寄走了。',mode:'inner',voiceover:true},
    {speaker:'阿宁',text:'真的？'},
];
function setup(llm, lines=dialogue){
    const segment={id:'now',sceneId:'room',title:'来信',source:'△小晴收拾展柜。\n小晴内心声：我昨天把信寄走了。\n阿宁：真的？',assets:assets.map(a=>a.id),seconds:8,dialogue:lines};
    const episode={id:'e',title:'开场',adaptedScript:segment.source,segments:[
        {id:'prev',source:'门开了。',endState:'两人走进展厅。'}, segment, {id:'next',source:'她们离开。'},
    ]};
    const project={style:'真人写实',episodes:[episode],assets};
    return {project,episode,segment,references,llm};
}
const shot=(action,dialogue=[])=>({action:action+'。音效：风声。',dialogue});
const line=(characterId,text,voiceover=false)=>({characterId,text,voiceover});
const board=(...shots)=>({characterIds:['lead','friend'],sceneId:'room',blocking:'小晴站在展厅门口。',endState:'小晴停下。',shots});
const wrap=storyboard=>({segments:[{id:'now',storyboard}]});
const userDoc=text=>JSON.parse(text.slice(text.indexOf('{')).split('\n\n你上一版')[0]);
const planShots=(...events)=>events.map(event=>({visible:'小晴、阿宁',event,sound:'环境音'}));
const proposal=(...events)=>({segments:[{id:'now',shots:planShots(...events)}]});

const stages=[
    {id:'child',kind:'character',name:'徐川（幼年）',characterName:'徐川',aliases:['小徐川'],englishName:'Xu Chuan',voice:'幼年童声，本集无台词'},
    {id:'adult',kind:'character',name:'徐川',characterName:'徐川',englishName:'Xu Chuan',voice:'沉稳男中音'},
    {id:'camp',kind:'scene',name:'营地'},
];
const selectedStages=ids=>ids.map((id,i)=>{
    const {aliases,...ref}=stages.find(a=>a.id===id);
    return {...ref,subject:i+1};
});

test('共用英文名的不同阶段按准确 ID、全名及唯一别名定位，交换图序不改变说话人',()=>{
    const vp=createEngineSandbox().videoPrompt;
    for(const order of [['child','adult'],['adult','child']]){
        const refs=selectedStages(order);
        const mapped=vp.mapDialogueToSubjects([
            {speaker:'徐川',mode:'inner'}, {speaker:'小徐川'}, {speaker:'徐川(幼年)'},
            {characterId:'child',speaker:'徐川'}, {speaker:'Xu Chuan'},
        ],refs,stages);
        assert.deepEqual(mapped.map(d=>d.characterId),['adult','child','child','child','']);
        assert.equal(mapped[0].subject,order.indexOf('adult')+1);
    }
    const child=selectedStages(['child']);
    const [voice,spoken]=vp.mapDialogueToSubjects([{speaker:'徐川',mode:'inner'},{speaker:'徐川'}],child,stages);
    assert.equal(voice.characterId,'adult');
    assert.equal(voice.subject,null);
    assert.equal(spoken.characterId,'child');
    assert.equal(vp.mapDialogueToSubjects([{speaker:'徐川',mode:'inner'}],child,[stages[0]])[0].characterId,'');
});

test('回忆里的幼年形象静默，成年心声单独保留。逐镜出镜名单优先，旧稿依据完整称呼，不误挂同名图',async()=>{
    const vp=createEngineSandbox().videoPrompt;
    for(const [action,visible] of [['小徐川仰头看星星',undefined],['徐川（幼年）望向营火',undefined],
        ['Xu Chuan仰头看星星',['child']],['徐川在远处',['child']],['徐川的脚步传来',[]]]){
        const ctx=setup(async()=>wrap({
            sceneId:'camp',characterIds:['child','adult'],blocking:'山崖下的营地。',endState:'星辰闪烁。',
            shots:[{...shot(action,[line('adult','那年我还很小。',true)]),visibleCharacterIds:visible}],
        }),[{speaker:'徐川',mode:'inner',text:'那年我还很小。'}]);
        ctx.project.assets=stages;
        ctx.references=selectedStages(['child','camp']);
        ctx.segment.assets=['child','camp'];
        ctx.segment.sceneId='camp';
        ctx.segment.source='△'+action+'。\n徐川内心声：那年我还很小。';
        const r=await vp.composeSegmentVideoPrompt(ctx);
        const visual=Array.from(r.compiledRefs).filter(a=>!a.voiceOnlyInSegment).map(a=>a.id);
        assert.deepEqual(visual,visible?.length===0?['camp']:['child','camp']);
        assert.equal(r.compiledRefs.find(a=>a.id==='adult').voiceOnlyInSegment,true);
        assert.match(r.prompt,/沉稳男中音/);
        assert.doesNotMatch(r.prompt,/幼年童声|本集无台词/);
        assert.equal(r.prompt.match(/始终使用一种固定的声音/g)?.length,1);
    }
});

test('两种造型分别出镜，只有实际发声者声明声线，画外标记不吞掉回到现实的出镜',()=>{
    const vp=createEngineSandbox().videoPrompt;
    const references=selectedStages(['child','adult','camp']);
    const mappedDialogue=vp.mapDialogueToSubjects([{speaker:'徐川',text:'我记住了。',voiceover:true}],references,stages);
    const result=vp.compileSegmentPrompt({segment:{sceneId:'camp'},references,mappedDialogue,projectAssets:stages,
        storyboard:{voiceOnlyCharacterIds:['adult'],shots:[
            {...shot('徐川收起背包',[line('adult','我记住了。',true)]),visibleCharacterIds:['child']},
            {...shot('回到此刻，徐川离开营地'),visibleCharacterIds:['adult']},
        ]}});
    assert.deepEqual(Array.from(result.compiledRefs,a=>a.id),['child','adult','camp']);
    assert.match(result.prompt,/<Subject2>，S2 永远是说话人/);
    assert.doesNotMatch(result.prompt,/幼年童声|本集无台词|该人物始终不出镜/);
});

test('reboard 按段发送声源、前后文和原句，拆句保留内心声且补全漏字',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(sys,input)=>{
        assert.match(input,/^请按上述合同处理以下资料/);
        const data=userDoc(input);
        assert.deepEqual(data.requestedSegmentIds,['now']);
        assert.deepEqual(data.neighbours.now,{previous:{sourceTail:'门开了。',lastShot:''},next:{sourceHead:'她们离开。'}});
        assert.deepEqual(data.segments.map(row=>row.id),['prev','now']);
        for(const key of ['direction','performance','pictureAssetIds','movementEvidence']) assert.ok(!(key in data));
        assert.equal(data.requiredDialogue.now[0].characterId,'lead');
        assert.equal(data.requiredDialogue.now[0].voiceover,true);
        assert.ok(sys.includes(eng.skills.RUNTIME_RULES.REBOARD_CONTRACT));
        return wrap(board(shot('小晴抬眼',[line('lead','我昨天')]),shot('阿宁转头',[line('friend','真的？')])));
    });
    ctx.episode.segments[0].boundaryAfter='time_short';
    ctx.segment.boundaryAfter='parallel';
    const result=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    assert.equal(result.prompt.match(/off-screen voiceover/g).length,2);
    assert.match(result.prompt,/把信寄走了。/);
    assert.match(result.prompt,/S2\) says:\n<d>\[Chinese\]真的？/);
});
test('fAt 依据已核实的原文和角色还原错人、添字与乱序，不交付错稿，网络错误不重试',async()=>{
    const eng=createEngineSandbox();
    for(const bad of [[line('friend','我昨天把信寄走了。'),line('friend','真的？')],
        [line('lead','我昨天就把信寄走了。'),line('friend','真的？')],
        [line('friend','真的？'),line('lead','我昨天把信寄走了。')]]){
        let calls=0;
        const ctx=setup(async(sys,input,...args)=>{
            assert.equal(args.at(-1).maxRepairs,0);
            calls++;
            return wrap(board(shot('小晴抬眼',bad)));
        });
        const result=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
        assert.equal(calls,1);
        assert.deepEqual(Array.from(result.storyboard.shots[0].dialogue,d=>[d.characterId,d.text,d.voiceover]),
            [['lead',dialogue[0].text,true],['friend',dialogue[1].text,false]]);
        assert.doesNotMatch(result.prompt,/昨天就/);
    }
    let network=0;
    await assert.rejects(eng.videoPrompt.composeSegmentVideoPrompt(setup(async()=>{network++;throw Error('offline');})),/offline/);
    assert.equal(network,1);
});
test('路人跨镜说完一句，系统提示只有一份，保留画外通话者的资产绑定',async()=>{
    const eng=createEngineSandbox();
    let calls=0;
    const ctx=setup(async(_,input)=>{
        calls++;
        const data=userDoc(input);
        assert.equal(data.requiredSoundLines.now.length,2);
        assert.match(data.requiredSoundLines.now[1].voice,/系统音/);
        return wrap(board(
            shot('小晴抬头。保安甲（声源在画面中，粗声）：“先别走，”'),
            shot('小晴看表。保安甲（声源在画面中，粗声）：“等我！”'),
            shot('小晴看向手机，听筒里的阿宁还在问',[line('friend','真的？',true)]),
        ));
    },[{speaker:'保安甲',text:'先别走，等我！'},{speaker:'系统',text:'校验完成。'},{speaker:'阿宁',text:'真的？',mode:'phone'}]);
    const result=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    assert.equal(calls,1);
    for(const text of ['先别走','等我','校验完成','真的']) assert.equal(result.prompt.split(text).length,2);
    assert.match(result.prompt,/阿宁是画外声音来源/);
    assert.equal(result.syncedAssetIds,null);
    assert.ok(result.compiledRefs.some(r=>r.id==='friend' && r.voiceOnlyInSegment));
    assert.equal(result.prompt.match(/<d>/g).length,1);
});
test('内心声引入额外场景只提示核对，保留原稿明确的切景',async()=>{
    const eng=createEngineSandbox();
    const extra={id:'extra',name:'码头',kind:'scene'};
    for(const explicit of [true,false]){
        let calls=0;
        const ctx=setup(async()=>{
            calls++;
            const s=shot('小晴站在门边',[line('lead','我昨天把信寄走了。',true),line('friend','真的？')]);
            s.sceneId='extra';
            return wrap(board(s));
        });
        ctx.project.assets=[...assets,extra];
        if(explicit)ctx.segment.source+='\n△（闪切）码头，小晴抱着信。';
        const result=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
        assert.equal(calls,1);
        assert.equal(result.storyboard.shots[0].sceneId,'extra');
        assert.equal(result.questions.some(q=>q.includes('码头')),!explicit);
    }
});
test('未拆集定向修改仅接收目标 id，保留原稿并重排场次',async()=>{
    const eng=createEngineSandbox();
    let calls=0;
    const ctx=setup(async(sys,input)=>{
        assert.ok(sys.includes(eng.skills.RUNTIME_RULES.REVISE_CONTRACT));
        const data=userDoc(input);
        assert.deepEqual(data.targets,[{kind:'episode',id:'e'}]);
        assert.match(data.episodes[0].script,/收拾展柜/);
        return {episodes:[{id:++calls===1?'other':'e',script:'4-1、展厅 日 内\n人物：小晴\n△小晴关上展柜。'}]};
    });
    ctx.episode.segments=[];
    const result=await eng.videoPrompt.reviseDramaTarget({...ctx,targetKind:'episode',target:ctx.episode,instruction:'改为关门'});
    assert.match(result.script,/^1-1、展厅/);
    assert.equal(calls,2);
    assert.match(ctx.episode.adaptedScript,/收拾展柜/);
});

test('定向修改只参照本集原稿，压缩其他集后仍能核对进出动作', async()=>{
    const eng=createEngineSandbox();
    const source='小晴从车站赶来，跑进展厅，收起雨伞。';
    const ctx=setup(async (system,input)=>{
        const data=userDoc(input);
        assert.equal(data.sourceScript.text,source);
        assert.equal(Object.hasOwn(data,'movementEvidence'),false);
        assert.equal(data.episodes.length,1);
        assert.doesNotMatch(system,/movementEvidence/);
        return {episodes:[{id:'e',script:'1-1、展厅 日 内\n人物：小晴\n△小晴跑进展厅，收起雨伞。'}]};
    });
    ctx.episode.originalSource=source;
    ctx.project.sourceScript={text:'其他集，小晴走出展厅。'};
    ctx.project.episodes.push({id:'other',adaptedScript:'别集'.repeat(54000),segments:[]});
    const result=await eng.videoPrompt.reviseDramaTarget({...ctx,targetKind:'episode',target:ctx.episode,instruction:'压缩本集'});
    assert.match(result.script,/跑进展厅/);
});

test('超长项目只收窄上下文，不截断目标分镜或原对白',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(_,input)=>{
        assert.ok(input.length<120000);
        const doc=userDoc(input);
        assert.equal(doc.segments.length,1);
        assert.equal(doc.segments[0].sourceText,ctx.segment.source);
        assert.equal(doc.requiredDialogue.now.length,2);
        return wrap(board(shot('小晴和阿宁',[line('lead','我昨天把信寄走了。',true),line('friend','真的？')])));
    });
    ctx.episode.segments[0].prompt='很长的旧镜头'.repeat(22000);
    await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
});

test('长项目触发空间限制时，只能腾出已同步的缓存，保留未同步草稿和较新的标签页',()=>{
    const data=new Map([['project:a','{"rev":3}'],['synced:a','2'],['project:b','{"rev":1}'],['synced:b','1']]);
    const localStorage={
        get length(){return data.size;},key:i=>[...data.keys()][i],
        getItem:k=>data.get(k), removeItem:k=>data.delete(k),
        setItem(){throw Object.assign(new Error('quota'),{name:'QuotaExceededError'});},
    };
    const studio=fs.readFileSync(path.join(ROOT,'static/js/drama-studio.js'),'utf8');
    const scope={localStorage,project:{id:'c'},prefix:'',productionSync:new Map(),projectSyncErrors:new Map()};
    vm.runInNewContext(studio.slice(studio.indexOf('const projectMemoryCache'),studio.indexOf('function readProject('))+
        'store("project:c",{rev:4});this.memory=memoryOnlyDrafts;',scope);
    assert.ok(data.has('project:a'));
    assert.ok(!data.has('project:b'));
    assert.ok(scope.memory.has('c'));
    assert.equal(scope.cachedProject('c').rev,4);
    data.set('project:c','{"rev":5}');
    assert.equal(scope.cachedProject('c').rev,5);
});

test('移除画外音人物图再定向修改，旧图号有空位也不和场景共用编号',async()=>{
    const eng=createEngineSandbox();
    const result=eng.videoPrompt.compileSegmentPrompt({
        segment:{id:'now',sceneId:'room'},
        references:[references[0],references[2]],projectAssets:assets,
        storyboard:board({...shot('小晴闭嘴听，听筒里的阿宁还在问',[line('friend','真的？',true)]),sceneId:'room'}),
        mappedDialogue:[{characterId:'friend',phoneOnly:true,text:'真的？',voiceover:true}],
    });
    assert.match(result.prompt,/阿宁是画外声音来源/);
    assert.match(result.prompt,/S2 为画外声/);
    assert.match(result.prompt,/<Subject 3>是展厅场景/);
    assert.ok(result.syncedAssetIds?.includes('friend'));
});

test('定向改机位时按演员 ID 提示临时加戏，不凭简称拒绝合法首稿',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(null);
    ctx.project.assets=[...assets,{id:'boss',kind:'character',name:'展厅负责人'}];
    const speaking=shot('小晴叹气，阿宁站在门边',[line('lead','我昨天把信寄走了。',true),line('friend','真的？')]);
    ctx.segment.storyboardData=board(speaking);
    let attempts=0;
    const result=await eng.videoPrompt.reviseDramaTarget({...ctx,target:ctx.segment,targetKind:'segment',instruction:'改为近景',
        llm:async()=>{
            attempts++;
            return wrap({...board(shot('画面切到负责人查信'),speaking),characterIds:['lead','friend','boss']});
        }});
    assert.equal(attempts,1);
    assert.match(result.review,/展厅负责人/);
    assert.match(result.prompt,/查信/);
});

test('跨闪回时只取上段真实末镜，前文保留完整行，失效节拍不入包',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(_,input)=>{
        const data=userDoc(input);
        const n=data.neighbours.now;
        assert.equal(n.previous.lastShot,'镜头停在水面。');
        assert.deepEqual(Object.keys(n).sort(),['next','previous']);
        assert.equal(Object.hasOwn(n.previous,'endState'),false);
        assert.equal(n.previous.sourceTail,'第二行\n第三行\n第四行');
        assert.equal(data.precedingSceneText.now,'第一行\n第二行\n第三行\n第四行');
        assert.deepEqual(data.plannedBeats.now.map(b=>b.assetIds),[['room'],['lead']]);
        return wrap(board(shot('小晴站在展柜前')));
    },[]);
    ctx.segment.source='△展厅开门。\n\n△小晴入场。';
    ctx.segment.plannedBeats=[{sourceText:'△展厅开门。',assetIds:['room']},{sourceText:'△小晴入场。',assetIds:['lead']}];
    const prev=ctx.episode.segments[0];
    Object.assign(prev,{sceneId:'lake',endState:'旧值',source:'1-2、湖畔 日 外\n第一行\n第二行\n第三行\n第四行',
        storyboardData:{endState:'水面渐暗。',shots:[{action:'镜头停在水面。'}]}});
    ctx.episode.segments.unshift({id:'early',sceneId:'room',endState:'展柜在门旁。'});
    await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    delete prev.storyboardData;
    delete prev.endState;
    prev.prompt='[Shot 1]\n手改稿不伪装为末帧';
    prev.source='甲'.repeat(550)+'\n'+'乙'.repeat(520);
    ctx.segment.assets=['room'];
    ctx.llm=async(_,input)=>{
        const data=userDoc(input);
        assert.equal(data.neighbours.now.previous.lastShot,'');
        assert.equal(data.neighbours.now.previous.sourceTail,'乙'.repeat(520));
        assert.deepEqual(data.plannedBeats,{});
        return wrap(board(shot('展厅开门')));
    };
    await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
});

test('本段锁定旧图时用该版本的外观与布局，初编及定向修改均检查版本和图片地址',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(_,input)=>{
        const data=userDoc(input);
        const room=data.assets.find(a=>a.id==='room');
        if(data.requestedSegmentIds){
            assert.deepEqual(data.sceneLayoutsBySegment.now,{room:'入口在左'});
            assert.equal(room.prompt,undefined);
            assert.equal(room.description,undefined);
        }else{
            assert.deepEqual(data.sceneLayoutsBySegment.now,{room:'入口在左'});
            assert.equal(room.prompt,'白墙木门');
            assert.equal(room.description,'白墙木门');
        }
        assert.doesNotMatch(input,/蓝墙旧提示/);
        return wrap(board(shot('小晴打开木门')));
    },[]);
    const room={...assets[2],prompt:'蓝墙旧提示',adopted:'v2',photoLayout:'入口在右',photoLayoutVersion:'v2',
        versions:[{id:'v1',url:'one',photoLayout:'入口在左',photoLayoutUrl:'one'},{id:'v2',url:'two'}]};
    ctx.project.assets=[assets[0],assets[1],room];
    const ref={...references[2],mode:'image',version:'v1',visualDescription:'白墙木门'};
    ctx.references=[references[0],references[1],ref];
    await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    await eng.videoPrompt.reviseDramaTarget({...ctx,target:ctx.segment,targetKind:'segment',instruction:'补充开门时的表情'});
    const layouts=more=>eng.videoPrompt.collectScenePhotoLayouts([{...ref,...more}],ctx.project);
    assert.equal(layouts({mode:'text'}),undefined);
    assert.equal(layouts({version:'v2'})['展厅'],'入口在右');
    room.versions[0].url='swapped';
    assert.equal(layouts({}),undefined);
    assert.equal(layouts({id:'other'}),undefined);
});

test('明确的道具清单优先于描述和同名物品，空清单和旧稿分开处理',()=>{
    const eng=createEngineSandbox();
    const item={id:'key',kind:'prop',name:'七号钥匙'};
    const other={id:'old',kind:'prop',name:'七号钥匙',adopted:'v',versions:[{id:'v',url:'/assets/old.jpg'}]};
    const compile=(props,act,selected=[])=>eng.videoPrompt.compileSegmentPrompt({
        segment:{sceneId:'room',assets:['room',...selected]},references:references.slice(2),mappedDialogue:[],
        projectAssets:[...assets,item,other],storyboard:{...board(shot(act)),...props}
    }).compiledRefs.map(r=>r.id);
    assert.ok(compile({propIds:['key']},'铜片反光，齿口清晰').includes('key'));
    assert.ok(!compile({propIds:[]},'保安提到七号钥匙',['key']).includes('key'));
    assert.deepEqual([...compile({},'他捡起七号钥匙',['key'])],['room','key']);
    assert.deepEqual([...compile({},'他捡起七号钥匙')],['room']);
    assert.deepEqual([...compile({},'他摸着口袋里的七号钥匙',['key'])],['room']);
    assert.deepEqual([...compile({propIds:['key']},'他捡起七号钥匙',['old'])],['room','key']);
});

test('主场景按本次编排，省略镜头场景时切回，纯画外段不清空已绑定声源',()=>{
    const eng=createEngineSandbox();
    const other={id:'dock',name:'码头',kind:'scene',subject:4};
    const res=eng.videoPrompt.compileSegmentPrompt({
        segment:{sceneId:'dock'},references:[references[2],other],mappedDialogue:[],projectAssets:[],
        storyboard:board(shot('展厅门外'),{...shot('码头边'),sceneId:'dock'},shot('门旁空无一人'))
    });
    assert.equal(res.syncedSceneId,'room');
    assert.match(res.prompt,/画面切到<Subject \d+>码头场景/);
    assert.match(res.prompt,/画面切回<Subject \d+>展厅场景/);
    const vo=line('lead','下雨了。',true);
    const only=eng.videoPrompt.compileSegmentPrompt({segment:{},references:[references[0]],mappedDialogue:[vo],
        storyboard:{characterIds:['lead'],voiceOnlyCharacterIds:['lead'],shots:[shot('听筒响起',[vo])]}});
    assert.equal(only.syncedAssetIds,null);
    assert.equal(only.compiledRefs[0].id,'lead');
    assert.match(only.prompt,/本段仅闻其声/);
});

test('既有逐镜出镜名单不自动挪台词，旧稿分句不能跨地点或占用路人发言',async()=>{
    const eng=createEngineSandbox();
    const text='今天早上他已经把全部材料都拿走了，你不用再来。';
    const reply=board({...shot('小晴面向阿宁开口',[line('lead',text)]),visibleCharacterIds:['lead']},
        {...shot('阿宁低头听完沉默'),visibleCharacterIds:['friend']});
    const ctx=setup(async()=>wrap(reply),[{speaker:'小晴',text}]);
    const res=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    assert.equal(res.storyboard.shots[1].dialogue.length,0);
    for(const next of [{...shot('另一处空镜'),sceneId:'pier'},shot('路人甲（声源在画面中）：“请等一等。”')]){
        const shots=[shot('小晴开口',[line('lead',text)]),next];
        eng.videoPrompt.autoDistributeLongDialogue(shots,references);
        assert.equal(shots[1].dialogue.length,0);
    }
});

test('声源占位符和后置说明按原镜消费，不能因两人同框提前补词或重复',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async()=>wrap(board(
        shot('路人甲与路人乙并肩。voice：“开门吧！” 路人甲为画面中青年男声，焦急'),
        {action:'转向窗外。音效：风声；voice：“等等。”，voice：路人乙（声源在画外，女声）。',dialogue:[]},
        shot('脚步传来。voice: "别走"')
    )),[{speaker:'路人甲',text:'开门吧！'},{speaker:'路人乙',text:'等等。'},{speaker:'路人甲',text:'别走'}]);
    const res=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    const shots=res.storyboard.shots;
    assert.match(shots[0].action,/路人甲（声源在画面中青年男声，焦急）：“开门吧！”/);
    assert.doesNotMatch(shots[0].action,/等等/);
    assert.match(shots[1].action,/路人乙（声源在画外，女声）：“等等。”/);
    assert.match(shots[2].action,/路人甲（[^）]+）：“别走”/);
    assert.doesNotMatch(res.prompt,/voice[：:]/);
    for(const text of ['开门吧','等等','别走']) assert.equal(res.prompt.split(text).length,2);
});

test('占位说话人写错或台词虚构不能蒙混过关',async()=>{
    const eng=createEngineSandbox();
    for(const action of ['voice：“停下！”，voice：乘客乙（声源在画面中）','voice：“走吧！”']){
        const ctx=setup(async()=>wrap(board(shot(action))),[{speaker:'乘客甲',text:'停下！'}]);
        await assert.rejects(eng.videoPrompt.composeSegmentVideoPrompt(ctx),/行内声音/);
    }
});

test('图版切换不改变上段真实末镜，归档段和校对备注不污染请求',async()=>{
    const eng=createEngineSandbox();
    for(const swap of [true,false]){
        const ctx=setup(async(_,input)=>{
            const data=userDoc(input), n=data.neighbours.now;
            assert.equal(n.sceneAnchor,undefined);
            assert.equal(n.previous.lastShot,shot('守卫关门').action);
            assert.equal(data.segments[0].storyboard.shots[0].action,'阿宁在小晴右侧。音效：风声。');
            assert.doesNotMatch(input,/过期问题|拱门在右边/);
            return wrap(board(shot('小晴打开门')));
        },[]);
        ctx.references=references.map(r=>r.kind==='scene'?{...r,version:swap?'v2':'v1'}:r);
        const prev=ctx.episode.segments[0];
        Object.assign(prev,{sceneId:'room',promptPictures:[{asset:'room',version:'v1'}],storyboardData:{
            blocking:'天色灰白。机位固定，拱门在左后方。保安尚未出门。',checks:['过期问题'],
            shots:[{action:'阿宁在小晴右侧。音效：风声。',visibleCharacterIds:['lead','friend']},shot('守卫关门')]}});
        ctx.episode.segments.unshift({archived:true,id:'arch',sceneId:'room',storyboardData:{sceneAxis:'拱门在右边'}});
        await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    }
});

test('计量单位与同轴地标翻转提示可定位，正常反打及原文数量不拦截',async()=>{
    const eng=createEngineSandbox();
    for(const correct of [false,true]){
        let requests=0;
        const ctx=setup(async()=>{
            requests++;
            return wrap({...board(shot(correct?'推入五公斤货物。':'推入五小箱货物。')),
                blocking:(correct?'反打。':'沿原轴。')+'货架与灯箱在画面左后方。'});
        },[]);
        ctx.segment.source='△小晴推入五公斤货物。';
        Object.assign(ctx.episode.segments[0],{sceneId:'room',storyboardData:{sceneAxis:'保持货架与柱子在画面右后方。'}});
        const result=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
        assert.equal(requests,1);
        assert.equal(result.questions.length,correct?0:2);
        assert.doesNotMatch(result.prompt,/核对机位|计量单位/);
    }
});

test('临时人物的行内台词提及异地、人物、物品，不因此挂额外参考',async()=>{
    const eng=createEngineSandbox();
    const text='阿宁拿着七号钥匙去了码头！';
    const ctx=setup(async()=>wrap({...board(shot('保安甲（声源在画面中，男声）：“'+text+'”')),characterIds:[]}),
        [{speaker:'保安甲',text}]);
    ctx.references=[references[2]];
    ctx.project.assets=[...assets,{id:'key',kind:'prop',name:'七号钥匙'},{id:'dock',kind:'scene',name:'码头'}];
    const res=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
    assert.deepEqual([...res.compiledRefs].map(r=>r.id),['room']);
    assert.ok(res.prompt.includes(text));
});

test('画外声触发预案和审镜，采纳动作时保留对白、引用和末帧',async()=>{
    const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
    const steps=[];
    const ctx=setup(async(system,input)=>{
        const data=userDoc(input);
        if(system===R.CAMERA_PLAN){
            steps.push('规划');
            assert.equal(data.segments.length,1);
            assert.deepEqual(Object.keys(data),['segments']);
            assert.equal(data.segments[0].sourceText,ctx.segment.source);
            assert.equal(data.segments[0].dialogue[0].speakerName,'小晴');
            assert.doesNotMatch(input,/过期动作|旧提示词/);
            return proposal('隔着展柜观察对方。');
        }
        if(system===R.CAMERA_REVIEW){
            steps.push('审镜');
            const row=data.segments[0];
            assert.equal(row.id,'now');
            assert.match(row.storyboard.shots[0].action,/小晴抬眼/);
            assert.deepEqual(Object.keys(data).sort(),['scenes','segments']);
            assert.deepEqual(data.scenes,{room:'展厅'});
            assert.deepEqual(row.characters,{lead:'小晴',friend:'阿宁'});
            assert.equal(row.originalSourceText,ctx.segment.source);
            assert.deepEqual(row.plan,planShots('隔着展柜观察对方。'));
            return {segments:[{id:'now',edits:[{shot:1,action:'中景，小晴隔着展柜看向阿宁。音效：风声。'}]}]};
        }
        steps.push('编排');
        assert.deepEqual(data.cameraPlan,proposal('隔着展柜观察对方。').segments);
        assert.match(system,/输入中的 cameraPlan 是画面与声轨的草稿/);
        assert.doesNotMatch(input,/过期动作|旧提示词/);
        return wrap(board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('阿宁转头',[line('friend','真的？')])));
    });
    ctx.segment.prompt='旧提示词';
    ctx.segment.storyboardData=board(shot('过期动作'));
    const result=await vp.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
    assert.deepEqual(steps,['规划','编排','审镜']);
    assert.match(result.prompt,/隔着展柜看向阿宁/);
    assert.doesNotMatch(result.prompt,/小晴抬眼|核对展柜/);
    assert.equal(result.cameraReviewStatus,'reviewed');
    assert.match(result.prompt,/off-screen voiceover: <d>\[Chinese\]我昨天把信寄走了。/);
    assert.equal(result.endState,'阿宁转头。');
    assert.deepEqual(Array.from(result.compiledRefs,a=>a.id),['lead','friend','room']);
    for (const source of ['小晴：我回来了。','△小晴走入展柜。','','小晴：这句提到画外音。'])
        assert.equal(vp.needsCameraPlan({source}),false,source);
    for (const source of ['△群聊文字：小晴回来了','小晴（OS）：我回来了。','小晴内心声：我回来了。'])
        assert.equal(vp.needsCameraPlan({source}),true,source);
});
test('错段、空 shots 不得降级为无预案，错误复核仅返修一次，再失败才保留首稿',async()=>{
    const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
    const edit={shot:1,action:'近景，朝窗外望去。音效：风声。'};
    for(const kind of ['wrong-plan','empty-shots','wrong-review','duplicate','range','empty','repaired','network']){
        let plans=0,reviews=0,writes=0;
        const ctx=setup(async(system)=>{
            if(system===R.CAMERA_PLAN){
                plans++;
                return {segments:[{id:kind==='wrong-plan'?'other':'now',shots:kind==='empty-shots'?[]:planShots('小晴看着展柜。')}]};
            }
            if(system===R.CAMERA_REVIEW){
                reviews++;
                if(kind==='network')throw Error('offline');
                const edits=kind==='duplicate'?[edit,edit]:kind==='empty'?[{shot:1,action:'  '}]:
                    kind==='repaired'&&reviews===2?[edit]:[{...edit,shot:3}];
                return {segments:[{id:kind==='wrong-review'?'other':'now',edits}]};
            }
            writes++;
            return wrap(board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('阿宁转头',[line('friend','真的？')])));
        });
        const result=vp.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        if(kind==='wrong-plan'||kind==='empty-shots'){
            await assert.rejects(result,/段落|草稿|规划|方案/);
            assert.deepEqual([plans,writes,reviews],[2,0,0]);
        }else if(kind==='network'){
            await assert.rejects(result,/offline/);
            assert.deepEqual([plans,writes,reviews],[1,1,1]);
        }else{
            const r=await result;
            assert.deepEqual([plans,writes,reviews],[1,1,2],kind);
            assert.equal(r.cameraReviewStatus,kind==='repaired'?'reviewed':'retained',kind);
            assert.match(r.prompt,kind==='repaired'?/朝窗外望去/:/小晴抬眼/);
            assert.equal(r.prompt.split('我昨天把信寄走了。').length,2);
        }
    }
});

test('断点恢复仅审同段首稿，无改动也结清待审，持物手不作为程序退稿依据',async()=>{
    const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
    const ctx=setup(async(system)=>{
        if(system===R.CAMERA_PLAN)return proposal('钥匙留在右手。');
        const draft=board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('特写，阿宁右手握住钥匙',[line('friend','真的？')]));
        draft.endState='阿宁右手仍握钥匙。';
        return wrap(draft);
    });
    const cameraBatch=vp.createCameraBatch({...ctx,segments:[ctx.segment]});
    const draft=await vp.composeSegmentVideoPrompt({...ctx,cameraBatch});
    assert.ok(draft.cameraPending);
    for(const [edits,expected] of [
        [[],null],
        [[{shot:2,action:'近景，阿宁左手握住钥匙。音效：轻响。'}],/左手握住钥匙/],
        [[{shot:2,action:'特写，阿宁右手仍握着钥匙。音效：轻响。'}],/右手仍握着钥匙/],
    ]){
        const steps=[];
        const batch=vp.createCameraBatch({...ctx,segments:[ctx.segment],llm:async(system)=>{
            steps.push(system);
            return {segments:[{id:'now',edits}]};
        }});
        let saved;
        assert.equal(batch.resume(ctx,{...draft.cameraPlan,id:'other'},draft,()=>{}),false);
        assert.equal(batch.resume(ctx,draft.cameraPlan,draft,r=>saved=r),true);
        await batch.flush();
        assert.deepEqual(steps,[R.CAMERA_REVIEW]);
        assert.equal(saved.cameraPending,false);
        assert.equal(saved.cameraReviewStatus,'reviewed');
        if(expected) assert.match(saved.prompt,expected);
        else assert.equal(saved.prompt,draft.prompt);
    }
});

test('同场有编号的临时说话人跨段沿用声线，换场、改名、变声或删段不跨用',async()=>{
    const eng=createEngineSandbox();
    for(const scenario of ['same','changedScene','changedSpeaker','impersonation','archived','unlabelled']){
        const speaker=scenario==='unlabelled'?'保安':'保安甲';
        const other=scenario==='changedSpeaker'?'保安乙':speaker;
        const ctx=setup(async(_,input)=>{
            const voice=userDoc(input).requiredSoundLines.now[0].voice;
            assert.equal(voice.includes('青年男声'),scenario==='same');
            return wrap(board(shot('一名女保安从门口探头说话。'+speaker+'（声源在画面中，女声）：“等一下！”'),shot('小晴停下脚步')));
        },[{speaker,text:'等一下！'}]);
        ctx.segment.source=speaker+(scenario==='impersonation'?'（模仿女声）':'')+'：等一下！';
        Object.assign(ctx.episode.segments[0],{
            sceneId:scenario==='changedScene'?'garden':'room',archived:scenario==='archived',
            storyboardData:board(shot('窗外传来一声招呼。'+other+'（声源在画外，青年男声，音色低沉）：“快来。”')),
        });
        const r=await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
        assert.equal(r.prompt.includes('保安甲（声源在画面中，青年男声，音色低沉）'),scenario==='same');
        assert.equal(r.prompt.includes('女保安从门口'),scenario!=='same');
        assert.equal(r.prompt.split('等一下！').length,2);
        assert.doesNotMatch(r.prompt,/快来/);
    }
});

test('取景、遮挡和表演交给审镜复核，不按动作关键词自动裁定或改写',async()=>{
    const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
    for(const fix of [false,true]){
        let inspected=false;
        const ctx=setup(async(sys,input)=>{
            if(sys===R.CAMERA_PLAN) return proposal('看见展厅来客。');
            if(sys===R.CAMERA_REVIEW){
                inspected=true;
                const row=userDoc(input).segments[0];
                assert.equal(row.storyboard.shots.length,3);
                return {segments:[{id:'now',edits:[]}]};
            }
            return wrap(board(
                shot('特写，只拍鞋尖。她从后台冲出，'+(fix?'镜头拉远跟拍，':'')+'跑过整个舞台。',[line('lead',dialogue[0].text,true)]),
                shot('小晴在左前景，阿宁在右后景。小晴的视线穿过对方落向画面'+(fix?'右':'左')+'侧。',[line('friend','真的？')]),
                shot('小晴双手捧花，阿宁左手抱着包，右手提箱。'+(fix?'小晴放下花，阿宁放下箱。':'')+'两人握手。')
            ));
        });
        const r=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.ok(inspected);
        assert.equal(r.checks.length,0);
        assert.equal(r.cameraReviewStatus,'reviewed');
        assert.match(r.prompt,/整个舞台/);
        assert.doesNotMatch(r.prompt,/限定了近景|核对视线|取消额外接触/);
    }
});

test('定向修改的审镜更新站位和末镜动作，原始临时声音保持顺序', async()=>{
    const eng=createEngineSandbox(), R=eng.skills.RUNTIME_RULES;
    const calls=[];
    const ctx=setup(async(system,input)=>{
        const data=userDoc(input);
        if(system===R.CAMERA_PLAN){
            calls.push(data.segments[0]);
            return proposal('等通知后入场。');
        }
        if(system===R.CAMERA_REVIEW){
            calls.push(data.segments[0]);
            return {segments:[{id:'now',characterIds:['lead','friend'],blocking:'小晴在入口，阿宁在她身后。',
                edits:[{shot:2,action:'全景，小晴进入展厅，阿宁跟上。音效：脚步。'}]}]};
        }
        calls.push(data);
        return wrap(board(shot('小晴侧耳。管理员（声源在画外，男声）：“可以入场。”小晴闻声抬眼',[line('lead','到了。',true)]),
            shot('小晴在门口停下')));
    },[{speaker:'管理员',text:'可以入场。'},{speaker:'小晴',text:'到了。',mode:'voiceover'}]);
    ctx.segment.source='管理员：可以入场。\n小晴内心声：到了。';
    ctx.segment.prompt='本次参考旧稿';
    ctx.episode.segments[2].storyboardData=board(shot('两人并肩。'));
    const result=await eng.videoPrompt.reviseDramaTarget({...ctx,target:ctx.segment,targetKind:'segment',
        cameraDirection:true,instruction:'保持入场顺序'});
    assert.equal(calls.length,3);
    const [plan,main,review]=calls;
    assert.equal(plan.referencePrompt,'本次参考旧稿');
    assert.equal(plan.instruction,'保持入场顺序');
    assert.equal(plan.dialogue,undefined);
    assert.equal(main.requiredDialogue,undefined);
    assert.equal(review.storyboard.shots[0].dialogue[0].characterId,'lead');
    assert.equal(review.storyboard.shots[0].dialogue[0].voiceover,true);
    assert.equal(plan.soundLines[0].text,'可以入场。');
    assert.equal(plan.neighbours,undefined);
    assert.deepEqual(main.cameraPlan[0].shots,review.plan);
    assert.equal(review.originalSourceText,ctx.segment.source);
    assert.equal(review.originalSourceTrace,undefined);
    assert.deepEqual(plan.soundLines,review.soundLines);
    assert.equal(result.kind,'segment');
    assert.match(result.prompt,/人物站位：小晴在入口/);
    assert.match(result.prompt,/侧耳。管理员（[^）]+）：“可以入场。”小晴闻声抬眼。音效：风声/);
    assert.equal(result.endState,'全景，小晴进入展厅，阿宁跟上。');
    assert.equal(result.storyboard.endState,result.endState);
    assert.match(result.prompt,/阿宁跟上。音效：脚步/);
});

test('复核可切换本段已选场景，项目其他场景或人物 ID 均在一次返修后保留首稿',async()=>{
    for(const sceneId of ['yard','other','lead']){
        const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
        const calls=[];
        const ctx=setup(async(system,input)=>{
            calls.push(system===R.CAMERA_PLAN?'plan':system===R.CAMERA_REVIEW?'review':'reboard');
            if(system===R.CAMERA_PLAN) return proposal('切到院中。');
            if(system===R.CAMERA_REVIEW) return {segments:[{id:'now',edits:[
                {shot:2,action:'全景，阿宁抬头。音效：风声。',sceneId}]}]};
            return wrap(board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('阿宁转头',[line('friend','真的？')])));
        });
        const yard={id:'yard',name:'庭院',kind:'scene'};
        ctx.project.assets=[...assets,yard,{id:'other',name:'花园',kind:'scene'}];
        ctx.references=[...references,{...yard,subject:4}];
        ctx.segment.assets.push('yard');
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        if(sceneId==='yard'){
            assert.deepEqual(calls,['plan','reboard','review']);
            assert.equal(result.cameraReviewStatus,'reviewed');
            assert.match(result.prompt,/画面切到<Subject 4>庭院场景/);
            assert.match(result.prompt,/阿宁抬头/);
            assert.deepEqual(Array.from(result.compiledRefs,r=>r.id),['lead','friend','room',sceneId]);
        } else {
            assert.deepEqual(calls,['plan','reboard','review','review']);
            assert.equal(result.cameraReviewStatus,'retained');
            assert.match(result.questions.join(''),/资产|场景/);
            assert.match(result.prompt,/阿宁转头/);
            assert.doesNotMatch(result.prompt,/阿宁抬头|花园/);
        }
    }
});

test('无对白动作和普通现场对白各自只请求一次编排，不发自创镜头字段',async()=>{
    for(const silent of [false,true]){
        const eng=createEngineSandbox(), calls=[];
        const ctx=setup(async(system,input)=>{
            const data=userDoc(input);
            calls.push(data);
            assert.equal(data.segments.at(-1).sourceText,ctx.segment.source);
            assert.equal(data.requiredDialogue.now.length,silent?0:1);
            assert.deepEqual(data.neighbours.now.previous,{sourceTail:'门开了。',lastShot:''});
            for(const key of ['cameraPlan','performance','direction','pictureAssetIds','capacity','assetQuestions'])
                assert.equal(Object.hasOwn(data,key),false,key);
            return wrap(board(shot('小晴推门',silent?[]:[line('lead','来了。')])));
        },silent?[]:[{speaker:'小晴',text:'来了。'}]);
        ctx.segment.source='△小晴推开门。'+(silent?'':'\n小晴：来了。');
        ctx.episode.originalSource=ctx.segment.source;
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(calls.length,1);
        assert.match(result.prompt,/小晴推门/);
        assert.equal(ctx.episode.segments.length,3);
    }
});

test('同一个人的不同造型按当句视角发声，旧台词的绑定、无关人和单纯在场不能改配音',async()=>{
    const e=createEngineSandbox(),vp=e.videoPrompt;
    const dialogue=[{mode:'inner',voiceover:true,speaker:'徐川',text:'我仍记得那座山。'}];
    const segment={id:'s',assets:['child','camp'],dialogue,source:'△远处，孩子背好行囊。\n徐川内心声：我仍记得那座山。'};
    const cast=[...stages,assets[1]];
    const [s]=await e.plan.bindEpisodeSegmentsPass({episode:{id:'e'},segments:[segment],assets:cast,requireBindings:true,
        llm:async(_,msg)=>{
            const beat=JSON.parse(msg).segments[0];
            assert.equal(Object.hasOwn(beat,'voiceChoices'),false);
            assert.equal(beat.sourceText,segment.source);
            assert.deepEqual(beat.requiredCharacterIds,['adult']);
            return {bindings:[{segmentId:beat.id,primarySceneId:'camp',sceneIds:[],characterIds:['child'],propIds:[],
                presence:{presentCharacterIds:['child'],departedCharacterIds:[],presentPropIds:[],removedPropIds:[]}}]};
        }});
    assert.deepEqual(Array.from(s.assets),['camp','adult','child']);
    assert.deepEqual(Array.from(s.presence.presentCharacterIds),['child']);
    assert.equal(Object.hasOwn(s.presence,'voiceSources'),false);
    // 旧项目保存在本地的逐句选择只适用于原句。
    for(const voice of ['adult','child','friend',null]){
        const presence=voice ? {...s.presence,voiceSources:[{...dialogue[0],cue:1,characterId:voice}]} : s.presence;
        const map=lines=>vp.mapDialogueToSubjects(lines,selectedStages(['child','camp']),cast,{presence})[0];
        assert.equal(map(dialogue).characterId,voice==='child'?'child':'adult');
        assert.equal(map([{...dialogue[0],text:'新的想法'}]).characterId,'adult');
    }
});

test('交接只取本集相邻段真实末镜，不追溯其他场次补造最近同景镜头',async()=>{
    const e=createEngineSandbox(), R=e.skills.RUNTIME_RULES;
    const edge=(id,visible,sceneId='room')=>({id,sceneId,source:'△室内。',storyboardData:{
        sceneId,endState:id+'末态',shots:[{action:id+'落点',visibleCharacterIds:visible,sceneId}]}});
    for (const departed of [false,true]) for (const withCast of [false,true]) {
        const rows=[];
        const ctx=setup(async(system,msg)=>{
            const doc=userDoc(msg);
            if(system===R.CAMERA_PLAN)return proposal('反应镜头');
            if(system===R.CAMERA_REVIEW)return {segments:[{id:'now',edits:[]}]};
            rows.push(doc.neighbours.now);
            return wrap(board(shot('小晴回头')));
        },[]);
        ctx.segment.source='△小晴回头。';
        const insert=edge('插入',[]);
        if (withCast) insert.storyboardData.shots.unshift({action:'离开前的坐姿',visibleCharacterIds:['lead']});
        if(departed) insert.presence={departedCharacterIds:['lead']};
        ctx.episode.segments=[edge('双人',['lead','friend']),insert,edge('外景',['lead'],'b'),ctx.segment];
        await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.deepEqual(rows,[{previous:{sourceTail:'△室内。',lastShot:'外景落点'},next:null}]);
    }
});

test('预案多于首稿镜数不退稿，复核修正越界镜号后更新收尾',async()=>{
    const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES;
    let attempts=0;
    const ctx=setup(async(system,msg)=>{
        const data=userDoc(msg);
        if(system===R.CAMERA_PLAN)return proposal('一','二','三','四','五');
        if(system===R.CAMERA_REVIEW){
            const row=data.segments[0];
            assert.equal(row.capacity,undefined);
            assert.equal(row.plan.length,5);
            assert.equal(row.storyboard.shots.length,3);
            return {segments:[{id:'now',edits:[{shot:attempts++?3:4,action:'远景，阿宁离开展馆，沿路走远。音效：脚步。'}]}]};
        }
        return wrap(board(shot('小晴回头'),shot('阿宁点头'),shot('小晴停下')));
    },[]);
    const result=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true,enforceMinCuts:true});
    assert.equal(attempts,2);
    assert.match(result.endState,/沿路走远/);
    assert.equal(result.endState,result.storyboard.endState);
    assert.doesNotMatch(result.endState,/小晴停下/);
});

test('老项目只有阶段名称也能验证发声候选，过期选择不能切换为不相干角色',()=>{
    const vp=createEngineSandbox().videoPrompt;
    const words={speaker:'徐川',mode:'inner',text:'我已经想好了。'};
    const old=stages.map(({characterName,...x})=>x);
    const bind=characterId=>vp.mapDialogueToSubjects([words],[old[0]],[...old,assets[1]],{
        presence:{voiceSources:[{...words,cue:1,characterId}]},
    })[0].characterId;
    assert.equal(bind('child'),'child');
    assert.equal(bind('friend'),'adult');
    old[1].name='徐川（成年）';
    assert.equal(bind('adult'),'adult');
});

test('复核仅采纳合同允许的字段，recut 与 handoff 不改写有效动作或末态',async()=>{
    for(const recut of [true,false]){
        const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES;
        const ctx=setup(async system=>{
            if(system===R.CAMERA_PLAN)return proposal('门口近景');
            if(system===R.CAMERA_REVIEW)return {segments:[{id:'now',edits:[],
                ...(recut ? {recut:[{...shot('小晴右手拿表'),visibleCharacterIds:['lead']}],endState:'小晴左手拿表。'}
                    : {handoff:{objects:'小晴右手拿表。'}})}]};
            return wrap({...board(shot('小晴左手拿表')),endState:'小晴左手拿表。'});
        },[]);
        const r=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.match(r.prompt,/左手拿表/u);
        assert.equal(r.cameraReviewStatus,'reviewed');
        assert.doesNotMatch(r.prompt,/右手拿表/u);
        assert.equal(r.storyboard.handoff,undefined);
    }
});

test('批处理里新增或改过的段落按当前原文和时长单独规划，落稿后都有明确复核结果',async()=>{
    for (const mismatch of ['id','source','seconds']){
        const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
        const planned=[],reviewed=[],composed=[];
        const ctx=setup(async(system,input)=>{
            const data=userDoc(input);
            if (system.startsWith(R.CAMERA_PLAN)) {
                planned.push(...data.segments);
                return proposal('推门。');
            }
            if (system.startsWith(R.CAMERA_REVIEW)){
                reviewed.push(...data.segments);
                return {segments:[{id:'now',edits:[]}]};
            }
            composed.push(...data.cameraPlan);
            return wrap(board(...['钥匙转动','门把压下','小晴推门','阿宁转身','小晴停步'].map(x=>shot(x))));
        },[]);
        ctx.segment.source='△群聊文字：小晴推门，阿宁转身，小晴停步。';
        ctx.segment.seconds=7;
        const snapshot={...ctx.segment,[mismatch]:mismatch==='seconds'?15:'old'};
        const batch=vp.createCameraBatch({...ctx,segments:[snapshot]});
        const draft=await vp.composeSegmentVideoPrompt({...ctx,cameraBatch:batch,cameraDirection:true});
        assert.equal(draft.cameraPending,true);
        let saved;
        batch.record(ctx.segment.id,draft,r=>{saved=r;});
        await batch.flush();
        assert.equal(planned.length,1);
        assert.equal(planned[0].sourceText,ctx.segment.source);
        assert.equal(planned[0].duration,7);
        assert.equal(planned[0].capacity,undefined);
        assert.equal(composed.length,1);
        assert.equal(composed[0].id,'now');
        assert.equal(reviewed.length,1);
        assert.equal(reviewed[0].storyboard.shots.length,5);
        assert.equal(saved.cameraPending,false);
        assert.equal(saved.cameraReviewStatus,'reviewed');
        assert.equal(saved.storyboard.shots.length,5);
    }
});

test('相邻场头、闪回及多场只按 _Et 取前文，不通过自创时段字段控制取景',async()=>{
    for (const mode of ['same','different','multiple','synonym','paired','orphan','otherSet','deleted','stillInMemory']){
        const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
        const seen=[];
        const ctx=setup(async(system,msg)=>{
            const d=userDoc(msg);
            if (system===R.CAMERA_PLAN || system===R.CAMERA_REVIEW){
                seen.push(d.segments[0].precedingSceneText);
                assert.equal(d.segments[0].scriptHeading,undefined);
                if (system===R.CAMERA_PLAN) return proposal('看画');
                return {segments:[{id:'now',edits:[]}]};
            }
            seen.push(d.precedingSceneText.now);
            return wrap(board(shot('阿宁抬头看画',[line('lead','怎么回事？',true)])));
        },[{speaker:'小晴',voiceover:true,text:'怎么回事？'}]);
        ctx.episode.segments[0]={id:'prev',sceneId:mode==='different'?'else':'room',source:'1-2、展厅 下午 内\n△两个人走进来。'};
        if (['paired','orphan','otherSet','deleted','stillInMemory'].includes(mode)){
            const origin=ctx.episode.segments[0];
            if(mode!=='orphan')origin.boundaryAfter='flashback_in';
            if(mode==='otherSet')origin.sceneId='other';
            ctx.episode.segments.splice(1,0,
                {id:'memory',sceneId:'else',deletedAt:mode==='deleted'?1:undefined,source:'1-3、旧教室 清晨 内'},
                {id:'memory2',sceneId:'else',source:'△窗帘飘动。',boundaryAfter:mode==='stillInMemory'?'continuous':'flashback_out'},
                {id:'return',sceneId:'room',source:'△她站起身。'});
        }
        ctx.segment.source=(mode==='multiple'?'1-3、办公室 上午 内\n△她起身。\n1-4、展厅 下午 内\n':'')+'△阿宁抬头看画。\n小晴内心声：怎么回事？';
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        const expected=mode==='multiple'?'':ctx.episode.segments.at(-3).id==='return'?'△她站起身。':'△两个人走进来。';
        assert.deepEqual(seen,[expected,expected,expected]);
        assert.equal(result.questions.some(q=>q.includes('交接时段')),false);
        assert.equal(result.cameraReviewStatus,'reviewed');
    }
});

test('原版 vCe 不按动作关键词推断跨镜声画顺序，也不重复派发原文核对',async()=>{
    const act='船长解开系在岸上的缆绳',speech='启航！';
    const original='“'+speech+'”'+act+'。';
    for(const mode of ['reverse','same','normal','repeated','flashback','fixed','no-source']){
        const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
        const visibleCharacterIds=['lead','friend'];
        const history=[],talk={...shot('小晴开口',[line('lead',speech)]),visibleCharacterIds},action={...shot(act),visibleCharacterIds};
        const ctx=setup(async(system,input)=>{
            const data=userDoc(input);
            assert.notEqual(system,R.CAMERA_PLAN);
            assert.notEqual(system,R.CAMERA_REVIEW);
            history.push(data);
            return wrap(board(...(mode==='same'?[{...action,dialogue:talk.dialogue}]:['normal','fixed'].includes(mode)?[talk,action]:[action,talk])));
        },[{speaker:'小晴',text:speech}]);
        ctx.segment.source='小晴：'+speech+'\n△'+(mode==='flashback'?'闪回：':'')+act+'。';
        ctx.episode.originalSource=mode==='no-source'?'':original+(mode==='repeated'?'“'+speech+'”':'');
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(history.length,1,mode);
        assert.deepEqual(history[0].requiredDialogue.now,[line('lead',speech)]);
        assert.equal(history[0].direction,undefined);
        assert.equal(result.questions.some(s=>s.includes('跨镜声画顺序')),false,mode+JSON.stringify(result.questions));
    }
});

test('原句允许拆镜，复核仅替换动作，不采纳夹带的改人、换字或乱序台词',async()=>{
    for(const mode of ['ok','speaker','word','order','direction']){
        const e=createEngineSandbox(), R=e.skills.RUNTIME_RULES;
        const take=(action,...lines)=>({...shot(action,lines),visibleCharacterIds:['lead','friend']});
        const ctx=setup(async system=>{
            if(system===R.CAMERA_PLAN)return proposal('展厅全景');
            if(system===R.CAMERA_REVIEW){
                const lines=[line('lead','我昨天，',true),line(mode==='speaker'?'friend':'lead',mode==='word'?'把信收好了。':'把信寄走了。',true),
                    line('friend','真的？',mode==='direction')];
                if(mode==='order')lines.reverse();
                return {segments:[{id:'now',edits:[{shot:1,action:'手指松开。音效：风声。',dialogue:lines}]}]};
            }
            return wrap(board(take('小晴走来',line('lead','我昨天，',true)),take('小晴停下',line('lead','把信寄走了。',true)),take('阿宁开口',line('friend','真的？'))));
        });
        const r=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(r.cameraReviewStatus,'reviewed',mode);
        assert.equal(r.storyboard.shots.length,3);
        assert.match(r.prompt,/手指松开/);
        assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].characterId),['lead','lead','friend']);
        assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].voiceover),[true,true,false]);
        assert.equal(r.storyboard.shots.map(s=>s.dialogue[0].text).join('').replace(/，/gu,''),'我昨天把信寄走了。真的？');
    }
});

test('复核中未挂图声音被增删、换人或乱序时，保持原声且接受新画面',async()=>{
    for (const mode of ['ok','speaker','duplicate','order']){
        const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES;
        const take=(action)=>({...shot(action),visibleCharacterIds:['lead','friend']});
        const say=(text,role='广播员')=>role+'（声源在画外，清晰男声）：“'+text+'”';
        const ctx=setup(async system=>{
            if(system===R.CAMERA_PLAN)return proposal('展柜近景');
            if(system===R.CAMERA_REVIEW){
                const words=mode==='order'?'请离场，闭馆了。':mode==='duplicate'?'闭馆了，请离场，请离场。':'闭馆了，请离场。';
                return {segments:[{id:'now',edits:[{shot:1,action:'展柜熄灯。'+say(words,mode==='speaker'?'导游':'广播员')+'音效：风声。'}]}]};
            }
            return wrap(board(take('展柜光线变暗。'+say('闭馆了，请离场。')),take('门口传来脚步。')));
        },[{speaker:'广播员',text:'闭馆了，请离场。',voiceover:true}]);
        ctx.segment.source='△展柜熄灯。\n广播员（画外）：闭馆了，请离场。';
        const r=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(r.cameraReviewStatus,'reviewed',mode+JSON.stringify(r.questions));
        assert.match(r.prompt,/展柜熄灯/);
        assert.doesNotMatch(r.prompt,/导游/);
        assert.equal(r.prompt.split('闭馆了，请离场。').length,2);
        assert.equal(r.prompt.split('请离场').length,2);
    }
});

test('校验动作内引语时不跨分句把后续音效误判为说话内容，真正的引语仍拦截',async()=>{
    for(const [action,ok] of [['她回头。音效：走廊的谈话声与说话声渐弱，门锁“咔”的一声关上',true],
            ['她对着门喊道，“停一下！”',false],['她轻声说“开门”',false]]) {
        const e=createEngineSandbox();
        const ctx=setup(async()=>wrap(board(shot(action),shot('小晴停下'))),[]);
        if (ok) assert.match((await e.videoPrompt.composeSegmentVideoPrompt(ctx)).prompt,/门锁“咔”/u);
        else await assert.rejects(e.videoPrompt.composeSegmentVideoPrompt(ctx),/夹带或复述/u);
    }
});

test('未挂图的在场物件和离开角色只存于编排 presence，预案与复核不额外扩充引用',async()=>{
    const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES,seen=[];
    const ctx=setup(async(system,input)=>{
        if (system===R.CAMERA_PLAN || system===R.CAMERA_REVIEW) {
            const info=userDoc(input).segments[0];
            seen.push(info);
            return system===R.CAMERA_PLAN ? proposal('展柜近景') : {segments:[{id:'now',edits:[]}]};
        }
        const data=userDoc(input);
        assert.deepEqual(data.segments.at(-1).presence.presentPropIds,['case']);
        assert.deepEqual(data.segments.at(-1).presence.departedCharacterIds,['out']);
        assert.deepEqual(data.assets.map(a=>a.id),['lead','friend','room']);
        return wrap(board(shot('小晴推门'),shot('小晴停下')));
    },[]);
    ctx.project.assets=[...assets,{id:'case',kind:'prop',name:'标本盒'},
        {id:'out',kind:'character',name:'助手'},{id:'gone',kind:'prop',name:'旧箱子',deletedAt:1}];
    ctx.segment.presence={presentPropIds:['case','gone','invalid'],departedCharacterIds:['out'],presentCharacterIds:['lead']};
    await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
    assert.equal(seen.length,2);
    for(const info of seen){
        for(const key of ['contextOnlyNames','assets','pictureAssetIds','presence']) assert.equal(Object.hasOwn(info,key),false);
        assert.equal(info.sourceText,ctx.segment.source);
    }
});

test('手动跳段只读取待审邻段的剧本，不把临时镜头、末帧或轴线交给下一段',async()=>{
    const e=createEngineSandbox();
    let data;
    const ctx=setup(async(_,msg)=>{
        data=userDoc(msg);
        return wrap(board(shot('小晴推门'),shot('小晴停下')));
    },[]);
    const temp={cameraReviewPending:{},sceneId:'room',prompt:'[Shot 1]\n待审文字',
        storyboardData:{sceneAxis:'待审轴线',endState:'待审末帧',shots:[{sceneId:'room',action:'待审动作',visibleCharacterIds:['lead']}]}};
    for(const i of [0,2])Object.assign(ctx.episode.segments[i],temp);
    await e.videoPrompt.composeSegmentVideoPrompt(ctx);
    const n=data.neighbours.now;
    assert.equal(n.previous.sourceTail,'门开了。');
    assert.equal(n.next.sourceHead,'她们离开。');
    assert.doesNotMatch(JSON.stringify(n),/待审/u);
});

test('同场连续镜头明确交换两位人物的画面方向才提示核对。保留反打、换位和局部特写',async()=>{
    const first='小晴站在画面左侧，阿宁坐在画面右侧';
    const second='小晴在画面右侧，阿宁在画面左侧';
    for (const [other,warn] of [[second,true],['反打，'+second,false],['两人换位，'+second,false],
        ['阿宁在画面左侧，视线落在画面右侧',false],['小晴看向画面右边，阿宁举起左手',false],[first,false]]) {
        const e=createEngineSandbox();
        const ctx=setup(async()=>wrap(board(shot(first),shot(other))),[]);
        const result=await e.videoPrompt.composeSegmentVideoPrompt(ctx);
        assert.equal(result.questions.some(q=>q.includes('画面左右互换')),warn,other);
        assert.ok(result.prompt.includes(other));
    }
});
