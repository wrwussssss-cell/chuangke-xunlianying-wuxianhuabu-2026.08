import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio, entry);

// Exercise the real queue, order creation, receipt recovery and result binding.
// Only storage, UI and calls to the server are replaced. Both episodes reuse segment IDs.
function session({kind = 'tela', provider = 'tela', count = 2, hooks = {}} = {}) {
    const route = {providerKind:kind,providerId:provider,modelId:'tela-ref2va-int8',
        telaOptions:{megapixels:1,audio:'generate',steps:12}};
    const initial = {id:'project-a',rev:1,ratio:'9:16',assets:[],episodes:['E1','E2'].map(id=>({
        id,title:id,segments:Array.from({length:count},(_,i)=>({
            id:'S'+i,title:'段'+i,prompt:id+' 片段'+i,seconds:10,outputs:[],assets:[],
        })),
    }))};
    const trace = {orders:[],release:[],polls:[],lookups:[],active:0,peak:0};
    const api = runInNewContext(studio.replace(entry, `
        project=initial; activeEpisode='E1'; activeSegment='S0';
        config={video:route,image:{providerKind:'gpt-image',codexOnly:true}};
        autoWorking=true;
        autoActivity={active:{video:new Map()},usage:{video:0,seconds:0},log:[],videoSamples:[]};
        publishProduction=async saved=>{
            if(hooks.changeProject) project={...project,id:'project-b'};
            return {projectId:'prj_projecta',revision:saved.rev};
        };
        readProject=id=>project.id===id ? project : null;
        renderProjectContext=renderProjects=refreshVideoWork=renderSegments=message=()=>{};
        promptChanged=()=>false;
        videoNeedsWork=s=>!s.outputs.length;
        segmentAssetsReady=()=>true;
        fitAutomaticTransition=s=>s;
        prepareSegmentVideo=s=>({mapping:config.video,prompt:s.prompt,refs:[],
            snapshot:{seconds:s.seconds,ratio:project.ratio,prompt:s.prompt,routeKey:JSON.stringify(config.video)}});
        api=async(path,opts)=>{
            if(path.startsWith('/api/drama/generation-jobs?')){
                const id=new URLSearchParams(path.split('?')[1]).get('targetId');
                trace.lookups.push(id);
                return {data:{jobs:hooks.late ? [] : [{idempotencyKey:'previous',jobId:'existing-'+id}]}};
            }
            const body=JSON.parse(opts.body);
            if(path==='/api/tela/release-batch'){
                trace.release.push({id:body.batch_id,active:trace.active,completed:trace.polls.length});
                if(hooks.release) return hooks.release(body);
                return {ok:true,released:true};
            }
            if(path!=='/api/drama/generation-jobs') throw new Error(path);
            trace.orders.push(body);
            if(hooks.reject) throw Object.assign(new Error('拒绝受理'),{status:400});
            if(hooks.late) return {data:{jobId:'existing-S0',params:{telaOptions:{batch_id:'original'}}}};
            return {data:{jobId:body.episodeId+'-'+body.target.targetId,params:body.params}};
        };
        poll=async task=>{
            trace.polls.push(task.id);
            trace.peak=Math.max(trace.peak,++trace.active);
            try {
                if(hooks.browse){autoUserBrowsing=true;activeEpisode='E2';activeSegment='S0';}
                if(hooks.pause) pauseBatch=true;
                if(hooks.fail) throw Object.assign(new Error('渲染失败'),{terminal:true});
                await new Promise(resolve=>setImmediate(resolve));
                return '/assets/output/'+task.id+'.mp4';
            } finally { trace.active--; }
        };
        return {
            run:(id='E1')=>runFullAutoVideos(id,id,hooks.progress || (()=>{})),
            manual:()=>generateVideo(project.episodes[0].segments[0],'E1'),
            resume:()=>{pauseBatch=false;},
            project:()=>project,log:()=>autoActivity.log,
            view:()=>activeEpisode,videoConcurrency,imageConcurrency,
        };
    })();`), {
        initial, route, trace, hooks, setImmediate, crypto:{randomUUID}, AbortSignal, URLSearchParams,
        location:{hash:''}, document:{getElementById:()=>({hidden:true,value:''})}, localStorage:{setItem(){}},
    });
    return {...api, trace, route, initial};
}

