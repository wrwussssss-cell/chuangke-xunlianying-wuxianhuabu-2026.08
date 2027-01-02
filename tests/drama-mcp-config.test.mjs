import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js', import.meta.url), 'utf8');
const entry = /\binit\(\);\s*\}\)\(\);\s*$/u;
const key = 'studio.drama.editor.workflows';
const path = '/api/drama/studio-config';
const video = {providerKind:'api',providerId:'chenyu',modelId:'wf_example'};
const image = {providerKind:'gpt-image',providerId:'codex',modelId:'gpt-image-2',codexOnly:true};
const response = body => ({ok:true,status:200,json:async()=>body});

async function page(settings, sync){
    const storage = new Map([[key, JSON.stringify(settings)]]);
    const localStorage = {getItem:k=>storage.get(k) ?? null, setItem:(k,v)=>storage.set(k,v)};
    const requests = [];
    async function fetch(url, options={}){
        if(url === '/api/auth/status') return response({authenticated:true,username:'editor'});
        const row = {url, method:options.method || 'GET', body:options.body && JSON.parse(options.body)};
        requests.push(row);
        return response({data:await sync(row)});
    }
    const ui = runInNewContext(studio.replace(entry, 'refreshStudioLibrary = readProject = create = open = openHome = wire = loadModels = retryCharacterArchives = refreshActions = message = () => {};\n' +
        'return {init, finishGenerationConfig, wait:()=>routeMirror};\n})();'), {
        location:{hash:'',hostname:'localhost'}, window:{addEventListener(){}},
        document:{getElementById:()=>({close(){},value:'3',hidden:true})},
        fetch,localStorage,AbortSignal,setInterval(){},structuredClone
    });
    await ui.init();
    return {...ui, requests, saved:()=>JSON.parse(storage.get(key))};
}

test('初始化只补空镜像，保留本地线路，过滤凭据和无关设置',async()=>{
    const selected = {image,video:{...video,api_key:'omit',telaOptions:{auth_token:'omit',server_url:'omit'}},
        privateState:'omit',gptCliConcurrency:3};
    const ui = await page(selected,()=>({routes:{}}));
    await ui.wait();
    assert.deepEqual(ui.requests.map(r=>[r.url,r.method]),[[path,'GET'],[path,'PUT']]);
    const {body} = ui.requests[1];
    assert.equal(body.ifEmpty,true);
    assert.equal(body.expectedOwner,'editor');
    assert.deepEqual(body.routes.image,image);
    assert.equal(body.routes.gptCliConcurrency,3);
    assert.ok(!JSON.stringify(body).includes('omit'));
    assert.deepEqual(ui.saved(),selected);
});

test('服务端已有线路不覆盖，新浏览器的默认视频线路不触发迁移',async()=>{
    const settings = {image,video};
    const ui = await page(settings,()=>({routes:{video:{...video,modelId:'other'}}}));
    await ui.wait();
    assert.deepEqual(ui.requests.map(r=>r.method),['GET']);
    assert.deepEqual(ui.saved(),settings);
    const first = await page({},()=>({routes:{}}));
    await first.wait();
    assert.equal(first.requests.length,0);
    assert.equal(first.saved().video.providerKind,'comfyui');
    first.finishGenerationConfig('image',image);
    await first.wait();
    assert.equal(first.requests[0].body.changedKind,'image');
    assert.deepEqual(first.requests[0].body.routes.video,first.saved().video);
});

test('线路镜像失败不阻塞本地保存，快速切换按保存顺序只同步选中用途',async()=>{
    const ui = await page({image,video},row=>{
        if(row.method==='GET' || row.body.changedKind==='video') throw new Error('offline');
        return {};
    });
    ui.finishGenerationConfig('video',{...video,modelId:'wf_updated'});
    ui.finishGenerationConfig('image',image);
    assert.equal(ui.saved().video.modelId,'wf_updated');
    assert.deepEqual(ui.saved().image,image);
    await ui.wait();
    assert.deepEqual(ui.requests.map(r=>r.method),['GET','PUT','PUT']);
    assert.equal(ui.requests[1].body.ifEmpty,false);
    assert.equal(ui.requests[1].body.changedKind,'video');
    assert.equal(ui.requests[2].body.changedKind,'image');
    assert.deepEqual(ui.requests[2].body.routes.image,image);
});
