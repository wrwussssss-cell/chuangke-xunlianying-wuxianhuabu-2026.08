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

test('初稿动作提前和精修跨动作并句都按原文复核，保留真正采用的初稿',async()=>{
    const requests=[],answers=[reversed,correct,combined,correct];
    const out=await engine().script.adaptEpisodeScript({...input,llm:async(_,req)=>{
        requests.push(req);
        return {script:answers.shift()};
    }});
    assert.equal(requests.length,4);
    assert.match(requests[1],/动作和对白的先后/);
    assert.match(requests[3],/合并台词跨过原文中的动作/);
    assert.equal(out.paceStatus,'accepted');
    assert.equal(out.script,correct);
    assert.equal(out.initialScript,correct);
});

test('精修中断保留首稿并标明原因，未锁定时续跑仅做精修',async()=>{
    const {script}=engine();
    const out=await script.adaptEpisodeScript({...input,llm:async(_,req)=>{
        if (req.startsWith('请给这一集')) throw new Error('internal');
        return {script:correct};
    }});
    assert.equal(out.paced,false);
    assert.equal(out.script,correct);
    assert.equal(out.paceStatus,'interrupted');
    assert.match(out.paceIssue,/请求中断/);
    const cached={...input.episode,originalSource:raw,adaptedScript:out.script,adaptedSourceHash:out.hash,paceStatus:out.paceStatus};
    let calls=0;
    const resume=extra=>script.adaptEpisodeScript({...input,episode:{...cached,...extra},llm:async(_,req)=>{
        calls++;
        assert.match(req,/^请给这一集/);
        return {script:correct};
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
    assert.match(out.paceIssue,/合并台词跨过/);
    assert.equal((await script.tightenEpisodeScript({...ctx,script:tail})).paceStatus,'skipped');
    skills.getTightenInstructions=async()=>{throw new Error('missing')};
    assert.equal((await script.tightenEpisodeScript(ctx)).paceStatus,'interrupted');
    await assert.rejects(script.tightenEpisodeScript({...ctx,isCancelled:()=>true}),/已停止/);
});

test('非唯一台词和内心声不触发动作调序',async()=>{
    const {script}=engine();
    for (const [source,content] of [[raw+'“启航！”',reversed],[raw,reversed.replace('船长：启航','船长（内心）：启航')]]) {
        let calls=0;
        const out=await script.adaptEpisodeScript({...input,outlineEntry:{source},enableTighten:false,
            llm:async()=>{ calls++; return {script:content}; }});
        assert.equal(calls,1);
        assert.equal(out.script,content);
        assert.equal(out.paceStatus,'not-applicable');
    }
});

test('初稿和改写版本同一原文时点的疑点不误判成新增错误，修改后不残留旧疑点',async()=>{
    const {script}=engine();
    const revised=combined.replace('船长解开','他果断解开');
    const out=await script.tightenEpisodeScript({...input,script:combined,novelText:raw,llm:async()=>({script:revised})});
    assert.equal(out.paced,true);
    assert.equal(out.script,revised);
    assert.match(out.questions[0],/果断解开/);
    const result=await script.adaptEpisodeScript({...input,llm:async(_,req)=>({
        script:req.startsWith('请给这一集')?correct:combined
    })});
    assert.equal(result.paceStatus,'accepted');
    assert.equal(result.questions.some(q=>q.includes('合并台词跨过')),false);
});

test('上游规划证据与下游拍摄稿共同保留闪回切换和画外内心声的时间关系',()=>{
    const {script}=engine();
    const original='“不要走。”她突然推开厚重的木门。';
    for (const source of ['△（闪回）她突然推开厚重的木门。\n小晴：不要走。',
        '△她突然推开厚重的木门。\n小晴内心声：不要走。']) {
        assert.equal(script.performancePairs(source,original).length,0);
        assert.equal(script.performanceOrder(source,original),source);
    }
    const current='△她突然推开厚重的木门。\n小晴：不要走。';
    assert.equal(script.performancePairs(current,original).length,1);
    assert.equal(script.performanceOrder(current,original),'小晴：不要走。\n△她突然推开厚重的木门。');
});
