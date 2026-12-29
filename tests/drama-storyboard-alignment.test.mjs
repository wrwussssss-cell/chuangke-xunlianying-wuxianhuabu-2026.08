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
        assert.equal(data.neighbours.now.previous.endState,'两人走进展厅。');
        assert.equal(data.neighbours.now.next.sourceHead,'她们离开。');
        assert.equal(data.neighbours.now.previous.boundaryAfter,'time_short');
        assert.equal(data.neighbours.now.next.boundaryBefore,'parallel');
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
test('台词错人、添字、乱序不交付，返修只一次且带原回复，网络错误不重试',async()=>{
    const eng=createEngineSandbox();
    for(const bad of [[line('friend','我昨天把信寄走了。'),line('friend','真的？')],
        [line('lead','我昨天就把信寄走了。'),line('friend','真的？')],
        [line('friend','真的？'),line('lead','我昨天把信寄走了。')]]){
        let calls=0;
        const ctx=setup(async(sys,input,...args)=>{
            assert.equal(args.at(-1).maxRepairs,0);
            if(++calls===2){assert.match(input,/有效字符/);assert.ok(input.endsWith('ORIGINAL_REPLY'));}
            args.at(-1).onRaw('ORIGINAL_REPLY');
            return wrap(board(shot('小晴抬眼',bad)));
        });
        await assert.rejects(eng.videoPrompt.composeSegmentVideoPrompt(ctx),/仍未通过/);
        assert.equal(calls,2);
    }
    let network=0;
    await assert.rejects(eng.videoPrompt.composeSegmentVideoPrompt(setup(async()=>{network++;throw Error('offline');})),/offline/);
    assert.equal(network,1);
});
test('路人跨镜说完一句，系统提示只有一份，禁止给画外通话者挂图',async()=>{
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
    assert.equal(result.syncedAssetIds.includes('friend'),false);
    assert.equal(result.prompt.match(/<d>/g).length,1);
});
test('内心声引入无动作依据的场景先复核，保留原稿明确的切景',async()=>{
    const eng=createEngineSandbox();
    const extra={id:'extra',name:'码头',kind:'scene'};
    for(const explicit of [true,false]){
        let calls=0;
        const ctx=setup(async(_,input)=>{
            if(++calls===2) assert.match(input,/码头/);
            const s=shot('小晴站在门边',[line('lead','我昨天把信寄走了。',true),line('friend','真的？')]);
            if(calls===1)s.sceneId='extra';
            return wrap(board(s));
        });
        ctx.project.assets=[...assets,extra];
        if(explicit)ctx.segment.source+='\n△（闪切）码头，小晴抱着信。';
        await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
        assert.equal(calls,explicit?1:2);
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
        assert.match(system,/抵达动作/);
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
    assert.ok(!result.syncedAssetIds?.includes('friend'));
});

test('定向改机位时用返回的演员 ID 核对临时加戏，动作里的简称不会绕过检查',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(null);
    ctx.project.assets=[...assets,{id:'boss',kind:'character',name:'展厅负责人'}];
    const speaking=shot('小晴叹气，阿宁站在门边',[line('lead','我昨天把信寄走了。',true),line('friend','真的？')]);
    ctx.segment.storyboardData=board(speaking);
    let attempts=0;
    const result=await eng.videoPrompt.reviseDramaTarget({...ctx,target:ctx.segment,targetKind:'segment',instruction:'改为近景',
        llm:async(_,input)=>{
            if(!attempts++)return wrap({...board(shot('画面切到负责人查信'),speaking),characterIds:['lead','friend','boss']});
            assert.match(input,/展厅负责人/);
            return wrap(board(speaking));
        }});
    assert.equal(attempts,2);
    assert.doesNotMatch(result.prompt,/查信/);
});

test('跨闪回复位使用本集最近同场和上段真实末镜，前文保留完整行',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(_,input)=>{
        const data=userDoc(input);
        const n=data.neighbours.now;
        assert.equal(n.previous.lastShot,'镜头停在水面。');
        assert.equal(n.previous.endState,'水面渐暗。');
        assert.equal(n.lastInScene.endState,'展柜在门旁。');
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
        assert.equal(data.neighbours.now.previous.endState,'');
        assert.equal(data.neighbours.now.previous.sourceTail,'乙'.repeat(520));
        assert.ok(!data.plannedBeats);
        return wrap(board(shot('展厅开门')));
    };
    await eng.videoPrompt.composeSegmentVideoPrompt(ctx);
});

