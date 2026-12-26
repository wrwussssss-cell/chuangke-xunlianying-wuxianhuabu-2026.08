import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load() {
    const sandbox = vm.createContext({window: {}});
    const read = path => readFileSync(new URL('../static/' + path, import.meta.url), 'utf8');
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-video-prompt']) {
        vm.runInContext(read('js/drama-engine/' + name + '.js'), sandbox, {filename:name});
    }
    const engine = sandbox.window.DramaEngine;
    engine.skillLoader = path => read('drama-skills/' + path);
    return engine;
}

const assets = [
    {id:'hall',kind:'scene',name:'车站'},
    {id:'actor',kind:'character',name:'艾琳'},
    {id:'letter',kind:'prop',name:'信封'},
];
const lines = ['1-1、车站 日 外','人物：艾琳','△艾琳推门。','艾琳：走了。','△她递出信封。','△门关上。'];
const proposals = [
    {startLine:1,endLine:3,title:'进站',assetIds:['A01','A02']},
    {startLine:4,endLine:4,title:'告别',assetIds:['A01','A02']},
    {startLine:5,endLine:5,title:'递信',assetIds:['A01','A02','A03','A03']},
    {startLine:6,endLine:6,title:'关门',boundary:'break',assetIds:['A01'],
        plannedBeats:[{sourceText:'伪造内容',assetIds:[]}]},
];

async function plan(binding) {
    const {plan} = load();
    const episode = {id:'episode',title:'离开',adaptedScript:lines.join('\n')};
    let n = 0;
    const result = await plan.planEpisodeAndAssets({
        episode,project:{assets,episodes:[episode]},uid:()=> 'seg' + ++n,
        llm:async (_system, user) => {
            if (!user.startsWith('{')) return {segments:proposals};
            const payload = JSON.parse(user);
            assert.equal(payload.operation,'bind-segment-assets');
            return binding(payload);
        },
    });
    return structuredClone(result.segments);
}

test('装段保留真实多拍拍点，二次绑定和持久化后仍对齐原文、时长与本段资产', async () => {
    let request;
    const segments = await plan(payload => {
        request = payload;
        return {bindings:[{segmentId:'seg1',primarySceneId:'hall',characterIds:['actor'],propIds:['letter']}]};
    });
    assert.equal(request.segments.length,2);
    assert.deepEqual(segments.map(s => [s.startLine,s.endLine,s.seconds]), [[1,5,5],[6,6,5]]);
    const [first,last] = JSON.parse(JSON.stringify(segments));
    assert.deepEqual(first.assets,['actor','hall','letter']);
    assert.equal(first.plannedBeats.map(b => b.sourceText).join('\n\n'),first.source);
    assert.deepEqual(first.plannedBeats.map(b => b.sourceText),[lines.slice(0,3).join('\n\n'),lines[3],lines[4]]);
    assert.deepEqual(first.plannedBeats.map(b => b.assetIds),[['hall','actor'],['hall','actor'],['hall','actor','letter']]);
    assert.ok(first.plannedBeats.every(b => b.duration > 0 && b.duration < 5));
    assert.equal(first.dialogue[0].text,'走了。');
    assert.ok(!('plannedBeats' in last));
});

test('重新绑定移除拍点道具后不沿用旧计划，绑定请求出错时保留原有效计划', async () => {
    const [rebound] = await plan(()=>({bindings:[{segmentId:'seg1',primarySceneId:'hall',characterIds:['actor']}]}));
    assert.deepEqual(rebound.assets,['actor','hall']);
    assert.ok(!('plannedBeats' in rebound));
    const [fallback] = await plan(()=>{ throw new Error('离线模拟断线'); });
    assert.equal(fallback.plannedBeats.length,3);
    assert.equal(fallback.source,rebound.source);
});

