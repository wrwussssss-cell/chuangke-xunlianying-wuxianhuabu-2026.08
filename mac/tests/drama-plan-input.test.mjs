import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const sandbox = vm.createContext({window:{}});
const read = path => readFileSync(new URL('../static/'+path, import.meta.url), 'utf8');
for (const name of ['engine-skills','engine-script','engine-plan']) {
    vm.runInContext(read('js/drama-engine/'+name+'.js'), sandbox);
}
const engine = sandbox.window.DramaEngine;
engine.skillLoader = path => read('drama-skills/'+path);

async function run(scriptText, genreMode='drama') {
    let request, contract, id = 0;
    const result = await engine.plan.planEpisodeAndAssets({
        episode:{title:'试演'}, project:{genreMode,assets:[]}, scriptText, uid:()=>String(++id),
        enableTwoStepBinding:false,
        llm:async(system, user)=>{
            contract = system;
            request = JSON.parse(user.slice(user.indexOf('{')));
            return {segments:[{title:'连续场',startLine:1,endLine:request.lines.length}]};
        },
    });
    const compact = s => s.replace(/\s+/gu,'');
    assert.equal(compact(result.segments.map(s=>s.source).join('')),compact(request.lines.map(l=>l.text).join('')));
    assert.deepEqual(request.lines.map(l=>l.line),request.lines.map((_,i)=>i+1));
    return {contract, request, segments:JSON.parse(JSON.stringify(result.segments))};
}

test('计时使用同一时钟，逐行精度为0.1秒，行动与对白重叠，明确停顿另计',async()=>{
    const {request,contract,segments} = await run([
        '1-1、训练厅 晨 内','人物：小叶','△跨步 10 秒。','小叶：'+ '啊'.repeat(55)+'！',
        '小叶内心声：等我一下。','△停顿 3 秒。','△转身。',
    ].join('\n'));
    assert.deepEqual(request.lines.map(l=>l.seconds),[0,0,6,10.2,1,3,0.5]);
    assert.ok(request.lines.every(l=>!Object.hasOwn(l,'spoken')));
    assert.deepEqual(request.estimate,{naturalSeconds:15,segments:1});
    assert.equal(segments.length,1);
    assert.match(contract,/seconds 是程序按成片语速估的这一行时长/);
    assert.doesNotMatch(contract,/按 spoken|段数按 segments 来/);
});

test('密集短动作不会按固定行数增加预估段数，段数取未舍入的自然总时长',async()=>{
    const actions = Array.from({length:11},()=> '△点头。').join('\n');
    assert.equal((await run(actions)).request.estimate.segments,1);
    const {request} = await run('△停顿 15 秒。\n阿吉内心声：哦。');
    assert.deepEqual(request.estimate,{naturalSeconds:15,segments:2});
});

test('长对白和独白按原文自然停顿分行，每行保留角色名且不补写引号',async()=>{
    for (const [label,n,mode] of [['教练',43,'spoken'],['弟子（内心声）',35,'inner']]) {
        const start = '快'.repeat(n)+'。', end = '追'.repeat(n)+'！';
        const {request,segments} = await run('1-1、山路 夜 外\n人物：教练、弟子\n'+label+'：“'+start+end+'”');
        assert.equal(segments.length,2);
        assert.deepEqual(request.lines.slice(2).map(l=>l.text),[label+'：“'+start,label+'：'+end+'”']);
        assert.deepEqual(segments.map(s=>s.dialogue[0].text),[start,end]);
        assert.ok(segments.every(s=>s.dialogue[0].speaker===label.slice(0,2) && s.dialogue[0].mode===mode));
        assert.ok(segments.every(s=>s.naturalSeconds<=15));
    }
});

test('短对白维持原行，消息画外音逐句分行，长消息承接正确说话人和语气',async()=>{
    const message = '接到了！我正过来。'+'甲'.repeat(32)+'，'+'乙'.repeat(32)+'。';
    const {segments, request} = await run('赵姐：谢谢！待会见。\n季叔（消息画外音）：'+message);
    assert.equal(request.lines.length,5);
    assert.ok(request.lines.slice(1).every(row=>row.text.startsWith('季叔（消息画外音）：')));
    assert.ok(request.lines.every(line=>line.seconds<=15));
    const lines = segments.flatMap(s=>s.dialogue);
    assert.equal(lines[0].text,'谢谢！待会见。');
    assert.equal(lines.slice(1).map(l=>l.text).join(''),message);
    assert.ok(lines.slice(1).every(l=>l.speaker==='季叔' && l.mode==='message' && l.remoteCutaway));
});

test('分镜表不重编行号，扩展时长的对白不走15秒预切',async()=>{
    const shots = [1,2,3].map(i=>'镜头'+i+' | 特写，推近，3 秒。音效：风声。');
    const shot = await run(shots.join('\n'));
    assert.equal(Object.hasOwn(shot.request,'shotList'),false);
    assert.equal(shot.request.lines.length,3);
    assert.deepEqual(shot.request.lines.map(l=>l.text),shots);
    const long = '甲：'+ '快'.repeat(50)+'。'+'跑'.repeat(50)+'！';
    assert.equal((await run(long,'drama-30s')).request.lines.length,1);
});

