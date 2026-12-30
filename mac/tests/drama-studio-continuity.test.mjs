import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = name=>readFileSync(new URL('../static/js/'+name,import.meta.url),'utf8');
const studio = read('drama-studio.js');
const engine = read('drama-engine/engine-video-prompt.js');
function part(id,patch={}){
    return {id,title:'段落'+id,source:'原文'+id,seconds:12,sceneId:'s',assets:['s'],versions:{},outputs:[],
        dialogue:[],prompt:'',...patch};
}
const old = {prompt:'旧稿',endState:'门关着',storyboardData:{endState:'门关着',shots:[{action:'关门'}]}};
function harness(segments,options={}){
    const fields = {segmentSeconds:{value:12},videoPrompt:{value:'手改稿'},finalFrameDescription:{value:''},holdFinalFrame:{checked:false}};
    const asset = {id:'s',kind:'scene',name:'站台',description:'空站台',adopted:'a',photoLayoutVersion:'a',photoLayout:'旧站台',
        versions:[{id:'a',url:'/assets/a.jpg',visualDescription:'原图外观'},{id:'b',url:'/assets/b.jpg'}]};
    const initial = options.initial || {id:'p',style:'真人写实',ratio:'9:16',episodes:[{id:'ep',confirmed:true,segments}],assets:[asset]};
    const calls = [],layouts = [],verified = [],videos = [];
    const window = {prompt:()=> '修改镜头'};
    runInNewContext(read('drama-engine/aifisher-core.js'),{window});
    runInNewContext(engine,{window});
    const vp = window.DramaEngine.videoPrompt;
    const compose = async input=>{
        calls.push(input);
        const id = (input.segment || input.target).id;
        return options.compose ? options.compose(input) : {prompt:'新稿'+id,endState:'开门'+id,
            storyboard:{endState:'开门'+id,shots:[{action:'开门'+id}]}};
    };
    if(options.model){
        window.DramaEngine.skillLoader = path=>read('../drama-skills/'+path);
        runInNewContext(read('drama-engine/engine-skills.js'),{window});
        runInNewContext(read('drama-engine/engine-script.js'),{window});
    } else {
        vp.composeSegmentVideoPrompt = vp.reviseDramaTarget = compose;
        vp.createCameraBatch = options.createCameraBatch;
    }
    vp.analyzeScenePhotoLayout = async ({imageUrl})=>{
        layouts.push(imageUrl);
        if(options.analyze) await options.analyze();
        return '站台布局'+imageUrl;
    };
    const api = runInNewContext(studio.replace(/init\(\);\s*\}\)\(\);\s*$/u,`
        project=initial;activeEpisode='ep';activeSegment=initial.episodes[0].segments[0].id;stage='segments';
        commit=next=>{project=next;};message=renderSegments=requireAssets=()=>{};
        effectiveConfig=()=>({providerKind:'api',providerId:'chenyu'});
        visionPlannerCandidates=()=>['vision'];
        requestReferenceAppearance=async(a,v)=>{verified.push(v.id);return '识图'+v.id;};
        generateVideo=async s=>{videos.push(s.id);};
        llm=model || (async()=>{throw new Error('离线测试不调用模型');});
        return {writePrompt,reviseActiveSegment,withAsset,withSegment,segmentReferenceBindings,restoreVersionPrompt,
            rewriteSegmentStructure,runPipelinedVideos,runFullAutoPromptsOnly,healWipedPromptsFromAdoptedOutput,
            promptWorkPending,slimProjectForLocalCache,episodeBoundAssets,phoneOnlyInEpisode,checkCharacterLooks,
            edit:()=>{promptEditing=activeSegment;saveSegmentPrompt();},
            pause:()=>{pauseBatch=true;autoWorking=true;},
            leave:()=>{project={...project,id:'another'};},
            project:()=>project,asset:()=>project.assets[0],ep:()=>project.episodes[0],seg:()=>selectedSegment()};
        })();
    `),{window,initial,location:{hash:''},document:{getElementById:id=>fields[id] || {value:''}},confirm:()=>true,verified,videos,model:options.model});
    return {...api,calls,layouts,verified,videos,vp};
}

