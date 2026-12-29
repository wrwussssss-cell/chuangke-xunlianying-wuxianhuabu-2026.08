import {sceneReply,printed} from './helpers/scene-reply.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=name=>readFileSync(new URL('../static/'+name,import.meta.url),'utf8');
const window={};
for (const file of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-video-prompt']) {
    runInNewContext(read('js/drama-engine/'+file+'.js'),{window});
}
const engine=window.DramaEngine;
engine.skillLoader=path=>read('drama-skills/'+path);
const rules=engine.skills.RUNTIME_RULES;
test('整理引用原文逐字校验，人物与声道取 scenes，不从原文回填',async()=>{
    const source='1-1、车站候车厅 早 内\n人物：阿林\n△阿林朝窗外看去，攥紧手里的车票。\n**孟雨（台外，画外音）**　等我！\n阿林：好，我就在这儿。';
    const script='1-1、车站候车厅 早 内\n人物：阿林、孟雨\n△阿林朝窗外看去，攥紧手里的车票。\n孟雨：等我！\n阿林：好，我就在这儿。';
    let count=0;
    const result=await engine.script.adaptEpisodeScript({kind:'剧本',episode:{id:'ep',originalSource:source},
        llm:async()=>{count++;return sceneReply(script);}});
    assert.equal(count,1);
    assert.equal(result.script,printed(script));
    assert.deepEqual(Array.from(engine.script.parseScriptLines(result.script).filter(l=>l.speaker),l=>l.mode),['spoken','spoken']);
    assert.throws(()=>engine.script.convertEpisodeReply(sceneReply(script.replace('等我！','等你！')),source,1,'script'),/找不到|原文/u);
    const replies=[
        {segments:[{startLine:1,endLine:5,assetIds:['A03','A01','A02']}]},
        {bindings:[{segmentId:'now',primarySceneId:'r',characterIds:['a'],sceneIds:[],propIds:[]}]},
    ];
    const episode={id:'ep',segments:[]};
    const plan=await engine.plan.planEpisodeAndAssets({episode,scriptText:result.script,uid:()=>'now',
        project:{episodes:[episode],assets:assets.slice(0,3)},assetsBeforeReading:[],llm:async()=>replies.shift()});
    assert.equal(replies.length,0);
    assert.equal(plan.segments[0].dialogue[0].mode,'spoken');
    assert.equal(plan.segments[0].dialogue[0].characterId,undefined);
    assert.equal(plan.segments[0].assets.includes('b'),true);
    assert.deepEqual(Array.from(plan.assets,a=>a.id),['a','b','r']);
});

test('同一人同一句的声源只在源稿解析时识别，保留实际出镜与内心、电话、画外的区别',()=>{
    const source=[
        '1-1、候车厅 日 内','人物：孟雨','△孟雨手里攥着车票，匆忙地跑到站台边。',
        '孟雨（VO）：等我！','孟雨：等我！','孟雨（内心）：还能赶上吗？','孟雨OS：我得快点！',
        '1-2、站台 日 外','人物：阿林','△阿林站在站台边向远方挥手。','孟雨（电话）：快进站了！','阿林：等我！',
    ].join('\n');
    const script=source.replace(/（VO）|（内心）|OS|（电话）/gu,'').replace('人物：阿林','人物：阿林、孟雨');
    const result=engine.script.convertEpisodeReply(sceneReply(script),source,1,'script');
    assert.equal(result.script,printed(script));
    const rows=engine.script.parseScriptLines(source);
    assert.deepEqual(Array.from(rows.filter(l=>l.kind==='cast'),l=>l.text),['人物：孟雨','人物：阿林']);
    assert.deepEqual(Array.from(rows.filter(l=>l.speaker),l=>[l.speaker,l.mode]),[
        ['孟雨','voiceover'],['孟雨','spoken'],['孟雨','inner'],['孟雨','inner'],['孟雨','phone'],['阿林','spoken']]);
    assert.equal(engine.script.parseScriptLines('Boss：可以。')[0].mode,'spoken');
});

