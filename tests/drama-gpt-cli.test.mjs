// No network, Codex process or actual image generation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/drama-studio.html', import.meta.url), 'utf8');
const cli = { providerKind:'gpt-image', codexOnly:true, providerId:'codex', modelId:'gpt-image-2', resolution:'2k', quality:'high' };
const legacy = { providerKind:'gpt-image', providerId:'gpt-cli', modelId:'image_generation', resolution:'2k', quality:'auto' };
const provider = { id:'codex', protocol:'codex', enabled:true, has_key:false, image_models:['gpt-image-2'] };
const other = { id:'plain', protocol:'openai', enabled:true, has_key:true, image_models:['gpt-image-2'] };
const providerPath = '/api/providers';
const cliStatus = '/api/codex/status';
const normal = '/api/canvas-image-tasks';
const loggedIn = { installed:true, logged_in:null, image2_helper_installed:true, image_login_available:true };
const tick = () => new Promise(resolve=>setImmediate(resolve));

function harness(config = {}, reply = path=>path===providerPath ? {providers:[other,provider]} : loggedIn) {
    const calls = [], fields = new Map(), stored = new Map();
    const field = id=>{
        if(!fields.has(id)) fields.set(id,{
            options:[], value:'', classList:{toggle(){}}, close(){},
            querySelector:key=>field(id+key),
            replaceChildren(...options){ this.options=options; this.value=options[0]?.value || ''; },
            append(option){ this.options.push(option); },
        });
        return fields.get(id);
    };
    field('workflowKind').value='image';
    field('generationRoute').value='gpt-cli';
    const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
    assert.match(studio, entry);
    const api = runInNewContext(studio.replace(entry,`
        config = initial;
        providerList = initialProviders;
        project = {ratio:'9:16'};
        refreshActions = ()=>{};
        return {renderGenerationRoute,showGenerationRoute,checkGptCliStatus,syncGptCliSize,saveConfig,
            renderImageService,submit,poll,pollImage,imageConcurrency,effectiveConfig,
            renderAssetCliRecords,renderStoryboardCliRecord,
            async resumeAsset(task){
                const asset={id:'a',kind:'scene',name:'小屋',versions:[],imageTask:task};
                project.assets=[asset];
                setAssetImageState=publishProduction=()=>{};
                withAsset=next=>project.assets[0]=next;
                await generateAssetReference(asset,{});
                return project.assets[0];
            },
            async generateBoard(){
                let seg={id:'s',source:'树林'};
                selectedSegment=()=>seg;
                withSegment=next=>seg=next;
                requireAssets=renderSegments=publishProduction=()=>{};
                referencesFor=segmentDialogue=()=>[];
                styleDirective=()=>'';
                await makeStoryboard();
                return seg;
            },
            providers(list){providerList=list;},
            async peak(requested=5,restoreLocal=false){
                let active=0,max=0;
                setAssetImageState = renderAssetImageStates = ()=>{};
                trackAutoActivity = (_type,_label,action)=>action();
                generateAssetReference = async ()=>{
                    max=Math.max(++active,max);
                    await tick();
                    active--;
                };
                const queue=Array.from({length:8},(_,id)=>({id,kind:'scene'}));
                if(restoreLocal) queue[1].imageRequest={mapping:{providerKind:'comfyui'}};
                const {completed}=await dispatchAssetImages({},queue,requested,()=>{});
                return {completed,max};
            }};
    })();`), {
        initial:config, initialProviders:[other,provider], location:{hash:''}, window:{}, document:{getElementById:field},
        Option:function(text,value){return {text,textContent:text,value};},
        localStorage:{setItem:(k,v)=>stored.set(k,JSON.parse(v))}, AbortSignal, tick,crypto:{randomUUID},
        setTimeout:fn=>queueMicrotask(fn),
        async fetch(path,opts){
            calls.push({path,body:opts?.body && JSON.parse(opts.body)});
            const payload=await reply(path);
            const status=payload.httpStatus || 200;
            return {ok:status<400,status,json:async()=>payload};
        },
    });
    return {...api,field,calls,stored};
}

