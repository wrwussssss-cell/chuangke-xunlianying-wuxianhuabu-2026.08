import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const bridge = readFileSync(new URL('../static/js/drama-b/bridge.js', import.meta.url), 'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio, entry);
const endpoint = '/api/drama/studio-projects';
const id = '911fac59-d719-4981-b943-2a3a26c6b839';
const json = value => JSON.parse(JSON.stringify(value));

function fixture(rev, count) {
    const source = '小周推开了门。';
    const assets = Array.from({length:count}, (_,i) => ({
        id:'a'+i, name:'卡'+i, kind:['character','scene','prop'][i%3], versions:[]
    }));
    const segment = {id:'p1',source,seconds:5,sceneId:'a1',assets:['a0','a1'],outputs:[]};
    const failure = {currentEpisodeId:'e1',phase:'plan',error:'绑定中断'};
    return {
        id,rev,updated:rev,title:'开门',source,kind:'小说',novelSplit:'story',style:'3D 漫剧',ratio:'9:16',
        assets,generatedOutline:[{title:'第一集',source}],totalParts:1,nextPart:0,
        episodes:[{id:'e1',title:'第一集',source,segments:[segment],partsTotal:1,partsDone:0,
            planFailure:{error:failure.error,planLocation:{episodeIndex:0,part:0}}}],
        autoProduction:{status:'failed',episodeIds:['e1'],...failure,failures:[failure],log:[]}
    };
}

async function setup({pending, imageConflict, failPut, failRead, mismatch, concurrentEdit, slim,
    serverRev = 7, approve = true} = {}) {
    const local = fixture(30,6), server = fixture(serverRev,9);
    if(slim){
        Object.assign(server,json(local));
        server.episodes[0].segments[0].storyboardData={shots:[],details:'完整分镜'};
    }
    if(imageConflict){
        const failure = {phase:'image',stage:'assets',currentEpisodeId:'e1',currentAssetId:'a2',
            error:'另一窗口已保存更新，请从项目库打开最新版本。'};
        local.autoProduction = {...local.autoProduction,...failure,failures:[failure]};
    }
    if(pending) local.assets[2][pending] = pending === 'imageTask' ? {id:'job'} : {key:'request'};
    const storage = {
        ['project:'+id]:JSON.stringify(local), ['synced:'+id]:slim?'30':'3',current:JSON.stringify(id)
    };
    const localStorage = Object.assign(Object.create({
        get length(){ return Object.keys(this).length; },
        key(i){ return Object.keys(this)[i] ?? null; },
        getItem(key){ return this[key] ?? null; },
        setItem(key,value){ this[key] = String(value); },
        removeItem(key){ delete this[key]; }
    }),storage);
    const writes = [], reads = [], prompts = [];
    const newer = {...local,rev:31,title:'另一页刚编辑的标题'};
    let saved;
    const response = (status, body) => ({ok:status===200,status,json:async()=>json(body)});
    async function fetch(path,options = {}) {
        if(path === endpoint && (options.method || 'GET') === 'GET'){
            reads.push(writes.length);
            if(saved && concurrentEdit) localStorage.setItem('project:'+id,JSON.stringify(newer));
            if(saved && failRead) return response(503,{detail:'回读失败'});
            const state = saved && mismatch ? {...saved,assets:server.assets} : saved || server;
            return response(200,{data:{projects:[{id,rev:state.rev,state}]}});
        }
        assert.equal(options.method,'PUT');
        const body = JSON.parse(options.body);
        writes.push({path,body});
        if(failPut) return response(409,{error:{code:'REVISION_CONFLICT',message:'版本冲突'}});
        saved = body.studioState;
        return response(200,{data:{stateStored:true,studioRevision:saved.rev}});
    }
    const hooks = runInNewContext(bridge + '\n' + studio.replace(entry,`
        project = readProject(initialId);
        renderProjects = renderStudioSyncStatus = renderProjectContext = message = () => {};
        open = next => { project = next; };
        syncProjectBibleWorkspace = async () => {};
        return {loadStudioLibrary,readProject,studioRevision,
            conflict:()=>studioConflicts.get(initialId)?.rev,
            syncError:()=>projectSyncErrors.has(initialId),
            publish:()=>publishProduction(readProject(initialId)),
            reconcile:()=>reconcileStudioDraft(readProject(initialId))};
    })();`), {
        window:{},document:{getElementById:()=>({hidden:true})},location:{hash:'',hostname:'localhost'},
        localStorage,initialId:id,fetch,AbortSignal,structuredClone,
        confirm(text){ prompts.push(text); return approve; },
        setInterval(){},setTimeout(){},clearInterval(){},clearTimeout(){}
    });
    await hooks.loadStudioLibrary();
    if(slim){
        assert.equal(hooks.syncError(),false);
        assert.deepEqual(json(hooks.readProject(id)),server);
        assert.equal(writes.length,0);
        return;
    }
    assert.equal(hooks.conflict(),serverRev);
    assert.equal(hooks.syncError(),true);
    assert.deepEqual(json(hooks.readProject(id)),local);
    assert.equal(hooks.studioRevision(id),3);
    assert.equal(writes.length,0);
    return {...hooks,local,newer,writes,prompts,reads};
}

test('空间不足时同步过的精简缓存回读完整分镜，不触发冲突或覆盖',async()=>{
    await setup({slim:true});
});

test('已知版本冲突时普通保存被拦截，不能自动采用服务器修订号',async()=>{
    const h = await setup();
    await assert.rejects(h.publish(),{status:409,code:'REVISION_CONFLICT'});
    assert.deepEqual(h.writes,[]);
    assert.deepEqual(h.prompts,[]);
    assert.equal(h.studioRevision(id),3);
    assert.deepEqual(json(h.readProject(id)),h.local);
});

test('只有同步冲突导致生图失败时，确认后保留断点并暂停，不启动任务',async()=>{
    const h = await setup({imageConflict:true});
    await h.reconcile();
    const run = h.readProject(id).autoProduction;
    assert.equal(run.status,'paused');
    assert.equal(run.currentEpisodeId,'e1');
    assert.equal(run.currentAssetId,'a2');
    assert.equal(run.failures.length,0);
    assert.equal(run.error,'');
    assert.equal(h.writes.length,1);
    assert.equal(h.writes[0].path,endpoint+'/'+id);
    assert.deepEqual(json(run),h.writes[0].body.studioState.autoProduction);
});

for(const [serverRev,nextRev] of [[7,31],[35,36]]){
    test('确认后用本机六卡进度同步原九卡项目，服务器 rev'+serverRev+' 同步后为 rev'+nextRev,async()=>{
        const h = await setup({serverRev});
        await h.reconcile();
        assert.ok(h.prompts.length);
        assert.equal(h.writes.length,1);
        const [{path,body}] = h.writes;
        assert.equal(path,endpoint+'/'+id);
        assert.equal(body.expectedStudioRevision,serverRev);
        assert.equal(body.project.id,id);
        assert.equal(body.project.rev,nextRev);
        assert.equal(body.assets.length,6);
        assert.equal(body.studioState.id,id);
        assert.equal(body.studioState.rev,nextRev);
        for(const key of ['title','source','episodes','assets','generatedOutline','autoProduction']){
            assert.deepEqual(body.studioState[key],h.local[key],key);
        }
        assert.ok(h.reads.includes(1),'须在原项目写入后回读');
        assert.deepEqual(json(h.readProject(id)),body.studioState);
        assert.equal(h.studioRevision(id),nextRev);
        assert.equal(h.conflict(),undefined);
        assert.equal(h.syncError(),false);
        await h.loadStudioLibrary();
        assert.equal(h.writes.length,1);
        assert.deepEqual(json(h.readProject(id)),body.studioState);
    });
}

test('取消确认时不覆盖服务器或改变本机草稿',async()=>{
    const h = await setup({approve:false});
    await h.reconcile();
    assert.ok(h.prompts.length);
    assert.deepEqual(h.writes,[]);
    assert.deepEqual(json(h.readProject(id)),h.local);
    assert.equal(h.studioRevision(id),3);
    assert.equal(h.conflict(),7);
});

for(const [name,options] of [
    ['原项目写入返回 409 ',{failPut:true}],
    ['写入后服务器回读失败',{failRead:true}],
    ['回读修订号相同但资产仍为九卡',{mismatch:true}],
    ['回读时另一页已将草稿改至 rev31 ',{concurrentEdit:true}]
]){
    test(name+'时保留原项目最新的本地草稿',async()=>{
        const h = await setup(options);
        await assert.rejects(h.reconcile());
        assert.equal(h.writes.length,1);
        assert.equal(h.writes[0].path,endpoint+'/'+id);
        assert.equal(h.writes[0].body.expectedStudioRevision,7);
        if(!options.failPut) assert.ok(h.reads.includes(1));
        assert.deepEqual(json(h.readProject(id)),options.concurrentEdit ? h.newer : h.local);
        assert.equal(h.studioRevision(id),3);
    });
}

for(const pending of ['imageTask','imageRequest']){
    test('冲突草稿包含待处理的 '+pending+' 时暂停同步',async()=>{
        const h = await setup({pending});
        await assert.rejects(h.reconcile());
        assert.deepEqual(h.writes,[]);
        assert.deepEqual(json(h.readProject(id)),h.local);
        assert.equal(h.studioRevision(id),3);
    });
}

// Exercise the queue and real image-submit guard without invoking a provider.
function imageQueue({saveError=false,submitError=false,conflict=false}={}){
    const draft=fixture(84,6);
    draft.assets.forEach(asset=>Object.assign(asset,{kind:'scene',prompt:'室内场景'}));
    const stats={submits:0,starts:0,active:0,peak:0,saves:0};
    const api=runInNewContext(bridge+'\n'+studio.replace(entry,`
        project=draft;
        config={image:{providerKind:'gpt-image',codexOnly:true,providerId:'codex'},gptCliConcurrency:5};
        if(conflict) studioConflicts.set(project.id,null);
        setAssetImageState=renderAssetImageStates=message=renderStudioSyncStatus=()=>{};
        withAsset=asset=>project.assets[project.assets.findIndex(x=>x.id===asset.id)]=asset;
        assetPromptNeedsRewrite=()=>false;
        trackAutoActivity=(_kind,_name,action)=>action();
        if(!conflict) publishProduction=async()=>{
            stats.saves++;
            if(saveError) throw new TypeError('save offline');
        };
        submit=async()=>{
            stats.submits++;
            if(submitError) throw new TypeError('image offline');
            return {id:'job-'+stats.submits};
        };
        pollImage=async()=>{
            stats.peak=Math.max(++stats.active,stats.peak);
            await tick();
            stats.active--;
            return {url:'/assets/test.png'};
        };
        addVersion=(url,asset)=>asset.versions.push({id:'v1',url});
        return {single:()=>generateAssetReference(project.assets[0],project.episodes[0]),
            batch:()=>dispatchAssetImages({},project.assets,5,()=>stats.starts++)};
    })();`),{draft,stats,conflict,saveError,submitError,window:{},location:{hash:''},
        document:{getElementById:()=>({})},crypto:{randomUUID:()=>id},tick:()=>new Promise(resolve=>setImmediate(resolve))});
    return {...api,draft,stats};
}

test('六张参考图使用五路，项目冲突在第一张派发前拦截',async()=>{
    const h=imageQueue({conflict:true});
    await assert.rejects(h.batch(),{status:409});
    assert.equal(h.stats.starts,0);
    assert.equal(h.stats.submits,0);
});

test('同步完成后六张图各派发一次，前五张同时执行',async()=>{
    const h=imageQueue();
    const result=await h.batch();
    assert.equal(result.completed,6,result.failures[0]?.error?.stack);
    assert.equal(h.stats.submits,6);
    assert.equal(h.stats.peak,5);
});

test('同步中断未派发不留下回执，真正提交后断网保留待核请求',async()=>{
    for(const saveError of [true,false]){
        const h=imageQueue({saveError,submitError:true});
        await assert.rejects(h.single(),saveError?/save offline/:/image offline/);
        assert.equal(h.stats.submits,saveError?0:1);
        assert.equal(Boolean(h.draft.assets[0].imageRequest),!saveError);
    }
});
