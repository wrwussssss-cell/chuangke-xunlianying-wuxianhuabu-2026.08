import {sceneReply,printed} from './helpers/scene-reply.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function engine() {
    const env=vm.createContext({});
    for (const name of ['aifisher-core','engine-skills','engine-script']) {
        const file=new URL('../static/js/drama-engine/'+name+'.js',import.meta.url);
        vm.runInContext(fs.readFileSync(file,'utf8'),env);
    }
    const e=env.DramaEngine;
    e.skills.getScriptInstructions=e.skills.getTightenInstructions=async()=>'doc';
    return e;
}
const lead='码头上雨越下越大。巡逻员裹紧了雨衣，挨个确认船舱里的货物是否还在。船长站在船头望着远方，船尾的人们屏住呼吸，默默地注视着他。';
const act='船长解开系在岸上的缆绳。';
const raw=lead+'“启航！”'+act+'“我们走吧。”远处的灯塔投下一束光，刺破了厚厚的雾气。';
const start='1-1、码头 夜 外\n人物：船长、巡逻员\n△'+lead+'\n';
const tail='\n△远处的灯塔投下一束光，刺破了厚厚的雾气。';
const correct=start+'船长：启航！\n△'+act+'\n船长：我们走吧。'+tail;
const reversed=start+'△'+act+'\n船长：启航！\n船长：我们走吧。'+tail;
const combined=start+'△'+act+'\n船长：启航！我们走吧。'+tail;
const input={episode:{title:'渡口'},project:{},kind:'小说',enableTighten:true,outlineEntry:{source:raw}};

test('初稿和精修分别只请求一次，保留按 scenes 渲染的初稿和精修稿',async()=>{
    const requests=[],answers=[reversed,combined];
    const out=await engine().script.adaptEpisodeScript({...input,llm:async(_,req)=>{
        requests.push(req);
        return sceneReply(answers.shift());
    }});
    assert.equal(requests.length,2);
    assert.equal(JSON.parse(requests[1].split('\n')[1]).episode.script,printed(reversed));
    assert.equal(out.paceStatus,'accepted');
    assert.equal(out.script,printed(combined));
    assert.equal(out.initialScript,printed(reversed));
});

test('精修中断保留首稿并标明原因，未锁定时续跑仅做精修',async()=>{
    const {script}=engine();
    const out=await script.adaptEpisodeScript({...input,llm:async(_,req)=>{
        if (req.startsWith('请给这一集')) throw new Error('internal');
        return sceneReply(correct);
    }});
    assert.equal(out.paced,false);
    assert.equal(out.script,printed(correct));
    assert.equal(out.paceStatus,'interrupted');
    assert.match(out.paceIssue,/internal/);
    const cached={...input.episode,originalSource:raw,adaptedScript:out.script,adaptedSourceHash:out.hash,paceStatus:out.paceStatus};
    let calls=0;
    const resume=extra=>script.adaptEpisodeScript({...input,episode:{...cached,...extra},llm:async(_,req)=>{
        calls++;
        assert.match(req,/^请给这一集/);
        return sceneReply(correct);
    }});
    for (const lock of [{confirmed:true},{segments:[{}]},{partsDone:1},{paceStatus:'retained'},{paced:true,paceStatus:'accepted'}])
        assert.equal((await resume(lock)).reused,true);
    assert.equal(calls,0);
    assert.equal((await resume({})).paced,true);
    assert.equal((await resume({paceStatus:undefined})).paced,true);
    assert.equal(calls,2);
});

test('不合格的精修稿不覆盖首稿，跳过、指令中断与暂停各有结果',async()=>{
    const {skills,script}=engine();
    const ctx={...input,script:correct,novelText:raw,llm:async()=>({script:combined})};
    const out=await script.tightenEpisodeScript(ctx);
    assert.equal(out.paceStatus,'retained');
    assert.equal(out.script,correct);
    assert.match(out.paceIssue,/缺少 scenes/);
    assert.equal((await script.tightenEpisodeScript({...ctx,script:""})).paceStatus,'skipped');
    skills.getTightenInstructions=async()=>{throw new Error('missing')};
    assert.equal((await script.tightenEpisodeScript(ctx)).paceStatus,'interrupted');
    await assert.rejects(script.tightenEpisodeScript({...ctx,isCancelled:()=>true}),/已停止/);
});

test('非唯一台词和内心声不触发动作调序',async()=>{
    const {script}=engine();
    for (const [source,content] of [[raw+'“启航！”',reversed],[raw,reversed.replace('船长：启航','船长（内心）：启航')]]) {
        let calls=0;
        const out=await script.adaptEpisodeScript({...input,outlineEntry:{source},enableTighten:false,
            llm:async()=>{ calls++; return sceneReply(content); }});
        assert.equal(calls,1);
        assert.equal(out.script,printed(content));
        assert.equal(out.paceStatus,'not-applicable');
    }
});

test('初稿和改写版本同一原文时点的疑点不误判成新增错误，修改后不残留旧疑点',async()=>{
    const {script}=engine();
    const revised=combined.replace('船长解开','他果断解开');
    const out=await script.tightenEpisodeScript({...input,script:combined,novelText:raw,llm:async()=>sceneReply(revised)});
    assert.equal(out.paced,true);
    assert.equal(out.script,printed(revised));
    assert.equal(out.questions.length,0);
    const result=await script.adaptEpisodeScript({...input,llm:async(_,req)=>sceneReply(req.startsWith('请给这一集')?correct:combined)});
    assert.equal(result.paceStatus,'accepted');
    assert.equal(result.questions.some(q=>q.includes('合并台词跨过')),false);
});

test('上游规划证据与下游拍摄稿共同保留闪回切换和画外内心声的时间关系',()=>{
    const {script}=engine();
    for (const source of ['△（闪回）她突然推开厚重的木门。\n小晴：不要走。',
        '△她突然推开厚重的木门。\n小晴内心声：不要走。','△她突然推开厚重的木门。\n小晴：不要走。']) {
        assert.equal(script.performanceLines(source).join('\n'),source);
    }
});
