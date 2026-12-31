// F-10. Run only the installed compiler and submission preparation. No model,
// media, provider request or private desktop text is bundled with the tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {sandbox} from '../drama-system-capture.mjs';

const bytes=text=>Buffer.byteLength(text,'utf8');
const short='保留其面部、发型、服装和关键配饰';
const shortCast=text=>text.replace(/^(<Subject\d+>[A-Za-z ]+是<Picture \d+>中的人物，).+$/gmu,'$1'+short+'。');

function workbench(context) {
    const script=fs.readFileSync(new URL('../../static/js/drama-studio.js',import.meta.url),'utf8');
    Object.assign(context,{location:{hash:''},document:{getElementById:()=>({})}});
    return vm.runInContext(script.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,[
        'return (input,mapping)=>{',
        'project={...input.project,ratio:"9:16",style:input.style,episodes:[{id:"e",confirmed:true,segments:[input.segment]}]};',
        'activeEpisode="e";config={video:mapping};',
        'return prepareSegmentVideo(input.segment,false,selectedEpisode(),{direct:true});',
        '};})();'
    ].join('\n')),context);
}

// Recover the image and voice table directly from the editor's asset rows.
// Keep the original CRLF input intact, including any doubled punctuation.
function fromEditor(editorPrompt) {
    const [header,section]=editorPrompt.replace(/\r\n/gu,'\n').split('\n\n人物站位：');
    const assets=header.split('\n\n').map((group,i)=>{
        const lines=group.split('\n'), id='a'+(i+1);
        const [,englishName,actor,description]=lines[0].match(/^<Subject\d+>([A-Za-z ]+)是([^，]+)，(.+)。$/u)||[];
        const [,label,type]=lines[0].match(/^<Subject \d+>是(.+)(场景|道具)。$/u)||[];
        assert.ok(actor || label,'未识别的编辑态资产行 '+(i+1));
        const kind=actor?'character':type==='场景'?'scene':'prop';
        const voice=lines[1]?.split('始终使用一种固定的声音：')[1].slice(0,-1);
        const versions=[{id:'v1',url:'/assets/'+id+'.png',visualDescription:description}];
        return {id,name:actor||label,kind,englishName,voice,versions,adopted:'v1'};
    });
    const sceneId=assets.find(a=>a.kind==='scene').id;
    const characterIds=assets.filter(a=>a.kind==='character').map(a=>a.id);
    const shots=section.split(/\[Shot \d+\]\n/u).slice(1).map(lines=>({
        sceneId,action:lines.split('\n')[0],visibleCharacterIds:characterIds,
    }));
    const storyboardData={characterIds,sceneId,blocking:section.split('\n\n')[0],shots};
    const segment={id:'s1',promptFormat:'high-drama-v1',prompt:editorPrompt,assets:assets.map(a=>a.id),
        storyboardData,seconds:15};
    return {editorPrompt,assets,refs:assets.map(a=>({asset:a.id,version:'v1'})),segment,project:{assets}};
}

function synthetic(core,index) {
    const subjects=['An','Bo','Ci'].map((name,i)=>{
        const k=i+1, tag='<Subject'+k+'>';
        return tag+name+'是客人'+k+'，'+'眉眼清晰，身着深蓝外套。'.repeat(12)+'。\n'+
            tag+'，S'+k+' 永远是说话人。S'+k+'始终使用一种固定的声音：嗓音清亮，语速平缓。';
    });
    subjects.push('<Subject 4>是码头场景。','<Subject 5>是水壶道具。');
    if(index===2) subjects.push('<Subject 6>是布袋道具。');
    const shots=Array.from({length:7},(_,i)=>'[Shot '+(i+1)+']\n'+'几人在码头行走。'.repeat(19));
    shots[2]+='\n<Subject 1> (S1) says:\n<d>[Chinese]到了。</d>';
    shots[4]+='\n<Subject 2> (S2) says in an off-screen voiceover: <d>[Chinese]船呢？</d>';
    return fromEditor([...subjects,'人物站位：三人在码头。',...shots,core.studioTail({},[])].join('\n\n'));
}

function padTo(core,input,target) {
    const n=target-bytes(core.compileSubmissionPrompt(input));
    assert.ok(n>=0);
    const text='浪'.repeat(Math.floor(n/3))+'A'.repeat(n%3);
    const editorPrompt=input.editorPrompt.replace('人物站位：','人物站位：'+text);
    return {...input,editorPrompt,segment:{...input.segment,prompt:editorPrompt}};
}