test('GPT CLI 单独列出，登录检测后保存并还原。分镜图可用，视频隐藏，API 档位不变', async ()=>{
    assert.match(html, /<option value="gpt-cli">GPT CLI<\/option>/);
    assert.match(html,/优先请求 <strong>GPT-Image-2\.6 Sunburst<\/strong>/);
    assert.match(html,/仅在登录线路不支持指定模型时由服务端自动选择/);
    assert.match(html,/优先请求高质量。模型、尺寸和画质以服务端返回为准/);
    assert.match(html, /href="\/static\/api-settings\.html(?:\?v=[^"]+)?"/);
    const h=harness({imageLimits:{original:5},video:{providerKind:'api',providerId:'video',modelId:'v1'}});
    h.renderGenerationRoute();
    assert.equal(h.field('saveConfig').disabled,true);
    await tick();
    assert.equal(h.field('saveConfig').disabled,false);
    assert.equal(h.field('gptCliGeneration').hidden,false);
    assert.match(h.field('gptCliModel').options[0].text,/旧配置名/);
    for(const id of ['gptImageControls','externalGeneration','comfyGeneration','apiImageConcurrencyField']){
        assert.equal(h.field(id).hidden,true);
    }
    h.field('gptCliResolution').value='2k';
    h.syncGptCliSize();
    assert.match(h.field('gptCliSize').textContent,/2048 × 1152/);
    await h.saveConfig();
    assert.deepEqual(h.stored.get('workflows').image,cli);
    assert.deepEqual(h.stored.get('workflows').imageLimits,{original:5});
    h.renderImageService();
    assert.match(h.field('imageServiceLabel').textContent,/GPT CLI.*2K/);
    assert.match(h.field('imageServiceLabel').textContent,/优先请求 GPT-Image-2\.6 Sunburst/);
    h.field('workflowKind').value='storyboard';
    h.showGenerationRoute();
    await tick();
    assert.equal(h.field('generationRoute').value,'gpt-cli');
    assert.equal(h.field('gptCliResolution').value,'2k');
    assert.match(h.field('gptCliSize').textContent,/1152 × 2048/);
    await h.saveConfig();
    assert.deepEqual(h.stored.get('workflows').storyboard,cli);
    h.providers([{id:'video',video_models:['v1']}]);
    h.field('workflowKind').value='video';
    h.showGenerationRoute();
    assert.equal(h.field('generationRoute').value,'api');
    assert.equal(h.field('generationRoute').querySelector('[value="gpt-cli"]').disabled,true);
    assert.equal(h.field('gptCliGeneration').hidden,true);
    assert.deepEqual(h.calls.map(c=>c.path),[providerPath,cliStatus,providerPath,cliStatus]);
});

test('优先读取 codex 和 gpt-image-2，尊重已保存的 CLI 平台与生图模型',async()=>{
    const custom={...provider,id:'my-cli',image_models:['custom-1','custom-2']};
    const providers=[other,custom,{...provider,image_models:['$imagegen','extra-model','gpt-image-2']}];
    const reply=path=>path===providerPath ? {providers} : loggedIn;
    const first=harness({},reply);
    await first.checkGptCliStatus();
    assert.equal(first.field('gptCliProvider').options.length,2);
    assert.equal(first.field('gptCliProvider').value,'codex');
    assert.equal(first.field('gptCliModel').options.length,2);
    assert.equal(first.field('gptCliModel').value,'gpt-image-2');
    const saved={...cli,providerId:'my-cli',modelId:'custom-2'};
    const restored=harness({image:saved},reply);
    restored.showGenerationRoute();
    await tick();
    assert.equal(restored.field('gptCliProvider').value,'my-cli');
    assert.equal(restored.field('gptCliModel').value,'custom-2');
    await restored.saveConfig();
    assert.deepEqual(restored.stored.get('workflows').image,saved);
});

