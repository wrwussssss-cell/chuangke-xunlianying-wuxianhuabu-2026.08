import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const script = name=>readFileSync(new URL('../static/js/'+name+'.js',import.meta.url),'utf8');
const window = {};
for (const file of ['aifisher-core','engine-video-prompt']) {
    runInNewContext(script('drama-engine/'+file),{window});
}
const {core,videoPrompt} = window.DramaEngine;
const studio = script('drama-studio');

// Only prepare a request in memory. No service, file uploads or generation jobs.
function canvas(assets,segment,video) {
    const initial = {id:'demo',style:'3D 漫剧',ratio:'9:16',assets,
        episodes:[{id:'ep',confirmed:true,assetsConfirmed:true,segments:[segment]}]};
    const check = {classList:{toggle(){}}};
    return runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,
        'project=initial; activeEpisode="ep"; config={video};'+
        'const seg=project.episodes[0].segments[0];'+
        'return {bindings:()=>segmentReferenceBindings(seg),format:p=>formatVideoPrompt(p,seg),'+
        'prepare:()=>prepareSegmentVideo(seg,false,selectedEpisode(),{direct:true}),'+
        'display:()=>{renderPictureCheck(seg,seg.prompt);return check.textContent}};})();'),
        {window,initial,video,location:{hash:''},check,document:{getElementById:()=>check}});
}
const route = {providerKind:'api',providerId:'chenyu',modelId:'h3'};
function card(id,kind,name,visualDescription='原图') {
    return {id,kind,name,adopted:'v',versions:[{id:'v',url:'/assets/'+id+'.png',sourceKind:'library',visualDescription}]};
}

test('F-07 不用图的道具只进 Shot，提交按实际上传重排，画布标明不同的 Subject 和图号',()=>{
    const assets = [
        {...card('a','character','阿青'),englishName:'Qing',voice:'轻声'},
        card('room','scene','值班室','左窗右门。'),
        {...card('note','prop','便条'),referenceMode:'text',description:'有折痕的绿纸'},
        {...card('pass','prop','通行证'),storyEvidence:{text:['访客 26','别集证据','访客 26']}},
    ];
    const segment = {id:'one',source:'△阿青展开便条，翻看写着“访客 26”的通行证。',
        assets:assets.map(a=>a.id),sceneId:'room',seconds:7,outputs:[],chenyuRefs:['note','pass','room','a']};
    const app = canvas(assets,segment,route);
    const references = app.bindings();
    const dialogue = [{characterId:'a',speaker:'阿青',text:'今天吗？',voiceover:true}];
    const storyboard = {characterIds:['a'],sceneId:'room',propIds:['note','pass'],blocking:'阿青坐在窗边。',
        shots:[{visibleCharacterIds:['a'],action:'阿青展开便条，翻开通行证。',dialogue}]};
    const compiled = videoPrompt.compileSegmentPrompt({segment,references,storyboard,mappedDialogue:dialogue,projectAssets:assets});
    segment.prompt = compiled.prompt;
    segment.promptBindingVersion = 1;
    assert.doesNotMatch(compiled.header,/便条|绿纸/u);
    assert.match(segment.prompt,/\[Shot 1\][\s\S]*有折痕的绿纸/u);
    assert.doesNotMatch(segment.prompt,/<Picture|<Audio|【画风】/u);
    const prepared = app.prepare();
    assert.deepEqual(Array.from(prepared.refs,r=>r.asset),['pass','room','a']);
    assert.match(prepared.prompt,/<Subject1>Qing是<Picture 3>/u);
    assert.match(prepared.prompt,/<Subject 2>是<Picture 2>中的值班室场景。以参考图所示布局为准：左窗右门。/u);
    assert.match(prepared.prompt,/<Subject 3>是<Picture 1>中的通行证道具，按原文清晰显示「访客 26」。/u);
    assert.doesNotMatch(prepared.prompt,/别集证据|<Audio|Subject\s*4/u);
    assert.equal(prepared.prompt.match(/今天吗？/gu).length,1);
    assert.match(prepared.prompt,/says in an off-screen voiceover: <d>\[Chinese\]今天吗？<\/d>/u);
    assert.match(app.display(),/S3 · 图 1 · 通行证[\s\S]*S1 · 图 3 · 阿青/u);
    assert.equal(prepared.snapshot.editorPrompt,segment.prompt);
    assert.equal(prepared.prompt.match(/【画风】/gu).length,1);
    assert.doesNotMatch(app.format(prepared.prompt),/【画风】/u);
});

