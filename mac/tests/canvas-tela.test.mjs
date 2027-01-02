import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = path => readFileSync(new URL('../static/'+path,import.meta.url),'utf8');
const shared = read('js/canvas-tela.js');
function element(){
    const fields = new Map();
    return {style:{}, children:[], setAttribute(){}, remove(){}, append(...values){this.children.push(...values)},
        querySelector(key){
            if(!fields.has(key)) fields.set(key,{});
            return fields.get(key);
        },querySelectorAll(){return []}};
}
function setup(name,functions){
    const document = {body:element(),createElement:element,getElementById:()=>null};
    const ctx = {document, apiProviders:[{id:'cloud',video_models:['cloud-video']}],
        settings:{videoProvider:'tela', videoAspect:'9:16', videoDuration:10, telaTier:'custom'},
        dynamicParams:{}, tr:x=>x, escapeHtml:String, isJimengProviderId:()=>false, videoAspectIconClass:()=>'',
        generatorSources:()=>[], orderedSources:()=>[], manualVideoUrlForNode:()=>'', renderVideoImageInputs(){},
        renderPromptPreview(){}, bindCascadeButtons(){}, cascadeBtnHtml:()=>'', retryBarHtml:()=>'', render(){}, scheduleSave(){},
        setTimeout:fn=>fn(), transientSmartCloudLinks:[], SMART_REFERENCE_IMAGE_MAX:20, mediaKindForItem:x=>x.kind};
    ctx.window=ctx;
    const html=read(name+'.html');
    assert.ok(html.includes('/js/canvas-tela.js') && html.indexOf('/js/canvas-tela.js') < html.indexOf('/js/'+name+'.js'));
    const src=read('js/'+name+'.js');
    const code=functions.map(fn=>{
        const start=src.search(new RegExp('^(?:async )?function '+fn+'\\(', 'm'));
        assert.notEqual(start,-1,fn);
        return src.slice(start,src.indexOf('\n}',start)+2);
    }).join('\n');
    runInNewContext(shared+'\n'+code,ctx);
    return ctx;
}
const api=setup('canvas',[]).CanvasTela;
const [fl,ref]=api.provider.video_models;
const options={prompt:'A lake',model:ref,seconds:10,ratio:'9:16',tier:'custom',
    images:[{url:'/assets/output/1.png'},{url:'/api/storage-files/output/2.png'}]};
