import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';

// Real poll, route matching, retry and request serialization. Replace the clock
// and network at the browser boundary so a stalled order takes no wall time.
const source=readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
const entry=/\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(source,entry);
const studio=new Script(source.replace(entry,'autoWorking=true;return poll;})();'));
const external='tela_0123456789abcdef';
const path='/api/drama/generation-jobs/existing';
const movie='/output/adopted.mp4';
const complete={task_id:external,status:'succeeded',duration:10,result:{videos:['/output/native.mp4']}};
const retrieve={url:path+'/recover',method:'POST',body:{mode:'retrieve'}};

function session({route={providerKind:'tela'},taskId=external,receiptId=external,
    stamp=()=>1,finishAt=90_000,native=()=>complete,finishDuringProbe=false,loseReply=false}={}){
    let now=0,done=false;
    const probes=[],writes=[],progress=[];
    const poll=studio.runInNewContext({
        location:{hash:''},document:{getElementById:()=>null},
        Date:class extends Date {static now(){return now;}},
        AbortSignal:{timeout:()=>undefined},
        setTimeout(fn,ms){
            now+=ms;
            if(now>2_000_000) throw new Error('轮询超过模拟时限');
            fn();
        },
        async fetch(url,{method='GET',body}={}){
            const ok=payload=>({ok:true,json:async()=>payload});
            if(method==='GET' && url===path){
                const status=done || now>=finishAt ? 'succeeded' : 'running';
                return ok({data:{jobId:'existing',externalJobId:external,route,status,
                    params:{durationSec:10},receipt:{receivedAt:stamp(now),raw:{task_id:receiptId,status}},
                    resultMedia:status==='succeeded'?[{mimeType:'video/mp4',url:movie}]:[] }});
            }
            if(method==='GET' && url==='/api/canvas-video/tela/'+external){
                probes.push(now);
                if(finishDuringProbe) done=true;
                return ok(native(probes.length));
            }
            // Record even an unexpected call swallowed inside the probe's catch.
            writes.push({url,method,body:body && JSON.parse(body)});
            if(url!==path+'/recover') throw new Error('不应请求 '+url);
            done=true;
            if(loseReply) throw new Error('回执已保存，响应中断');
            return ok({ok:true});
        },
    });
    return {probes,writes,progress,run:()=>poll(
        {id:'existing',unified:true,externalJobId:taskId},'video',job=>progress.push(job.progress?.telaPreview))};
}

test('Tela 停滞 36 秒核查原生任务，只取回同一原单并使用工作台正式回执',async()=>{
    for(const loseReply of [false,true]){
        const h=session({loseReply});
        assert.equal(await h.run(),movie);
        assert.deepEqual(h.probes,[36_000]);
        assert.deepEqual(h.writes,[retrieve]);
    }
});

test('Tela 原生任务仍在采样时显示预览，至少 30 秒后再查，不投新单',async()=>{
    const h=session({route:{providerKind:'api',providerId:'tela'},native:n=>n===1?
        {task_id:external,status:'running',progress:{elapsedSec:36,telaPreview:'12345'}}:complete});
    assert.equal(await h.run(),movie);
    assert.deepEqual(h.probes,[36_000,66_000]);
    assert.ok(h.progress.includes('12345'));
    assert.deepEqual(h.writes,[retrieve]);
});

test('Tela 新回执重置等待时钟，主订单在核对期间完成则不再取回',async()=>{
    const h=session({stamp:t=>t>=34_000?2:1,finishDuringProbe:true});
    assert.equal(await h.run(),movie);
    assert.deepEqual(h.probes,[70_000]);
    assert.deepEqual(h.writes,[]);
});

test('第一次原生查询中断仍等满 30 秒，下一次只取回既有订单',async()=>{
    const h=session({native:n=>{
        if(n===1) throw new Error('原生查询连接中断');
        return complete;
    }});
    assert.equal(await h.run(),movie);
    assert.deepEqual(h.probes,[36_000,66_000]);
    assert.deepEqual(h.writes,[retrieve]);
});

test('持续有新回执的长任务可超过 450 轮而不探测或重投',async()=>{
    const h=session({stamp:t=>t+1,finishAt:950_000});
    assert.equal(await h.run(),movie);
    assert.ok(h.progress.length>450);
    assert.deepEqual(h.probes,[]);
    assert.deepEqual(h.writes,[]);
});

test('异单、非本地 Tela 和缺失原单标识不探测',async()=>{
    for(const options of [{receiptId:'tela_0000000000000000'},{taskId:''},
        {route:{providerKind:'colab-tela'}},{route:{providerKind:'api',providerId:'other'}}]){
        const h=session(options);
        assert.equal(await h.run(),movie);
        assert.deepEqual(h.probes,[]);
        assert.deepEqual(h.writes,[]);
    }
});

test('原生返回异单、时长不符或外部地址时不取回、不重投',async()=>{
    for(const mismatch of [{task_id:'tela_0000000000000000'},{duration:11},
        {result:{videos:['https://example.invalid/not-local.mp4']}}]){
        const h=session({native:()=>({...complete,...mismatch})});
        assert.equal(await h.run(),movie);
        assert.deepEqual(h.probes,[36_000,66_000]);
        assert.deepEqual(h.writes,[]);
    }
});

test('持续无变化的回执最终退出轮询，仍保留原任务',async()=>{
    const h=session({finishAt:Infinity,native:()=>({task_id:external,status:'queued'})});
    await assert.rejects(h.run(),/稍后再次查看进度/u);
    assert.ok(h.probes.length>1);
    assert.deepEqual(h.writes,[]);
});