test('手改、恢复历史、拆并段、改正文和换版均不沿用旧末帧或旧分镜，锁图不受全局切换影响',()=>{
    const assertReset=s=>{assert.equal(s.endState,'');assert.equal(s.storyboardData,null);};
    const h=harness([part('a',old)]);
    h.edit();
    assertReset(h.seg());
    assert.match(h.seg().prompt,/手改稿/u);
    const k=harness([part('a',{...old,outputs:[{id:'o',prompt:'历史稿'}]})]);
    k.restoreVersionPrompt();
    assertReset(k.seg());
    assert.match(k.seg().prompt,/历史稿/u);
    const j=harness([part('a',old)]);
    const adjusted=j.rewriteSegmentStructure({...j.seg(),presence:{s:true},plannedBeats:[{sourceText:'旧边界'}]},{source:'新边界'});
    assertReset(adjusted);
    assert.equal(adjusted.presence,undefined);
    assert.equal(adjusted.plannedBeats,undefined);
    j.withSegment({...j.seg(),source:'新正文'});
    assertReset(j.seg());
    const v=harness([part('a',old),part('b',{...old,versions:{s:'a'}})]);
    v.withAsset({...v.asset(),adopted:'b'});
    assertReset(v.seg());
    assert.equal(v.ep().segments[1].endState,old.endState);
    v.withSegment({...v.ep().segments[1],versions:{s:'b'}});
    assertReset(v.ep().segments[1]);
});

test('定向改写与普通编排共享锁定版的识图和布局，无图不复用已采用版本',async()=>{
    const h=harness([part('a',{versions:{s:'b'}})]);
    await h.reviseActiveSegment();
    await h.writePrompt();
    assert.deepEqual(h.verified,['b']);
    assert.deepEqual(h.layouts,['/assets/b.jpg']);
    for(const {references,project} of h.calls){
        assert.equal(references[0].visualDescription,'识图b');
        assert.equal(references[0].version,'b');
        assert.equal(h.vp.collectScenePhotoLayouts(references,project)['站台'],'站台布局/assets/b.jpg');
    }
    assert.equal(h.asset().adopted,'a');
    assert.equal(h.asset().photoLayout,'旧站台');
    h.withSegment({...h.seg(),chenyuRefs:[]});
    await h.writePrompt();
    const text=h.calls.at(-1).references;
    assert.equal(text[0].mode,'text');
    assert.equal(text[0].visualDescription,'');
    assert.equal(text[0].definition,'空站台');
    assert.equal(h.vp.collectScenePhotoLayouts(text,h.project()),undefined);
    assert.equal(h.layouts.length,1);
});

test('选中无外观的新版人物或转文字时不串用默认旧图',()=>{
    const h=harness([part('a',{versions:{s:'b'}})]);
    const a=h.asset();
    h.withAsset({...a,kind:'character',characterName:'方文',description:'学生'});
    for(const refs of [h.segmentReferenceBindings(h.seg()),h.segmentReferenceBindings(h.seg(),[])]){
        assert.equal(refs[0].visualDescription,'');
        assert.equal(refs[0].definition,'学生');
    }
});

test('编译给出 [] 时移除全部画面引用，未指定则保留，未返回新分镜不继承旧值',async()=>{
    for(const sync of [[],undefined]){
        const h=harness([part('a',old)],{compose:()=>({prompt:'新稿',syncedAssetIds:sync})});
        await h.writePrompt();
        assert.deepEqual([...h.seg().assets],sync || ['s']);
        assert.equal(h.seg().sceneId,sync ? '' : 's');
        assert.equal(h.seg().promptPictures.length,sync ? 0 : 1);
        assert.equal(h.seg().endState,'');
        assert.equal(h.seg().storyboardData,null);
    }
});

