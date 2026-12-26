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
    assert.equal(h.unchanged(),true);
});

test('小说在精修前持久化初稿，刷新后直接精修，改编稿和原稿可回读',async()=>{
    const calls=[];
    const first = harness(fresh(),async(_,user)=>{
        calls.push(user.split('\n')[0]);
        if(calls.length===1) return {script:draft};
        assert.equal(first.saved.at(-1).episodes[0].adaptationDraft.script,draft);
        throw Object.assign(new Error('模拟中止'),{name:'AbortError'});
    });
    await assert.rejects(first.analyze(true),/模拟中止/);
    const checkpoint = first.saved.at(-1);
    assert.equal(checkpoint.episodes[0].adaptedScript,undefined);
    assert.equal(checkpoint.generatedOutline[0].source,original);
    const resumed = harness(checkpoint,async(_,user)=>{
        calls.push(user.split('\n')[0]);
        return {script:draft.replace('手里捏着','捏着')};
    });
    await resumed.analyze(true);
    assert.equal(calls.length,3);
    assert.match(calls[2],/加快节奏/);
    const p = resumed.saved.at(-1);
    assert.equal(p.source,original);
    assert.equal(p.episodes[0].originalSource,original);
    assert.equal(p.episodes[0].adaptationDraft,undefined);
    assert.equal(p.episodes[0].initialScript,draft);
    assert.equal(p.episodes[0].paced,true);
    assert.equal(p.generatedOutline[0].source,p.episodes[0].segments[0].source);
    assert.notEqual(p.generatedOutline[0].source,draft);
    assert.equal(resumed.unchanged(),true);
    const revised = harness(checkpoint);
    revised.updateUnsplitEpisode(checkpoint.episodes[0].id,{source:'出发时间变了。'});
    assert.equal(revised.get().episodes[0].adaptationDraft,undefined);
});

test('同址无声过渡并场按首拍实证对齐，下一场换景与问答继续核对',async()=>{
    const {script} = harness(fresh());
    const transition='1-1、印刷厂 夜 内\n人物：小孟、老蓝\n△两排机器依次熄灯。\n△卷闸门落锁。';
    const landing='1-2、印刷厂 清晨 内\n人物：小孟、老蓝\n△第一缕光照进车间，老蓝翻看一叠样张，小孟接过逐张检查。\n老蓝：字还清楚吗？\n小孟：最后一页要重印。';
    const final='1-3、车站 日 外\n人物：老蓝、阿玉\n△老蓝把打包好的印刷品递给阿玉。\n阿玉：能准时交货吗？\n老蓝：能。';
    const source=[transition,landing,final].join('\n');
    const merged=landing.replace('△','△两排机器依次熄灯，卷闸门落锁。')+'\n'+final;
    for(const [candidate,accepted] of [
        [source,true],[merged,true],
        [merged.replace('卷闸门落锁。',''),false],
        [merged.replace('两排机器依次熄灯，卷闸门落锁。','印刷厂内，'),false],
        [merged.replace('小孟：最后一页要重印。',''),false],
        [merged.replace('阿玉：能准时交货吗？',''),false],
        [merged.replace('印刷厂 清晨 内','印刷厂 清晨 外'),false],
    ]){
        const out=await script.tightenEpisodeScript({script:source,epNum:1,llm:async()=>({script:candidate})});
        assert.equal(out.paced,accepted,candidate);
    }
    const silent=source.replace('老蓝：字还清楚吗？\n小孟：最后一页要重印。','');
    const missing=merged.replace(/第一缕光[\s\S]+?(?=1-3、)/u,'\n');
    assert.equal((await script.tightenEpisodeScript({script:silent,epNum:1,llm:async()=>({script:missing})})).paced,false);
});

test('多人场中唯一发声者可以将独白原句并入心声，缺句、错人、错序和真实对答均受保护',async()=>{
    const {script} = harness(fresh());
    const source=['1-1、剧场 夜 内','人物：小许、演员','△台上演员低头调整琴弦，小许独自在最后一排默默望着舞台，座位上放着一只旧琴盒。',
        '小许内心声：上次演出还是去年。','小许：我真的做得到吗？','△小许从包里取出一张节目单。','小许：必须试一次。','小许内心声：不能再错过了。'].join('\n');
    const asInner=source.replaceAll('小许：','小许内心声：');
    const reversed=asInner.replace('我真的做得到吗？','占位').replace('必须试一次。','我真的做得到吗？').replace('占位','必须试一次。');
    for(const [input,candidate,accepted] of [
        [source,asInner,true],
        [source,asInner.replace('小许内心声：必须试一次。',''),false],
        [source,asInner.replace('小许内心声：必须试一次。','演员内心声：必须试一次。'),false],
        [source,reversed,false],
        [source+'\n演员：你能行。',asInner+'\n演员：你能行。',false],
        [source+'\n演员：你能行。',asInner,false],
    ]){
        const out=await script.tightenEpisodeScript({script:input,epNum:1,llm:async()=>({script:candidate})});
        assert.equal(out.paced,accepted,candidate);
    }
});
