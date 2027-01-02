import {sceneReply,printed} from './helpers/scene-reply.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../static/'+path,import.meta.url),'utf8');
const original = '雨夜，小秋来到车站。';
const draft = '1-1、车站 夜 外\n人物：小秋\n△小秋走到栏杆跟前，手里捏着车票。\n小秋：还来得及吗？\n△她侧身让过来人，抬起头来。' +
    '\n△她等在站台边，风吹起她的长发。'.repeat(6);
const fresh = () => ({
    id:'p',title:'出发',source:original,kind:'小说',novelSplit:'single',style:'真人写实',ratio:'9:16',
    episodes:[],assets:[],questions:[],totalParts:0,nextPart:0
});
function adapted() {
    return {...fresh(),episodes:[{id:'one',title:'开场',originalSource:original,adaptedScript:draft,partsDone:1,partsTotal:1,
        segments:[{source:draft,outputs:[{id:'v'}]}]}],generatedOutline:[{source:draft}],totalParts:1,nextPart:1};
}

function harness(initial,ask=()=>assert.fail('unexpected model call')){
    const fields = {};
    const field = key => fields[key] ??= {value:'',dataset:{},showModal(){},focus(){}};
    for(const name of ['title','source','style','ratio','novelSplit']) field(name).value = initial[name] || '';
    field('inputKind').value = initial.kind;
    const saved = [];
    const context = {window:{},document:{getElementById:field},location:{hash:''},crypto:{randomUUID},
        initial:structuredClone(initial),ask,save:p=>saved.push(structuredClone(p))};
    for(const name of ['aifisher-core','engine-skills','engine-script']){
        runInNewContext(read('js/drama-engine/'+name+'.js'),context);
    }
    const engine = context.window.DramaEngine;
    engine.skillLoader = async file=>read('drama-skills/'+file);
    engine.plan = {planEpisodeAndAssets:async({scriptText})=>({segments:[{source:scriptText}],assets:[]})};
    const studio = read('js/drama-studio.js');
    const api = runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,`
        project = initial;
        if(project.episodes.length) project.signature ??= planSignature(project);
        commit = next=>{project=next;save(project);};
        renderPlan = refreshActions = message = renderProjectContext = rememberEpisode = ()=>{};
        syncProjectBibleWorkspace = async()=>{};
        llm = ask;
        segmentImageLimit = ()=>8;
        return {appendProjectEpisode,appendProjectEpisodesBatch,updateUnsplitEpisode,removeProjectEpisodes,
            openEpisodeComposer,refreshAddEpisodeModeUi,analyze,scriptCharacterCount,get:()=>project,
            unchanged:()=>matchesPlan(composer()) && !draftChanged(false)};
    })();`),context);
    return {...api,field,saved,script:engine.script};
}

test('追加、刷新、重导、删除使用原稿，改编结果和成片分别保留',()=>{
    const p = adapted();
    p.source = '# 前言\n\n第一集\n'+original;
    const first = harness(p);
    const added = first.appendProjectEpisode({title:'续',source:'他在下一站下车。'});
    const text = p.source+'\n\n他在下一站下车。';
    assert.equal(first.field('source').value,text);
    assert.equal(first.saved.at(-1).source,text);
    assert.equal(first.unchanged(),true);
    const next = harness(first.saved.at(-1));
    next.updateUnsplitEpisode(added.id,{source:'他错过了站。'});
    assert.equal(next.get().source,p.source+'\n\n他错过了站。');
    next.removeProjectEpisodes([added.id]);
    assert.equal(next.get().source,p.source);
    assert.equal(next.get().episodes[0].segments[0].outputs[0].id,'v');
    assert.equal(next.get().generatedOutline[0].source,draft);
    assert.equal(next.unchanged(),true);
});

test('仅完整匹配旧版错误汇总时恢复原稿，未核实的旧资料和未保存的编辑不覆盖',()=>{
    const p = adapted();
    p.source = draft;
    const h = harness(p);
    h.appendProjectEpisode({source:'续集。'});
    assert.equal(h.get().source,original+'\n\n续集。');
    const protectedProject = harness({...p,source:'其他版本的原稿。'});
    protectedProject.appendProjectEpisode({source:'续集。'});
    assert.equal(protectedProject.get().source,'其他版本的原稿。\n\n续集。');
    protectedProject.field('source').value = '未保存的编辑。';
    assert.throws(()=>protectedProject.removeProjectEpisodes(['one']),/原稿/);
    assert.equal(protectedProject.get().episodes.length,2);
});

