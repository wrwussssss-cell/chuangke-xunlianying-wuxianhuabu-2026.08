import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';

const script = readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
function session(limit,provider='chenyu'){
    const route = {providerKind:'api',providerId:provider,modelId:'video-test'};
    const episodes = ['露台','城堡'].map((title,index)=>({
        title,id:'E'+index,segments:Array.from({length:13},(_,n)=>({
            id:'S'+n,title:title+n,source:title+'原文'+n,prompt:title+'提示'+n,seconds:10,outputs:[],
            assets:[index?'林小满（公主）':'林小满（现代）'],chenyuRefs:[],
        }))
    }));
    const initial = {id:'p',rev:1,ratio:'9:16',episodes,assets:[],productionRuns:[{id:'q',status:'paused',
        route:JSON.stringify(route),items:episodes.flatMap(ep=>ep.segments.map(s=>({
            episodeId:ep.id,segmentId:s.id,basis:s.source,status:'pending'
        })))}]};
    const trace={active:0,peak:0,jobs:[],hold:false};
    const dom={};
    const storage=new Map();
    const h=runInNewContext(script.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,`
        project=initial; activeEpisode='E0'; activeSegment='S0';
        config=withVideoLimit({video:route},route.providerId,limit);
        publishProduction=async()=>({projectId:'server',revision:1});
        readProject=()=>project;
        commit=next=>{ project={...next,rev:project.rev+1}; };
        renderProjectContext=renderProjects=renderEpisodeBar=refreshVideoWork=renderSegments=message=requireAssets=()=>{};
        segmentDirty=promptChanged=referenceRewriteNeeded=phonePromptNeedsRewrite=promptStyleNeedsRewrite=speechNeedsRewrite=()=>false;
        videoNeedsWork=s=>!s.outputs.length;
        segmentAssetsReady=assetsApproved=()=>true;
        fitAutomaticTransition=s=>s;
        segmentBasis=s=>s.source;
        prepareSegmentVideo=s=>({mapping:config.video,prompt:s.prompt,refs:[],snapshot:{seconds:s.seconds,ratio:project.ratio,prompt:s.prompt}});
        api=async(path,options)=>{
            const body=JSON.parse(options.body);
            trace.jobs.push(body);
            trace.peak=Math.max(trace.peak,++trace.active);
            if(trace.hold && trace.active===limit) pauseBatch=true;
            return {data:{jobId:body.episodeId+'-'+body.target.targetId}};
        };
        poll=async task=>{
            await new Promise(resolve=>setTimeout(resolve,5));
            trace.active--;
            if(trace.fail===task.id) throw Object.assign(new Error('模拟失败'),{terminal:true});
            return '/assets/output/'+task.id+'.mp4';
        };
        return {batch,produceEpisode,runProductionQueue,generateVideo,
            auto:()=>runFullAutoVideos('E0','露台',()=>{}), project:()=>project, videoConcurrency, imageConcurrency,
            local:()=>{config.video={providerKind:'comfyui'};},
            setImageRoute:(imgRoute,imgLimit)=>{config={...config,image:imgRoute}; if(imgLimit!=null && imgRoute.providerId) config=withImageLimit(config,imgRoute.providerId,imgLimit);},
            resume:()=>{pauseBatch=false;trace.hold=false;},
            setLimit:n=>{config=withVideoLimit(config,route.providerId,n);},
        };
    })();`),{initial,route,trace,limit,setTimeout,crypto:{randomUUID},location:{hash:''},
        document:{getElementById:id=>dom[id]??={hidden:true,value:''}},
        localStorage:{setItem:(k,v)=>storage.set(k,v)}});
    return {h,trace,episodes,route};
}

for(const [provider,limit] of [['chenyu',10],['chenyu',3],['other',5],['other',10]]){
    test(provider+' '+limit+' 路仅控制视频，批量、本集、全自动、多集的峰值和逐段回填一致',async()=>{
        for(const mode of ['batch','episode','auto','multi']){
            const {h,trace,episodes,route}=session(limit,provider);
            if(mode==='batch') await h.batch('video');
            if(mode==='episode') await h.produceEpisode();
            if(mode==='auto') await h.auto();
            if(mode==='multi') await h.runProductionQueue('q');
            assert.equal(trace.peak,limit,mode);
            assert.equal(trace.active,0);
            assert.equal(trace.jobs.length,mode==='multi'?26:13);
            assert.equal(new Set(trace.jobs.map(row=>row.idempotencyKey)).size,trace.jobs.length);
            for(const job of trace.jobs){
                assert.deepEqual({...job.route},route);
                assert.equal(job.params.aspectRatio,'9:16');
                assert.equal(job.params.durationSec,10);
                const index=Number(job.episodeId.slice(1)), n=Number(job.target.targetId.slice(1));
                const updated=h.project().episodes[index].segments[n], original=episodes[index].segments[n];
                assert.equal(job.prompt,original.prompt);
                assert.equal(updated.source,original.source);
                assert.deepEqual(updated.assets,original.assets);
                assert.equal(updated.outputs[0].url,'/assets/output/'+job.episodeId+'-'+updated.id+'.mp4');
            }
        }
    });
}
test('手动在途占用视频名额，重复点击复用回执，暂停后改档续跑不重发',async()=>{
    const {h,trace}=session(3);
    trace.hold=true;
    const first=h.generateVideo();
    assert.equal(first,h.generateVideo());
    await h.batch('video');
    await first;
    assert.equal(trace.jobs.length,3);
    h.resume();h.setLimit(10);
    await h.batch('video');
    assert.equal(trace.peak,10);
    assert.equal(new Set(trace.jobs.map(j=>j.target.targetId)).size,13);
    assert.equal(trace.jobs.length,13);
});
test('多集失败后回收在途结果，改档继续只补缺项；旧配置和本地线路沿用默认值',async()=>{
    const {h,trace}=session(4);
    assert.equal(h.videoConcurrency(),5);
    assert.equal(session(99,'other').h.videoConcurrency(),3);
    trace.fail='E0-S0';
    await assert.rejects(h.runProductionQueue('q'),/模拟失败/);
    assert.equal(trace.active,0);
    assert.equal(h.project().productionRuns[0].status,'failed');
    trace.fail=null;h.setLimit(10);
    await h.runProductionQueue('q');
    assert.equal(h.project().productionRuns[0].status,'done');
    assert.equal(trace.jobs.length,27);
    h.local();assert.equal(h.videoConcurrency(),1);assert.equal(h.videoConcurrency(2),1,'4080 本地 ComfyUI 使用串行，不能套用第三方 API 的并发数');
});
test('生图并发与视频并发在生成线路中独立配置：API/GPT生图按平台档位走，本地 ComfyUI 固定 1 路',()=>{
    const {h}=session(10,'chenyu');
    h.setImageRoute({providerKind:'gpt-image',providerId:'kie',modelId:'gpt-image-2.6'},5);
    assert.equal(h.imageConcurrency(),5);
    assert.equal(h.videoConcurrency(),10);
    h.setImageRoute({providerKind:'gpt-image',providerId:'kie',modelId:'gpt-image-2.6'},2);
    assert.equal(h.imageConcurrency(),2);
    assert.equal(h.videoConcurrency(),10);
    h.setImageRoute({providerKind:'comfyui',name:'本地出图'});
    assert.equal(h.imageConcurrency(5),1);
});