test('二次绑定独立记录段末在场与移除，离场者仍可入镜，画外在场者不挂图', async () => {
    const engine = load();
    const episode = {id:'e',title:'车站送别',adaptedScript:lines.join('\n')};
    const project = {episodes:[episode],assets:[...assets,
        {id:'friend',kind:'character',name:'小江'},
        {id:'bag',kind:'prop',name:'箱子'},
        {id:'old',kind:'prop',name:'旧盒',archived:true},
        {id:'voice',kind:'character',name:'车站广播',entityType:'voice_only'},
    ]};
    let calls = 0, seq = 0, bindingSystem;
    const {segments} = await engine.plan.planEpisodeAndAssets({
        episode,project,uid:()=> 's'+(++seq),llm:async(system,user)=>{
            calls++;
            if (!user.startsWith('{')) return {segments:proposals};
            bindingSystem = system;
            return {bindings:[{
                segmentId:'s1',primarySceneId:'hall',characterIds:['actor'],propIds:['letter'],
                presence:{
                    presentCharacterIds:['friend','actor','friend','hall','letter','voice','missing',null],
                    departedCharacterIds:['actor','actor','letter'],
                    presentPropIds:['bag','letter','bag','old','friend','missing',3],
                    removedPropIds:['letter','letter','actor'],
                    reason:'  艾琳离开，朋友和行李仍在现场。  ',
                },
            },{segmentId:'s2',presence:{presentCharacterIds:['friend'],presentPropIds:['bag']}}]};
        },
    });
    assert.equal(calls,2);
    assert.match(bindingSystem,/presentCharacterIds/);
    const [first,last] = JSON.parse(JSON.stringify(segments));
    assert.deepEqual(first.assets,['actor','hall','letter']);
    assert.deepEqual(first.presence,{
        presentCharacterIds:['friend'],departedCharacterIds:['actor'],
        presentPropIds:['bag'],removedPropIds:['letter'],reason:'艾琳离开，朋友和行李仍在现场。',
    });
    assert.deepEqual(last.assets,['hall']);
    assert.deepEqual(last.presence.presentPropIds,['bag']);
    assert.equal(first.plannedBeats.length,3);
});

test('重切、旧版绑定、错误返回不继承旧在场记录，纯在场信息不截断已有8个引用', async () => {
    const engine = load();
    const stale = {presentCharacterIds:['actor'],reason:'旧段尾'};
    const parsed = engine.script.parseScriptLines(lines.join('\n'));
    const fitted = engine.plan.fitStudioProposals(parsed,proposals.map(x=>({...x,presence:stale})),15,assets);
    assert.ok(fitted.every(s=>!Object.hasOwn(s,'presence')));
    const catalog = [...assets,...Array.from({length:5},(_,i)=>({id:'p'+i,name:'物件'+i,kind:'prop'}))];
    const segment = {id:'s',source:'△门关上。',assets:catalog.map(a=>a.id),sceneId:'hall',presence:stale};
    const bind = async response => structuredClone((await engine.plan.bindEpisodeSegmentsPass({
        assets:catalog,segments:[segment],llm:async()=>response,
    }))[0]);
    for (const binding of [null,{segmentId:'other',presence:stale},{segmentId:'s',sceneIds:[]},
        {segmentId:'s',presence:{presentPropIds:['hall','unknown']}},
        {segmentId:'s',presence:{presentCharacterIds:'actor'}},
    ]) {
        const row = await bind({bindings:binding ? [binding] : []});
        assert.ok(!Object.hasOwn(row,'presence'));
    }
    const fresh = await bind({bindings:[{segmentId:'s',presence:{
        presentCharacterIds:[],departedCharacterIds:[],presentPropIds:[],removedPropIds:[],
    }}]});
    assert.deepEqual(fresh.assets,segment.assets);
    assert.deepEqual(fresh.presence.presentCharacterIds,[]);
    assert.equal(segment.presence,stale);
});