test('识图中同版本图片被替换，旧布局和旧提示词均不能覆盖新图',async()=>{
    const h=harness([part('a',{versions:{s:'b'}})],{analyze:()=>{
        const a=h.asset();
        h.withAsset({...a,versions:a.versions.map(v=>v.id==='b' ? {...v,url:'/assets/new.jpg'} : v)});
    }});
    await assert.rejects(h.writePrompt(),/已保留最新内容/u);
    assert.equal(h.asset().versions[1].photoLayout,undefined);
    assert.equal(h.calls.length,0);
});

test('响应迟到时保护手工编辑，切换默认图时保留锁定版的有效布局',async()=>{
    const h=harness([part('a',old)],{compose:()=>{
        h.edit();
        return {prompt:'迟到稿',endState:'错误末帧'};
    }});
    await assert.rejects(h.writePrompt(),/已保留最新内容/u);
    assert.match(h.seg().prompt,/手改稿/u);
    assert.equal(h.seg().endState,'');
    const k=harness([part('a',{versions:{s:'b'}})],{analyze:()=>{
        k.withAsset({...k.asset(),adopted:'b',name:'新站台'});
    }});
    await k.writePrompt();
    assert.equal(k.asset().adopted,'b');
    assert.equal(k.calls[0].references[0].name,'新站台');
    assert.equal(k.asset().versions[1].photoLayout,'站台布局/assets/b.jpg');
});

test('只写提示词时缺图不影响已选图核对与新版人物外观，不补传图片',async()=>{
    const h=harness([part('a',{assets:['s','p'],versions:{s:'b'}})]);
    h.project().assets.push({id:'p',kind:'prop',name:'车票',versions:[],description:'硬纸票'});
    const failures=await h.runFullAutoPromptsOnly('ep','全自动',()=>{});
    assert.equal(failures.length,0);
    assert.deepEqual(h.verified,['b']);
    assert.equal(h.calls[0].references[1].mode,'text');
    assert.equal(h.calls[0].references[1].definition,'硬纸票');
    assert.equal(h.seg().promptPictures.length,1);
    assert.equal(h.videos.length,0);
});

test('全自动视频流水线和只写提示词均串行取得最新末帧，失败不提交视频且下段只承接原文',async()=>{
    for(const only of [false,true]){
        const h=harness([part('1'),part('2',{...old,promptBasis:'已过期'}),part('3')],{compose:async ({segment})=>{
            await Promise.resolve();
            if(segment.id==='2') throw new Error('模拟编排失败');
            return {prompt:'新稿',endState:'开门',storyboard:{endState:'开门',shots:[{action:'抬手'}]}};
        }});
        const failures=only ? await h.runFullAutoPromptsOnly('ep','全自动',()=>{}) :
            (await h.runPipelinedVideos(h.ep().segments,{episodeId:'ep',label:'全自动'})).failures;
        assert.equal(failures.length,1);
        assert.equal(failures[0].error.message,'模拟编排失败');
        assert.deepEqual(h.calls.map(c=>c.segment.id),['1','2','3']);
        assert.ok(h.calls.every(c=>c.cameraDirection && !c.cameraBatch));
        assert.equal(h.calls[1].episode.segments[0].endState,'开门');
        assert.equal(h.calls[1].episode.segments[0].storyboardData.shots[0].action,'抬手');
        const prior=h.calls[2].episode.segments[1];
        assert.equal(prior.source,'原文2');
        assert.equal(prior.endState,'');
        assert.equal(prior.storyboardData,null);
        assert.equal(prior.prompt,'');
        assert.equal(h.ep().segments[1].prompt,old.prompt);
        assert.deepEqual(h.videos,only ? [] : ['1','3']);
    }
});

function draft({segment}){
    return {prompt:'初稿'+segment.id,cameraPending:segment.id!=='3',questions:['初稿待查'],
        cameraPlan:{id:segment.id,plan:['站台全景']},
        storyboard:{endState:'初稿末帧'+segment.id,shots:[{action:'起身'}]}};
}