test('本段锁定旧图时用该版本的外观与布局，初编及定向修改均检查版本和图片地址',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(_,input)=>{
        const data=userDoc(input);
        assert.deepEqual(data.scenePhotoLayouts,{'展厅':'入口在左'});
        const room=data.assets.find(a=>a.id==='room');
        assert.equal(room.prompt,'白墙木门');
        assert.equal(room.description,'白墙木门');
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

test('主场景按本次编排，省略镜头场景时切回，纯画外段可清空图片',()=>{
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
    assert.equal(only.syncedAssetIds.length,0);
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

test('沿用相同图版的主轴与相对站位，旧图、归档段、校对备注不污染新稿',async()=>{
    const eng=createEngineSandbox();
    for(const swap of [true,false]){
        const ctx=setup(async(_,input)=>{
            const n=userDoc(input).neighbours.now;
            assert.equal(n.sceneAnchor,swap ? undefined : '机位固定，拱门在左后方');
            assert.equal(n.previous.lastTogether,'阿宁在小晴右侧。');
            assert.doesNotMatch(input,/过期问题/);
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

test('导演方案覆盖有声和无声段，审镜采纳动作但不改对白、引用和末帧',async()=>{
    const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
    const steps=[];
    const ctx=setup(async(system,input)=>{
        const data=userDoc(input);
        if(system===R.CAMERA_PLAN){
            steps.push('规划');
            assert.equal(data.segments.length,1);
            assert.ok(data.episodeScript.includes('小晴收拾展柜'));
            assert.doesNotMatch(input,/过期动作|旧提示词/);
            return {segments:[{id:'now',plan:['隔着展柜观察对方。']}]};
        }
        if(system===R.CAMERA_REVIEW){
            steps.push('审镜');
            const row=data.segments[0];
            assert.equal(row.id,'now');
            assert.match(row.storyboard.shots[0].action,/小晴抬眼/);
            assert.match(row.neighbours.previous.endState,/走进展厅/);
            return {segments:[{id:'now',changes:[{shot:1,action:'中景，小晴隔着展柜看向阿宁。音效：风声。'}],questions:['请核对展柜的高度。']}]};
        }
        steps.push('编排');
        assert.deepEqual(data.cameraPlan[0].plan,['隔着展柜观察对方。']);
        assert.doesNotMatch(input,/过期动作|旧提示词/);
        return wrap(board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('阿宁转头',[line('friend','真的？')])));
    });
    ctx.segment.prompt='旧提示词';
    ctx.segment.storyboardData=board(shot('过期动作'));
    const result=await vp.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
    assert.deepEqual(steps,['规划','编排','审镜']);
    assert.match(result.prompt,/隔着展柜看向阿宁/);
    assert.doesNotMatch(result.prompt,/小晴抬眼|核对展柜/);
    assert.ok(result.questions.includes('请核对展柜的高度。'));
    assert.match(result.prompt,/off-screen voiceover: <d>\[Chinese\]我昨天把信寄走了。/);
    assert.equal(result.endState,'小晴停下。');
    assert.deepEqual(Array.from(result.compiledRefs,a=>a.id),['lead','friend','room']);
    assert.equal(vp.needsCameraPlan({source:'小晴：我回来了。'}),true);
    assert.equal(vp.needsCameraPlan({source:'△群聊文字：小晴回来了'}),true);
});
test('错段方案降级并留提示；镜号、声音或字段异常均整段保留首稿',async()=>{
    const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
    const patch={shot:1,action:'近景，朝窗外望去。音效：风声。'};
    for(const [kind,changes,expected] of [
        ['wrong-plan',[],/镜头方案未完成/],
        ['wrong-review',[],/段号/],
        ['duplicated',[patch,patch],/镜号/],
        ['range',[{...patch,shot:3}],/镜号/],
        ['voice',[{...patch,action:'阿宁（画外）：“走吧。”音效：风声。'}],/人声/],
        ['sound',[{...patch,action:'近景，朝窗外望去。'}],/声音格式/],
        ['fields',[{...patch,dialogue:[]}],/字段/],
    ]){
        let calls=0;
        const ctx=setup(async(system)=>{
            calls++;
            if(system===R.CAMERA_PLAN)return {segments:[{id:kind==='wrong-plan'?'other':'now',plan:['小晴看着展柜。']}]};
            if(system===R.CAMERA_REVIEW)return {segments:[{id:kind==='wrong-review'?'other':'now',changes}]};
            return wrap(board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('阿宁转头',[line('friend','真的？')])));
        });
        const result=await vp.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(calls,3);
        assert.match(result.prompt,/小晴抬眼/);
        assert.doesNotMatch(result.prompt,/朝窗外望去|走吧/);
        assert.match(result.questions.join(''),expected);
        assert.equal(result.cameraReviewStatus,kind==='wrong-plan'?'unplanned':'retained');
    }
});

test('断点恢复仅审同段首稿，无改动也结清待审，末镜改成相反持物手保留原稿',async()=>{
    const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
    const ctx=setup(async(system)=>{
        if(system===R.CAMERA_PLAN)return {segments:[{id:'now',plan:['钥匙留在右手。']}]};
        const draft=board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('特写，阿宁右手握住钥匙',[line('friend','真的？')]));
        draft.endState='阿宁右手仍握钥匙。';
        return wrap(draft);
    });
    const cameraBatch=vp.createCameraBatch({...ctx,segments:[ctx.segment]});
    const draft=await vp.composeSegmentVideoPrompt({...ctx,cameraBatch});
    assert.ok(draft.cameraPending);
    for(const [changes,rejected] of [
        [[],false],
        [[{shot:2,action:'近景，阿宁左手握住钥匙。音效：轻响。'}],true],
        [[{shot:2,action:'特写，阿宁右手仍握着钥匙。音效：轻响。'}],false],
    ]){
        const steps=[];
        const batch=vp.createCameraBatch({...ctx,segments:[ctx.segment],llm:async(system)=>{
            steps.push(system);
            return {segments:[{id:'now',changes}]};
        }});
        let saved;
        assert.equal(batch.resume(ctx,{...draft.cameraPlan,id:'other'},draft,()=>{}),false);
        assert.equal(batch.resume(ctx,draft.cameraPlan,draft,r=>saved=r),true);
        await batch.flush();
        assert.deepEqual(steps,[R.CAMERA_REVIEW]);
        assert.equal(saved.cameraPending,false);
        assert.doesNotMatch(saved.prompt,/左手握住钥匙/);
        if(rejected) assert.match(saved.questions.join(''),/末镜持物手/);
        else if(changes.length) assert.match(saved.prompt,/右手仍握着钥匙/);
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
            if(sys===R.CAMERA_PLAN) return {segments:[{id:'now',plan:['看见展厅来客。']}]};
            if(sys===R.CAMERA_REVIEW){
                inspected=true;
                const row=userDoc(input).segments[0];
                assert.equal(row.storyboard.shots.length,3);
                return {segments:[{id:'now',changes:[],questions:fix?[]:['需核对视线方向。']}]};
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
        assert.equal(r.questions.includes('需核对视线方向。'),!fix);
        assert.match(r.prompt,/整个舞台/);
        assert.doesNotMatch(r.prompt,/限定了近景|核对视线|取消额外接触/);
    }
});

test('定向修改同样经过预案、编排、审镜，站位和末镜同步更新，临时声音保持原镜动作顺序', async()=>{
    const eng=createEngineSandbox(), R=eng.skills.RUNTIME_RULES;
    const calls=[];
    const ctx=setup(async(system,input)=>{
        const data=userDoc(input);
        if(system===R.CAMERA_PLAN){
            calls.push(data.segments[0]);
            return {segments:[{id:'now',plan:['等通知后入场。']}]};
        }
        if(system===R.CAMERA_REVIEW){
            calls.push(data.segments[0]);
            return {segments:[{id:'now',characterIds:['lead','friend'],blocking:'小晴在入口，阿宁在她身后。',endState:'小晴进入展厅，阿宁跟在身后。',
                changes:[{shot:2,action:'全景，小晴进入展厅，阿宁跟上。音效：脚步。'}]}]};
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
    assert.equal(plan.dialogue[0].speakerName,'小晴');
    assert.equal(plan.dialogue[0].voiceover,true);
    assert.equal(plan.soundLines[0].text,'可以入场。');
    assert.match(plan.neighbours.next.firstShot,/并肩/);
    assert.deepEqual(main.cameraPlan[0].plan,review.plan);
    assert.equal(review.originalSourceText,'');
    assert.equal(review.originalSourceTrace.status,'missing');
    assert.deepEqual(plan.soundLines,review.soundLines);
    assert.equal(result.kind,'segment');
    assert.match(result.prompt,/人物站位：小晴在入口/);
    assert.match(result.prompt,/侧耳。管理员（[^）]+）：“可以入场。”小晴闻声抬眼。音效：风声/);
    assert.equal(result.endState,'小晴进入展厅，阿宁跟在身后。');
    assert.equal(result.storyboard.endState,result.endState);
    assert.match(result.prompt,/阿宁跟上。音效：脚步/);
});

test('审镜允许切换已绑定的异地场景，不能越过本段引用或改动声源',async()=>{
    for(const sceneId of ['yard','other','lead']){
        const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
        const ctx=setup(async(system,input)=>{
            if(system===R.CAMERA_PLAN) return {segments:[{id:'now',plan:['切到院中。']} ]};
            if(system===R.CAMERA_REVIEW) return {segments:[{id:'now',changes:[
                {shot:2,action:'全景，阿宁抬头。音效：风声。',sceneId}]}]};
            return wrap(board(shot('小晴抬眼',[line('lead',dialogue[0].text,true)]),shot('阿宁转头',[line('friend','真的？')])));
        });
        const yard={id:'yard',name:'庭院',kind:'scene'};
        ctx.project.assets=[...assets,yard,{id:'other',name:'花园',kind:'scene'}];
        ctx.references=[...references,{...yard,subject:4}];
        ctx.segment.assets.push('yard');
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        if(sceneId==='yard'){
            assert.match(result.prompt,/画面切到<Subject 4>庭院场景/);
            assert.match(result.prompt,/阿宁抬头/);
            assert.deepEqual(Array.from(result.syncedAssetIds),['lead','friend','room','yard']);
        } else {
            assert.match(result.questions.join(''),/资产/);
            assert.match(result.prompt,/阿宁转头/);
        }
    }
});

test('无对白动作同样核对原稿、容量、资产和真实交接，合法重排只作用于当前段',async()=>{
    for(const unauthorized of [false,true]){
        const eng=createEngineSandbox(), R=eng.skills.RUNTIME_RULES, calls=[];
        eng.bible.segmentAssetQuestions=()=>['核对所用造型'];
        const ctx=setup(async(system,input)=>{
            const d=userDoc(input);
            if(system===R.CAMERA_PLAN){
                calls.push(d.segments[0]);
                return {segments:[{id:'now',plan:['入场','离开'],beatSeconds:[4,7]}]};
            }
            if(system===R.CAMERA_REVIEW){
                calls.push(d.segments[0]);
                return {segments:[{id:'now',changes:[],handoff:{inProgress:'仍推门',time:'日落前'},
                    endState:'小晴推门。',recut:['小晴走近','推开门'].map(action=>({
                        ...shot(action),visibleCharacterIds:[unauthorized?'foreign':'lead']}))}]};
            }
            calls.push({...d.direction.now,proposal:d.cameraPlan[0]});
            return wrap({...board({...shot('小晴停下'),visibleCharacterIds:['lead']}),characterIds:['lead']});
        },[]);
        ctx.segment.source='△小晴走向出口，推门。';
        ctx.episode.originalSource=ctx.segment.source;
        ctx.episode.segments[0].storyboardData={handoff:{time:'日落前'},endState:'小晴看向出口。'};
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(calls.length,3);
        for(const d of calls){
            assert.equal(d.originalSourceText,ctx.segment.source);
            assert.deepEqual(d.assetQuestions,['核对所用造型']);
            assert.equal(d.capacity.seconds,8);
        }
        assert.equal(calls[1].proposal.overBudget,true);
        assert.equal(calls[2].proposal.requiredSeconds,11);
        assert.equal(calls[2].neighbours.previous.handoff.time,'日落前');
        assert.equal(result.storyboard.shots.length,unauthorized?1:2);
        assert.equal(result.storyboard.handoff?.inProgress,unauthorized?undefined:'仍推门');
        assert.equal(ctx.episode.segments.length,3);
        assert.doesNotMatch(result.prompt,/核对所用造型|仍推门/);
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

test('独立空镜保留实际前镜，回场取最近人物表演，不跨越已确认离场',async()=>{
    const e=createEngineSandbox(), R=e.skills.RUNTIME_RULES;
    const edge=(id,visible,sceneId='room')=>({id,sceneId,source:'△室内。',storyboardData:{
        sceneId,endState:id+'末态',shots:[{action:id+'落点',visibleCharacterIds:visible,sceneId}]}});
    for (const departed of [false,true]) for (const withCast of [false,true]) {
        const rows=[];
        const ctx=setup(async(system,msg)=>{
            const doc=userDoc(msg);
            rows.push(doc.neighbours?.now || doc.segments[0].neighbours);
            if(system===R.CAMERA_PLAN)return {segments:[{id:'now',plan:['反应镜头']} ]};
            if(system===R.CAMERA_REVIEW)return {segments:[{id:'now',changes:[]}]};
            return wrap(board(shot('小晴回头')));
        },[]);
        const insert=edge('插入',[]);
        if (withCast) insert.storyboardData.shots.unshift({action:'离开前的坐姿',visibleCharacterIds:['lead']});
        if(departed) insert.presence={departedCharacterIds:['lead']};
        ctx.episode.segments=[edge('双人',['lead','friend']),insert,edge('外景',['lead'],'b'),ctx.segment];
        await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(rows.length,3);
        for(const row of rows){
            assert.equal(row.previous.lastShot,'外景落点');
            assert.equal(row.lastInScene?.lastShot,departed?undefined:withCast?'离开前的坐姿':'双人落点');
        }
    }
});

test('重排按首稿实际镜数范围复核一次，更新收尾后不再沿用过期末态',async()=>{
    const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES;
    let attempts=0;
    const ctx=setup(async(system,msg)=>{
        const data=userDoc(msg);
        if(system===R.CAMERA_PLAN)return {segments:[{id:'now',plan:['一','二','三','四','五'],beatSeconds:[1,1,1,1,1]}]};
        if(system===R.CAMERA_REVIEW){
            const row=data.segments[0];
            assert.equal(row.capacity.shotRange.max,4);
            assert.equal(row.proposal.overShotLimit,undefined);
            assert.equal(row.capacity.shotRange.advisory,true);
            assert.ok(row.capacity.performanceSeconds>0);
            if(!attempts++)return {segments:[{id:'now',recut:Array(5).fill(shot('转身'))}]};
            assert.equal(row.storyboard.shots.length,3);
            return {segments:[{id:'now',changes:[{shot:3,action:'远景，阿宁离开展馆，沿路走远。音效：脚步。'}],
                handoff:{positions:'阿宁在门外',objects:'展柜已关',inProgress:'沿路走远'}}]};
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

test('整段重排与只更新交接时，末帧和物件都经过相同校验',async()=>{
    for(const recut of [true,false]){
        const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES;
        const ctx=setup(async system=>{
            if(system===R.CAMERA_PLAN)return {segments:[{id:'now',plan:['门口近景']}]};
            if(system===R.CAMERA_REVIEW)return {segments:[{id:'now',changes:[],
                ...(recut ? {recut:[{...shot('小晴右手拿表'),visibleCharacterIds:['lead']}],endState:'小晴左手拿表。'}
                    : {handoff:{objects:'小晴右手拿表。'}})}]};
            return wrap({...board(shot('小晴左手拿表')),endState:'小晴左手拿表。'});
        },[]);
        const r=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.match(r.prompt,/左手拿表/u);
        assert.match(r.questions.join(''),/末镜持物手/u);
        assert.equal(r.storyboard.handoff,undefined);
    }
});

test('批处理里新增或改过的段落按当前原文和时长单独规划，落稿后都有明确复核结果',async()=>{
    for (const mismatch of ['id','source','seconds']){
        const eng=createEngineSandbox(),vp=eng.videoPrompt,R=eng.skills.RUNTIME_RULES;
        const planned=[],reviewed=[],composed=[];
        const ctx=setup(async(system,input)=>{
            const data=userDoc(input);
            if (system===R.CAMERA_PLAN) {
                planned.push(...data.segments);
                return {segments:[{id:'now',plan:['推门。']}]};
            }
            if (system===R.CAMERA_REVIEW){
                reviewed.push(...data.segments);
                return {segments:[{id:'now',changes:[]}]};
            }
            composed.push(...data.cameraPlan);
            return wrap(board(...['钥匙转动','门把压下','小晴推门','阿宁转身','小晴停步'].map(x=>shot(x))));
        },[]);
        ctx.segment.source='△小晴推门，阿宁转身，小晴停步。';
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
        assert.equal(planned[0].capacity.seconds,7);
        assert.equal(planned[0].capacity.shotRange.advisory,true);
        assert.equal(composed.length,1);
        assert.equal(composed[0].id,'now');
        assert.equal(reviewed.length,1);
        assert.equal(reviewed[0].storyboard.shots.length,5);
        assert.equal(saved.cameraPending,false);
        assert.equal(saved.cameraReviewStatus,'reviewed');
        assert.equal(saved.storyboard.shots.length,5);
    }
});

test('同景连续段复核沿用实际场头，时段分歧可见，换景与多场不强行套用',async()=>{
    for (const mode of ['same','different','multiple','synonym','paired','orphan','otherSet','deleted','stillInMemory']){
        const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
        const seen=[];
        const ctx=setup(async(system,msg)=>{
            const d=userDoc(msg);
            if (system===R.CAMERA_PLAN || system===R.CAMERA_REVIEW){
                seen.push(d.segments[0].scriptHeading);
                if (system===R.CAMERA_PLAN) return {segments:[{id:'now',plan:['看画']}]};
                return {segments:[{id:'now',changes:[],handoff:{time:mode==='synonym'?'午后':'清晨'}}]};
            }
            seen.push(d.direction.now.scriptHeading);
            return wrap(board(shot('阿宁抬头看画')));
        },[]);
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
        ctx.segment.source=(mode==='multiple'?'1-3、办公室 上午 内\n△她起身。\n1-4、展厅 下午 内\n':'')+'△阿宁抬头看画。';
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        const expected=['same','synonym','paired'].includes(mode)?'1-2、展厅 下午 内':undefined;
        assert.deepEqual(seen,[expected,expected,expected]);
        assert.equal(result.questions.some(q=>q.includes('交接时段')),mode==='same'||mode==='paired');
        assert.equal(result.cameraReviewStatus,'reviewed');
    }
});

test('唯一引语和相邻动作跨镜倒序时请导演核对，同镜、改正、弱证据、回忆不作误判',async()=>{
    const act='船长解开系在岸上的缆绳',speech='启航！';
    const original='“'+speech+'”'+act+'。';
    for(const mode of ['reverse','same','normal','repeated','flashback','fixed','no-source']){
        const eng=createEngineSandbox(),R=eng.skills.RUNTIME_RULES;
        const visibleCharacterIds=['lead','friend'];
        const history=[],talk={...shot('小晴开口',[line('lead',speech)]),visibleCharacterIds},action={...shot(act),visibleCharacterIds};
        const ctx=setup(async(system,input)=>{
            const data=userDoc(input);
            if(system===R.CAMERA_PLAN){
                history.push(data.segments[0]);
                return {segments:[{id:'now',plan:['回应','动身']}]};
            }
            if(system===R.CAMERA_REVIEW){
                history.push(data.segments[0]);
                return {segments:[{id:'now',changes:[],...(mode==='fixed' && {recut:[talk,action],endState:'小晴停下。'})}]};
            }
            history.push(data.direction.now);
            return wrap(board(...(mode==='same'?[{...action,dialogue:talk.dialogue}]:mode==='normal'?[talk,action]:[action,talk])));
        },[{speaker:'小晴',text:speech}]);
        ctx.segment.source='小晴：'+speech+'\n△'+(mode==='flashback'?'闪回：':'')+act+'。';
        ctx.episode.originalSource=mode==='no-source'?'':original+(mode==='repeated'?'“'+speech+'”':'');
        const result=await eng.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        const applicable=mode==='reverse' || mode==='fixed';
        assert.equal(history.length,3,mode);
        assert.equal(history[2].checks.some(s=>s.includes('跨镜声画顺序')),applicable,mode);
        assert.equal(result.questions.some(s=>s.includes('跨镜声画顺序')),mode==='reverse',mode+JSON.stringify(result.questions));
        assert.equal(result.cameraReviewStatus,'reviewed',mode);
    }
});

test('整段重排按发声顺序逐字核对，允许同一人的原句换切点，仍拒绝改人、换字和顺序颠倒',async()=>{
    for(const mode of ['ok','speaker','word','order','direction']){
        const e=createEngineSandbox(), R=e.skills.RUNTIME_RULES;
        const take=(action,...lines)=>({...shot(action,lines),visibleCharacterIds:['lead','friend']});
        const ctx=setup(async system=>{
            if(system===R.CAMERA_PLAN)return {segments:[{id:'now',plan:['展厅全景']} ]};
            if(system===R.CAMERA_REVIEW){
                const lines=[line('lead','我昨天，',true),line(mode==='speaker'?'friend':'lead',mode==='word'?'把信收好了。':'把信寄走了。',true),
                    line('friend','真的？',mode==='direction')];
                if(mode==='order')lines.reverse();
                return {segments:[{id:'now',recut:[take('手指松开',lines[0]),take('小晴停下',lines[1]),take('阿宁抬头',lines[2])],endState:'小晴停下。'}]};
            }
            return wrap(board(take('小晴走来',line('lead','我昨天把信寄走了。',true)),take('阿宁开口',line('friend','真的？'))));
        });
        const r=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(r.cameraReviewStatus,mode==='ok'?'reviewed':'retained',mode+JSON.stringify(r.questions));
        assert.equal(r.storyboard.shots.length,mode==='ok'?3:2);
    }
});

test('未挂图人声重排允许接续同一句话，不得借换镜增加、调换或转交台词',async()=>{
    for (const mode of ['ok','speaker','duplicate','order']){
        const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES;
        const take=(action)=>({...shot(action),visibleCharacterIds:['lead','friend']});
        const say=(text,role='广播员')=>role+'（声源在画外，清晰男声）：“'+text+'”';
        const ctx=setup(async system=>{
            if(system===R.CAMERA_PLAN)return {segments:[{id:'now',plan:['展柜近景']}]};
            if(system===R.CAMERA_REVIEW){
                const words=mode==='order'?'请离场，闭馆了。':mode==='duplicate'?'闭馆了，请离场，请离场。':'闭馆了，请离场。';
                return {segments:[{id:'now',recut:[take('展柜熄灯。'+say(words,mode==='speaker'?'导游':'广播员')),take('小晴停下')],endState:'小晴停下。'}]};
            }
            return wrap(board(take('展柜光线变暗。'+say('闭馆了，')),take('门口传来脚步。'+say('请离场。'))));
        },[{speaker:'广播员',text:'闭馆了，请离场。',voiceover:true}]);
        ctx.segment.source='△展柜熄灯。\n广播员（画外）：闭馆了，请离场。';
        const r=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
        assert.equal(r.cameraReviewStatus,mode==='ok'?'reviewed':'retained',mode+JSON.stringify(r.questions));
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

test('规划与复核都能辨认未挂图的在场物件和已离开角色，背景信息不扩充当前引用',async()=>{
    const e=createEngineSandbox(),R=e.skills.RUNTIME_RULES,seen=[];
    const ctx=setup(async(system,input)=>{
        if (system===R.CAMERA_PLAN || system===R.CAMERA_REVIEW) {
            const info=userDoc(input).segments[0];
            seen.push(info);
            return {segments:[system===R.CAMERA_PLAN ? {id:'now',plan:['展柜近景']} : {id:'now',changes:[]}]};
        }
        return wrap(board(shot('小晴推门'),shot('小晴停下')));
    },[]);
    ctx.project.assets=[...assets,{id:'case',kind:'prop',name:'标本盒'},
        {id:'out',kind:'character',name:'助手'},{id:'gone',kind:'prop',name:'旧箱子',deletedAt:1}];
    ctx.segment.presence={presentPropIds:['case','gone','invalid'],departedCharacterIds:['out'],presentCharacterIds:['lead']};
    await e.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true});
    assert.equal(seen.length,2);
    for(const info of seen){
        assert.deepEqual(info.contextOnlyNames,{case:'标本盒',out:'助手'});
        assert.equal(info.assets.case,undefined);
        assert.equal(info.assets.out,undefined);
        assert.deepEqual(info.pictureAssetIds,[]);
        assert.deepEqual(info.presence.presentPropIds,['case']);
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