test('千位分隔符只用于显示，保留手选单集，短稿不误发分集请求',async()=>{
    const h = harness(adapted());
    const body = h.field('newEpisodeSource');
    const mode = h.field('newEpisodeSplitMode');
    for(const len of [999,1000,1200,2599,2600,3000]){
        body.value = '甲 '.repeat(len);
        h.refreshAddEpisodeModeUi(true);
        assert.equal(mode.value,len>=2600?'auto':'single');
        assert.equal(h.scriptCharacterCount(body.value),len);
        assert.match(h.field('newEpisodeLength').textContent,new RegExp(len.toLocaleString('zh-CN')));
    }
    mode.value = 'single';
    h.field('addEpisodeDialog').dataset.modeManual='1';
    h.refreshAddEpisodeModeUi(true);
    assert.equal(mode.value,'single');
    await h.appendProjectEpisodesBatch({source:body.value,splitMode:'single'});
    await h.appendProjectEpisodesBatch({source:'乙'.repeat(1200),splitMode:'auto'});
    assert.equal(h.get().episodes.length,3);
    assert.ok(h.get().episodes.slice(1).every(ep=>ep.pendingPlan && !ep.adaptedScript && !ep.script));
});

test('达到拆集下限才调用分集，保留追加文件中的空行与前集完整原稿',async()=>{
    const calls = [];
    const h = harness(adapted(),async(_,user)=>{
        const input = JSON.parse(user.slice(user.indexOf('\n')+1));
        calls.push(input);
        return {episodes:[{...input.range,title:'归来',summary:'赶上车。',hookType:'悬念',hook:'他在吗？',payoff:'抵达。'}]};
    });
    const source = '雪'.repeat(700)+'\n\n\n'+'晴'.repeat(700);
    await h.appendProjectEpisodesBatch({source,splitMode:'auto'});
    assert.equal(calls.length,1);
    assert.equal(calls[0].previous.title,'开场');
    assert.equal(h.get().source,original+'\n\n'+source);
    assert.equal(h.get().generatedOutline[0].source,draft);
    assert.equal(h.get().generatedOutline[1].source,source);
    assert.equal(h.get().episodes[1].pendingPlan,true);
    assert.equal(h.get().episodes[1].script,undefined);
    assert.equal(h.unchanged(),true);
});

test('小说在精修前持久化初稿，刷新后直接精修，改编稿和原稿可回读',async()=>{
    const calls=[];
    const first = harness(fresh(),async(_,user)=>{
        calls.push(user.split('\n')[0]);
        if(calls.length===1) return sceneReply(draft);
        assert.equal(first.saved.at(-1).episodes[0].adaptationDraft.script,printed(draft));
        throw Object.assign(new Error('模拟中止'),{name:'AbortError'});
    });
    await assert.rejects(first.analyze(true),/模拟中止/);
    const checkpoint = first.saved.at(-1);
    assert.equal(checkpoint.episodes[0].adaptedScript,undefined);
    assert.equal(checkpoint.generatedOutline[0].source,original);
    const resumed = harness(checkpoint,async(_,user)=>{
        calls.push(user.split('\n')[0]);
        return sceneReply(draft.replace('手里捏着','捏着'));
    });
    await resumed.analyze(true);
    assert.equal(calls.length,3);
    assert.match(calls[2],/加快节奏/);
    const p = resumed.saved.at(-1);
    assert.equal(p.source,original);
    assert.equal(p.episodes[0].originalSource,original);
    assert.equal(p.episodes[0].adaptationDraft,undefined);
    assert.equal(p.episodes[0].initialScript,printed(draft));
    assert.equal(p.episodes[0].paced,true);
    assert.equal(p.episodes[0].pendingPlan,false);
    assert.equal(p.generatedOutline[0].source,p.episodes[0].segments[0].source);
    assert.notEqual(p.generatedOutline[0].source,draft);
    assert.equal(resumed.unchanged(),true);
    const revised = harness(checkpoint);
    revised.updateUnsplitEpisode(checkpoint.episodes[0].id,{source:'出发时间变了。'});
    assert.equal(revised.get().episodes[0].adaptationDraft,undefined);
    assert.equal(revised.get().episodes[0].pendingPlan,true);
});