test('重新识别在清理资产后重新核对在场 ID，不把清理项或未返回的旧状态带到下一段', async () => {
    const engine = load();
    const episode = {id:'e',title:'告别',segments:['s1','s2'].map(id=>({
        id,source:'△门关上。',assets:['actor','hall','letter'],sceneId:'hall',
        presence:{presentCharacterIds:['actor'],presentPropIds:['letter'],reason:'旧记录'},
    }))};
    let calls = 0;
    const result = await engine.plan.reextractEpisodeAssets({
        episode,project:{assets,episodes:[episode]},llm:async(system,user)=>{
            calls++;
            assert.match(system,/presentPropIds/);
            assert.ok(!user.includes('旧记录'));
            return {drop:['letter'],bindings:[{
                segmentId:'s1',scene:'车站',characters:['艾琳'],props:[],
                presence:{presentCharacterIds:['actor'],departedCharacterIds:['actor'],presentPropIds:['letter']},
            }]};
        },
    });
    assert.equal(calls,1);
    const [first,last] = structuredClone(result.segments);
    assert.deepEqual(first.assets,['actor','hall']);
    assert.deepEqual(first.presence.presentPropIds,[]);
    assert.deepEqual(first.presence.presentCharacterIds,[]);
    assert.deepEqual(first.presence.departedCharacterIds,['actor']);
    assert.deepEqual(last.assets,['actor','hall']);
    assert.ok(!Object.hasOwn(last,'presence'));
    assert.equal(episode.segments[1].presence.reason,'旧记录');
});

test('先拆超长拍再并相邻短拍，仅记录实际装入本段的行，单拍不记', () => {
    const {script,plan} = load();
    const text = Array.from({length:5},(_,i) => '艾琳：' + (i+1) + '回来'.repeat(15) + '。');
    const parsed = script.parseScriptLines(text.join('\n'));
    const fitted = structuredClone(plan.fitStudioProposals(parsed,[
        {startLine:1,endLine:3,title:'前半',assetIds:['actor']},
        {startLine:4,endLine:4,title:'后半',assetIds:['actor']},
        {startLine:5,endLine:5,title:'结尾',boundary:'break',assetIds:['actor']},
    ],15,assets));
    assert.deepEqual(fitted.map(s => [s.startLine,s.endLine,s.duration]),[[1,2,13],[3,4,13],[5,5,7]]);
    assert.deepEqual(fitted[1].plannedBeats.map(b => b.sourceText),text.slice(2,4));
    assert.deepEqual(fitted[1].plannedBeats.map(b => b.assetIds),[['actor'],['actor']]);
    assert.ok(!fitted[0].plannedBeats && !fitted[2].plannedBeats);
});

test('缺行或重叠时不把不完整拍点带给编排', () => {
    const {script,plan} = load();
    const parsed = script.parseScriptLines(lines.join('\n'));
    for (const startLine of [3,5]) {
        const [segment] = plan.fitStudioProposals(parsed,[
            proposals[0],{...proposals[2],startLine},
        ],15,assets);
        assert.equal(segment.endLine,5);
        assert.ok(!segment.plannedBeats);
    }
});

test('同一闪回只首拍有标记，动作和内心声连续装段。段内不沿用现实场次', async () => {
    const engine = load();
    const episode = {id:'e',title:'最后一班车',adaptedScript:[
        '1-1、车站 日 外','人物：艾琳','△艾琳抬头望向站牌。',
        '△（闪切）小时候，艾琳坐在窗边，手指轻抚信封。',
        '艾琳内心声：我记得那个清晨。','△光从窗外洒入。','艾琳内心声：那天我还很小。',
        '△艾琳仍站在站牌下。','△列车缓缓驶来。',
    ].join('\n')};
    const project = {assets:[...assets,{id:'memory',kind:'scene',name:'儿时的卧室'}],episodes:[episode]};
    const proposals = [
        {startLine:1,endLine:3,assetIds:['A01','A02']},
        {startLine:4,endLine:4,assetIds:['A04','A02','A03']},
        {startLine:5,endLine:6,assetIds:['A04','A02']},
        {startLine:7,endLine:7,assetIds:['A04','A02']},
        {startLine:8,endLine:9,assetIds:['A01','A02']},
    ];
    let seq=0;
    const result = await engine.plan.planEpisodeAndAssets({
        episode,project,uid:()=> 's' + ++seq,llm:async(_system,user)=>
            user.startsWith('{') ? {bindings:[]} : {segments:proposals},
    });
    episode.segments = structuredClone(result.segments);
    assert.deepEqual(episode.segments.map(s=>[s.startLine,s.endLine,s.sceneId]),[[1,3,'hall'],[4,7,'memory'],[8,9,'hall']]);
    const segment = episode.segments[1];
    assert.deepEqual(segment.assets,['memory','actor','letter']);
    assert.equal(segment.plannedBeats.length,3);
    assert.equal(segment.dialogue.length,2);
    assert.ok(segment.dialogue.every(d=>d.voiceover));
});