const cast = [
    {kind:'character',id:'base',name:'苏明远',aliases:['明远','苏教练']},
    {kind:'character',id:'race',name:'苏明远（比赛）',characterName:'苏明远',aliases:['苏明远']},
    {kind:'character',id:'formal',name:'苏明远（领奖）',characterName:'苏明远'},
    {kind:'character',id:'friend',name:'陈兴'},
    {kind:'scene',id:'rink',name:'冰场'},
];
async function bind(scriptText, first, second) {
    let request;
    const result=await engine.plan.planEpisodeAndAssets({
        project:{assets:cast}, episode:{id:'e'}, scriptText, uid:()=>'s',
        llm:async(_,text)=>{
            if (!text.startsWith('{')) {
                const {lines,assets}=JSON.parse(text.slice(text.indexOf('{')));
                const code=id=>assets.find(a=>a.name===cast.find(c=>c.id===id).name).id;
                return {segments:[{startLine:1,endLine:lines.length,boundaryBefore:'neutral',
                    assetIds:[...first,'rink'].map(code)}]};
            }
            request = JSON.parse(text).segments[0];
            return {bindings:[{segmentId:request.id,primarySceneId:'rink',sceneIds:[],characterIds:second,propIds:[]}]};
        },
    });
    return {request,segment:JSON.parse(JSON.stringify(result.segments[0]))};
}

test('必需发声人由原句确定，不能把未核实的造型强制带入绑定',async()=>{
    for (const selected of [['base','race','friend'],['friend']]) {
        const {request,segment}=await bind('△苏明远扶着栏杆起身。\n苏明远内心声：坚持住。\n苏明远：我还行。',['race'],selected);
        assert.deepEqual(request.candidateAssetIds,['race','rink']);
        assert.deepEqual(request.requiredCharacterIds,['base']);
        assert.deepEqual(segment.assets,['rink','base',...selected.filter(id=>id!=='base')]);
        assert.deepEqual(segment.dialogue.map(d=>d.speaker),['苏明远','苏明远']);
        assert.deepEqual(segment.dialogue.map(d=>d.mode),['inner','spoken']);
        assert.equal(segment.dialogue[1].characterId,undefined);
    }
    const alias=await bind('△苏明远准备上冰。\n苏教练：开始。',['race'],['race']);
    assert.deepEqual(alias.request.requiredCharacterIds,[]);
    assert.deepEqual(alias.segment.assets,['rink','race']);
    assert.equal(alias.segment.dialogue[0].characterId,undefined);
    assert.equal(alias.segment.dialogue[0].speaker,'苏教练');
    const explicit=await bind('△苏明远（比赛）冲线。',[],['race']);
    assert.deepEqual(explicit.request.candidateAssetIds,['rink']);
    assert.deepEqual(explicit.request.requiredCharacterIds,[]);
    assert.deepEqual(explicit.segment.assets,['rink','race']);
});

test('明确分开的两种造型共存，独立角色发声不被同名造型替代',async()=>{
    const script='△苏明远（比赛）冲线。\n△苏明远（领奖）上台。\n陈兴：祝贺你。';
    const {request,segment}=await bind(script,['race','friend'],['formal','race','friend']);
    assert.deepEqual(request.requiredCharacterIds,['friend']);
    assert.deepEqual(request.candidateAssetIds,['race','friend','rink']);
    assert.deepEqual(segment.assets,['rink','friend','formal','race']);
    assert.equal(segment.dialogue[0].speaker,'陈兴');
    const both=await bind('△他换下比赛服，登上领奖台。\n苏明远：谢谢。',['race','formal'],['formal','race']);
    assert.deepEqual(both.segment.assets,['rink','base','formal','race']);
    assert.deepEqual(both.request.requiredCharacterIds,['base']);
});

test('电话和普通画外音都要求保留说话人卡，消息画外音保留远端切镜标记',async()=>{
    for (const mode of ['电话','画外音']) {
        const {request,segment}=await bind('△陈兴听到苏明远的声音，摘下耳机。\n苏明远（'+mode+'）：听得到吗？',['friend'],['friend']);
        assert.deepEqual(request.requiredCharacterIds,['base']);
        assert.deepEqual(request.candidateAssetIds,['friend','rink']);
        assert.deepEqual(segment.assets,['rink','base','friend']);
        assert.equal(segment.dialogue[0].speaker,'苏明远');
        assert.equal(segment.dialogue[0].voiceover,mode==='画外音');
    }
    const remote=await bind('苏明远（消息画外音）：到终点了。',['race'],['race']);
    assert.deepEqual(remote.request.requiredCharacterIds,['base']);
    assert.equal(remote.segment.dialogue[0].remoteCutaway,true);
});
