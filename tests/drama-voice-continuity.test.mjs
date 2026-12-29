import {sceneReply,printed} from './helpers/scene-reply.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const window={};
const read=path=>readFileSync(new URL('../static/'+path,import.meta.url),'utf8');
for (const name of ['aifisher-core','engine-skills','engine-script','engine-plan','engine-video-prompt']) {
    runInNewContext(read('js/drama-engine/'+name+'.js'),{window});
}
const engine=window.DramaEngine;
engine.skillLoader=path=>read('drama-skills/'+path);
const vp=engine.videoPrompt;
const assets=[{id:'l',kind:'character',name:'明禾'},{id:'x',kind:'character',name:'小星',voice:'温柔女声'},
    {id:'r',kind:'scene',name:'剧场'}];
const shot=action=>({action:action+'音效：风声。',visibleCharacterIds:['l','x'],dialogue:[]});
function compose({shots,dialogue=[],prior=[],earlier=[],endState='明禾看向小星。',readInput,cast=assets,source,cameraDirection=false}){
    const segment={id:'s',source:source ?? '△明禾与小星站在台上。\n'+dialogue.map(d=>d.speaker+'：'+d.text).join('\n'),
        seconds:8,sceneId:'r',assets:['l','x','r'],dialogue};
    const episode={id:'ep',segments:[...prior,segment]};
    return vp.composeSegmentVideoPrompt({segment,episode,project:{assets:cast,episodes:[...earlier,episode]},
        references:cast.map((ref,i)=>({...ref,subject:i+1})),
        cameraDirection,llm:async(system,user)=>{
            readInput?.(JSON.parse(user.slice(user.indexOf('{'))));
            if (system===engine.skills.RUNTIME_RULES.CAMERA_PLAN) return {segments:[{id:'s',shots:[{visible:'两人',event:'两人转头',sound:'风声'}]}]};
            if (system===engine.skills.RUNTIME_RULES.CAMERA_REVIEW) return {segments:[{id:'s',edits:[]}]};
            return {storyboard:{sceneId:'r',characterIds:['l','x'],blocking:'两人站在台上。',endState,shots}};
        }});
}

test('建卡角色名带动作，按原句归位并保留表演，无声线也声明发声人，沉默人物不编造声线',async()=>{
    const dialogue=[{speaker:'明禾',text:'可以开始了。'},{speaker:'明禾',text:'先听这一段。'}];
    const r=await compose({dialogue,shots:[shot('中景，明禾点头（声源在画面中，平静）：“可以开始了。”'),
        shot('近景，明禾转身（画面中）：“先听这一段。”')]});
    assert.match(r.prompt,/明禾点头。/u);
    assert.match(r.prompt,/S1 永远是说话人/u);
    assert.doesNotMatch(r.prompt,/S2 永远是说话人|温柔女声/u);
    for (const {text} of dialogue) assert.equal(r.prompt.split(text).length,2);
    assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].characterId),['l','l']);
    const invalid=vp.validateCompiledPrompt({storyboard:r.storyboard,compiled:{...r,
        prompt:r.prompt.replace(/^<Subject1>，S1 永远是说话人。$/mu,'')},mappedDialogue:r.dialogue,seconds:8});
    assert.match(invalid.errors.join(''),/缺少对应的说话人声明/u);
});

test('未建卡声源与角色说出相同短句，两处原声均保留。错人或多编一句拒绝',async()=>{
    const dialogue=[{speaker:'报幕员',text:'好了。',voiceover:true},{speaker:'明禾',text:'好了。'}];
    const r=await compose({dialogue,shots:[shot('中景，报幕员（幕后画外）：“好了。”'),
        shot('近景，明禾点头（画面中）：“好了。”')]});
    assert.match(r.prompt,/报幕员（幕后画外）：“好了。”/u);
    assert.equal(r.prompt.split('好了。').length,3);
    await assert.rejects(compose({dialogue:dialogue.slice(1),shots:[shot('小星点头（画面中）：“好了。”')]}),/行内声音/u);
    await assert.rejects(compose({shots:[shot('明禾微笑（画面中）：“好了。”')]}),/行内声音/u);
});

