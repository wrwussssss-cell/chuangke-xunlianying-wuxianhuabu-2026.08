import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/js/'+file,import.meta.url),'utf8');
const studio = read('drama-studio.js');
const camera = read('drama-engine/aifisher-core.js')+'\n'+read('drama-engine/engine-video-prompt.js');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
assert.match(studio,entry);

// Keep the production dispatcher, camera batch, resume path, validation and save callbacks.
// Mock the model and persistence so these tests never contact providers or open real projects.
function session(count = 1){
    const calls = [];
    const hooks = {};
    const api = runInNewContext(camera+'\n'+studio.replace(entry,`
        project = {
            id:'test',style:'真人写实',ratio:'9:16',
            assets:[{id:'ref',kind:'scene',name:'走廊',adopted:'v1',versions:[
                {id:'v1',url:'/output/scene.png',sourceKind:'generated',style:'真人写实',photoLayout:'左端是门'},
            ]}],
            episodes:[{id:'ep',confirmed:true,segments:Array.from({length:count},(_,i)=>({
                id:'p'+i,source:'△群聊文字：测试',title:'段落'+i,seconds:8,assets:['ref'],
                sceneId:'ref',outputs:[],prompt:'',dialogue:[],
            }))}],
        };
        config = {video:{providerKind:'tela',modelId:'tela-ref2va-int8'}};
        autoWorking = true;
        autoActivity = {};
        commit = next => { project = next; };
        message = () => {};
        syncProjectBibleWorkspace = async () => {};
        videoPromptOptions = () => ({planner:'offline'});
        verifySegmentReferenceImages = async () => hooks.verify?.();
        const ep = () => project.episodes[0];
        const first = () => ep().segments[0];
        const request = cameraRequest('ep',true);
        window.DramaEngine.skills = {
            normalizeGenreMode:()=> 'drama',getVideoPromptInstructions:async()=> 'offline',
            RUNTIME_RULES:{CAMERA_PLAN:'plan',CAMERA_REVIEW:'review',
                VIDEO_STORYBOARD_RUNTIME:'draft',REBOARD_CONTRACT:'offline'},
        };
        llm = async (system,input) => {
            const payload = input && JSON.parse(input.slice(input.indexOf('{')));
            const phase = system.split('\\n')[0];
            const kind = phase==='draft' ? 'draft'+payload.requestedSegmentIds[0] : phase;
            calls.push(kind);
            hooks[kind]?.();
            if(phase==='draft') return {characters:[],questions:[],segments:payload.requestedSegmentIds.map(id=>({id,storyboard:{
                characterIds:[],voiceOnlyCharacterIds:[],sceneId:'ref',propIds:[],blocking:'走廊左端是门。',
                shots:[{action:'走廊全景，门打开。音效：门响。',visibleCharacterIds:[],dialogue:[]}],
            }}))};
            return {segments:payload.segments.map(({id})=>kind === 'plan'
                ? {id,shots:[{visible:'走廊',event:'门打开',sound:'门响'}]}
                : {id,edits:[{shot:1,action:'门锁特写，门打开。音效：门响。'}]})};
        };
        return {
            run:()=>runFullAutoPromptsOnly('ep','测试',hooks.progress || (()=>{})),
            pipeline:()=>{
                generateVideo=async segment=>calls.push('video'+segment.id);
                requireAssets=()=>{};
                return runPipelinedVideos(ep().segments,{episodeId:'ep',label:'测试'});
            },
            pause(){pauseBatch=true;},
            resume(){pauseBatch=false;autoActivity={};},
            request,
            first,
            episode:ep,
            slim:()=>slimProjectForLocalCache(project).episodes[0].segments[0],
            segmentBasis,basisMatchesSegment,withAsset,outputChanged,promptWorkPending,
            reset:withoutContinuity,
            rewrite:segment=>rewriteSegmentStructure(segment,{source:'更新后的正文'}),
            project:()=>project,
            change(changes){ep().segments[0] = {...first(),...changes};},
            edit(){promptEditing=first().id;},
            replaceActivity(){autoActivity={};},
            replaceRef(){project.assets[0].versions[0].url='/output/replaced.png';},
        };
    })();`),{
        calls,hooks,count,window:{},location:{hash:'',hostname:'localhost'},
        document:{getElementById:()=>({value:''})},localStorage:{getItem:()=>null},URLSearchParams,
    });
    return {...api,calls,hooks};
}