test('Tela keeps the order of local references and respects orientation and audio',()=>{
    const req=api.request(options);
    assert.equal(req.tela_options.custom_size,'768x1344');
    assert.equal(req.images.map(i=>i.url).join(','),options.images.map(i=>i.url).join(','));
    assert.equal(req.generate_audio,true);
    assert.equal(api.request({...options,ratio:'16:9'}).tela_options.custom_size,'1344x768');
    const silent=api.request({...options,model:fl,images:[],ratio:'1:1',audio:false,seconds:18});
    assert.equal(silent.tela_options.size_tier,'standard');
    assert.equal(silent.tela_options.audio,'none');
    assert.equal(silent.duration,15);
    assert.equal(silent.async_task,true);
});
test('invalid input is rejected before submission',()=>{
    for(const invalid of [{model:fl},{images:[]},{images:Array(9).fill(options.images[0])},{prompt:' '},
        {hasOtherMedia:true},{images:[{url:'https://example.org/ref.png'}]}]){
        assert.throws(()=>api.request({...options,...invalid}));
    }
});
test('regular video node renders both modes and keeps other platforms',()=>{
    const c=setup('canvas',['videoApiProviders','resolveVideoProviderId','videoProviderOptions','providerVideoModels',
        'videoModelOptions','sanitizeVideoNodeProviderModel','renderVideoBody','t8VideoControls','t8VideoCatalog','t8SelectOptions','runPlatformLabel']);
    const node={apiProvider:'tela',type:'video',model:ref,aspectRatio:'16:9',duration:10,telaTier:'custom'};
    const view=c.renderVideoBody(node);
    assert.match(view.innerHTML,/FL2VA/);
    assert.match(view.innerHTML,/Ref2VA/);
    assert.match(view.innerHTML,/1344×768/);
    assert.match(view.innerHTML,/value="cloud"/);
    assert.doesNotMatch(view.innerHTML,/data-video-toggle="watermark"/);
    assert.equal(view.querySelector('.video-resolution').value,'custom');
    assert.equal(c.runPlatformLabel({nodeType:'video',node}),'本机 Tela');
    view.querySelector('.video-resolution').onchange({target:{value:'hd'}, stopPropagation(){}});
    assert.equal(node.telaTier,'hd');
});
test('smart video control submits locally once, recovers a polling failure, returns video',async()=>{
    const c=setup('smart-canvas',['videoApiProviders','providerVideoModels','renderApiVideoParams','renderVideoProviderControl',
        'filterJimengVideoModels','renderVideoModelControl','renderVideoResolutionControl','renderVideoAspectControl',
        'renderVideoDurationControl','renderVideoToggleControl','runApiVideoGeneration','imageRefsOnly','videoRefsOnly',
        'audioRefsOnly','resultMediaUrls']);
    c.settings.videoModel=ref;
    c.renderApiVideoParams();
    assert.match(c.dynamicParams.innerHTML,/768×1344/);
    assert.doesNotMatch(c.dynamicParams.innerHTML,/videoWatermark|videoTrustedAsset/);
    const calls=[];
    c.fetch=async (url,init)=>{
        calls.push({url,init});
        if(calls.length===2) throw new Error('connection lost');
        return {ok:true,json:async()=>calls.length===1 ? {task_id:'local',status:'queued'} :
            {task_id:'local',status:'succeeded',result:{videos:['/assets/output/test.mp4']}}};
    };
    const urls=await c.runApiVideoGeneration('A lake',[{kind:'image',url:'/assets/input/ref.png'}]);
    assert.equal(urls[0],'/assets/output/test.mp4');
    assert.equal(calls.filter(x=>x.init.method==='POST').length,1);
    assert.equal(calls[2].url,'/api/canvas-video/tela/local');
    assert.equal(JSON.parse(calls[0].init.body).images[0].url,'/assets/input/ref.png');
});
test('regular video generation keeps local refs and delivers the video to the output node',async()=>{
    const c=setup('canvas',['videoApiProviders','resolveVideoProviderId','t8VideoControls','t8VideoCatalog',
        'isChenyuH3Workflow','runVideoNode','resultMediaUrls','requestMetaFromResult','runSnapshot',
        'imageRefsOnly','videoRefsOnly','audioRefsOnly']);
    const node={id:'video',apiProvider:'tela',type:'video',model:ref,aspectRatio:'16:9',duration:5,telaTier:'custom',useFrameRoles:true};
    const out={};
    const input={url:'/assets/output/ref.png',kind:'image'};
    Object.assign(c,{
        nodes:[node],CANVAS_REFERENCE_IMAGE_MAX:20,mediaKindForRef:x=>x.kind,
        cascadeTargetIdFromOptions:()=>'',orderedSources:()=>[{prompt:'Room',refs:[input]}],
        outputForNode:()=>out, uid:()=>1, makePendingForRun:()=>({id:1}), refreshRunNodes(){},
        collectRunMeta:()=>({}), outputUrlValue:x=>x, appendOutputImages:(o,v)=>o.images=v,
        mergeGeneratedOutputs(){}, addGenerationLog(){}, isCascadeAbortError:()=>false,
        fetch:async(url,init)=>{
            const body=JSON.parse(init.body);
            assert.equal(body.images[0].url,input.url);
            assert.equal(body.images[0].role,undefined);
            assert.equal(body.tela_options.custom_size,'1344x768');
            return {ok:true,json:async()=>({task_id:'t',status:'running'})};
        },
        cascadeFetch:async()=>({ok:true,json:async()=>({status:'succeeded',task_id:'t',result:{videos:['/assets/output/movie.mp4']}})})
    });
    await c.runVideoNode(node.id,{cascade:true});
    assert.equal(node.runStatus,'done');
    assert.equal(out.images[0].kind,'video');
    assert.equal(out.images[0].url,'/assets/output/movie.mp4');
    assert.equal(out._pending.length,0);
});
test('cascade stop cancels the local queued job',async()=>{
    const c=setup('canvas',[]);
    const urls=[];
    c.fetch=async url=>{urls.push(url); return {ok:true,json:async()=>({task_id:'local',status:'queued'})}};
    await assert.rejects(c.CanvasTela.run(api.request(options),async()=>{throw Object.assign(new Error('stop'),{isCascadeAbort:true})}),/stop/);
    assert.equal(urls.at(-1),'/api/canvas-video/tela/local/cancel');
});

