import {sceneReply,printed} from './helpers/scene-reply.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=file=>readFileSync(new URL('../static/'+file,import.meta.url),'utf8');
function engine(){
    const window={};
    for(const file of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-video-prompt']){
        runInNewContext(read('js/drama-engine/'+file+'.js'),{window});
    }
    window.DramaEngine.skillLoader=path=>read('drama-skills/'+path);
    return window.DramaEngine;
}
const roundTrip=value=>JSON.parse(JSON.stringify(value));

test('3.0.9 改编保持 scenes 顺序，原文定位独立保留完整上下文',async()=>{
    const e=engine();
    const question='现在还能赶上最后一班车吗？',answer='你这张票已经过期了啊。';
    const lines=['阿杰：'+question,'李叔：'+answer];
    const first='阿杰问：“'+question+'”',last='李叔回答：“'+answer+'”';
    for(const separator of ['','\n','\r\n'])for(const reverse of [false,true]){
        const originalSource=first+separator+last;
        const episode={id:'ep',originalSource};
        const request=[];
        const result=await e.script.adaptEpisodeScript({episode,project:{episodes:[episode]},kind:'小说',
            llm:async(_,input)=>{
                request.push(input);
                const text=reverse && request.length===1 ? lines.slice().reverse() : lines;
                return sceneReply('1-1、售票处 夜 内\n人物：阿杰、李叔\n'+text.join('\n'));
            }});
        assert.equal(request.length,1);
        assert.ok(result.script.endsWith((reverse ? [...lines].reverse() : lines).join('\n\n')));
        const trace=e.script.traceOriginalSource(episode,{source:lines[0]});
        assert.equal(trace.originalSourceText,separator?first:originalSource);
    }
});

const character={id:'c',name:'白林',kind:'character',voice:'平和男声',description:'穿灰色衬衫'};
const scene={id:'room',name:'档案室',kind:'scene',description:'墙边是一排铁柜'};
const assetIds=['c','room'];
const quote='今天不会再有人来了。',action='白林把信封放进抽屉。';
const speak='白林：'+quote,move='△'+action;
function context(flip,inline=false){
    const assets=[character,scene].map(a=>({...a,...(inline && {referenceMode:'text'})}));
    const references=assets.map((a,i)=>({...a,definition:a.description,mode:inline?'text':'image',
        subject:inline?null:i+1,...(inline && {inlineText:true})}));
    const segment={id:'s',sceneId:'room',source:move+'\n\n'+speak,seconds:8,assets:assetIds,
        dialogue:[{speaker:'白林',text:quote}],startLine:3,
        plannedBeats:[move,speak].map(sourceText=>({sourceText,assetIds}))};
    const adaptedScript=['1-1、档案室 夜 内','人物：白林',move,speak,'△白林关上台灯。'].join('\r\n');
    const originalSource=flip?'“'+quote+'”'+action:action+'“'+quote+'”';
    const episode={id:'ep',originalSource,adaptedScript,segments:[segment]};
    return {segment,episode,references,project:{episodes:[episode],assets},cameraDirection:true};
}
function capture(e,history,flip){
    const rules=e.skills.RUNTIME_RULES;
    return async(system,input)=>{
        const data=JSON.parse(input.slice(input.indexOf('{')));
        const kind=system===rules.CAMERA_PLAN?'plan':system===rules.CAMERA_REVIEW?'review':'write';
        history.push([kind,data]);
        if(kind==='plan')return {segments:[{id:'s',shots:[{event:'侧拍'}]} ]};
        const speech={action:'白林开口。音效：风声。',dialogue:[{characterId:'c',text:quote,voiceover:false}]};
        const motion={action:action+'音效：木响。',dialogue:[]};
        const shots=flip?[speech,motion]:[motion,speech];
        if(kind==='review')return {segments:[{id:'s',edits:[{shot:1,action:'近景，'+shots[0].action}]}]};
        return {segments:[{id:'s',storyboard:{characterIds:['c'],sceneId:'room',
            blocking:'白林坐在书桌前。',endState:'白林停下。',shots}}]};
    };
}

