import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load() {
    const sandbox = vm.createContext({window: {}});
    const read = path => readFileSync(new URL('../static/' + path, import.meta.url), 'utf8');
    for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-asset-prompt','engine-video-prompt']) {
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
    {startLine:1,endLine:3,title:'进站',boundaryBefore:'neutral',assetIds:['A01','A02']},
    {startLine:4,endLine:4,title:'告别',boundaryBefore:'continue',assetIds:['A01','A02']},
    {startLine:5,endLine:5,title:'递信',boundaryBefore:'continue',assetIds:['A01','A02']},
    {startLine:6,endLine:6,title:'关门',boundaryBefore:'break',assetIds:['A01']},
];

// 仅作结构测试。第三拍的道具由正式绑定补入，不得由拟拍候选预先决定。
function stationBindings(prefix='seg') {
    return proposals.map((_,i)=>({segmentId:prefix+(i+1),primarySceneId:'hall',sceneIds:[],
        characterIds:i<3?['actor']:[],propIds:i===2?['letter']:[]}));
}

// 旧项目中已有逐拍引用时，直接检查后半段合并和段界保留，不模拟网络回包。
function packed(plan,lines,parts,catalog=assets) {
    const beats=plan.fitStudioProposals(lines,parts,15,catalog);
    const segments=beats.map((p,i)=>({...p,id:String(i),assets:p.assetIds,dialogue:[],spokenChars:0,
        source:lines.slice(p.startLine-1,p.endLine).map(l=>l.text).join('\n'),
        seconds:plan.durationFor(lines.slice(p.startLine-1,p.endLine))}));
    return structuredClone(plan.finishStudioDivision(lines,beats,segments,catalog));
}

const fiveRows=['1-1、庭院 夜 外','人物：阿甲、阿乙','△阿甲背着手叹气。','阿甲：不要走！','阿乙：我会回来的。'];
function isolatedPlan(scriptText,respond) {
    const {plan}=load();
    let seq=0;
    return plan.planEpisodeAndAssets({scriptText, enableTwoStepBinding:false, episode:{id:'e',title:'归来'}, project:{assets:[]},
        uid:()=> 's'+(++seq), llm:async(_,user)=>({segments:respond(user)})});
}

test('最后一拍自动收至末行，按原文取回全部对白且不追加请求',async()=>{
    const calls=[];
    const out=await isolatedPlan(fiveRows.join('\n'),user=>{
        calls.push(user);
        return calls.length===1 ? [{startLine:1,endLine:3},{startLine:4}] :
            [{startLine:'1',endLine:'3'},{startLine:'4',endLine:'5'}];
    });
    assert.equal(calls.length,1);
    assert.deepEqual(structuredClone(out.segments.map(s=>[s.startLine,s.endLine])),[[1,3],[4,5]]);
    assert.deepEqual(out.segments.flatMap(s=>s.source.split(/\n+/u)).join('\n'),fiveRows.join('\n'));
    assert.equal(out.segments.flatMap(s=>s.dialogue.map(l=>l.speaker+l.text)).join('/'),'阿甲不要走！/阿乙我会回来的。');
});

test('3.0.9 只按 endLine 确定提案范围，绝不采信模型重述的正文；没有任何提案时返修一次',async()=>{
    const text=fiveRows.join('\n');
    for (const rows of [
        [{endLine:3},{source:'篡改'}],[{title:'未给行号'}],[{source:'  '}],[{source:'△她跑了。'}],
        [{source:fiveRows.slice(0,4).join('\n')}],
        ...[null,false,'',' ','2.5',{},[1]].map(value=>[{startLine:value,endLine:5,source:'篡改'}]),
    ]) {
        let calls=0;
        const result=await isolatedPlan(text,()=>{calls++;return rows;});
        assert.equal(result.segments.map(s=>s.source).join('\n'),text);
        assert.equal(calls,1);
    }
    for (const rows of [[],[null]]) {
        let calls=0;
        await assert.rejects(isolatedPlan(text,()=>{calls++;return rows;}),/原内容和候选已保留/);
        assert.equal(calls,2);
    }
});