test('Ref2VA keeps manual settings until a shortcut is used, and shows knot priority',()=>{
    const js=read('js/drama-studio.js');
    const code=js.slice(js.indexOf('function telaStageSteps('),js.indexOf('async function installTelaRelease('));
    const pika='pika_h3_flex_ref2va_v1_bf16.safetensors';
    const turbo='minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors';
    const fields={};
    const $=id=>fields[id]??={value:'',dataset:{},toggleAttribute(){},append(){},replaceChildren(){}};
    const value=id=>$(id).value;
    const c={$,value,set:(id,text)=>{$(id).text=text},telaBackendState:{models:{loras:[pika,turbo].map(value=>({value}))}}};
    c.document={createElement:()=>({})};
    runInNewContext(code,c);
    $('telaModel').value='tela-ref2va-int8';
    $('telaLora').value=pika;
    $('telaLora2').value='style.safetensors';
    $('telaSteps').value='12';
    $('telaSampler').value='euler';
    c.fillTelaStage('telaLora');
    c.fillTelaStage('telaLora2',{mode:'last50'});
    c.syncTelaSamplingHint();
    assert.match($('configStatus').text,/12 步.*EULER/);
    assert.equal(value('telaSteps'),'12');
    c.applyTelaPikaPreset();
    assert.equal(value('telaSampler'),'lcm');
    assert.equal(value('telaShift'),'12/3');
    assert.equal(value('telaKnots'),'1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0');
    assert.equal(value('telaLora2'),'style.safetensors');
    $('telaSteps').value='12';
    c.syncTelaSamplingHint();
    assert.match($('configStatus').text,/时间表优先，6 步/);
    assert.equal($('telaQuickPika').ariaPressed,'true');
    $('telaShift').value='12/6';
    c.applyTelaPikaPreset(8);
    assert.equal(value('telaShift'),'12/6');
    assert.equal(value('telaSteps'),'8');
    assert.equal(value('telaKnots'),'1.0,0.972973,0.923077,0.8,0.685714,0.571429,0.333333,0.166667,0.0');
    assert.equal(value('telaLora'),pika);
    assert.equal(value('telaLora2'),'style.safetensors');
    assert.match($('telaLora2Range').textContent,/5～8/);
    assert.equal($('telaQuickPika').ariaPressed,'false');
    assert.equal($('telaQuickPika8').ariaPressed,'true');
    c.applyTelaPikaPreset(6);
    assert.equal(value('telaSteps'),'6');
    assert.equal(value('telaKnots'),'1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0');
    assert.match($('telaLora2Range').textContent,/4～6/);
    assert.equal($('telaQuickPika8').ariaPressed,'false');
    c.applyTelaQuickTurbo();
    assert.equal(value('telaSampler'),'euler');
    assert.equal(value('telaKnots'),'');
    assert.equal(value('telaShift'),'12/6');
    assert.match($('telaLora2Range').textContent,/5～8/);
    assert.equal(value('telaLora'),turbo);
    assert.equal($('telaQuickPika').ariaPressed,'false');
});
