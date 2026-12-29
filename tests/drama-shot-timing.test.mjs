import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const box = vm.createContext({window:{}});
for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-bible','engine-video-prompt']) {
    const file = new URL('../static/js/drama-engine/'+name+'.js',import.meta.url);
    vm.runInContext(readFileSync(file,'utf8'),box,{filename:name});
}
const {plan,script,skills,videoPrompt} = box.window.DramaEngine;
const parse = script.parseScriptLines;
const hall={id:'hall',name:'演播厅',kind:'scene'};
const host={id:'host',name:'齐悦',kind:'character',voice:'青年女声',englishName:'Qi Yue'};

test('两拍已绑定同场时按原文估时合段，接近 15 秒可合，超时才拆',()=>{
    const dialogue='齐悦：'+'字'.repeat(39)+'。';
    const pack=rows=>{
        const lines=parse(rows.join('\n'));
        return structuredClone(plan.planStudioBeatGroups([
            {lines:lines.slice(0,2),assetIds:[hall.id],boundary:'break'},
            {lines:lines.slice(2),assetIds:[hall.id],boundary:'continue'},
        ],[hall]));
    };
    const lines=['△齐悦走到演示台。',dialogue,'△齐悦挥手向台下致意。',dialogue];
    const merged=pack(lines);
    assert.deepEqual(merged.map(s=>[s.start,s.end,s.duration]),[[0,2,15]]);
    assert.equal(merged[0].seconds.toFixed(2),'14.58');
    const cut=pack(lines.map(line=>line===dialogue ? line.replace('。','继续说。') : line));
    assert.deepEqual(cut.map(s=>[s.start,s.end]),[[0,1],[1,2]]);
    assert.match(cut[1].reason,/原文估时超过 15 秒/);
    assert.equal(pack([lines[0],'齐悦：上午好。',lines[2],'齐悦：欢迎。']).length,1);
    assert.equal(pack([lines[0],dialogue,'齐悦：好。','齐悦：'+'字'.repeat(35)+'。']).length,1);
    assert.equal(pack(['△天渐亮。','△晨雾 8 秒。','旁白：'+'字'.repeat(36),'△天际泛白 8 秒。']).length,1);
});

test('跨镜继续同句只算一次起音，空镜期间的动作只计一次，明示停顿独占时间',()=>{
    const text='甲'.repeat(22);
    const lines=parse('△开幕 5 秒。\n齐悦：'+text+'。\n△停顿 2 秒。');
    const shot=(text='',action='')=>({action,dialogue:text?[{text}]:[]});
    const result=plan.shotTiming(lines,[shot(),shot(),shot(text.slice(0,11)),shot(text.slice(11)),shot('','停顿 2 秒。')],9);
    assert.equal(result.aligned,true);
    assert.deepEqual(Array.from(result.shots,s=>s.requiredSeconds),[1.5,1.5,2.2,2,2]);
    assert.equal(result.requiredSeconds,9.2);
    assert.equal(result.overBudget,true);
    const fallback=plan.shotTiming(lines,[shot('新的台词。')],9);
    assert.equal(fallback.aligned,false);
    assert.equal(fallback.shots[0].spokenSeconds,0.93);
});

test('断点续审以实际分镜重新计时，仅退回造成超时的重排，不重复请求或挤快台词',async()=>{
    const line=text=>({characterId:host.id,text,voiceover:false});
    const left=line('先介绍今天到场的每一位候选人。');
    const right=line('请观众朋友依次为他们投票并等待结果。');
    const shot=(action,...dialogue)=>({action:'中景，齐悦'+action+'。音效：掌声。',visibleCharacterIds:[host.id],dialogue});
    const source='△齐悦展示奖杯 6 秒。\n齐悦：'+left.text+right.text+'\n△齐悦鞠躬。';
    const references=[host,hall].map((asset,i)=>({...asset,subject:i+1}));
    for(const seconds of [8,12]){
        const segment={id:'s',sceneId:hall.id,seconds,source,assets:[host.id,hall.id],
            dialogue:[{speaker:host.name,text:left.text+right.text}]};
        const episode={id:'e',segments:[segment]};
        const project={assets:[host,hall],episodes:[episode]};
        const storyboard={characterIds:[host.id],sceneId:hall.id,blocking:'齐悦站在台上。',endState:'齐悦鞠躬。',
            shots:[shot('展示奖杯',left),shot('伸手指向观众',right),shot('鞠躬')]};
        let calls=0,saved;
        const ctx={project,segment,episode,references,segments:[segment],llm:async (system,message)=>{
            assert.equal(system,skills.RUNTIME_RULES.CAMERA_REVIEW);
            calls++;
            const input=JSON.parse(message.slice(message.indexOf('{'))).segments[0];
            assert.equal(input.proposal.plan.length,2);
            assert.equal(input.shotTiming.shots.length,3);
            assert.equal(input.shotTiming.overBudget,false);
            return {segments:[{id:'s',recut:[shot('高举奖杯'),shot('面向观众',left),shot('放下奖杯鞠躬',right)],
                endState:'齐悦鞠躬。'}]};
        }};
        const batch=videoPrompt.createCameraBatch(ctx);
        assert.ok(batch.resume(ctx,{id:'s',plan:['展示','发言'],beatSeconds:[3,5]},
            {compiledRefs:references,storyboard,cameraPending:true},v=>{saved=v;}));
        await batch.flush();
        assert.equal(calls,1);
        assert.equal(saved.cameraPending,false);
        assert.equal(saved.storyboard.shots.flatMap(s=>s.dialogue).map(d=>d.text).join(''),left.text+right.text);
        if(seconds===8) {
            assert.match(saved.questions.join(''),/重排后逐镜表演估时/);
            assert.match(saved.storyboard.shots[0].action,/展示奖杯/);
        } else assert.match(saved.storyboard.shots[0].action,/高举奖杯/);
    }
});

test('镜头起止码按区间差计时，秒数与旁边的静默表演分开，保留实际停顿',()=>{
    const shot=(action,text='')=>({action,dialogue:text?[{text}]:[]});
    const line='欢迎大家';
    const lines=parse('齐悦：'+line+'。');
    const shots=[shot('0—1.25秒，灯亮。'),shot('1.25s–2.50s，切观众席。'),
        shot('2.50 至 4.50 秒，观众无声点头。',line),shot('4.50秒-6秒，拉远。')];
    const timing=plan.shotTiming(lines,shots,6);
    assert.equal(timing.aligned,true);
    assert.deepEqual(Array.from(timing.shots,s=>s.requiredSeconds),[1.25,1.25,2,1.5]);
    assert.equal(timing.requiredSeconds,6);
    assert.equal(timing.overBudget,false);
    assert.equal(plan.shotTiming(lines,[shot('近景 2 秒，观众无声点头。',line)],2).requiredSeconds,2);
    assert.equal(plan.shotTiming(lines,[shot('近景 1—3秒，停顿1.5秒后开口。',line)],2).requiredSeconds,2.43);
    assert.equal(plan.shotTiming(lines,[shot('1秒的静默。',line)],1).overBudget,true);
    assert.equal(plan.shotTiming(parse('△黑场 8.5—10秒。'),[shot('黑场。')],2).requiredSeconds,1.5);
});