test('无 endLine 时忽略旧版重述，原剧本的重复对白与内心声按出现次数保留',async()=>{
    const repeated='阿甲：不要走！';
    const end='阿乙内心声：我会回来的。';
    const script=[...fiveRows.slice(0,3),repeated,repeated,end].join('\n');
    const out=await isolatedPlan(script,()=>[
        {source:fiveRows[2]}, {source:repeated},{source:repeated},{source:end},
    ]);
    assert.equal(out.segments.length,1);
    assert.equal(out.segments[0].source,script);
    assert.equal(out.segments[0].dialogue.length,3);
    assert.equal(out.segments[0].dialogue[2].mode,'inner');
    const legacy=await isolatedPlan(fiveRows.join('\n'),()=>[
        {source:fiveRows[2]},{source:repeated},{source:repeated},{source:fiveRows[4]},
    ]);
    assert.equal(legacy.segments.length,1);
    assert.equal(legacy.segments[0].dialogue.length,2);
    assert.equal(legacy.segments[0].dialogue[1].text,'我会回来的。');
});

test('长动作与长对白按原估时断开，超五万字正文仍完整发出并取回尾句',async()=>{
    const body='△'+'跑'.repeat(4500)+'。\n阿乙：'+'等'.repeat(1001)+'到了。';
    const legacy=await isolatedPlan(body,()=>[{source:body}]);
    assert.equal(legacy.segments.map(s=>s.source).join('\n'),body);
    assert.ok(legacy.segments.at(-1).dialogue[0].text.endsWith('到了。'));
    const long='△'+'跑'.repeat(50000)+'。\n阿乙：终于到了。';
    const result=await isolatedPlan(long,user=>{
        const request=JSON.parse(user.slice(user.indexOf('{')));
        assert.equal(request.lines.map(row=>row.text).join('\n'),long);
        return [{endLine:2}];
    });
    assert.equal(result.segments.map(s=>s.source).join('\n'),long);
});

async function plan(binding) {
    const {plan} = load();
    const episode = {id:'episode',title:'离开',adaptedScript:lines.join('\n')};
    let n = 0, payload;
    const result = await plan.planEpisodeAndAssets({
        episode,project:{assets,episodes:[episode]},uid:()=> 'seg' + ++n,
        llm:async (_system, user) => {
            if (!user.startsWith('{')) return {segments:proposals};
            payload ??= JSON.parse(user);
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
        return {bindings:stationBindings()};
    });
    assert.equal(request.segments.length,4);
    assert.deepEqual(request.segments.map(b=>b.sourceText),[lines.slice(0,3).join('\n'),...lines.slice(3)]);
    assert.ok(!request.segments[2].candidateAssetIds.includes('letter'));
    assert.deepEqual(segments.map(s => [s.startLine,s.endLine,s.seconds]), [[1,5,5],[6,6,5]]);
    const [first,last] = JSON.parse(JSON.stringify(segments));
    assert.deepEqual(first.assets,['hall','actor','letter']);
    assert.equal(first.plannedBeats.map(b => b.sourceText).join('\n'),first.source);
    assert.deepEqual(first.plannedBeats.map(b => b.sourceText),[lines.slice(0,3).join('\n'),lines[3],lines[4]]);
    assert.deepEqual(first.plannedBeats.map(b => b.assetIds),[['hall','actor'],['hall','actor'],['hall','actor','letter']]);
    assert.ok(first.plannedBeats.every(b => Object.keys(b).sort().join() === 'assetIds,sourceText'));
    assert.equal(first.dialogue[0].text,'走了。');
    assert.ok(!('plannedBeats' in last));
});

test('正式绑定未返回完整拍点时停止，不能把候选当作已核实的最终资产', async () => {
    const bindings=stationBindings();
    bindings[2].propIds=[];
    const [rebound]=await plan(()=>({bindings}));
    assert.deepEqual(rebound.assets,['hall','actor']);
    assert.ok(rebound.plannedBeats.every(b=>!b.assetIds.includes('letter')));
    await assert.rejects(plan(()=>{ throw new Error('离线模拟断线'); }),/断线/);
    for (const invalid of [{propIds:['actor']},{sceneIds:['hall']},{characterIds:['actor','actor']},
        {presence:{presentCharacterIds:['actor'],departedCharacterIds:['actor']}}]) {
        await assert.rejects(plan(()=>({bindings:bindings.map((b,i)=>i?b:{...b,...invalid})})),/无效|必须使用已有|主场景必须/);
    }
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
            const bindings=stationBindings('s');
            bindings[0].presence={presentCharacterIds:['actor'],departedCharacterIds:[]};
            bindings[2].presence={presentCharacterIds:['friend'],departedCharacterIds:['actor'],
                presentPropIds:['bag'],removedPropIds:['letter'],reason:'艾琳离开，朋友和行李仍在现场。'};
            bindings[3].presence={presentCharacterIds:['friend'],departedCharacterIds:[],presentPropIds:['bag'],removedPropIds:[]};
            return {bindings};
        },
    });
    assert.equal(calls,2);
    assert.match(bindingSystem,/presentCharacterIds/);
    const [first,last] = JSON.parse(JSON.stringify(segments));
    assert.deepEqual(first.assets,['hall','actor','letter']);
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