test('仅提示词跳过已有稿，逐段审完再读回落点，普通段不增加审核',async()=>{
    const events=[],progress=[];
    const segments=[part('0',{prompt:'已有稿件'}),...Array.from({length:10},(_,i)=>part(String(i+1)))];
    const h=harness(segments,{
        compose:input=>{
            assert.equal(input.cameraDirection,true);
            assert.equal(input.cameraBatch.options,input.llmOptions);
            events.push('写'+input.segment.id);
            return draft(input);
        },
        createCameraBatch:({episode,segments:group,project,llmOptions})=>{
            assert.equal(project.episodes[0],episode);
            assert.equal(llmOptions.allowThinking,true);
            events.push('建'+group.length);
            const records=[];
            return {options:llmOptions,record(id,composed,apply){
                assert.equal(h.ep().segments.find(s=>s.id===id).prompt,composed.prompt);
                records.push([id,apply]);
            },async flush(){
                events.push('审'+records.length);
                for(const [id,apply] of records){
                    if(id==='1'){apply({...draft({segment:{id}}),cameraPending:false});continue;}
                    apply({prompt:'修订'+id,questions:['修订待查'],storyboard:{endState:'修订末帧'+id,shots:[{action:'站定'}]}});
                }
            }};
        },
    });
    const issues=await h.runFullAutoPromptsOnly('ep','本集',detail=>progress.push(detail));
    assert.equal(issues.length,0);
    assert.deepEqual(events,Array.from({length:10},(_,i)=>['建1','写'+(i+1),...(i===2?[]:['审1'])]).flat());
    assert.equal(h.calls[2].episode.segments[2].endState,'修订末帧2');
    assert.equal(h.calls[2].episode.segments[2].storyboardData.shots[0].action,'站定');
    const saved=h.ep().segments;
    assert.equal(saved[0].prompt,'已有稿件');
    assert.equal(saved[1].prompt,'初稿1');
    assert.equal(saved[1].cameraReviewPending,undefined);
    assert.equal(saved[3].prompt,'初稿3');
    assert.deepEqual([...saved[2].storyboardData.checks],['修订待查']);
    assert.equal(saved[2].prompt,'修订2');
    assert.equal(h.calls[8].episode.segments[8].endState,'修订末帧8');
    assert.equal(progress.filter(s=>s.includes('导演核对')).length,9);
    assert.equal(h.videos.length,0);
});

test('批量审核期间换图、手改、切项目、暂停、产生任务时，迟到的回调不覆盖最新稿',async()=>{
    for(const edit of ['换图','改稿','任务','暂停','切项目']){
        let apply;
        const h=harness([part('1')],{compose:draft,createCameraBatch:()=>({
            record(id,composed,cb){apply=cb;},
            async flush(){
                if(edit==='暂停') h.pause();
                if(edit==='切项目') h.leave();
                if(edit==='换图') h.withSegment({...h.seg(),versions:{s:'b'}});
                if(edit==='改稿') h.withSegment({...h.seg(),prompt:'手写'});
                if(edit==='任务') h.withSegment({...h.seg(),requestKey:'pending'});
                apply({prompt:'过期回调',questions:['过期核对']});
            }
        })});
        const issues=await h.runFullAutoPromptsOnly('ep','本集',()=>{});
        assert.equal(issues.length,0);
        assert.equal(h.seg().prompt,edit==='改稿'?'手写':'初稿1');
        assert.ok(!h.project().questions?.includes('过期核对'));
    }
});

test('批次中止不再调度下一段和审核，审核失败保留首稿并定位问题',async()=>{
    for(const event of ['暂停','切项目','失败']){
        let flushed=0;
        let request;
        const h=harness([part('1'),part('2')],{compose:draft,createCameraBatch:({llm})=>({
            record(){
                request=llm;
                if(event==='暂停') h.pause();
                if(event==='切项目') h.leave();
            },
            async flush(){flushed++;throw new Error('模拟审核故障');}
        })});
        const issues=await h.runFullAutoPromptsOnly('ep','本集',()=>{});
        assert.equal(flushed,event==='失败'?1:0);
        assert.equal(h.calls.length,1);
        assert.equal(issues.length,event==='失败'?1:0);
        if(issues.length) assert.equal(issues[0].location.currentSegmentId,'1');
        assert.equal(h.seg().prompt,'初稿1');
        if(event!=='失败'){
            assert.equal(request,h.calls[0].llm);
            await assert.rejects(request(),{name:'AbortError'});
        }
    }
});

