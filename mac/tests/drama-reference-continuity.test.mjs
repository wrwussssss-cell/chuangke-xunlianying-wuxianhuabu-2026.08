import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = name=>readFileSync(new URL('../static/'+name,import.meta.url),'utf8');
const window={};
for (const file of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-video-prompt']) {
    runInNewContext(read('js/drama-engine/'+file+'.js'),{window});
}
const engine=window.DramaEngine;
engine.skillLoader=path=>read('drama-skills/'+path);
const {core,videoPrompt:vp}=engine;
const lead={id:'a',kind:'character',name:'林兰',englishName:'Lin Lan',voice:'清晰女声',
    adopted:'a1',versions:[
        {id:'a1',url:'old',visualDescription:'长发白衫。'},
        {id:'a2',url:'new',visualDescriptionUrl:'new',visualDescription:'短发，\n黑色夹克。'},
    ]};
const room={id:'r',kind:'scene',name:'实验室'};
const card={id:'p',kind:'prop',name:'检测报告',storyEvidence:{text:['合格','次日复检']}};
const assets=[lead,room,card];
const editorPrompt='<Subject1>Lin Lan是林兰，旧稿外观。\n<Subject 2>是实验室场景。\n\n人物站位：林兰在台前。\n[Shot 1]\n她抬头。';
const submit=ref=>core.compileSubmissionPrompt({assets,editorPrompt,refs:[{asset:'r'},{asset:'a',...ref}]});

test('按上传顺序取实际人物图版，拒绝过期地址、错误版和伪造引用，未传图时保留文字稿',()=>{
    const pinned=submit({version:'a2',url:'new',visualDescription:'错误缓存'});
    assert.match(pinned,/<Subject1>Lin Lan是<Picture 2>中的人物，短发， 黑色夹克。/u);
    assert.doesNotMatch(pinned,/长发白衫|旧稿外观|错误缓存/u);
    for (const ref of [{version:'a2',url:'other'}, {version:'gone',visualDescription:'串图'},
        {visualDescription:'[Shot 3]'}, {visualDescription:'<Picture 7>'}]) {
        const text=submit(ref);
        assert.match(text,/保留其面部/u);
        assert.doesNotMatch(text,/黑色夹克|长发白衫|串图|Shot 3|Picture 7/u);
    }
    assert.equal(core.compileSubmissionPrompt({assets,editorPrompt}),editorPrompt);
    const edited={...lead,versions:[{...lead.versions[1],url:'swapped'}],adopted:'a2',appearance:'基础设定'};
    assert.equal(vp.resolveCharacterSubjectAppearance(edited),'基础设定');
});

test('固定尾注仅替换历史尾部，不改写台词，显式末帧可读回但不外发',()=>{
    const old=['【禁止项】',core.legacyVideoProhibitions,'【强制声明】',core.legacyVideoDeclaration].join('\n\n');
    const speech='<d>[Chinese]'+core.legacyVideoDeclaration+'</d>';
    const body=editorPrompt+'\n'+speech+'\n\n';
    assert.equal(core.compileSubmissionPrompt({assets,editorPrompt:body+old}),body+vp.VIDEO_TAIL);
    assert.ok(vp.VIDEO_TAIL.includes('画面中的文字仅限剧情需要的实物或屏幕原文'));
    const text=editorPrompt+'\n末帧状态：她站在窗边。';
    assert.equal(vp.extractEndState(text),'她站在窗边。');
    assert.equal(vp.extractEndState(editorPrompt),'');
    assert.equal(vp.stripEndStateLine(text),editorPrompt);
});

test('前段闪回复位只取真实末镜，图版和本段证据按 3.0.9 分发',async()=>{
    const segment={id:'b',title:'复核',sceneId:'r',assets:['a','r','p'],seconds:7,
        source:'△林兰将检测报告翻到“合格”一栏。\n林兰内心声：终于通过了。',
        dialogue:[{speaker:'林兰',text:'终于通过了。',mode:'inner',voiceover:true}]};
    const prev={id:'prev',sceneId:'r',source:'△她收好笔。',prompt:'旧站位信息',
        storyboardData:{sceneId:'r',shots:[{sceneId:'r',action:'林兰收好笔。'},
            {sceneId:'outside',action:'闪回，海边远景。'}],endState:'海边定格。'}};
    const episode={id:'ep',segments:[prev,segment],originalSource:'本集原稿',source:prev.source+'\n'+segment.source};
    const project={episodes:[episode],assets,sourceScript:{text:'全剧其他集内容'}};
    const references=assets.map((a,i)=>({id:a.id,kind:a.kind,name:a.name,englishName:a.englishName,subject:i+1,
        ...(i===0 ? {mode:'image',version:'a2',definition:'短发，黑色夹克。'} : {mode:'text'})}));
    let plan,main,review,contract;
    const llm=async(system,user)=>{
        const data=JSON.parse(user.slice(user.indexOf('{')));
        if (system===engine.skills.RUNTIME_RULES.CAMERA_PLAN) {
            plan=data.segments[0];
            return {segments:[{id:'b',shots:[{visible:'林兰',event:'转回室内。',sound:'翻页声'}]}]};
        }
        if (system===engine.skills.RUNTIME_RULES.CAMERA_REVIEW) {
            review=data.segments[0];
            return {segments:[{id:'b',edits:[]}]};
        }
        main=data;
        contract=system;
        return {storyboard:{sceneId:'r',characterIds:['a'],propIds:['p'],blocking:'林兰站在桌前。',endState:'报告落回桌面。',
            shots:[{sceneId:'r',action:'近景，林兰翻开检测报告。音效：翻页声。',visibleCharacterIds:['a'],
                dialogue:[{characterId:'a',text:'终于通过了。',voiceover:true}]}]}};
    };
    const result=await vp.composeSegmentVideoPrompt({project,episode,segment,references,llm,cameraDirection:true});
    assert.equal(main.sourceScript.text,project.sourceScript.text);
    assert.equal(main.episodes[0].script,episode.source);
    assert.doesNotMatch(JSON.stringify(main),/长发白衫/u);
    assert.ok(!contract.includes(core.legacyVideoProhibitions));
    assert.equal(main.characterLooksBySegment.b.a,'短发， 黑色夹克。');
    assert.deepEqual(main.neighbours.b,{previous:{sourceTail:prev.source,lastShot:'闪回，海边远景。'},next:null});
    assert.deepEqual(main.segments.map(s=>s.id),['prev','b']);
    assert.equal(main.segments[0].storyboard.endState,undefined);
    for (const row of [plan,review]) {
        assert.equal(row.precedingSceneText,prev.source);
        assert.equal(row.sourceText,segment.source);
        assert.equal(row.dialogue[0].speakerName,'林兰');
        for (const key of ['neighbours','readableText','lineTiming','pictureAppearance','pictureAssetIds'])
            assert.equal(Object.hasOwn(row,key),false,key);
    }
    assert.equal(main.performance,undefined);
    assert.deepEqual(review.plan,main.cameraPlan[0].shots);
    assert.ok(result.prompt.endsWith(core.videoPromptTail));
    assert.doesNotMatch(result.prompt,/末帧状态|lineTiming|次日复检/u);
});