test('正式编排与存取后的续审使用同一时序，废弃错位节拍，保留原始剧本、对白和图片选项',async()=>{
    for(const flip of [false,true])for(const legacy of [false,true])for(const inline of [false,true]){
        const e=engine(),ctx=context(flip,inline),history=[];
        if(legacy){
            ctx.episode.division={beats:{s:ctx.segment.plannedBeats}};
            delete ctx.segment.plannedBeats;
            ctx.segment.startLine=88;
        }
        ctx.segment.source=ctx.segment.source.replace(speak,'白林内心声：'+quote);
        ctx.segment.dialogue[0].mode='inner';
        ctx.episode.adaptedScript=ctx.episode.adaptedScript.replace(speak,'白林内心声：'+quote);
        const before=JSON.stringify(ctx.project);
        const llm=capture(e,history,flip);
        const cameraBatch=e.videoPrompt.createCameraBatch({...ctx,llm,segments:[ctx.segment]});
        const draft=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,llm,cameraBatch});
        assert.ok(draft.cameraPending);
        const [project,copy]=roundTrip([ctx.project,draft]);
        const episode=project.episodes[0],segment=episode.segments[0];
        const restored={...ctx,project,episode,segment,llm};
        const resumed=e.videoPrompt.createCameraBatch({...restored,segments:[segment]});
        let result;
        assert.ok(resumed.resume(restored,copy.cameraPlan,copy,r=>{result=r}));
        await resumed.flush();
        assert.equal(result.cameraReviewStatus,'reviewed');
        assert.match(result.prompt,/近景/u);
        assert.equal(before,JSON.stringify(ctx.project));
        assert.equal(before,JSON.stringify(project));
        assert.deepEqual(history.map(([kind])=>kind),['plan','write','review']);
        for(const [kind,data] of history){
            const row=data.segments[0];
            assert.equal(row.sourceText,segment.source);
            assert.equal(data.episodeScript,undefined);
            assert.equal(data.direction,undefined);
            if(kind==='write'){
                assert.equal(data.episodes[0].script,episode.adaptedScript);
                assert.deepEqual(data.plannedBeats,{});
                assert.equal(data.requiredDialogue.s[0].voiceover,true);
                assert.equal(data.cameraPlan[0].shots[0].event,'侧拍');
            } else {
                assert.equal(row.dialogue[0].voiceover,true);
                assert.equal(row.originalSourceText,kind==='review' ? segment.source : undefined);
            }
        }
        if(inline){
            assert.doesNotMatch(result.prompt,/<Subject|\(S\d+\)|<Picture/u);
            assert.match(result.prompt,/\[Shot 1\][\s\S]*穿灰色衬衫[\s\S]*墙边是一排铁柜/u);
            assert.match(result.prompt,/白林（声源在画外，平和男声）：“今天不会再有人来了。”/u);
        }else assert.match(result.prompt,/<Subject 1> \(S1\) says in an off-screen voiceover:/u);
    }
});

test('纯动作不请求预案，前段尾文与本集已采用稿顺序一致',async()=>{
    const e=engine(),ctx=context(true);
    const next={id:'end',source:'△白林关上台灯。',assets:assetIds,seconds:5,sceneId:'room'};
    ctx.episode.segments.push(next);
    const before=JSON.stringify(ctx.project);
    let sent;
    const llm=async(_,input)=>{
        sent=JSON.parse(input.slice(input.indexOf('{')));
        return {segments:[{id:'end',storyboard:{sceneId:'room',characterIds:['c'],blocking:'白林站在灯旁。',
            shots:[{action:'白林关上台灯。',dialogue:[]}]}}]};
    };
    const batch=e.videoPrompt.createCameraBatch({...ctx,segments:[next],llm});
    assert.equal(await batch.plan({...ctx,segment:next}),null);
    await e.videoPrompt.composeSegmentVideoPrompt({...ctx,segment:next,llm,cameraBatch:batch});
    for(const text of [sent.episodes[0].script,sent.precedingSceneText.end,sent.neighbours.end.previous.sourceTail]){
        assert.ok(text.includes(speak) && text.includes(move) && text.indexOf(speak)>text.indexOf(move));
    }
    assert.equal(before,JSON.stringify(ctx.project));
});

test('仅闻其声的文字角色在审镜重编后仍用原声源，出现的场景照片保持第一号',async()=>{
    const e=engine(),ctx=context(false,true),rules=e.skills.RUNTIME_RULES;
    const {segment,episode,project,references}=ctx;
    project.assets[1]={...scene};
    references[1]={...scene,subject:1,mode:'image',picture:1,version:'v'};
    segment.source='白林（画外音）：'+quote;
    segment.dialogue[0].voiceover=true;
    segment.dialogue[0].mode='voiceover';
    episode.adaptedScript=segment.source;
    episode.originalSource=segment.source;
    const llm=async(system,input)=>{
        const data=JSON.parse(input.slice(input.indexOf('{')));
        if(system===rules.CAMERA_PLAN)return {segments:[{id:'s',shots:[{event:'看向房门'}]}]};
        if(system===rules.CAMERA_REVIEW){
            assert.equal(data.segments[0].pictureAssetIds,undefined);
            assert.equal(data.segments[0].storyboard.shots[0].dialogue[0].voiceover,true);
            return {segments:[{id:'s',edits:[{shot:1,action:'门锁特写。音效：风声。'}]}]};
        }
        return {segments:[{id:'s',storyboard:{sceneId:'room',characterIds:['c'],voiceOnlyCharacterIds:['c'],
            blocking:'档案室里没有人。',endState:'门仍关着。',shots:[
                {action:'房门紧闭。音效：风声。',visibleCharacterIds:[],dialogue:[{characterId:'c',text:quote,voiceover:true}]},
                {action:'桌上的灯暗了。音效：风声。',visibleCharacterIds:[],dialogue:[]}]}}]};
    };
    const result=await e.videoPrompt.composeSegmentVideoPrompt({...ctx,llm});
    assert.equal(result.cameraReviewStatus,'reviewed',JSON.stringify(result.questions));
    assert.match(result.prompt,/<Subject 1>是档案室场景。/u);
    assert.match(result.prompt,/门锁特写。[\s\S]*白林（声源在画外，平和男声）：“今天不会再有人来了。”\n音效/u);
    assert.doesNotMatch(result.prompt,/灰色衬衫|Subject\s*2|<d>/u);
    assert.deepEqual(Array.from(result.storyboard.voiceOnlyCharacterIds),['c']);
});