test('同一人物同一发声方式重复原句按次消耗，与已有台词交错时逐句归位',async()=>{
    const lead={speaker:'明禾',text:'走！'},friend={speaker:'小星',text:'走！'};
    const inline='明禾（声源在画面中）：“走！”';
    const spoken=characterId=>({characterId,text:'走！',voiceover:false});
    for (const [dialogue,shots,order] of [
        [[lead,lead],[shot(inline),shot(inline)],['l','l']],
        [[lead,lead],[shot(inline+inline)],['ll']],
        [[lead,lead],[{...shot(inline),dialogue:[spoken('l')]},shot(inline)],['l','l']],
        [[lead,friend,lead],[{...shot(inline+inline),dialogue:[spoken('x')]}],['lxl']],
        [[lead,friend,lead],[{...shot('明禾起身。'),dialogue:[spoken('l')]},
            {...shot(inline),dialogue:[spoken('x')]}],['l','xl']],
    ]) {
        const result=await compose({dialogue,shots});
        assert.deepEqual(Array.from(result.storyboard.shots,s=>s.dialogue.map(d=>d.characterId).join('')),order);
        assert.equal(result.prompt.split('走！').length-1,dialogue.length);
    }
});

test('同词不同人、不同发声方式、仅标点有别或超次的行内台词不依次猜配',async()=>{
    const lead={speaker:'明禾',text:'走！'},friend={speaker:'小星',text:'走！'};
    const inline=name=>shot(name+'（画面中）：“走！”');
    const same=()=>inline('明禾');
    for (const [dialogue,shots] of [
        [[lead,friend],[inline('明禾小星'),inline('明禾小星')]],
        [[lead,{...lead,mode:'inner',voiceover:true}],[same(),same()]],
        [[lead,{...lead,text:'走？'}],[same(),same()]],
        [[lead,lead],[same(),same(),same()]],
    ]) await assert.rejects(compose({dialogue,shots}),/行内声音/u);
});

test('旧稿说话人连带表演，独立画面证据和两镜原句共同确认当段造型，不错绑同名前缀',async()=>{
    const cast=[...assets,{id:'other',kind:'character',name:'明禾（排练服）',characterName:'明禾'}];
    const shots=(label,action='她轻轻颔首。')=>[
        {...shot('中景，'+action+'开口回答：'+label+'（声源在画面中）：“灯已经亮了，”'),visibleCharacterIds:['other']},
        {...shot('近景，明禾看向远处。'+label+'（声源在画面中）：“我们上台。”'),visibleCharacterIds:['other','x']},
    ];
    const dialogue=[{speaker:'明禾轻轻颔首',text:'灯已经亮了，我们上台。'}];
    const r=await compose({cast,dialogue,shots:shots(dialogue[0].speaker)});
    assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].characterId),['other','other']);
    assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].text),['灯已经亮了，','我们上台。']);
    assert.match(r.prompt,/她轻轻颔首。开口回答。/u);
    assert.doesNotMatch(r.prompt,/明禾轻轻颔首（声源/u);
    for(const label of ['明禾的同学','明禾轻轻颔首']){
        const extra=await compose({cast,dialogue:[{...dialogue[0],speaker:label}],shots:shots(label,'大家相互招手。')});
        assert.ok(extra.storyboard.shots.every(s=>!s.dialogue.length));
        assert.equal(extra.prompt.split(label+'（声源').length,3);
    }
    const collision=[...cast,{id:'long',kind:'character',name:'明禾轻轻'}];
    await assert.rejects(compose({cast:collision,dialogue:[{speaker:'明禾',text:'好啊。'}],
        shots:[shot('明禾轻轻（声源在画面中）：“好啊。”')]}),/行内声音/u);
});