test('同名造型保留明确指定的画外声源，只有工作服可用时兼容旧模板分句',async()=>{
    const uniform={...lead,id:'u',name:'林兰（工作服）',characterName:'林兰',aliases:['林兰'],voice:'平稳女声'};
    const character={...lead,characterName:'林兰'};
    for (const both of [false,true]) {
        const cast=both ? [character,uniform,room] : [uniform,room];
        const references=cast.map((a,i)=>({...a,subject:i+1}));
        const segment={id:'b',sceneId:'r',assets:cast.map(a=>a.id),seconds:7,
            source:'△林兰停下。\n林兰内心声：时间不多了。',
            dialogue:[{speaker:'林兰',text:'时间不多了。',mode:'inner'}],presence:{presentCharacterIds:['u']}};
        const episode={id:'e',segments:[segment]};
        const project={episodes:[episode],assets:[character,uniform,room]};
        let plan,write,review;
        const llm=async(system,input)=>{
            const data=JSON.parse(input.slice(input.indexOf('{')));
            if (system===engine.skills.RUNTIME_RULES.CAMERA_PLAN) {
                plan=data.segments[0].dialogue[0].characterId;
                return {segments:[{id:'b',shots:[{visible:'林兰',event:'抬头',sound:'内心声'}]}]};
            }
            if (system===engine.skills.RUNTIME_RULES.CAMERA_REVIEW) {
                review=data.segments[0].dialogue[0].characterId;
                return {segments:[{id:'b',edits:[]}]};
            }
            write=data.requiredDialogue.b[0].characterId;
            return {storyboard:{sceneId:'r',characterIds:['u','a'],voiceOnlyCharacterIds:['a'],
                blocking:'林兰站在桌前。',endState:'林兰抬头。',shots:['时间','不多了。'].map((text,i)=>({
                    sceneId:'r',visibleCharacterIds:['u'],action:i?'近景，林兰抬头。':'中景，林兰停下。',
                    dialogue:[{characterId:'a',text,voiceover:true}],
                }))}};
        };
        const result=await vp.composeSegmentVideoPrompt({episode,segment,references,project,llm,cameraDirection:true});
        const speaker=both?'a':'u';
        assert.deepEqual([plan,write,review],[speaker,speaker,speaker]);
        assert.deepEqual(Array.from(result.storyboard.shots,s=>s.dialogue[0].characterId),[speaker,speaker]);
        assert.equal(result.prompt.split('时间').length,2);
        assert.equal(result.prompt.split('不多了。').length,2);
        if(both){
            assert.ok(result.compiledRefs.some(r=>r.id==='a' && r.voiceOnlyInSegment));
            assert.match(result.prompt,/清晰女声/u);
        }else{
            assert.deepEqual(Array.from(result.compiledRefs,a=>a.id),['u','r']);
            assert.equal(result.prompt.match(/<Subject 1> \(S1\) says in an off-screen voiceover/g)?.length,2);
            assert.match(result.prompt,/平稳女声/u);
            assert.doesNotMatch(result.prompt,/画外声音来源|清晰女声/u);
        }
    }
});

test('电话、画外人、指定 ID、多个出镜形态和同名别称不按造型合并',()=>{
    const base={...lead,characterName:'林兰',aliases:['老师']};
    const uniform={...base,id:'u',name:'林兰（工作服）',aliases:['林兰','老师']};
    const other={id:'c',name:'何琳',characterName:'何琳',kind:'character',aliases:['老师']};
    const map=(props,selected=[uniform],visible)=>vp.mapDialogueToSubjects(
        [{speaker:'林兰',mode:'inner',text:'回来。',...props}],selected,[base,uniform,other],{visible})[0].characterId;
    for (const mode of ['phone','message','voiceover']) assert.equal(map({mode}),'a');
    assert.equal(map({characterId:'a'}),'a');
    assert.equal(map({speaker:'老师'},[uniform,other]),'');
    assert.equal(map({speaker:'何琳'}),'c');
    assert.equal(map({},[uniform,base],new Set(['a','u'])),'a');
    assert.equal(map({},[uniform,base],new Set(['a'])),'a');
    assert.equal(map({},[uniform],new Set(['u'])),'u');
});