const batch = job=>job.params.telaOptions?.batch_id;

test('全自动同集共用一个 Tela 批次，回看不串集，下一集换批且不污染线路和成片依据', async()=>{
    for(const kind of ['tela','api']){
        const h=session({kind,hooks:{browse:true}});
        const routeKey=JSON.stringify(h.route);
        assert.equal(h.videoConcurrency(),1);
        assert.equal(h.imageConcurrency(),5);
        assert.equal((await h.run()).length,0);
        assert.equal(h.view(),'E2');
        assert.equal(h.project().episodes[1].segments[0].outputs.length,0);
        assert.equal((await h.run('E2')).length,0);
        const {orders,release,peak}=h.trace;
        assert.equal(peak,1);
        assert.deepEqual(orders.map(j=>j.episodeId),['E1','E1','E2','E2']);
        const ids=orders.map(batch);
        assert.ok(ids.every(Boolean));
        assert.equal(ids[0],ids[1]);
        assert.equal(ids[2],ids[3]);
        assert.notEqual(ids[0],ids[2]);
        assert.equal(new Set(orders.map(j=>j.idempotencyKey)).size,4);
        assert.deepEqual(release.map(r=>({...r})),[{id:ids[0],active:0,completed:2},{id:ids[2],active:0,completed:4}]);
        assert.equal(JSON.stringify(h.route),routeKey);
        for(const ep of h.project().episodes) for(const seg of ep.segments){
            assert.equal(seg.outputs.length,1);
            assert.equal(seg.outputs[0].snapshot.routeKey,routeKey);
            assert.doesNotMatch(JSON.stringify(seg),/batch_id/);
        }
    }
});

test('暂停等已受理段落回填后释放，续跑只提交剩余段且使用新批次', async()=>{
    const hooks={pause:true};
    const h=session({hooks});
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.trace.polls,['E1-S0']);
    assert.equal(h.trace.release.length,1);
    assert.equal(h.trace.release[0].active,0);
    hooks.pause=false;
    h.resume();
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.trace.polls,['E1-S0','E1-S1']);
    assert.notEqual(batch(h.trace.orders[0]),batch(h.trace.orders[1]));
    assert.deepEqual(h.trace.release.map(r=>r.id),h.trace.orders.map(batch));
});

test('仅轮询旧任务或找到原回执时既不重发也不释放其他批次', async()=>{
    const h=session();
    const segments=h.initial.episodes[0].segments;
    segments[0].task={id:'existing-S0',unified:true};
    segments[1].requestKey='previous';
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.trace.lookups,['S1']);
    assert.deepEqual(h.trace.polls,['existing-S0','existing-S1']);
    assert.equal(h.trace.orders.length,0);
    assert.equal(h.trace.release.length,0);
});

test('旧回执在查单后迟到时沿用原幂等号，不接管旧批次', async()=>{
    const h=session({count:1,hooks:{late:true}});
    h.initial.episodes[0].segments[0].requestKey='previous';
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.trace.lookups,['S0']);
    assert.deepEqual(h.trace.orders.map(j=>j.idempotencyKey),['previous']);
    assert.deepEqual(h.trace.polls,['existing-S0']);
    assert.equal(h.trace.release.length,0);
});

test('发布期间项目变更时不向同名分集误提交', async()=>{
    const h=session({count:1,hooks:{changeProject:true}});
    const issues=await h.run();
    assert.equal(issues.length,1);
    assert.match(issues[0].error.message,/项目或分集已变更/);
    assert.equal(h.trace.orders.length,0);
    assert.equal(h.trace.release.length,0);
});

