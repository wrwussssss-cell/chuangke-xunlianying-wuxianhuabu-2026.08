import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const box = vm.createContext({window:{}});
const read = path => readFileSync(new URL('../static/'+path,import.meta.url),'utf8');
for (const name of ['engine-skills','engine-script','engine-plan']) {
    vm.runInContext(read('js/drama-engine/'+name+'.js'),box,{filename:name});
}
const engine = box.window.DramaEngine;
engine.skillLoader = path => read('drama-skills/'+path);
const {plan,script} = engine;
const assets = [{id:'court',name:'训练场',kind:'scene'}];
const parse = lines => script.parseScriptLines(lines.join('\n'));
const proposal = (startLine,endLine,duration=5) => ({startLine,endLine,duration,assetIds:['A01']});

test('Performance diagnostics do not split bound beats that fit the studio clock', async () => {
    const rows = ['1-1、训练场 日 外','人物：学员、教官','△第一轮演示 10 秒。','教官：停。',
        '△第二轮演示 10 秒。','学员：'+'甲'.repeat(54)+'。'];
    const parsed = parse(rows);
    assert.equal(plan.segmentSeconds(parsed),12);
    assert.deepEqual(structuredClone(plan.performanceTiming(parsed)),{
        speechSeconds:10.4,actionSeconds:12,holdSeconds:0,requiredSeconds:16.02,
    });
    const ranges = [proposal(1,4),proposal(5,6)];
    const beats = plan.fitStudioProposals(parsed,ranges,15,assets);
    assert.equal(beats.length,2);
    let id = 0;
    const result = await plan.planEpisodeAndAssets({
        scriptText:rows.join('\n'),project:{assets},episode:{title:'复试'},uid:()=>String(++id),
        enableTwoStepBinding:false,llm:async()=>({segments:ranges}),
    });
    const bound = structuredClone(result.segments);
    assert.deepEqual(bound.map(s=>[s.startLine,s.endLine,s.seconds,s.assets]),[[1,4,7,['court']],[5,6,12,['court']]]);
    const segments = structuredClone(plan.finishStudioDivision(parsed,beats,bound,assets));
    assert.deepEqual(segments.map(s=>[s.startLine,s.endLine,s.naturalSeconds,s.seconds]),[[1,6,12,13]]);
    assert.deepEqual(segments[0].plannedBeats.map(b=>b.sourceText),bound.map(s=>s.source));
    assert.equal(segments.flatMap(s=>s.source.split(/\n+/u)).join('\n'),rows.join('\n'));
    assert.deepEqual(segments.flatMap(s=>s.dialogue.map(d=>d.speaker)),['教官','学员']);
    const single = plan.fitStudioProposals(parsed,[proposal(1,6)],15,assets);
    assert.deepEqual(Array.from(single,s=>[s.startLine,s.endLine]),[[1,6]]);
});

test('One voiceover can bridge two pictures and one reaction can bridge adjacent lines',()=>{
    const travel = parse(['△货车驶入 8 秒。','画外音：'+'甲'.repeat(36)+'。','△货车开走 8 秒。']);
    const parallel = plan.performanceTiming(travel);
    assert.equal(parallel.requiredSeconds,9.6);
    assert.equal(parallel.speechSeconds,9);
    const road = {id:'road',name:'公路',kind:'scene'};
    const merged = plan.planStudioBeatGroups([
        {lines:travel.slice(0,1),assetIds:[road.id],boundary:'break'},
        {lines:travel.slice(1),assetIds:[road.id],boundary:'continue'},
    ],[road]);
    assert.equal(merged.length,1);
    assert.equal(plan.segmentSeconds(travel),9.6);
    assert.equal(Object.hasOwn(merged[0],'seconds'),false);
    assert.equal(merged[0].duration,11);
    const reaction = parse(['小羽：你在等我吗？','△他绕桌慢走 8 秒。','小风：我在等天亮。']);
    assert.equal(plan.performanceTiming(reaction).requiredSeconds,4.8);
});

test('Both duration caps use the studio clock while diagnostics track independent actions and holds',()=>{
    const setup=parse(['△准备 10 秒。','甲：停。','△展示 5 秒。','乙：'+'答'.repeat(34)+'。']);
    const independent=plan.performanceTiming(setup);
    assert.equal(independent.requiredSeconds,12.38);
    assert.equal(plan.segmentSeconds(setup),9);
    assert.equal(plan.durationFor(setup),10);
    assert.equal(plan.durationFor(setup,30),10);
    const separated = parse(['△准备 10 秒。','△静默 4 秒。','甲：说。','1-2、空地 夜 外','△他跑动 5 秒。']);
    assert.equal(plan.performanceTiming(separated).holdSeconds,4);
    assert.equal(plan.performanceTiming(separated).requiredSeconds,13.38);
});