test('CLI 缺失、停用、协议异常或无生图模型时，引导到 CLI 设置，可重新检测',async()=>{
    let providers=[];
    const h=harness({},path=>path===providerPath ? {providers} : loggedIn);
    for(const items of [[other],[{...provider,enabled:false}],[{...provider,protocol:'openai'}],[{...provider,image_models:['$imagegen']}]]){
        providers=items;
        await h.checkGptCliStatus();
        assert.match(h.field('gptCliStatus').textContent,/CLI 设置 → GPT CLI/);
        assert.equal(h.field('saveConfig').disabled,true);
        assert.equal(h.field('gptCliRetry').disabled,false);
        await assert.rejects(h.submit('image','画面',{mapping:cli}),/不可用/);
    }
    assert.ok(h.calls.every(item=>item.path===providerPath));
    providers=[provider];
    await h.checkGptCliStatus();
    assert.equal(h.field('saveConfig').disabled,false);
});

test('旧版临时标识禁止直接提交，重新选择并保存后迁移到现有 CLI 设置',async()=>{
    const h=harness({image:legacy});
    await assert.rejects(h.submit('image','画面',{}),/重新选择/);
    assert.equal(h.calls.length,0);
    h.showGenerationRoute();
    await tick();
    assert.match(h.field('configStatus').textContent,/重新保存/);
    await h.saveConfig();
    assert.deepEqual(h.stored.get('workflows').image,cli);
});

test('缺工具、缺凭据或旧服务时不能保存，可重新检测，切换其他线路后忽略旧响应',async()=>{
    let result={httpStatus:404};
    const h=harness({},path=>path===providerPath ? {providers:[provider]} : result);
    await h.checkGptCliStatus();
    assert.match(h.field('gptCliStatus').textContent,/重启/);
    assert.equal(h.field('gptCliRetry').disabled,false);
    for(const [status,expected] of [
        [{...loggedIn,installed:false},/Codex CLI/],
        [{...loggedIn,image2_helper_installed:false},/^未找到 GPT Image 2 生图工具，请安装后重新检测。$/],
        [{...loggedIn,image_login_available:false},/登录凭据/],
        [{...loggedIn,image_login_available:undefined},/重启/],
    ]){
        result=status;
        await h.checkGptCliStatus();
        assert.match(h.field('gptCliStatus').textContent,expected);
        assert.equal(h.field('saveConfig').disabled,true);
        await assert.rejects(h.saveConfig(),/登录/);
    }
    result=loggedIn;
    await h.checkGptCliStatus();
    assert.equal(h.field('saveConfig').disabled,false);
    let resolve;
    result=new Promise(ok=>{resolve=ok;});
    const pending=h.checkGptCliStatus();
    await tick();
    h.field('generationRoute').value='api';
    h.providers([]);
    h.renderGenerationRoute();
    resolve(loggedIn);
    await pending;
    assert.equal(h.field('saveConfig').disabled,true);
    assert.match(h.field('configStatus').textContent,/API/);
});

test('资产图和分镜图复用画布生图接口，带 CLI 限定、真实平台和模型、比例、参考图',async()=>{
    const custom={...cli,providerId:'cli2',modelId:'custom-model'};
    const h=harness({image:custom},path=>path===normal ? {task_id:'cli-id'} : {status:'succeeded',result:{images:['/output/generated.png']}});
    h.providers([{...provider,id:'cli2',image_models:['custom-model']}]);
    const refs=[{url:'/assets/face.png',name:'参考人物'}];
    for(const [kind,ratio,resolution,size] of [
        ['image','1:1','1k','1024x1024'],['image','16:9','2k','2048x1152'],['storyboard','9:16','4k','2160x3840'],
    ]){
        const task=await h.submit(kind,'插画',{mapping:{...custom,resolution,quality:'auto'},refs,ratio});
        assert.equal(task.node,'gpt-image');
        assert.equal(task.route.providerId,'cli2');
        assert.equal(task.route.codexOnly,true);
        assert.deepEqual(h.calls.at(-1),{path:normal,body:{codex_only:true,provider_id:'cli2',model:'custom-model',
            prompt:'插画',size,aspect_ratio:ratio,resolution,quality:'high',n:1,
            reference_images:[{...refs[0],kind:'image',role:'reference_image'}]}});
        assert.equal(await h.poll(task,'image'),'/output/generated.png');
        assert.equal(h.calls.at(-1).path,normal+'/cli-id');
    }
    await assert.rejects(h.submit('video','不要提交',{mapping:cli}),/图片生成/);
    assert.equal(h.calls.length,6);
});