test('整理不根据动作猜测角色是否在场，保留回包明示的人物和台词',()=>{
    const scene='1-1、车站 日 外\n△列车从雨中驶过，远方的站台空空荡荡。';
    for (const action of ['', '△孟雨站在车窗边。']) {
        const source=[scene.split('\n')[0],'人物：孟雨',scene.split('\n')[1],action,'孟雨（画外）：下一站就到了。'].filter(Boolean).join('\n');
        const script=source.replace('（画外）','');
        const result=engine.script.convertEpisodeReply(sceneReply(script),source,1,'script');
        assert.equal(result.script.includes('人物：孟雨'),true);
        assert.equal(result.script,printed(script));
    }
});
const assets=[
    {id:'a',kind:'character',name:'阿林',englishName:'A Lin',voice:'沉稳男声'},
    {id:'b',kind:'character',name:'孟雨',englishName:'Meng Yu',voice:'温和女声'},
    {id:'r',kind:'scene',name:'车站候车厅'},
    {id:'s',kind:'scene',name:'站台'},
    {id:'p',kind:'prop',name:'车票'},
];
const shot=(action,visibleCharacterIds=['a','b'])=>({action,visibleCharacterIds,sceneId:'r',dialogue:[]});
const prior=(id,visible,endState)=>({id,sceneId:'r',source:'△两人在等车。',storyboardData:{
    sceneId:'r',sceneAxis:'主机位在检票口内朝外。',shots:[shot('近景，两人等车。',visible)],endState}});
async function run({previous=[],dialogue=[],draft,review={edits:[]},sceneId='r'}={}) {
    const ids=['a','b',sceneId];
    const segment={id:'now',title:'进站',sceneId,assets:ids,seconds:7,dialogue,
        source:'△阿林和孟雨同时看向前方。\n'+dialogue.map(d=>d.speaker+(d.voiceover?'（画外音）':'')+'：'+d.text).join('\n')};
    const episode={id:'ep',segments:[...previous,segment]};
    const references=ids.map((id,i)=>({...assets.find(a=>a.id===id),subject:i+1,version:'new'}));
    const project={assets,episodes:[episode]};
    const inputs=[];
    const llm=async(system,user)=>{
        if(inputs.length===3){
            assert.equal(system,rules.CAMERA_REVIEW);
            assert.match(user,/edits/);
            inputs.push({retry:true});
            return {segments:[{id:'now',...review}]};
        }
        const data=JSON.parse(user.slice(user.indexOf('{')));
        const writing=system!==rules.CAMERA_PLAN && system!==rules.CAMERA_REVIEW;
        inputs.push(writing?{neighbours:data.neighbours.now,soundLines:data.requiredSoundLines.now,segments:data.segments}:data.segments[0]);
        if (system===rules.CAMERA_PLAN) return {segments:[{id:'now',shots:[{event:'两人抬头。'},{event:'两人点头。'}]}]};
        if (system===rules.CAMERA_REVIEW) return {segments:[{id:'now',...review}]};
        return {storyboard:{sceneId,characterIds:['a','b'],propIds:[],blocking:'两人在检票口等候。',
            endState:'两人已停下。',shots:[
                {...shot(draft || '中景，阿林和孟雨抬头。音效：风声。'),sceneId},
                {...shot('近景，阿林和孟雨点头。音效：风声。'),sceneId},
            ]}};
    };
    const result=await engine.videoPrompt.composeSegmentVideoPrompt({episode,segment,references,project,llm,cameraDirection:true});
    assert.equal(inputs.length,dialogue.some(d=>d.voiceover)?(review.recut ? 4 : 3):1);
    return {result,inputs};
}

test('剧本画外标记贯穿三个阶段，复核换人或换词时恢复首稿原声，采纳视觉改进',async()=>{
    const dialogue=[{speaker:'乘客甲',text:'请稍等！',voiceover:true,mode:'voiceover'}];
    const draft='中景，阿林和孟雨转头。乘客甲（声源在画面中或画外，低沉男声）：“请稍等！”音效：风声。';
    const improved='近景，阿林和孟雨抬头。乘客甲（画外，低沉男声）：“请稍等！”音效：风声。';
    const oldLabel=improved.replace('（画外，','（声源在画面中或画外，');
    for(const action of [improved,oldLabel,improved.replace('甲','乙'),improved.replace('请稍等','快走')]) {
        const review={edits:[{shot:1,action}],handoff:{positions:'仍在检票口'}};
        const {result,inputs}=await run({dialogue,draft,review});
        for(const row of inputs) assert.match(row.soundLines[0].voice,/乘客甲（画外，/u);
        assert.match(inputs[2].storyboard.shots[0].action,/乘客甲（画外，低沉男声）/u);
        assert.doesNotMatch(result.prompt,/乘客乙|快走|声源在画面中或画外/u);
        assert.equal(result.compiledRefs.some(x=>x.name==='乘客甲'),false);
        assert.equal(result.storyboard.shots[0].action,improved);
        assert.equal(result.cameraReviewStatus,'reviewed');
        assert.equal(result.storyboard.handoff,undefined);
        assert.equal(result.prompt.split('请稍等！').length,2);
    }
});

