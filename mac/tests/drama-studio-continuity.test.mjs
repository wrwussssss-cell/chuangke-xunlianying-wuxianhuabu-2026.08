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
    const initial = {id:'p',style:'真人写实',ratio:'9:16',episodes:[{id:'ep',confirmed:true,segments}],assets:[asset]};
    const calls = [],layouts = [],verified = [],videos = [];
    const window = {prompt:()=> '修改镜头'};
    runInNewContext(engine,{window});
    const vp = window.DramaEngine.videoPrompt;
    const compose = async input=>{
        calls.push(input);
        const id = (input.segment || input.target).id;
        return options.compose ? options.compose(input) : {prompt:'新稿'+id,endState:'开门'+id,
            storyboard:{endState:'开门'+id,shots:[{action:'开门'+id}]}};
    };
    vp.composeSegmentVideoPrompt = vp.reviseDramaTarget = compose;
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
        return {writePrompt,reviseActiveSegment,withAsset,withSegment,segmentReferenceBindings,restoreVersionPrompt,
            rewriteSegmentStructure,runPipelinedVideos,runFullAutoPromptsOnly,healWipedPromptsFromAdoptedOutput,
            edit:()=>{promptEditing=activeSegment;saveSegmentPrompt();},
            project:()=>project,asset:()=>project.assets[0],ep:()=>project.episodes[0],seg:()=>selectedSegment()};
        })();
    `),{window,initial,location:{hash:''},document:{getElementById:id=>fields[id] || {value:''}},confirm:()=>true,verified,videos});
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
    assertReset(j.rewriteSegmentStructure(j.seg(),{source:'新边界'}));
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

test('本段编排疑问随分镜保存，重写替换，手改后清除',async()=>{
    const h=harness([part('a')],{compose:()=>({prompt:'新稿',storyboard:{endState:'人停住'},
        questions:['图文冲突','图文冲突','',null]})});
    await h.writePrompt();
    assert.deepEqual([...h.seg().storyboardData.checks],['图文冲突']);
    h.edit();
    assert.equal(h.seg().storyboardData,null);
});