test('队列自身中断也会等待当前批次清理，保留原始异常', async()=>{
    const h=session({hooks:{progress(_detail,_phase,location){
        if(location?.currentSegmentId==='S1') throw new Error('模拟保存中断');
    }}});
    await assert.rejects(h.run(),/模拟保存中断/);
    assert.deepEqual(h.trace.polls,['E1-S0']);
    assert.deepEqual(h.trace.release.map(r=>r.id),[batch(h.trace.orders[0])]);
});

test('已受理任务失败仍等待释放回执，未受理的请求不释放', async()=>{
    let finish,started;
    const wait=new Promise(r=>{finish=r;});
    const releasing=new Promise(r=>{started=r;});
    const h=session({count:1,hooks:{fail:true,release:()=>{started();return wait;}}});
    let settled=false;
    const running=h.run().finally(()=>{settled=true;});
    await Promise.race([running,releasing]);
    assert.equal(settled,false);
    finish({ok:true,released:false});
    const issues=await running;
    assert.equal(issues.length,1);
    assert.match(issues[0].error.message,/渲染失败/);
    assert.equal(h.trace.release[0].id,batch(h.trace.orders[0]));
    assert.ok(h.log().some(l=>l.text.includes('没有驻留')));
    const rejected=session({count:1,hooks:{reject:true}});
    assert.equal((await rejected.run()).length,1);
    assert.equal(rejected.trace.release.length,0);
});

test('释放异常保留原成片和原错误，单列对应分集供检查', async()=>{
    const h=session({count:1,hooks:{fail:true,release:async()=>{throw new Error('服务中断');}}});
    const issues=await h.run();
    assert.equal(issues.length,2);
    assert.match(issues[0].error.message,/渲染失败/);
    assert.match(issues[1].error.message,/服务中断/);
    assert.equal(issues[1].location.currentEpisodeId,'E1');
    const ready=session({count:1,hooks:{release:async()=>({ok:false})}});
    assert.equal((await ready.run()).length,1);
    assert.equal(ready.project().episodes[0].segments[0].outputs.length,1);
    assert.equal((await ready.run()).length,0);
    assert.equal(ready.trace.orders.length,1);
});

test('手动 Tela、远程 Colab 和云端 API 不使用本地批次', async()=>{
    for(const [kind,provider] of [['tela','tela'],['colab-tela','colab-tela'],['api','colab-tela'],['api','other']]){
        const h=session({kind,provider,count:1});
        if(kind==='tela') await h.manual();
        else assert.equal((await h.run()).length,0);
        assert.equal(h.trace.orders.length,1);
        assert.equal(batch(h.trace.orders[0]),undefined);
        assert.equal(h.trace.release.length,0);
    }
});

test('旧存稿已按新版固定声明出片时跳过，改正文、自定义声明和参考图仍需重做',()=>{
    const ctx={location:{hash:''},document:{getElementById:()=>null},localStorage:{setItem(){}}};
    runInNewContext(readFileSync(new URL('../static/js/drama-engine/aifisher-core.js',import.meta.url),'utf8'),ctx);
    const {videoPromptTail,legacyVideoProhibitions,legacyVideoDeclaration}=ctx.DramaEngine.core;
    const older=['【禁止项】',legacyVideoProhibitions,'【强制声明】',legacyVideoDeclaration].join('\n\n');
    const changed=runInNewContext(studio.replace(entry,
        'videoReferences=()=>[]; return (prompt,editorPrompt,references=[])=>outputChanged({prompt},{snapshot:{editorPrompt,references}});})();'),ctx);
    const content='[Shot 1] 水波。\n\n';
    assert.equal(changed(content+older,content+videoPromptTail),false);
    assert.equal(changed('换镜头'+content+older,content+videoPromptTail),true);
    assert.equal(changed(content+older+'自定义',content+videoPromptTail),true);
    assert.equal(changed(content+older,content+videoPromptTail,[{url:'/img/new.png'}]),true);
});