test('普通对白编排收到完整拍点和独立的段末在场记录', async () => {
    const engine = load();
    const episode = {id:'e',title:'告别',segments:await plan(()=>({bindings:[{
        segmentId:'seg1',presence:{departedCharacterIds:['actor'],reason:'艾琳告别离开。'},
    }]}))};
    const project = {assets:[...assets,{id:'past',kind:'character',name:'旧角色',archived:true}],episodes:[episode]};
    const segment = episode.segments[0];
    // A persisted record can outlive an asset removal, archival or kind change.
    segment.presence.presentCharacterIds = ['past','deleted','hall','actor'];
    segment.presence.presentPropIds = ['letter','actor','hall'];
    const references = segment.assets.map((id,i)=>({...project.assets.find(a=>a.id===id),subject:i+1}));
    let payload;
    await assert.rejects(engine.videoPrompt.composeSegmentVideoPrompt({
        project,episode,segment,references,llm:async(_system,user)=>{
            payload=JSON.parse(user.slice(user.indexOf('{')));
            throw new Error('离线截取编排请求');
        },
    }),/离线截取编排请求/);
    assert.deepEqual(payload.plannedBeats[segment.id],segment.plannedBeats.map(({sourceText,assetIds})=>({sourceText,assetIds})));
    const row = payload.segments.find(s=>s.id===segment.id);
    assert.deepEqual(row.presence.departedCharacterIds,['actor']);
    assert.deepEqual(row.presence.presentCharacterIds,[]);
    assert.deepEqual(row.presence.presentPropIds,['letter']);
    assert.deepEqual(row.assetIds,segment.assets);
    assert.deepEqual(segment.presence.presentCharacterIds,['past','deleted','hall','actor']);
});

test('同地点的显式回切、手动硬断点与新场次都分开，台词提到闪回和普通反打不另拆', () => {
    const {script,plan} = load();
    const cuts = (end,extra={}) => {
        const parsed = script.parseScriptLines(['△她抬起手。','△（闪回）她扶住旧门。','△她敲了两下。',end].join('\n'));
        const proposals = parsed.map((l,i)=>({startLine:l.line,endLine:l.line,assetIds:['hall'],...(i===3 && extra)}));
        const result = plan.fitStudioProposals(parsed,proposals,15,assets);
        return structuredClone(result.map(s=>[s.startLine,s.endLine]));
    };
    for (const end of ['△（闪回结束）她睁眼。','△（切回）她收起手。','△画面回到现实。','1-2、车站 夜 外']) {
        assert.deepEqual(cuts(end),[[1,1],[2,3],[4,4]]);
    }
    assert.deepEqual(cuts('△她继续敲门。',{boundary:'break'}),[[1,1],[2,3],[4,4]]);
    const parsed = script.parseScriptLines('△她摇头。\n艾琳：这段闪回很好看。\n△镜头切回她的手。');
    assert.equal(plan.fitStudioProposals(parsed,parsed.map(l=>({startLine:l.line,endLine:l.line,assetIds:['hall']})),15,assets).length,1);
});