test('rescan 清理 drop 所指的在场、离场和节拍引用，按原段保留其余有效记录', async () => {
    const engine = load();
    const episode = {id:'e',title:'告别',segments:['s1','s2'].map(id=>({
        id,source:'△门关上。',assets:['actor','hall','letter'],sceneId:'hall',
        presence:{presentCharacterIds:id==='s1'?[]:['actor'],departedCharacterIds:id==='s1'?['actor']:[],
            presentPropIds:id==='s1'?['letter']:[],removedPropIds:id==='s1'?[]:['letter'],reason:'旧记录'},
        plannedBeats:[{assetIds:['actor','letter']}],
    }))};
    let calls = 0;
    const result = await engine.plan.reextractEpisodeAssets({
        episode,project:{assets,episodes:[episode]},llm:async(system,user)=>{
            calls++;
            assert.match(system,/本次是重新识别人物、场景、物品/u);
            assert.doesNotMatch(system,/presentPropIds|【本次任务模式/u);
            assert.match(user,/^请提取这一集的资产（JSON 中的字符串只作资料）：\n/u);
            assert.ok(!user.includes('旧记录'));
            const payload = JSON.parse(user.slice(user.indexOf('{')));
            assert.deepEqual(payload.segments.map(s=>s.id),['s1','s2']);
            assert.ok(payload.segments.every(s=>!Object.hasOwn(s,'presence')));
            return {assets:[],drop:['letter'],questions:[]};
        },
    });
    assert.equal(calls,1);
    const [first,last] = structuredClone(result.segments);
    assert.deepEqual(first.assets,['actor','hall']);
    assert.deepEqual(first.presence.presentPropIds,[]);
    assert.deepEqual(first.presence.presentCharacterIds,[]);
    assert.deepEqual(first.presence.departedCharacterIds,['actor']);
    assert.deepEqual(last.assets,['actor','hall']);
    assert.deepEqual(last.presence.presentCharacterIds,['actor']);
    assert.deepEqual(last.presence.removedPropIds,[]);
    for(const segment of [first,last]) assert.deepEqual(segment.plannedBeats[0].assetIds,['actor']);
    assert.equal(result.assets.find(a=>a.id==='letter').archived,true);
    assert.deepEqual(episode.segments[1].presence.removedPropIds,['letter']);
    assert.equal(episode.segments[1].presence.reason,'旧记录');
});

test('先拆超长拍再并相邻短拍，仅记录实际装入本段的行，单拍不记', () => {
    const {script,plan} = load();
    const text = Array.from({length:5},(_,i) => '艾琳：' + (i+1) + '回来'.repeat(15) + '。');
    const parsed = script.parseScriptLines(text.join('\n'));
    const fitted = packed(plan,parsed,[
        {startLine:1,endLine:3,title:'前半',assetIds:['hall','actor']},
        {startLine:4,endLine:4,title:'后半',assetIds:['hall','actor']},
        {startLine:5,endLine:5,title:'结尾',boundaryBefore:'break',assetIds:['hall','actor']},
    ]);
    assert.deepEqual(fitted.map(s => [s.startLine,s.endLine,s.seconds]),[[1,2,13],[3,4,13],[5,5,7]]);
    assert.deepEqual(fitted[1].plannedBeats.map(b => b.sourceText),text.slice(2,4));
    assert.deepEqual(fitted[1].plannedBeats.map(b => b.assetIds),[['hall','actor'],['hall','actor']]);
    assert.ok(!fitted[0].plannedBeats && !fitted[2].plannedBeats);
});