test('GPT CLI 在旧项目恢复时重算为五路，不回落到收费 API，长时轮询不占用 GPT 图片平台设置',async()=>{
    let polls=0;
    const h=harness({image:cli},path=>{
        if(path===normal) return h.calls.at(-1).body.codex_only ? {httpStatus:400,detail:'CLI 不可用'} : {task_id:'normal-id'};
        return ++polls<2005 ? {status:'running'} : {status:'succeeded',result:{images:['/output/long.png']}};
    });
    assert.equal(h.imageConcurrency(1),5);
    const {completed,max}=await h.peak();
    assert.equal(completed,8);
    assert.equal(max,5);
    await assert.rejects(h.submit('image','画面',{ratio:'1:1'}),/CLI 不可用/);
    assert.deepEqual(h.calls.map(c=>c.path),[normal]);
    assert.equal(await h.poll({node:'gpt-image',id:'test',route:cli},'image'),'/output/long.png');
    const mapping={providerKind:'gpt-image',providerId:'plain',modelId:'gpt-image-2',quality:'medium'};
    await h.submit('image','其他平台',{mapping,ratio:'1:1'});
    assert.equal(h.calls.at(-1).path,normal);
    assert.equal(h.calls.at(-1).body.quality,'medium');
    assert.ok(!Object.hasOwn(h.calls.at(-1).body,'codex_only'));
});

test('GPT CLI 档位独立保存，分镜线路不覆盖资产并发，混入本地任务保留串行',async()=>{
    assert.match(html,/id="gptCliConcurrency".*value="5" selected/);
    for(const limit of [1,2,3,4,5]){
        const h=harness({image:cli,imageLimits:{codex:3}});
        h.showGenerationRoute();
        await tick();
        assert.equal(h.field('gptCliConcurrency').value,'5');
        assert.equal(h.field('gptCliConcurrencyField').hidden,false);
        h.field('gptCliConcurrency').value=String(limit);
        await h.saveConfig();
        const saved=h.stored.get('workflows');
        assert.equal(saved.gptCliConcurrency,limit);
        assert.deepEqual(saved.image,cli);
        assert.equal(saved.imageLimits.codex,3);
        const restored=harness(saved);
        restored.showGenerationRoute();
        await tick();
        assert.equal(restored.field('gptCliConcurrency').value,String(limit));
        assert.equal(restored.imageConcurrency(1),limit);
        assert.equal((await restored.peak()).max,limit);
        assert.equal((await restored.peak(2)).max,Math.min(2,limit));
        assert.equal((await restored.peak(5,true)).max,1);
        h.field('workflowKind').value='storyboard';
        h.showGenerationRoute();
        await tick();
        assert.equal(h.field('gptCliConcurrencyField').hidden,true);
        h.field('gptCliConcurrency').value='4';
        await h.saveConfig();
        assert.equal(h.stored.get('workflows').gptCliConcurrency,limit);
    }
    assert.equal(harness({image:cli,gptCliConcurrency:99}).imageConcurrency(1),5);
    assert.equal(harness({image:{...cli,codexOnly:false},imageLimits:{codex:2},gptCliConcurrency:5}).imageConcurrency(1),2);
});

const receipt={
    requested_model:'gpt-image-2.6-sunburst',actual_model:'',model_status:'requested',main_model:'gpt-5.4',
    requested_size:'720x1280',sent_size:'720x1280',source_size:'1024x1536',final_size:'720x1280',
};
const imageResponse=(gpt_cli)=>({status:'succeeded',result:{
    images:['/output/gpt_cli.png'],model:'not-a-confirmed-image-model',gpt_cli,
}});