test('精修过渡并场、换景及问答均按 scenes 渲染和重编号',async()=>{
    const {script} = harness(fresh());
    const transition='1-1、印刷厂 夜 内\n人物：小孟、老蓝\n△两排机器依次熄灯。\n△卷闸门落锁。';
    const landing='1-2、印刷厂 清晨 内\n人物：小孟、老蓝\n△第一缕光照进车间，老蓝翻看一叠样张，小孟接过逐张检查。\n老蓝：字还清楚吗？\n小孟：最后一页要重印。';
    const final='1-3、车站 日 外\n人物：老蓝、阿玉\n△老蓝把打包好的印刷品递给阿玉。\n阿玉：能准时交货吗？\n老蓝：能。';
    const source=[transition,landing,final].join('\n');
    const merged=landing.replace('△','△两排机器依次熄灯，卷闸门落锁。')+'\n'+final;
    for(const [candidate] of [
        [source],[merged],
        [merged.replace('卷闸门落锁。','')],
        [merged.replace('两排机器依次熄灯，卷闸门落锁。','印刷厂内，')],
        [merged.replace('小孟：最后一页要重印。','')],
        [merged.replace('阿玉：能准时交货吗？','')],
        [merged.replace('印刷厂 清晨 内','印刷厂 清晨 外')],
    ]){
        const out=await script.tightenEpisodeScript({script:source,epNum:1,llm:async()=>sceneReply(candidate)});
        assert.equal(out.paced,true,candidate);
        assert.equal(out.script,printed(candidate));
    }
    const silent=source.replace('老蓝：字还清楚吗？\n小孟：最后一页要重印。','');
    const missing=merged.replace(/第一缕光[\s\S]+?(?=1-3、)/u,'\n');
    assert.equal((await script.tightenEpisodeScript({script:silent,epNum:1,llm:async()=>sceneReply(missing)})).script,printed(missing));
});

test('精修心声、角色名与对答次序按模型返回原样保留',async()=>{
    const {script} = harness(fresh());
    const source=['1-1、剧场 夜 内','人物：小许、演员','△台上演员低头调整琴弦，小许独自在最后一排默默望着舞台，座位上放着一只旧琴盒。',
        '小许内心声：上次演出还是去年。','小许：我真的做得到吗？','△小许从包里取出一张节目单。','小许：必须试一次。','小许内心声：不能再错过了。'].join('\n');
    const asInner=source.replaceAll('小许：','小许内心声：');
    const reversed=asInner.replace('我真的做得到吗？','占位').replace('必须试一次。','我真的做得到吗？').replace('占位','必须试一次。');
    for(const [input,candidate] of [
        [source,asInner],
        [source,asInner.replace('小许内心声：必须试一次。','')],
        [source,asInner.replace('小许内心声：必须试一次。','演员内心声：必须试一次。')],
        [source,reversed],
        [source+'\n演员：你能行。',asInner+'\n演员：你能行。'],
        [source+'\n演员：你能行。',asInner],
    ]){
        const out=await script.tightenEpisodeScript({script:input,epNum:1,llm:async()=>sceneReply(candidate)});
        assert.equal(out.paced,true,candidate);
        assert.equal(out.script,printed(candidate));
    }
});

test('精修表演行和署名按类型渲染，无旧角色推断与回写',async()=>{
    const {script} = harness(fresh());
    const source=['1-1、排练厅 日 内','人物：邓岚、田宁',
        '△舞台两侧的工作灯刚亮，田宁从后台抱来一箱道具，邓岚与她逐一核对清单上的数量。',
        '田宁：今天要试两场戏，先排哪一场？','邓岚：先看场地。',
        '邓岚放下秒表：等灯光师准备好再开始。','田宁：行，我先去检查幕布。',
        '△田宁沿着舞台侧边走到角落，拉开帘子看了一眼，点头示意。'].join('\n');
    const cue='△邓岚放下秒表。';
    const candidate=source.replace('邓岚放下秒表：',cue+'\n邓岚：');
    const outcome=async (before,after)=>{
        const out=await script.tightenEpisodeScript({script:before,epNum:1,llm:async()=>sceneReply(after)});
        assert.equal(out.paced,true);
        assert.equal(out.script,printed(after));
    };
    await outcome(source,candidate);
    assert.equal(script.parseScriptLines(source).find(t=>t.dialogueText?.startsWith('等灯光师')).speaker,'邓岚放下秒表');
    for(const bad of [
        candidate.replace(cue,''),
        candidate.replace(cue,'△邓岚放下纸杯。'),
        candidate.replace(cue,'△田宁放下秒表。'),
        candidate.replace(cue,'字幕：邓岚放下秒表。'),
        candidate.replace(cue,cue+'\n△田宁转身。'),
        candidate.replace('等灯光师','不用等灯光师'),
        candidate.replace('邓岚：等','田宁：等'),
        candidate.replace('邓岚：等','邓岚内心声：等'),
        candidate.replace('邓岚：先看场地。\n','').replace('再开始。','再开始。\n邓岚：先看场地。'),
        candidate.replace('人物：邓岚、田宁','人物：田宁'),
    ]) await outcome(source,bad);
    for(const label of ['邓岚青','邓岚的哥哥']){
        const tagged=source.replace('、田宁','、田宁、'+label).replace('邓岚放下秒表：',label+'放下秒表：');
        const shortened=tagged.replace(label+'放下秒表：','△'+label+'放下秒表。\n邓岚：');
        await outcome(tagged,shortened);
        await outcome(tagged,shortened.replace('、'+label,''));
        await outcome(tagged.replace('、'+label,''),shortened);
    }
    const phone=source.replace('放下秒表：','放下秒表（电话中）：');
    await outcome(phone,candidate.replace('邓岚：等','邓岚（电话中）：等'));
    await outcome(phone,candidate);
});