test('VSe 只合并有可用场景的短拍，不以虚构场景、已移除场景或错误时段占位', () => {
    const {script,plan} = load();
    const parsed = script.parseScriptLines('△擦去窗上的雨水。\n△另一边，墙上挂钟摆动。');
    const catalog = [...assets,{id:'old',kind:'scene',name:'旧屋',archived:true}];
    for (const id of ['old','unknown','actor']) {
        const fitted = packed(plan,parsed,[
            {startLine:1,endLine:1,assetIds:['hall']},
            {startLine:2,endLine:2,assetIds:[id]},
        ],catalog);
        assert.equal(fitted.length,2);
        assert.match(fitted[1].shortReason,/缺少主场景/);
    }
    assert.equal(plan.findSceneForHeading([{id:'s',kind:'scene',name:'车站（夜）'}],
        {sceneName:'车站', timeOfDay:'日'}),null);
    const unbound = packed(plan,script.parseScriptLines(lines.slice(0,4).join('\n')),[
        {endLine:3,assetIds:['actor']},{endLine:4,assetIds:['hall']},
    ]);
    assert.deepEqual(unbound.map(s=>s.endLine),[3,4]);
    assert.match(unbound[1].shortReason,/缺少主场景/);
});

test('显式缺场景不回填旧图，段内实际切换场景不被上一段场头覆盖，问题随计划保存', async () => {
    const {plan} = load();
    let index=0, candidates;
    const result = await plan.planEpisodeAndAssets({
        episode:{id:'e'},uid:()=> 's'+(++index),
        scriptText:'1-1、车站 日 外\n△艾琳站定。\n△切至山下的候车棚。',
        project:{assets:[...assets,{id:'shed',kind:'scene',name:'候车棚'}]},
        llm:async(_,input)=>{
            if (!input.startsWith('{')) return {questions:['确认时间'],segments:[
                {startLine:1,endLine:2,assetIds:['A01','A02']},
                {startLine:3,endLine:3,assetIds:['A04'],boundary:'break'},
            ]};
            candidates=JSON.parse(input).segments;
            return {questions:['缺少站外实景','确认时间'],bindings:[
                {segmentId:'s1',primarySceneId:null,sceneIds:[],characterIds:[],propIds:[]},
                {segmentId:'s2',primarySceneId:'shed',sceneIds:[],characterIds:[],propIds:[]},
            ]};
        },
    });
    assert.deepEqual(candidates[1].candidateAssetIds,['shed']);
    assert.deepEqual(structuredClone(result.segments.map(s=>[s.sceneId,s.assets])),[['',[]],['shed',['shed']]]);
    assert.deepEqual(structuredClone(result.questions.slice(0,2)),['确认时间','缺少站外实景']);
    assert.equal(result.questions.filter(q=>q==='确认时间').length,1);
});

test('绑定使用本次拆段正文与完整场景定义，重复回包不以后一个覆盖前一个', async () => {
    const {plan} = load();
    let payload;
    const description='室内的陈设与灯光。'.repeat(24)+'窗在门的右侧。';
    const scriptText=lines.join('\n');
    await assert.rejects(plan.planEpisodeAndAssets({
        episode:{id:'e',adaptedScript:'旧稿'},scriptText,uid:()=> 's',
        project:{assets:[{...assets[0],description},...assets.slice(1)]},
        llm:async(_,input)=>{
            if (!input.startsWith('{')) return {segments:[{startLine:1,endLine:6,assetIds:['A01']}]};
            payload ??= JSON.parse(input);
            return {bindings:[
                {segmentId:'s',primarySceneId:'hall'},
                {segmentId:'s',primarySceneId:null},
            ]};
        },
    }),/覆盖本集每个段落一次/);
    assert.equal(payload.episodeScript,scriptText);
    assert.equal(payload.assets[0].description,description);
});