test('资产续查将生图回执存入版本，可独立查阅未采用图的实际模型和四种尺寸',async()=>{
    const h=harness({image:cli},()=>imageResponse({...receipt,debug:'不应持久化'}));
    const saved=await h.resumeAsset({id:'asset-test',node:'gpt-image',route:cli});
    assert.deepEqual({...saved.versions[0].generation.gpt_cli},receipt);
    assert.equal(saved.imageTask,null);
    const confirmed={...receipt,model_status:'confirmed',actual_model:'confirmed-image-model'};
    const asset=JSON.parse(JSON.stringify(saved));
    asset.versions.push({id:'v2',generation:{gpt_cli:confirmed}});
    h.renderAssetCliRecords(asset,asset.versions[0]);
    assert.equal(h.field('assetCliRecord').hidden,false);
    assert.match(h.field('assetCliSummary').textContent,/版本 1.*已请求，未确认/);
    const text=h.field('assetCliText').textContent;
    assert.match(text,/优先请求模型 +gpt-image-2\.6-sunburst/);
    assert.match(text,/实际生图模型 +服务端未确认/);
    assert.doesNotMatch(text,/not-a-confirmed|不应持久化/);
    assert.match(text,/Codex 主模型 +gpt-5\.4/);
    assert.match(text,/请求尺寸 +720 × 1280\n发送尺寸 +720 × 1280\n原图尺寸 +1024 × 1536\n最终尺寸 +720 × 1280/);
    assert.match(text,/缩放或裁切/);
    h.field('assetCliVersion').value='v2';
    h.field('assetCliVersion').onchange();
    assert.match(h.field('assetCliSummary').textContent,/版本 2.*已确认/);
    assert.match(h.field('assetCliText').textContent,/实际生图模型 +confirmed-image-model（已确认）/);
    assert.equal(asset.adopted,asset.versions[0].id);
    h.renderAssetCliRecords({versions:[{id:'old',generation:cli}]});
    assert.equal(h.field('assetCliRecord').hidden,true);
});

test('分镜图回填记录跟随图片地址，自动选择和未确认不会误标实际模型',async()=>{
    const auto={...receipt,model_status:'auto',tool_model:'gpt-image-2-codex',source_quality:'medium',source_size:'1051x1496'};
    const h=harness({image:{...cli,resolution:'1k'}},path=>path===normal ? {task_id:'board'} : imageResponse(auto));
    const board=await h.generateBoard();
    assert.deepEqual({...board.storyboardGeneration.gpt_cli},auto);
    assert.equal(h.calls[0].body.size,'720x1280');
    h.renderStoryboardCliRecord(board);
    assert.equal(h.field('storyboardCliRecord').hidden,false);
    assert.match(h.field('storyboardCliSummary').textContent,/服务端自动选择/);
    assert.match(h.field('storyboardCliText').textContent,/服务端工具 gpt-image-2-codex，具体版本未回传/);
    assert.match(h.field('storyboardCliText').textContent,/原图画质 +medium/);
    assert.match(h.field('storyboardCliText').textContent,/原图尺寸 +1051 × 1496\n最终尺寸 +720 × 1280/);
    assert.doesNotMatch(h.field('storyboardCliText').textContent,/not-a-confirmed|已确认|实际生图模型 +gpt-image/);
    board.storyboardGeneration.gpt_cli.model_status='confirmed';
    h.renderStoryboardCliRecord(board);
    assert.match(h.field('storyboardCliSummary').textContent,/未确认/);
    h.renderStoryboardCliRecord({...board,storyboard:'/output/replaced.png'});
    assert.equal(h.field('storyboardCliRecord').hidden,true);
});

test('旧任务无回执或普通 GPT 图片任务时不捏造 CLI 生成记录',async()=>{
    const h=harness({},path=>imageResponse(path.endsWith('/old') ? undefined : receipt));
    const old=await h.pollImage({node:'gpt-image',id:'old',route:cli});
    const other=await h.pollImage({node:'gpt-image',id:'ordinary',route:{providerId:'platform'}});
    assert.equal(old.cliRecord,undefined);
    assert.equal(other.cliRecord,undefined);
    assert.equal(old.url,other.url);
});