test('提示词首稿和导演进度都使用当前实际工作段号，逐段审完再写下一段',async()=>{
    const h=session(3);
    const recorded=[];
    h.hooks.progress=(detail,phase,location)=>{
        assert.equal(location.currentEpisodeId,'ep');
        assert.equal(location.phase,phase);
        assert.equal(location.detail,detail);
        recorded.push(location.currentSegmentId);
    };
    assert.equal((await h.run()).length,0);
    assert.deepEqual(recorded,['p0','p0','p1','p1','p2','p2']);
    assert.deepEqual(h.calls,['plan','draftp0','review','plan','draftp1','review','plan','draftp2','review']);
});

test('暂停时保存完整首稿，继续只做待核对步骤，不重写该段', async()=>{
    const h=session();
    h.hooks.draftp0=h.pause;
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.calls,['plan','draftp0']);
    assert.match(h.first().prompt,/走廊全景，门打开。/u);
    assert.equal(h.first().cameraReviewPending.plan.shots[0].event,'门打开');
    assert.equal(h.first().cameraReviewPending.studioFormat,true);
    assert.equal(h.first().needsReview,true);
    assert.equal(h.first().cameraReviewPending.rawBoard.shots[0].action,h.first().storyboardData.shots[0].action);
    h.resume();
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.calls,['plan','draftp0','review']);
    assert.equal(h.first().cameraReviewPending,undefined);
    assert.equal(h.first().cameraReviewStatus,'reviewed');
    assert.match(h.first().prompt,/门锁特写，门打开。/u);
    assert.equal(h.first().needsReview,false);
    assert.equal(h.first().promptFormat,'high-drama-v1');
    assert.doesNotMatch(h.first().prompt,/走廊全景/u);
});

test('在途导演核对返回完整结果后保存当前段，暂停不派发下一段，恢复不重复已审段', async()=>{
    const h=session(9);
    h.hooks.review=h.pause;
    assert.equal((await h.run()).length,0);
    assert.deepEqual(h.calls,['plan','draftp0','review']);
    assert.equal(h.first().cameraReviewStatus,'reviewed');
    assert.match(h.first().prompt,/门锁特写，门打开。/u);
    assert.ok(h.first().prompt && !h.first().cameraReviewPending);
    assert.ok(h.episode().segments.slice(1).every(s=>!s.prompt && !s.cameraReviewPending));
    delete h.hooks.review;
    h.resume();
    assert.equal((await h.run()).length,0);
    assert.equal(h.calls.filter(k=>k==='draftp0').length,1);
    assert.equal(h.calls.filter(k=>k==='review').length,9);
    assert.equal(h.episode().segments.filter(s=>s.cameraReviewStatus==='reviewed' && s.prompt.includes('门锁特写')).length,9);
    assert.ok(h.episode().segments.every(s=>s.prompt && !s.cameraReviewPending));
});

test('识图、镜头规划或首稿阶段暂停后不再启动新请求', async()=>{
    for(const [phase,calls] of [['verify',[]],['plan',['plan']],['draftp0',['plan','draftp0']]]){
        const h=session(2);
        h.hooks[phase]=h.pause;
        await h.run();
        assert.deepEqual(h.calls,calls);
        assert.equal(h.episode().segments[1].prompt,'');
        if(phase!=='draftp0') assert.equal(h.first().prompt,'');
    }
});

test('强制中止不保存不完整首稿，导演核对中止后保留待核对标记', async()=>{
    for(const phase of ['draftp0','review']){
        const h=session();
        h.hooks[phase]=()=>{
            h.pause();
            throw Object.assign(new Error('请求已中止'),{planStopped:true});
        };
        await h.run();
        if(phase==='review') assert.ok(h.first().cameraReviewPending);
        else assert.equal(h.first().prompt,'');
        assert.equal(h.project().questions,undefined);
    }
});