function offlineCameraModel(events,review){
    return async (system,input,_context,_structured,_images,_planner,label)=>{
        assert.ok(system);
        const data=JSON.parse(input.slice(input.indexOf('{')));
        if(label.startsWith('规划')){
            events.push('计划'+data.segments.map(s=>s.id));
            assert.deepEqual(Object.keys(data),['segments']);
            assert.match(system,/把群聊文字拍成各家同时发生的事/);
            return {segments:data.segments.map(s=>({id:s.id,shots:[{visible:'站台',event:'列车进站',sound:'制动声'}]}))};
        }
        if(label.startsWith('核对')){
            events.push('审核'+data.segments.map(s=>s.id));
            if(review) return review(data);
            assert.deepEqual(data.scenes,{s:'站台'});
            return {segments:data.segments.map(s=>({id:s.id,edits:[{shot:1,action:'全景，列车停稳。音效：制动声。'}]}))};
        }
        const id=data.targets?.[0]?.id || data.requestedSegmentIds[0];
        if(data.cameraPlan){
            assert.match(system,/群聊文字按发帖人实际经历选景/);
            assert.equal(data.cameraPlan[0].shots[0].event,'列车进站');
        }else assert.doesNotMatch(system,/输入中的 cameraPlan 是画面与声轨的草稿/);
        events.push('编排'+id+(data.cameraPlan?'有计划':''));
        const reply={characters:[],questions:[],segments:[{id,storyboard:{blocking:'站台左侧为列车，右侧为空地。',sceneId:'s',characterIds:[],voiceOnlyCharacterIds:[],propIds:[],
            shots:['全景，列车进站。','近景，车窗反光。','特写，车门打开。','全景，站台安静。'].map(action=>({
                action:action+'音效：风声。',visibleCharacterIds:[],dialogue:[]}))}}]};
        if(!data.targets) return reply;
        assert.equal(data.targets[0].kind,'segment');
        const {sourceText}=data.segments.find(s=>s.id===id);
        Object.assign(reply.segments[0],{title:'站台',sourceText,duration:10,assetIds:['s']});
        return {...reply,assets:[],episodes:[]};
    };
}
test('标准定向改写更新段名与时长，手工锁图及晨羽槽位不变，重新编排后清除待核对',async()=>{
    for(const slots of [['s'],[]]){
        const reviewed=[];
        const model=offlineCameraModel([],data=>{
            reviewed.push(data.segments[0].duration);
            return {segments:[{id:'a',edits:[{shot:1,action:'全景，列车停稳。音效：制动声。'}]}]};
        });
        const h=harness([part('a',{versions:{s:'b'},chenyuRefs:[...slots],...(!slots.length && chat)})],{model});
        await h.reviseActiveSegment();
        assert.equal(h.seg().title,'站台');
        assert.equal(h.seg().seconds,10);
        assert.equal(h.seg().needsReview,true);
        for(const fresh of [false,true]){
            if(fresh) await h.writePrompt();
            assert.equal(h.seg().needsReview,!fresh);
            assert.equal(h.seg().promptFormat,'high-drama-v1');
            assert.equal(h.seg().versions.s,'b');
            assert.deepEqual([...h.seg().chenyuRefs],slots);
            assert.deepEqual(Array.from(h.seg().promptPictures,r=>r.version),slots.length ? ['b'] : []);
            assert.equal(h.asset().adopted,'a');
            // The mock form explicitly sets 12 seconds on the next manual write.
            assert.deepEqual(reviewed,slots.length ? [] : fresh ? [10,12] : [10]);
        }
    }
});
const chat={source:'△群聊文字：车到了。'};
test('工作台与实际导演引擎联调，群聊逐段完成审核，纯动作仅请求编排',async()=>{
    const events=[];
    const h=harness([part('1',chat),part('2'),part('3',chat)],{model:offlineCameraModel(events)});
    const issues=await h.runFullAutoPromptsOnly('ep','本集',()=>{});
    assert.deepEqual(Array.from(issues,i=>i.error.message),[]);
    assert.deepEqual(events,['计划1','编排1有计划','审核1','编排2','计划3','编排3有计划','审核3']);
    assert.match(h.seg().prompt,/列车停稳/u);
    assert.doesNotMatch(h.seg().prompt,/核对列车位置/u);
    assert.equal(h.seg().cameraReviewPending,undefined);
    assert.match(h.ep().segments[1].prompt,/列车进站/u);
    assert.doesNotMatch(h.ep().segments[1].prompt,/列车停稳/u);
    events.length=0;
    await h.writePrompt();
    assert.deepEqual(events,['计划1','编排1有计划','审核1']);
});