test('晨羽及本地 H3 的实际准备出口逐一覆盖 0–8 张图片，9 张拒绝且不截断',()=>{
    const bind = Object.fromEntries(Array.from({length:8},(_,i)=>['ref'+i,'node'+i]));
    for (const video of [route,{providerKind:'comfyui',name:'H3',bind}]) {
        for (let count=0;count<=9;count++) {
            const assets = Array.from({length:count},(_,i)=>card('p'+i,'prop','物品'+i));
            const header = assets.map((a,i)=>'<Subject '+(i+1)+'>是'+a.name+'道具。').join('\n');
            const segment = {id:'n',assets:assets.map(a=>a.id),seconds:4,outputs:[],promptBindingVersion:1,
                prompt:header+'\n人物站位：室内无人。\n[Shot 1]\n静物。'};
            const app = canvas(assets,segment,video);
            if (count===9) {
                assert.throws(app.prepare,/8 张|工作流只接了 8/u);
                assert.equal(segment.assets.length,9);
                continue;
            }
            const {prompt,refs,snapshot} = app.prepare();
            assert.equal(refs.length,count);
            assert.deepEqual([...prompt.matchAll(/<Picture (\d+)>/gu)].map(m=>Number(m[1])),
                Array.from({length:count},(_,i)=>i+1));
            assert.doesNotMatch(snapshot.editorPrompt,/<Picture|<Audio|【画风】/u);
        }
    }
});

test('仅最终提交可绑定音频和 3D 画风，拒绝伪造引用、同号及已选不用图的旧声明',()=>{
    const speaker = {...card('c','character','阿青'),referenceMode:'text'};
    const editorPrompt = '<Subject1>阿青，短发。\n\n人物站位：阿青站定。\n[Shot 1]\n'+
        '<Subject 1> (S1) says:\n<d>[Chinese]看这里的【画风】。</d>\n\n'+core.videoPromptTail;
    const input = {editorPrompt,assets:[speaker],style:'3D 漫剧'};
    assert.throws(()=>core.compileSubmissionPrompt(input),/不用图/u);
    const pinned = {...input,segment:{versions:{c:'v'}},refs:[{asset:'c',version:'v'}],audioRefs:[{asset:'c'}]};
    const text = core.compileSubmissionPrompt(pinned);
    assert.match(text,/<Subject1>阿青是<Picture 1>/u);
    assert.match(text,/<Subject 1>这句话的声音音色参考<Audio 1>。/u);
    const restored = core.stripSubmissionStyle(text.replaceAll('\n','\r\n'));
    assert.match(restored,/<d>\[Chinese\]看这里的【画风】。<\/d>/u);
    assert.doesNotMatch(restored,/不要真人实拍质感/u);
    assert.throws(()=>core.compileSubmissionPrompt({...pinned,editorPrompt:'<Subject1>阿青，低头。\n'+editorPrompt}),/重复/u);
    for (const tag of ['<Picture 7>','<Audio 2>','<Video 1>']) {
        const segment = {id:'n',assets:['c'],versions:{c:'v'},seconds:5,outputs:[],promptBindingVersion:1,
            prompt:editorPrompt.replace('阿青站定。','阿青站定。'+tag)};
        assert.throws(canvas([speaker],segment,route).prepare,/手写标记/u);
    }
});