test('服务器错误及非手动暂停的超时保持原始异常',async()=>{
    for(const pause of [false,true]){
        const h=session();
        const error=Object.assign(new Error('服务端错误'),pause?{status:503}:{planStopped:true});
        h.hooks.draftp0=()=>{ if(pause) h.pause(); throw error; };
        await assert.rejects(h.request('draftp0'),err=>err===error);
    }
});

test('暂停期间段落、图片、编辑状态、视频任务或自动批次变化，首稿和导演结果均不覆盖',async()=>{
    for(const phase of ['draftp0','review']){
        for(const change of [
            h=>h.change({seconds:9}), h=>h.change({source:'新内容'}),
            h=>{h.first().prompt='用户修改';}, h=>h.replaceRef(), h=>h.edit(),
            h=>h.change({requestKey:'other'}), h=>h.change({archived:true}),
            h=>{h.episode().confirmed=false;}, h=>h.replaceActivity(),
            h=>{h.project().id='other';},
        ]){
            const h=session();
            h.hooks[phase]=()=>{h.pause();change(h);};
            await h.run();
            if(phase==='review') assert.ok(h.first().cameraReviewPending);
            else assert.ok(!h.first().prompt || h.first().prompt==='用户修改');
            assert.equal(h.project().questions,undefined);
        }
    }
});

test('完整视频流水线在首稿回填时暂停，恢复先核对该稿再提交视频',async()=>{
    const h=session();
    h.hooks.draftp0=h.pause;
    assert.deepEqual(Array.from((await h.pipeline()).failures,f=>f.error.message),[]);
    assert.deepEqual(h.calls,['plan','draftp0']);
    assert.ok(h.first().cameraReviewPending);
    h.resume();
    assert.deepEqual(Array.from((await h.pipeline()).failures,f=>f.error.message),[]);
    assert.deepEqual(h.calls,['plan','draftp0','review','videop0']);
    assert.equal(h.first().cameraReviewPending,undefined);
});

test('浏览器精简缓存保留已审交接信息和最后场景，待审首稿完整保留，改稿或重编清理旧交接',async()=>{
    const h=session();
    const board={handoff:{position:'门边'},sceneId:'room',sceneAxis:'机位朝北',blocking:'左侧是门',endState:'人已离开',
        shots:[{action:'开门',sceneId:'door'}],checks:['不传给下一段']};
    h.change({storyboardData:board});
    const slim=JSON.parse(JSON.stringify(h.slim()));
    assert.equal(slim.storyboardData,undefined);
    assert.deepEqual(slim.cameraHandoff,{handoff:board.handoff,sceneId:'door',sceneAxis:board.sceneAxis,
        blocking:board.blocking,endState:board.endState});
    assert.equal(h.reset(slim).cameraHandoff,undefined);
    assert.equal(h.rewrite(slim).cameraHandoff,undefined);
    h.change({...slim,storyboardData:undefined});
    assert.deepEqual(JSON.parse(JSON.stringify(h.slim())).cameraHandoff,slim.cameraHandoff);
    h.hooks.draftp0=h.pause;
    assert.equal((await h.run()).length,0);
    assert.ok(h.first().cameraReviewPending);
    assert.equal(h.first().cameraHandoff,undefined);
    assert.equal(h.slim(),h.first());
    assert.equal(h.slim().storyboardData.shots.length,1);
});

