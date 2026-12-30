import test from 'node:test';
import assert from 'node:assert/strict';
import {sandbox} from './drama-system-capture.mjs';

test('vw 只读本段正文，区分单人 OS、现场对白、群聊、消息与非人声标签',()=>{
    const {needsCameraPlan}=sandbox().engine.videoPrompt;
    for (const source of ['林青内心声：是我。','林青（OS）：是我。','**林青（旁白）** 是我。',
        '△群聊文字：到了。','△群聊：“有人吗？”“在。”',
        '人物：小晴、阿宁\n△手机上阿宁发来消息：“等我。”',
        '人物：小晴、阿宁\n△小晴收到阿宁发来的短信：“明天见。”']) {
        assert.equal(needsCameraPlan({source}),true,source);
        assert.equal(needsCameraPlan({source,archived:true}),false);
    }
    for (const source of [undefined,'','△林青拿起电话。','字幕（画外音）：夜色降临。','林青：这是他的心声。',
        '△窗外传来旁白。','林青（电话）：喂。','人物：小晴、阿宁\n△阿宁发来的短信只显示文字：“等我。”']) {
        assert.equal(needsCameraPlan({source,dialogue:[{voiceover:true}],messages:[{}]}),false,source);
    }
});

function sample() {
    const {engine}=sandbox();
    const assets=[{id:'p',name:'林青',kind:'character',voice:'平静女声'},{id:'r',name:'厨房',kind:'scene'}];
    const segment={id:'s',source:'林青内心声：到了。\n林青：到了。',seconds:6,assets:['r','p'],sceneId:'r',
        dialogue:[{speaker:'林青',text:'到了。',mode:'inner'},{speaker:'林青',text:'到了。',mode:'spoken'}]};
    const episode={id:'ep',segments:[segment],adaptedScript:segment.source};
    return {engine,ctx:{episode,segment,project:{assets,episodes:[episode]},references:assets.map((a,i)=>({...a,subject:i+1}))}};
}

test('同人同句先心声再开口，dialogueRefs 优先，旧声道不覆盖整个人，复核不携带编译信息',async()=>{
    const {engine,ctx}=sample();
    const {CAMERA_PLAN,CAMERA_REVIEW}=engine.skills.RUNTIME_RULES;
    const {segment}=ctx;
    segment.storyboardData={characterIds:['p'],voiceOnlyCharacterIds:['p'],shots:segment.dialogue.map(d=>({
        action:'空镜。',dialogue:[{characterId:'p',text:d.text,voiceover:true}],
    }))};
    const shots=[{visible:['林青'],event:'站在窗前',sound:'心声'},{visible:['林青'],event:'转身',sound:'现场对白'}];
    let calls=0;
    const llm=async(system,input)=>{
        calls++;
        if (system===CAMERA_PLAN) {
            const data=JSON.parse(input);
            assert.deepEqual(Object.keys(data),['segments']);
            assert.deepEqual(data.segments[0].dialogue.map(d=>d.voiceover),[true,false]);
            return {segments:[{id:'s',shots}]};
        }
        if (system===CAMERA_REVIEW) {
            const row=JSON.parse(input).segments[0];
            assert.deepEqual(row.plan,shots);
            assert.equal('endState' in row.storyboard,false);
            assert.deepEqual(row.storyboard.shots.map(s=>Object.keys(s)),[
                ['action','dialogue','visibleCharacterIds'],['action','dialogue','visibleCharacterIds']]);
            return {segments:[{id:'s',edits:[{shot:2,action:'林青望向门口，开口回答。'}]}]};
        }
        const data=JSON.parse(input.slice(input.indexOf('{')));
        assert.deepEqual(data.reconsiderLiveSpeakers,{s:['p']});
        assert.deepEqual(data.cameraPlan,[{id:'s',shots}]);
        return {segments:[{id:'s',storyboard:{characterIds:['p'],voiceOnlyCharacterIds:[],propIds:[],sceneId:'r',
            blocking:'林青面朝窗户。',shots:[
                {action:'林青站在窗前。林青（内心）：“到了。”',visibleCharacterIds:['p'],dialogueRefs:['1'],
                    dialogue:[{characterId:'p',text:'到了。'}]},
                {action:'林青转身。',visibleCharacterIds:['p'],dialogueRefs:[{line:2}]},
            ]}}]};
    };
    const result=await engine.videoPrompt.composeSegmentVideoPrompt({...ctx,cameraDirection:true,llm});
    assert.equal(calls,3);
    assert.equal(result.cameraReviewStatus,'reviewed');
    assert.match(result.prompt,/林青望向门口/);
    assert.equal(result.prompt.match(/到了。/gu).length,2);
    assert.deepEqual(Array.from(result.storyboard.shots,s=>s.dialogue[0].voiceover),[true,false]);
});

test('UCe 保护拆镜标点，原句缺失时按 fAt 放回对应镜头，不能借入相邻台词',async()=>{
    const {engine,ctx}=sample();
    const {sanitizeSpokenText,composeSegmentVideoPrompt}=engine.videoPrompt;
    assert.equal(sanitizeSpokenText('等我，'),'等我，');
    assert.equal(sanitizeSpokenText('等……等我……'),'等，等我。');
    const llm=async()=>({segments:[{id:'s',storyboard:{characterIds:['p'],sceneId:'r',blocking:'林青站在门口。',
        shots:[{action:'林青抬头。',dialogue:[],visibleCharacterIds:['p']},
            {action:'林青开口。',dialogue:[],visibleCharacterIds:['p']}]}}]});
    const result=await composeSegmentVideoPrompt({...ctx,llm});
    assert.deepEqual(Array.from(result.storyboard.shots,s=>s.dialogue.map(d=>d.text).join('')),['到了。','到了。']);
    assert.deepEqual(Array.from(result.storyboard.shots,s=>s.dialogue[0].voiceover),[true,false]);
});
