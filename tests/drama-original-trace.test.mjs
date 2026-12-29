import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const world = {};
runInNewContext(readFileSync(new URL('../static/js/drama-engine/engine-script.js',import.meta.url),'utf8'),world);
const {traceOriginalSource} = world.DramaEngine.script;

function trace(episode,segment,status) {
    const {originalSourceText:text, originalSourceTrace:where} = traceOriginalSource(episode,segment);
    assert.equal(where.status,status);
    if (text) {
        assert.ok(where.start>=0 && where.end>where.start && where.end<=episode.originalSource.length);
        assert.equal(text,episode.originalSource.slice(where.start,where.end));
    } else {
        assert.equal(where.start,undefined);
        assert.equal(where.end,undefined);
    }
    return text;
}

test('未改编的剧本保留原字符和偏移，包含非 BMP 字符与 CRLF',()=>{
    const source = '△天幕亮起🌕。\r\n于晴：试灯成功了！';
    const originalSource = '🌠 序幕\r\n'+source+'\r\n△灯光熄灭。';
    assert.equal(trace({originalSource},{source},'exact'),source);
});

test('改编和分段颠倒先后时，引用原稿中完整的先说后行动，忽略改编行号',()=>{
    const original = '“停！”舒遥说完，伸手关掉了正在运转的机器。';
    const source = '△舒遥伸手关掉了正在运转的机器。\n舒遥：停！';
    const episode = Object.freeze({originalSource:'开工前，大家先报数。\r\n'+original+'\r\n夜班结束。',
        adaptedScript:source,initialScript:'旧稿已弃用'});
    const segment = Object.freeze({source,startLine:1,endLine:90});
    assert.equal(trace(episode,segment,'anchored'),original);
    assert.equal(trace(episode,segment,'anchored'),original);
});

test('同一段改编稿换原文后重新定位，不能复用旧引用或另集内容',()=>{
    const episode = {originalSource:'桥头，电车缓缓驶入终点站。'};
    const segment = {source:'△电车缓缓驶入终点站。'};
    assert.equal(trace(episode,segment,'anchored'),episode.originalSource);
    episode.originalSource = '十天后，电车缓缓驶入终点站。';
    assert.equal(trace(episode,segment,'anchored'),episode.originalSource);
    episode.originalSource = '另一条线路已经停运。';
    assert.equal(trace(episode,segment,'unmatched'),'');
});

test('原稿缺失、单有演员表、原稿没有对应文字时，不把改编稿当成证据',()=>{
    const source = '1-3、运动场 日 外\n人物：马拉松运动员';
    assert.equal(trace({source,adaptedScript:source},{source},'missing'),'');
    assert.equal(trace({originalSource:'马拉松运动员在雨中跑完全程。'},{source},'unmatched'),'');
    assert.equal(trace({originalSource:'她打开了收音机。'},{source:'△大江上船笛悠长。'},'unmatched'),'');
});

test('重复原句和两处势均力敌的远距离证据不猜位置',()=>{
    const source = '领班：准备换班。';
    const gap = '人们渐渐散去。'.repeat(100);
    assert.equal(trace({originalSource:source+gap+source},{source},'ambiguous'),'');
    assert.equal(trace({originalSource:'天色刚亮就出发。'+gap+'夕阳西下才回来。'},
        {source:'△夕阳西下才回来。\n△天色刚亮就出发。'},'ambiguous'),'');
});

test('优先取集中出现的文字，远处相同短语不串入本段',()=>{
    const end = '他提起刚编好的竹篮，把换洗衣服整齐叠好放进去。';
    const originalSource = '母亲收好行李后离开。\n'+'这里风景宜人。'.repeat(100)+'\n'+end;
    const source = '△母亲收好行李，回头看时，他提起刚编好的竹篮，把换洗衣服整齐叠好放进去。';
    assert.equal(trace({originalSource},{source},'anchored'),end);
});