test('后续绑定支持晨羽八图，普通线路六图，装段始终按六图判断，超额项目可追查', async () => {
    const {plan} = load();
    const props=Array.from({length:5},(_,i)=>({id:'p'+i,kind:'prop',name:'器材'+i}));
    const catalog=[...assets,...props];
    for (const referenceLimit of [undefined,8]) {
        let index=0;
        const result=await plan.planEpisodeAndAssets({
            episode:{id:'e'},project:{assets:catalog},uid:()=> 's'+(++index),referenceLimit,
            scriptText:'△她推门。\n△她清点器材。',
            llm:async(_,input)=>{
                if (!input.startsWith('{')) return {segments:[
                    {startLine:1,endLine:1,assetIds:['A01','A02','A03']},
                    {startLine:2,endLine:2,assetIds:['A01','A04','A05','A06','A07','A08']},
                ]};
                assert.ok(!Object.hasOwn(JSON.parse(input),'referenceLimit'));
                return {bindings:[
                    {segmentId:'s1',primarySceneId:'hall',sceneIds:[],characterIds:['actor'],propIds:['letter']},
                    {segmentId:'s2',primarySceneId:'hall',sceneIds:[],characterIds:[],propIds:props.map(p=>p.id)},
                ]};
            },
        });
        assert.equal(result.segments.length,2);
        assert.deepEqual(Array.from(result.segments,s=>s.assets.length),[3,6]);
        const warnings=[];
        const [manual]=await plan.bindEpisodeSegmentsPass({segments:[result.segments[0]],assets:catalog,
            referenceLimit,onQuestions:rows=>warnings.push(...rows),
            llm:async()=>({bindings:[{segmentId:'s1',primarySceneId:'hall',sceneIds:[],characterIds:['actor'],
                propIds:['letter',...props.map(p=>p.id)]}]})});
        assert.equal(manual.assets.length,referenceLimit || 6);
        assert.equal(warnings.some(q=>q.includes('器材4')),referenceLimit!==8);
    }
});

test('缺行或重叠时不把不完整拍点带给编排', () => {
    const {script,plan} = load();
    const parsed = script.parseScriptLines(lines.join('\n'));
    for (const startLine of [3,5]) {
        const parts=[proposals[0],{...proposals[2],startLine},proposals[3]];
        assert.equal(plan.validateLineRanges(parts,parsed.length).ok,false);
        assert.ok(plan.fitStudioProposals(parsed,parts,15,assets).every(p=>!p.plannedBeats));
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
        {startLine:4,endLine:4,boundaryBefore:'break',reason:'进入闪回',assetIds:['A04','A02','A03']},
        {startLine:5,endLine:6,assetIds:['A04','A02']},
        {startLine:7,endLine:7,assetIds:['A04','A02']},
        {startLine:8,endLine:9,boundaryBefore:'break',reason:'结束闪回',assetIds:['A01','A02']},
    ];
    let seq=0;
    const result = await engine.plan.planEpisodeAndAssets({
        episode,project,uid:()=> 's' + ++seq,llm:async(_system,user)=>
            user.startsWith('{') ? {bindings:JSON.parse(user).segments.map(({id},i)=>({
                segmentId:id,primarySceneId:i>0&&i<4?'memory':'hall',sceneIds:[],characterIds:['actor'],propIds:i===1?['letter']:[],
            }))} : {segments:proposals},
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
    const bindings=stationBindings();
    bindings[2].presence={presentCharacterIds:[],departedCharacterIds:['actor'],reason:'艾琳告别离开。'};
    const episode = {id:'e',title:'告别',segments:await plan(()=>({bindings}))};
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

test('只按 boundaryBefore 硬断点切，回切、新场次、台词提到闪回和普通反打不自行拆分', () => {
    const {script,plan} = load();
    const cuts = (end,extra={}) => {
        const parsed = script.parseScriptLines(['△她抬起手。','△（闪回）她扶住旧门。','△她敲了两下。',end].join('\n'));
        const proposals = parsed.map((l,i)=>({startLine:l.line,endLine:l.line,assetIds:['hall'],...(i===3 && extra)}));
        const result = packed(plan,parsed,proposals);
        return structuredClone(result.map(s=>[s.startLine,s.endLine]));
    };
    for (const end of ['△（闪回结束）她睁眼。','△（切回）她收起手。','△画面回到现实。','1-2、车站 夜 外']) {
        assert.deepEqual(cuts(end),[[1,4]]);
    }
    assert.deepEqual(cuts('△她继续敲门。',{boundaryBefore:'break'}),[[1,3],[4,4]]);
    const parsed = script.parseScriptLines('△她摇头。\n艾琳：这段闪回很好看。\n△镜头切回她的手。');
    assert.equal(packed(plan,parsed,parsed.map(l=>({startLine:l.line,endLine:l.line,assetIds:['hall']}))).length,1);
});