function verifyLimits(core) {
    const compile=input=>core.compileSubmissionPrompt({...input,submission:true});
    const small=synthetic(core,1);
    const input={...small,style:'3D 漫剧',audioRefs:[{asset:'a2'}],refs:[...small.refs].reverse()};
    const before=padTo(core,input,10000);
    const exact=core.compileSubmissionPrompt(before);
    assert.equal(bytes(exact),10000);
    assert.equal(compile(before),exact);
    assert.match(exact,/<Audio 1>/u);
    assert.match(exact,/【画风】/u);

    const extra=padTo(core,input,10001);
    assert.equal(compile(extra),shortCast(core.compileSubmissionPrompt(extra)));
    const partial=padTo(core,{...input,referenceLimit:8,refs:input.refs.filter(r=>r.asset!=='a1')},10001);
    const selective=compile(partial);
    assert.equal(selective,shortCast(core.compileSubmissionPrompt(partial)));
    assert.ok(selective.includes('<Subject1>An是客人1，眉眼清晰'));
    const legacy=padTo(core,{...input,segment:{...input.segment,promptFormat:undefined}},10001);
    assert.equal(compile(legacy),shortCast(core.compileSubmissionPrompt(legacy)));
    // Uploaded scene layout alone takes this request over the threshold.
    // Step 1 must stop before touching character descriptions or Audio tags.
    const scene=before.assets.find(a=>a.kind==='scene');
    const look='柜台沿左墙排列，后方是码头。'.repeat(8);
    scene.versions[0].visualDescription=look;
    const mark='。以参考图所示布局为准：'+look;
    const editorPrompt=before.editorPrompt.replace('码头场景。','码头场景'+mark+'。');
    const layout={...before,editorPrompt,segment:{...before.segment,prompt:editorPrompt}};
    assert.equal(core.compileSubmissionPrompt(layout),exact.replace('码头场景。','码头场景'+mark+'。'));
    assert.equal(compile(layout),exact);
    // Without an upload that same scene description must survive stage 2.
    const noScene={...layout,refs:layout.refs.filter(r=>r.asset!==scene.id)};
    const unchangedLayout=compile(noScene);
    assert.equal(unchangedLayout,shortCast(core.compileSubmissionPrompt(noScene)));
    assert.ok(unchangedLayout.includes(mark));
    const extreme=padTo(core,layout,15000);
    const raw=core.compileSubmissionPrompt(extreme);
    assert.equal(compile({...extreme,enforceByteLimit:false}),raw);
    const finalSize=bytes(shortCast(raw.replace(mark,'')));
    assert.ok(finalSize>12000);
    assert.throws(()=>compile(extreme),error=>{
        const match=error.message.match(/资产头 (\d+) B \/ 人物站位 (\d+) B \/ 分镜正文 (\d+) B \/ 尾与画风 (\d+) B/u);
        assert.ok(match && error.message.includes('10,000'));
        assert.equal(match.slice(1).reduce((sum,n)=>sum+Number(n),0),finalSize);
        return true;
    });
}

export function verifyF10Bytes(){
    const {engine:{core},context}=sandbox();
    const prepare=workbench(context);
    const results=[];
    for(const index of [1,2]){
        const file=path.join('C:/Users/Administrator/Desktop','超出字数的片段'+index+'.txt');
        const actual=fs.existsSync(file);
        const input=actual?fromEditor(fs.readFileSync(file,'utf8')):
            padTo(core,synthetic(core,index),index===1?9898:10173);
        assert.equal(input.segment.storyboardData.shots.length,7);
        const snapshot=JSON.stringify(input);
        for(const style of ['真人写实','3D 漫剧']){
            const args={...input,style};
            const local=core.compileSubmissionPrompt(args);
            const submission={...args,submission:true};
            assert.equal(core.compileSubmissionPrompt({...submission,enforceByteLimit:false}),local);
            const cloud=core.compileSubmissionPrompt(submission);
            assert.equal(cloud,bytes(local)<=10000 ? local : shortCast(local));
            assert.ok(bytes(cloud)<=10000);
            if(index===2 || style==='3D 漫剧') assert.ok(bytes(local)>10000);
            for(const providerId of ['chenyu','h3','external']){
                const result=prepare(args,{providerKind:'api',providerId,modelId:'h3'});
                assert.equal(result.prompt,cloud);
                assert.equal(result.snapshot.editorPrompt,input.editorPrompt.replace(/\r\n/gu,'\n'));
            }
            for(const route of [
                {providerKind:'comfyui',name:'本地 H3'},
                {providerKind:'tela',modelId:'tela-ref2va-int8'},
                {providerKind:'api',providerId:'tela',modelId:'tela-ref2va-int8'},
                {providerKind:'colab-tela'},{providerKind:'api',providerId:'colab-tela'},
            ]) assert.equal(prepare(args,route).prompt,local);
            const fl=prepare(args,{providerKind:'tela',modelId:'tela-fl2va-turbo8'});
            assert.equal(fl.prompt,core.compileSubmissionPrompt({...args,refs:[],referenceLimit:8}));
            assert.equal(JSON.stringify(input),snapshot);
            results.push({index,source:actual?'桌面原文':'内置等规模样例',style,local:bytes(local),cloud:bytes(cloud)});
        }
    }
    verifyLimits(core);
    return results;
}