test('改写心声使用已核实的原文依据，换人、换词和不存在的依据均不采用',()=>{
    const originalSource = '她望着车尾渐渐远去，突然意识到再也见不到他了。';
    const cue = {speaker:'林宁',line:'再见。',sourceEvidence:'突然意识到再也见不到他了'};
    const segment = {source:'林宁内心声：再见。'};
    const withCue = change=>({originalSource,adaptedVoiceovers:[{...cue,...change}]});
    assert.equal(trace(withCue({}),segment,'anchored'),originalSource);
    for (const change of [{line:'再会。'},{speaker:'岑星'},{sourceEvidence:'她从未坐过火车'}]) {
        assert.equal(trace(withCue(change),segment,'unmatched'),'');
    }
});

test('长章不换行仍保留相邻短对白和动作，避免整章复制',()=>{
    const prose = '“等我！”她赶紧拖着大行李箱跑下楼梯。';
    const originalSource = '车站挤满了人。'.repeat(80)+prose+'雨渐渐停了。'.repeat(80);
    const source = '△她赶紧拖着大行李箱跑下楼梯。\n女声：等我！';
    assert.equal(trace({originalSource},{source},'anchored'),prose);
});

test('仅画外音进预案，复核 originalSourceText 取已采用的段落原文，小说追溯留在本地',async()=>{
    const window = {};
    for (const file of ['engine-skills','engine-script','engine-plan','engine-video-prompt']) {
        runInNewContext(readFileSync(new URL('../static/js/drama-engine/'+file+'.js',import.meta.url),'utf8'),{window});
    }
    const original = '“快走！”她推开沉重的铁门，领着孩子们冲向出口。';
    const segments = ['△她推开沉重的铁门，领着孩子们冲向出口。\n队长（画外音）：快走！','△江面浮起一层白雾。']
        .map((source,i)=>({source,id:'s'+i,assets:[],seconds:8,dialogue:[]}));
    const episode = {id:'e',originalSource:'午后。\n'+original,adaptedScript:segments.map(s=>s.source).join('\n'),segments};
    const project = {episodes:[episode],assets:[]};
    const requests = [];
    const llm = async (_,input)=>{
        const data = JSON.parse(input.slice(input.indexOf('{')));
        requests.push(data.segments);
        return {segments:data.segments.map(({id})=>({id,shots:[{event:'推门'}],edits:[]}))};
    };
    const batch = window.DramaEngine.videoPrompt.createCameraBatch({project,episode,segments,llm});
    for (const segment of segments) {
        const proposal = await batch.plan({project,episode,segment,references:[]});
        if (segment===segments[1]) { assert.equal(proposal,null); continue; }
        assert.deepEqual(proposal.plan.shots,[{event:'推门'}]);
        const storyboard = {characterIds:[],shots:[{action:segment.source}]};
        batch.record(segment.id,{cameraPending:true,storyboard,compiledRefs:[]},()=>{});
    }
    await batch.flush();
    assert.equal(requests.length,2);
    for (const rows of requests) {
        assert.equal(rows.length,1);
        assert.equal(rows[0].sourceText,segments[0].source);
        assert.equal(rows[0].originalSourceTrace,undefined);
    }
    assert.equal(requests[0][0].originalSourceText,undefined);
    assert.equal(requests[1][0].originalSourceText,segments[0].source);
    assert.equal(requests[1][0].plan[0].event,'推门');
    assert.ok(segments[0].source.startsWith('△'));
});

test('3.0.9 表演行沿用已确认剧本，原文顺序不同、同句重复、内心声均不倒排',()=>{
    const performanceOrder=text=>world.DramaEngine.script.performanceLines(text).join('\n');
    const source='△船长解开系在岸上的缆绳。\n船长：启航！';
    const original='“启航！”船长解开系在岸上的缆绳。';
    assert.equal(performanceOrder(source,original),source);
    for(const text of [original+'“启航！”',original.replace('船长','“等等！”船长'),'']){
        assert.equal(performanceOrder(source,text),source);
    }
    const aside=source.replace('船长：','船长内心声：');
    assert.equal(performanceOrder(aside,original),aside);
});