test('旧项目追加、保存重开及再次识别保留主景、转场、旧段采用图和成片',async()=>{
    const init=adapted();
    const actor={id:'person',kind:'character',name:'小秋'};
    const room={id:'room',kind:'scene',name:'车站',timeOfDay:'夜',intExt:'外',description:'栏杆',
        prompt:'原定稿',versions:[{id:'v1',url:'one.png'},{id:'v2',url:'two.png'}],adopted:'v2'};
    const dest={id:'dest',name:'车站外天桥',kind:'scene',timeOfDay:'夜',intExt:'外'};
    init.bible={scenes:[room,dest]};
    init.assets=[actor,room,dest];
    const old=init.episodes[0].segments[0];
    Object.assign(old,{sceneId:'room',assets:['person','room'],versions:{room:'v1'},adopted:'v',prompt:'上一集定稿'});
    old.outputs[0].url='old.mp4';
    const ui=harness(init);
    const source='2-1、车站外 夜 外\n△小秋扶着车站的栏杆，转身走上天桥。';
    const added=ui.appendProjectEpisode({source,title:'归来'});
    const reopened=harness(JSON.parse(JSON.stringify(ui.saved.at(-1))));
    const project=reopened.get();
    const episode=project.episodes.find(ep=>ep.id===added.id);
    assert.equal(project.generatedOutline.at(-1).source,source);
    assert.equal(episode.pendingPlan,true);
    episode.adaptedScript=source;
    episode.pendingPlan=false;
    const engine={window:{}};
    for(const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-asset-prompt','engine-cast-continuity']){
        runInNewContext(read('js/drama-engine/'+name+'.js'),engine);
    }
    const {bible,skills,plan}=engine.window.DramaEngine;
    skills.getPlanInstructions=skills.getAssetPlanningInstructions=async()=>'';
    const detail={kind:'scene',name:'车站的栏杆',timeOfDay:'夜',intExt:'外',description:'白漆剥落'};
    const result=await bible.buildOrMergeProjectBible({episode,project,
        newAsset:a=>({...a,id:'rail'}),llm:async()=>({assets:[detail]})});
    Object.assign(project,result);
    episode.segments=[{id:'walk',source,dialogue:[],sceneId:room.id,assets:[actor.id,room.id,dest.id]}];
    const saved=JSON.parse(JSON.stringify(project));
    const latest=saved.episodes.at(-1);
    const rescan=await plan.reextractEpisodeAssets({episode:latest,project:saved,
        newAsset:()=>assert.fail('重新识别不能多建卡'),
        llm:async(system,user)=>{
            assert.match(system,/本次是重新识别人物、场景、物品/u);
            assert.match(user,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/u);
            const request=JSON.parse(user.slice(user.indexOf('{')));
            assert.deepEqual(request.segments[0].assetIds,[actor.id,room.id,dest.id]);
            assert.equal(request.episode.script,source);
            assert.equal(request.otherEpisodesComplete,true);
            return {assets:[],drop:[room.id],questions:[]};
        }});
    assert.equal(rescan.segments[0].sceneId,room.id);
    assert.deepEqual(Array.from(rescan.segments[0].assets),[actor.id,room.id,dest.id]);
    assert.equal(rescan.assets.length,4);
    assert.equal(rescan.assets.find(a=>a.id==='rail').description,detail.description);
    const gap={...latest,segments:[{...latest.segments[0],sceneId:'',assets:[actor.id]}]};
    const changed=await plan.reextractEpisodeAssets({episode:gap,project:{...saved,episodes:[saved.episodes[0],gap]},
        llm:async(_,user)=>{
            assert.deepEqual(JSON.parse(user.slice(user.indexOf('{'))).missingSceneSegments,['walk']);
            return {assets:[],drop:[],existingSceneBindings:[{segmentId:'walk',assetId:dest.id}]};
        }});
    assert.equal(changed.segments[0].sceneId,dest.id);
    const current=rescan.assets.find(a=>a.id===room.id);
    for(const key of ['adopted','prompt','versions']) assert.deepEqual(structuredClone(current[key]),room[key]);
    assert.deepEqual(saved.episodes[0],init.episodes[0]);
});