test('精简回读仍能区分同框站位、最近表演、空镜和不同场的末镜，不把缺少出镜信息的旧稿改为空镜',()=>{
    const h=session();
    const shot=(action,visibleCharacterIds,sceneId)=>({action,visibleCharacterIds,sceneId,dialogue:['不保存对白']});
    const shots=[shot('甲站左乙站右',['a','b']),shot('甲挥手',['a']),shot('无人背景',[]),shot('外景',[],'out')];
    const slim=()=>JSON.parse(JSON.stringify(h.slim())).cameraHandoff;
    h.change({storyboardData:{sceneId:'ref',shots:shots.slice(0,-1)}});
    assert.deepEqual(slim().shots,shots.slice(0,-1).map(({action,visibleCharacterIds})=>({action,visibleCharacterIds,sceneId:'ref'})));
    h.change({storyboardData:{sceneId:'ref',shots}});
    assert.equal(slim().sceneId,'out');
    assert.equal(slim().shots[0].action,'甲挥手');
    assert.equal(slim().shots[0].sceneId,'ref');
    assert.deepEqual(slim().shots.at(-1).visibleCharacterIds,[]);
    h.change({storyboardData:{sceneId:'ref',shots:[shot('空景',[])]}});
    assert.deepEqual(slim().shots,[{sceneId:'ref',action:'空景',visibleCharacterIds:[]}]);
    h.change({archived:true});
    assert.equal(slim(),undefined);
    h.change({archived:false,storyboardData:{shots:[{action:'未知'}]}});
    assert.equal(slim(),undefined);
});

test('独立声源换图不影响已审稿，改声线、移除或改绑才触发重编，保留原提示词与视频',()=>{
    const h=session();
    const actor={kind:'character',id:'adult',name:'方明',voice:'平和',versions:[]};
    const child={...actor,id:'child',name:'方明（幼年）',characterName:'方明',voice:'稚嫩'};
    h.project().assets.push(actor,child);
    const line={mode:'inner',speaker:'方明',text:'那是我离开村子的第一天。'};
    const bind=characterId=>({voiceSources:[{cue:1,speaker:line.speaker,text:line.text,characterId}]});
    h.change({source:'方明内心声：'+line.text,assets:[],dialogue:[line],prompt:'已保存的首稿',presence:bind('adult')});
    const basis=h.segmentBasis(h.first());
    const saved={id:'v',url:'/output/movie.mp4',snapshot:{basis}};
    h.change({promptBasis:basis,outputs:[saved],cameraHandoff:{endState:'走到村口'}});
    assert.equal(h.basisMatchesSegment(basis,h.first(),[child]),false);
    assert.equal(h.basisMatchesSegment(basis,{...h.first(),presence:bind('child')}),false);
    const newPicture={...actor,versions:[{id:'v2',url:'/output/new.png'}],adopted:'v2',prompt:'成年造型'};
    h.withAsset(newPicture);
    assert.equal(h.promptWorkPending(h.first()),false);
    assert.equal(h.outputChanged(h.first()),false);
    assert.equal(h.first().cameraHandoff.endState,'走到村口');
    h.withAsset({...newPicture,voice:'浑厚'});
    assert.equal(h.promptWorkPending(h.first()),true);
    assert.equal(h.outputChanged(h.first()),true);
    assert.equal(h.first().cameraHandoff,undefined);
    assert.equal(h.first().prompt,'已保存的首稿');
    assert.equal(h.first().outputs[0],saved);
    assert.deepEqual(h.first().assets,[]);
});

test('没有当句有效声源约定的老项目不新增依赖，歧义或错句绑定不触发重编',()=>{
    const h=session();
    const actor={kind:'character',id:'s',name:'旁白甲',voice:'平和',versions:[]};
    h.project().assets.push(actor);
    const line={mode:'inner',speaker:'旁白甲',text:'原句'};
    const source={...line,characterId:'s',cue:1};
    const old=JSON.stringify([h.first().source,h.first().seconds,'9:16','真人写实',[]]);
    h.change({dialogue:[line],assets:[],prompt:'旧稿',promptBasis:old});
    for(const voiceSources of [undefined,[],[source,source],[{...source,text:'过期'}],[{...source,characterId:'unknown'}]]){
        h.change({presence:{voiceSources}});
        assert.equal(h.segmentBasis(h.first()),old);
        assert.equal(h.promptWorkPending(h.first()),false);
    }
});