test('以已建卡姓名开头的另一声源同时被画面描述提及时，不得转给唯一有图人物',async()=>{
    for (const [speaker,visual] of [
        ['明禾的丈夫','明禾侧身看见走来的丈夫。'],
        ['明禾的同学','她和身旁的同学对视。'],
        ['明禾同桌','她看向同桌。'],
    ]) {
        const r=await compose({dialogue:[{speaker,text:'我回来了。'}],shots:[
            {...shot('中景，'+visual+speaker+'（声源在画面中）：“我回来了。”'),visibleCharacterIds:['l']},
        ]});
        assert.equal(r.storyboard.shots[0].dialogue.length,0);
        assert.ok(r.prompt.includes(speaker+'（声源在画面中）：“我回来了。”'));
        assert.doesNotMatch(r.prompt,/S1 永远是说话人/u);
    }
});

test('跨镜分句的表演在两处视觉描述分别得到支持时，仍绑定实际出镜者',async()=>{
    const label='明禾眉梢轻颤';
    const r=await compose({dialogue:[{speaker:label,text:'我回来了，等我一下。'}],shots:[
        {...shot('近景，明禾眼神因眉梢轻颤而改变。'+label+'（声源在画面中）：“我回来了，”'),visibleCharacterIds:['l']},
        shot('双人中景，明禾依旧保持着眉梢轻颤。'+label+'（声源在画面中）：“等我一下。”'),
    ]});
    assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].characterId),['l','l']);
    assert.deepEqual(Array.from(r.storyboard.shots,s=>s.dialogue[0].text),['我回来了，','等我一下。']);
});

test('剧本整理按 scenes 提交的括注落盘，电话署名不作指示，地点和情绪不改变发声模式',()=>{
    const source='1-1、剧场 日 内\n人物：明禾、小星\n△小星看向舞台，明禾走到台上。\n明禾（台侧，急促）：大家好。\n小星：你好。';
    const script=source.replace('（台侧，急促）','');
    const reply=sceneReply(script);
    const result=engine.script.convertEpisodeReply(reply,source,1,'script');
    assert.equal(result.script,printed(script));
    assert.throws(()=>engine.script.convertEpisodeReply(sceneReply(script.replace('明禾：','小星：')),source,1,'script'),/说话人/u);
    const parsed=engine.script.parseScriptLines([
        '电话里（小星）：到了。','明禾（紧张）：你好。','明禾(车库外)：马上。','小星（内心声）：好险。','小星（画外，急促）：出发。',
    ].join('\n'));
    assert.deepEqual(Array.from(parsed,r=>[r.speaker,r.speakerNote,r.mode,r.voiceover]),[
        ['小星',undefined,'phone',true],['明禾','紧张','spoken',false],['明禾','车库外','spoken',false],
        ['小星','内心声','inner',true],['小星','画外，急促','voiceover',true],
    ]);
});

test('画外声触发三阶段，括注留在原文，不向台词和声音行注入 speakerNote',async()=>{
    const dialogue=[{speaker:'报幕员',text:'请就位。'},{speaker:'明禾',text:'好。',voiceover:true}];
    const inputs=[];
    const result=await compose({dialogue,cameraDirection:true,readInput:data=>inputs.push(data),
        source:'△明禾与小星站在台上。\n报幕员（楼梯转角处）：请就位。\n明禾（画外，紧张）：好。',
        shots:[shot('中景，两人回头。报幕员（画外，沉稳男声）：“请就位。”'),
            {...shot('近景，明禾点头。'),dialogue:[{characterId:'l',text:'好。',voiceover:true}]}]});
    assert.equal(inputs.length,3);
    for(const data of inputs){
        const sound=(data.requiredSoundLines?.s || data.segments[0].soundLines)[0];
        const spoken=(data.requiredDialogue?.s || data.segments[0].dialogue)[0];
        assert.match(data.segments.at(-1).sourceText,/楼梯转角处[\s\S]*紧张/);
        assert.deepEqual(Object.keys(sound).sort(),['text','voice']);
        assert.match(sound.voice,/声源在画面中或画外/u);
        assert.equal(Object.hasOwn(spoken,'speakerNote'),false);
        assert.equal(spoken.voiceover,true);
    }
    assert.match(result.prompt,/报幕员（画外，沉稳男声）：“请就位。”/u);
    assert.ok(dialogue.every(d=>!d.speakerNote));
});

