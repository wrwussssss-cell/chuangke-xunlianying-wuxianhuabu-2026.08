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

test('reboard 按段发送声源、前后文和原句，拆句保留内心声且补全漏字',async()=>{
    const eng=createEngineSandbox();
    const ctx=setup(async(sys,input)=>{
        assert.match(input,/^请按上述合同处理以下资料/);
        const data=userDoc(input);
        assert.deepEqual(data.requestedSegmentIds,['now']);
        assert.equal(data.neighbours.now.previous.endState,'两人走进展厅。');
        assert.equal(data.neighbours.now.next.sourceHead,'她们离开。');
        assert.equal(data.requiredDialogue.now[0].characterId,'lead');
        assert.equal(data.requiredDialogue.now[0].voiceover,true);
        assert.ok(sys.includes(eng.skills.RUNTIME_RULES.REBOARD_CONTRACT));
        return wrap(board(shot('小晴抬眼',[line('lead','我昨天')]),shot('阿宁转头',[line('friend','真的？')])));
    });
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
    const compile=(props,act)=>eng.videoPrompt.compileSegmentPrompt({
        segment:{sceneId:'room'},references:references.slice(2),mappedDialogue:[],
        projectAssets:[...assets,item],storyboard:{...board(shot(act)),...props}
    }).compiledRefs.map(r=>r.id);
    assert.ok(compile({propIds:['key']},'铜片反光，齿口清晰').includes('key'));
    assert.ok(!compile({propIds:[]},'保安提到七号钥匙').includes('key'));
    assert.ok(compile({},'他捡起七号钥匙').includes('key'));
    assert.ok(!compile({},'他摸着口袋里的七号钥匙').includes('key'));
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