test('文字角色和道具仅写到实际镜头，混合发声逐字校验，图片与待出图仍连续编号',()=>{
    const vp=engine().videoPrompt;
    const assets=[character,{id:'extra',kind:'character',name:'陈悦',description:'披黑色雨衣'},
        {id:'sound',kind:'character',name:'前台',description:'穿红色制服',voice:'低沉女声'},scene,
        {id:'hall',kind:'scene',name:'走廊',description:'墙角有盆栽'},
        {id:'prop',kind:'prop',name:'文件夹',description:'棕色硬纸封面'}]
        .map(a=>({...a,referenceMode:'text'}));
    assets.push({id:'other',name:'助理',kind:'character',description:'白衣'},
        {id:'photo',name:'工作证',kind:'prop',referenceMode:'text'});
    const segment={sceneId:'room',assets:assets.map(a=>a.id),versions:{photo:'fixed'}};
    const references=assets.map(a=>({...a,definition:a.description,
        ...(a.id==='photo'?{subject:2,mode:'image',picture:1,version:'fixed'}:
        a.id==='other'?{subject:1,mode:'text'}:{subject:null,mode:'text',inlineText:true})}));
    const dialogue=[{speaker:'白林',text:'还要等吗？'},{speaker:'助理',text:'我去看看。'},
        {speaker:'前台',text:'别出门。',voiceover:true}];
    const mappedDialogue=vp.mapDialogueToSubjects(dialogue,references,assets);
    const storyboard={sceneId:'room',characterIds:['c','extra','other','sound'],propIds:['prop','photo'],
        blocking:'白林站在书桌边。',endState:'白林转身。',shots:[
            {action:'白林望向助理。音效：风声。',visibleCharacterIds:['c','other'],dialogue:mappedDialogue.slice(0,2)},
            {action:'陈悦打开文件夹，拿出工作证。音效：纸声。',sceneId:'hall',visibleCharacterIds:['extra'],dialogue:mappedDialogue.slice(2)},
            {action:'白林转身。',visibleCharacterIds:['c'],dialogue:[]}]};
    const input={segment,references,storyboard,mappedDialogue,projectAssets:assets};
    const compiled=vp.compileSegmentPrompt(input);
    const check=prompt=>vp.validateCompiledPrompt({...input,compiled:{...compiled,prompt}}).ok;
    assert.ok(check(compiled.prompt));
    assert.deepEqual(Array.from(compiled.compiledRefs.filter(r=>r.subject),r=>[r.id,r.subject]),[['other',1],['photo',2]]);
    assert.ok(compiled.compiledRefs.find(r=>r.id==='sound').voiceOnlyInSegment);
    assert.doesNotMatch(compiled.header,/白林|档案室|陈悦|走廊|文件夹|前台/u);
    const [,first,second,last]=compiled.prompt.split(/\[Shot \d+\]/u);
    assert.doesNotMatch(first,/披黑色雨衣|棕色硬纸封面|墙角有盆栽/u);
    assert.match(first,/白林（声源在画面中，平和男声）：“还要等吗？”[\s\S]*<Subject 1> \(S1\) says:/u);
    for(const fact of ['披黑色雨衣','棕色硬纸封面','墙角有盆栽','前台（声源在画外，低沉女声）：“别出门。”'])assert.ok(second.includes(fact));
    assert.match(last,/画面切回档案室/u);
    assert.doesNotMatch(compiled.prompt,/红色制服|Subject null|Subject 3/u);
    for(const [from,to] of [['还要等吗','不等了'],['前台（','陈悦（'],['声源在画外','声源在画面中']]){
        assert.equal(check(compiled.prompt.replace(from,to)),false);
    }
});