test('重复同句和不同角色不向声音资料附加本段或旧段括注，原文完整保留',async()=>{
    const cue={speaker:'报幕员',text:'好了！'};
    const first='报幕员（远处）：好了！',second='报幕员（台前）：好了！';
    for(const [source,count] of [
        [first+'\n'+second,2],[first+'\n'+second,1],
        ['观众（看台上）：好了！',1],['报幕员（远处）：好了？',1],
        ['报幕员（画外）：好了！',1],['△大家鼓掌。',1],
    ]){
        let notes;
        await compose({source,dialogue:Array(count).fill(cue),prior:[{id:'earlier',source:first}],
            shots:Array.from({length:count},()=>shot('中景，报幕员（画面中）：“好了！”')),
            readInput:data=>{
                assert.equal(data.segments.at(-1).sourceText,source);
                notes=data.requiredSoundLines.s.map(l=>l.speakerNote);
            }});
        assert.deepEqual(notes,Array(count).fill(undefined));
    }
});

test('FEt 只取同集邻段，上一集的末态、旧编号和声源不跨集',async()=>{
    const scene={id:'old',sceneId:'r',prompt:'已成稿',storyboardData:{sceneId:'r',shots:[
        shot('远景，<Subject 5>明禾登台。'),shot('中景，明禾右手贴在幕布边。报幕员（画外）：“掌声。”'),
        shot('近景，小星看向她。')],endState:'末态'.repeat(340)+'图4 明禾面向台下。',handoff:{positions:'(S7)明禾在台上。'}}};
    const previous={id:'before',segments:[scene,{id:'gone',archived:true}]};
    for (const gap of [false,true]) await compose({earlier:[previous,...(gap?[{id:'empty',segments:[]}]:[])],
        shots:[shot('明禾看向小星。')],readInput:data=>{
            const prev=data.neighbours.s.previous;
            assert.equal(prev,null);
            assert.deepEqual(data.segments.map(s=>s.id),['s']);
            assert.doesNotMatch(JSON.stringify(data.segments),/S7|Subject|图4|掌声|音效/u);
        }});
});

test('缓存仅有旧提示词或待审核结尾时，不能从旧文字伪造邻段末镜',async()=>{
    const cached={id:'old',sceneId:'r',cameraHandoff:{sceneId:'r',shots:[shot('近景，明禾低头。')]},
        prompt:'<Subject 9>明禾。\n[Shot 1]\n远景，明禾经过舞台。\n<Subject 9> (S9) says:\n<d>[Chinese]再出发。</d>\n[Shot 2]\n近景，明禾低头。'};
    for(const pending of [false,true]){
        await compose({prior:[{...cached,source:'△明禾低头。',cameraReviewPending:pending ? {} : undefined}],
            shots:[shot('明禾看向小星。')],readInput:data=>{
                const prev=data.neighbours.s.previous;
                assert.deepEqual(prev,{sourceTail:'△明禾低头。',lastShot:''});
                if(pending)assert.equal(data.segments[0].prompt,undefined);
            }});
    }
});

test('相同接触关系左右手矛盾给出非阻塞核对项，同侧与换人不误报',async()=>{
    for (const [state,warn] of [['明禾左手贴在幕布边。',true],['明禾右手贴在幕布边。',false],['小星左手贴在幕布边。',false]]) {
        const r=await compose({shots:[shot('近景，明禾右手贴在幕布边。')],endState:state});
        assert.equal(r.questions.some(q=>q.includes('末镜持物手')),warn);
    }
});