test('审核中暂停，已完整返回的核对落盘，重启不再重复审核',async()=>{
    const events=[];
    const h=harness([part('1',chat),part('2',chat)],{model:offlineCameraModel(events,data=>{
        h.pause();
        return {segments:data.segments.map(s=>({id:s.id,edits:[{shot:1,action:'全景，列车停稳。音效：制动声。'}]}))};
    })});
    await h.runFullAutoPromptsOnly('ep','本集',()=>{});
    assert.deepEqual(events,['计划1','编排1有计划','审核1']);
    assert.deepEqual(Array.from(h.ep().segments,h.promptWorkPending),[false,true]);
    const initial=JSON.parse(JSON.stringify(h.slimProjectForLocalCache(h.project())));
    assert.ok(!initial.episodes[0].segments[1].cameraReviewPending);
    assert.ok(!initial.episodes[0].segments[1].prompt);
    for(const s of initial.episodes[0].segments.slice(0,1)){
        assert.equal(s.cameraReviewPending,undefined);
        assert.ok(s.prompt.includes('列车停稳'));
        assert.equal(s.storyboardData,undefined);
        assert.match(s.cameraHandoff.shots.at(-1).action,/站台安静/);
    }
    events.length=0;
    const k=harness([],{initial,model:offlineCameraModel(events,data=>({
        segments:data.segments.map(s=>({id:s.id,edits:[]})),
    }))});
    for(let i=0;i<2;i++){
        const issues=await k.runFullAutoPromptsOnly('ep','本集',()=>{});
        assert.deepEqual(Array.from(issues,e=>e.error.message),[]);
    }
    assert.deepEqual(events,['计划2','编排2有计划','审核2']);
    assert.equal(k.seg().prompt,h.seg().prompt);
    assert.equal(k.seg().cameraReviewPending,undefined);
    assert.ok(!k.ep().segments.some(k.promptWorkPending));
    assert.deepEqual(k.verified,[]);
});

test('未提交审核时暂停，恢复后先核对首稿再编排后续段，手改或切图会废弃旧方案',async()=>{
    const events=[];
    const h=harness([part('1',chat)],{model:offlineCameraModel(events)});
    await h.runFullAutoPromptsOnly('ep','本集',detail=>{if(detail.includes('导演核对')) h.pause();});
    assert.deepEqual(events,['计划1','编排1有计划']);
    const snapshot=JSON.stringify(h.project());
    for(const change of ['编辑','换图','拆段']){
        const t=harness([],{initial:JSON.parse(snapshot)});
        assert.ok(t.seg().cameraReviewPending);
        if(change==='编辑') t.edit();
        if(change==='换图') t.withSegment({...t.seg(),versions:{s:'b'}});
        if(change==='拆段') t.withSegment(t.rewriteSegmentStructure(t.seg(),{source:'改稿'}));
        assert.equal(t.seg().cameraReviewPending,undefined);
    }
    events.length=0;
    const initial=JSON.parse(snapshot);
    initial.episodes[0].segments.push(part('2',chat));
    const k=harness([],{initial,model:offlineCameraModel(events)});
    const issues=await k.runFullAutoPromptsOnly('ep','本集',()=>{});
    assert.deepEqual(Array.from(issues,e=>e.error.message),[]);
    assert.deepEqual(events,['审核1','计划2','编排2有计划','审核2']);
    assert.match(k.seg().prompt,/列车停稳/u);
    assert.equal(k.seg().cameraReviewPending,undefined);
    assert.match(k.seg().storyboardData.shots[0].action,/列车停稳/u);
    assert.equal(k.seg().needsReview,false);
    assert.equal(k.seg().promptFormat,'high-drama-v1');
    assert.ok(!k.ep().segments.some(k.promptWorkPending));
});