test('不使用 recut 改写整段音轨，非法复核只重试一次',async()=>{
    const dialogue=[{speaker:'乘客甲',text:'请稍等！',voiceover:true,mode:'voiceover'}];
    const draft='中景，阿林和孟雨转头。乘客甲（画外，低沉男声）：“请稍等！”音效：风声。';
    const review={recut:[shot(draft.replace('甲','乙')),shot('全景，阿林和孟雨转身。音效：风声。')]};
    const {result,inputs}=await run({dialogue,draft,review});
    assert.equal(inputs.length,4);
    assert.equal(result.cameraReviewStatus,'retained');
    assert.match(result.prompt,/乘客甲（画外，低沉男声）/u);
    assert.doesNotMatch(result.prompt,/乘客乙|阿林和孟雨转身/u);
});

test('同景仅一人离画，只送前段末镜和有效分镜，不传更早的物件或人物历史',async()=>{
    for(const kind of ['hidden','departed','archived','newPhoto','newSet']){
        const earlier=prior('earlier',['a','b'],'孟雨仍穿雨衣，持伞。');
        earlier.presence={presentPropIds:['p']};
        const prev=prior('prev',['a'],'镜头落在阿林的脸上。');
        prev.presence={presentPropIds:[],presentCharacterIds:['a','b']};
        if(kind==='departed')prev.presence={departedCharacterIds:['b'],removedPropIds:['p']};
        if(kind==='archived')earlier.archived=true;
        if(kind==='newPhoto' || kind==='newSet')earlier.promptPictures=[{asset:kind==='newPhoto'?'b':'r',version:'old'}];
        const {result,inputs}=await run({previous:[earlier,prev]});
        for (const {neighbours:n} of inputs) {
            assert.deepEqual(n.previous,{lastShot:prev.storyboardData.shots.at(-1).action,sourceTail:prev.source});
            assert.equal(n.lastSeen,undefined);
            assert.equal(n.priorProps,undefined);
            assert.deepEqual(inputs[0].segments.map(s=>s.id),['prev','now']);
            assert.equal(inputs[0].segments[0].storyboard.endState,undefined);
        }
        assert.doesNotMatch(result.prompt,/车票|雨衣|持伞/u);
    }
});

test('换景延续同一组人时只传前段可见名单，单人镜头不假定二人同框方向',async()=>{
    for (const shared of [false,true]) {
        const prev=prior('prev',shared?['a','b']:['a'],'两人停在检票口。');
        const {result,inputs}=await run({previous:[prev],sceneId:'s'});
        for(const {neighbours:n} of inputs) {
            assert.equal(n.previousView,undefined);
            assert.deepEqual(inputs[0].segments[0].storyboard.shots[0].visibleCharacterIds,shared?['a','b']:['a']);
            assert.equal(n.lastSeen,undefined);
        }
        assert.doesNotMatch(result.prompt,/检票口内朝外/u);
    }
});

test('声源位置说明可在画外标记之前，审核仍核对说话者与原句并只落一次',async()=>{
    const dialogue=[{speaker:'乘客甲',text:'请稍等！',voiceover:true,mode:'voiceover'}];
    const draft='中景，阿林和孟雨转头。乘客甲（画外，低沉男声）：“请稍等！”音效：风声。';
    const action='近景，阿林和孟雨抬头。乘客甲（侧后方画外，低声说话）：“请稍等！”音效：风声。';
    for(const edit of [action,action.replace('甲','乙'),action.replace('请稍等','请进')]){
        const {result}=await run({dialogue,draft,review:{edits:[{shot:1,action:edit}],handoff:{positions:'仍在检票口'}}});
        assert.equal(result.prompt.split('请稍等！').length,2);
        assert.equal(result.cameraReviewStatus,'reviewed');
        assert.match(result.storyboard.shots[0].action,/近景，阿林和孟雨抬头/);
        assert.doesNotMatch(result.prompt,/乘客乙|请进|侧后方画外/);
    }
});