test('本段编排疑问随分镜保存，重写替换，手改后清除',async()=>{
    const h=harness([part('a')],{compose:()=>({prompt:'新稿',storyboard:{endState:'人停住'},
        questions:['图文冲突','图文冲突','',null]})});
    await h.writePrompt();
    assert.deepEqual([...h.seg().storyboardData.checks],['图文冲突']);
    h.edit();
    assert.equal(h.seg().storyboardData,null);
});

test('同一说话人仅在出镜段需要图，电话声音不占资产任务和图片编号',()=>{
    const call={speaker:'林远',text:'明天见。',mode:'phone',phoneOnly:true};
    const h=harness([part('1',{assets:['p','s'],dialogue:[call]})]);
    const person={id:'p',kind:'character',name:'林远',versions:[]};
    h.project().assets.push(person);
    assert.equal(h.phoneOnlyInEpisode(person,h.ep()),true);
    assert.deepEqual([...h.episodeBoundAssets().map(a=>a.id)],['s']);
    const bindings=h.segmentReferenceBindings(h.seg());
    assert.deepEqual([...bindings.map(a=>a.id)],['s','p']);
    assert.equal(bindings[1].picture,undefined);
    assert.equal(bindings[1].subject,2);
    assert.equal(h.vp.mapDialogueToSubjects([call],[],h.project().assets)[0].characterId,'p');
    for(const patch of [{dialogue:[{...call,remoteCutaway:true}]},
        {dialogue:[call,{speaker:'林远',mode:'spoken',text:'来了。'}]},
        {presence:{presentCharacterIds:['p']}},{storyboardData:{shots:[{visibleCharacterIds:['p']}]}}]){
        const other={...h.seg(),...patch};
        const ep={segments:[h.seg(),other]};
        assert.equal(h.phoneOnlyInEpisode(person,ep),false);
        assert.ok(h.episodeBoundAssets(ep).includes(person));
    }
});

test('原文分时演出、实拍分镜分别核对造型，同镜、仅提及及含混的别名不能放行',()=>{
    const {checkCharacterLooks:check}=harness([part('a')]);
    const cast=[{id:'a',kind:'character',name:'阿青'},{id:'b',kind:'character',name:'阿青（青年）',characterName:'阿青',aliases:['小阿青']}];
    const source='△ 小阿青走进车站。\n阿青内心声：我记得。\n△ 阿青转身离开。';
    const verify=(rows,shots,people=cast)=>check(['a','b'],people,{source:rows,storyboardData:{shots}});
    assert.doesNotThrow(()=>verify(source));
    assert.throws(()=>verify(source.split('\n△')[0]),/多个造型/u);
    assert.throws(()=>verify(source,null,[{...cast[0],aliases:['小阿青']},cast[1]]),/多个造型/u);
    assert.throws(()=>verify(source,[{visibleCharacterIds:['a','b']}]),/多个造型/u);
    assert.throws(()=>verify(source,[{visibleCharacterIds:['b']}]),/多个造型/u);
    assert.doesNotThrow(()=>verify('',[{visibleCharacterIds:['b']},{visibleCharacterIds:['a']}]));
});
