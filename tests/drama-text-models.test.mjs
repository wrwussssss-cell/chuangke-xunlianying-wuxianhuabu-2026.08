import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const studio = readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
const ds = {id:'deepseek',name:'DeepSeek',chat_models:['deepseek-v4-pro','deepseek-flash']};
const flash = JSON.stringify([ds.id,'deepseek-flash']);
const cli = JSON.stringify(['codex','codex-default']);
const actual = 'gpt-6-test';
const qwen = {id:'local',name:'Local',chat_models:['qwen4-35b-a3b-compact','unused']};
const local = JSON.stringify([qwen.id,qwen.chat_models[0]]);
const envData = {providers:[ds],drama_codex_available:true,drama_codex_models:[actual]};
function setup(initial={}){
    const controls = new Map();
    const dom = id=>{
        if(!controls.has(id)) controls.set(id,{
            value:'',options:[],classList:{toggle(){}},
            replaceChildren(...opts){this.options=opts;this.value=opts[0]?.value || '';},
            add(o){o.remove=()=>this.options.splice(this.options.indexOf(o),1); this.options.push(o);},
        });
        return controls.get(id);
    };
    const requests=[];
    const context = {
        document:{getElementById:dom},window:{},location:{hash:''},setTimeout,clearTimeout,AbortController,initial,
        Option:class {constructor(textContent,value){Object.assign(this,{textContent,value,dataset:{}});}},
        async fetch(path,options){
            if(path==='/api/providers') return {ok:true,json:async()=>context.data};
            if(path==='/api/gemini-cli/status'){
                if(context.data.offline) throw new Error('CLI status unavailable');
                return {ok:true,json:async()=>context.data.status};
            }
            assert.equal(path,'/api/canvas-llm');
            requests.push(JSON.parse(options.body));
            return {ok:true,json:async()=>({text:'{"ok":true}'})};
        },
    };
    const api = runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,
        'project=initial;refreshActions=()=>{};commit=p=>{project=p;};return {loadModels,requestLLM,activeVideoPromptPlanner,visionPlannerCandidates,setProjectPlanner,setVideoPromptPlanner,current:()=>project};})();'),context);
    return {...api,dom,requests,async load(data=envData){context.data=data;await api.loadModels();}};
}
test('0455 Only an installed and signed-in Antigravity joins Flash and the single local GPT choice',async()=>{
    for(const provider of [{id:'gemini-cli'},{id:'private',protocol:'gemini-cli'}]){
        const model='gemini-4-neon-high';
        const data={...envData,providers:[ds,{...provider,name:'Antigravity',chat_models:[model]}]};
        const h=setup();
        for(const [installed,logged_in,offline] of [[true,true,false],[true,false,false],[false,true,false],
            [true,null,false],[true,true,true]]){
            await h.load({...data,status:{provider:'antigravity',installed,logged_in},offline});
            const expected=installed && logged_in && !offline ? [flash,JSON.stringify([provider.id,model]),cli] : [flash,cli];
            for(const id of ['homePlanner','planner','autoPlannerSelect','videoPromptPlanner','autoVideoPromptPlanner']){
                assert.deepEqual(h.dom(id).options.map(o=>o.value).filter(Boolean),expected);
            }
            assert.equal(h.requests.length,0);
        }
    }
});
test('Flash remains first, CLI is independent of image settings and Qwen A3B stays selectable',async()=>{
    const h=setup();
    const data={...envData,providers:[qwen,ds,{id:'codex',protocol:'codex',image_models:[],chat_models:[actual,'gpt-image-2']}]};
    await h.load(data);
    for(const id of ['homePlanner','planner','autoPlannerSelect','videoPromptPlanner','autoVideoPromptPlanner']){
        assert.deepEqual(h.dom(id).options.map(o=>o.value).filter(Boolean),[flash,local,cli]);
    }
    h.dom('homePlanner').value=cli;
    await h.load(data);
    assert.equal(h.dom('homePlanner').value,cli);
    h.setProjectPlanner(cli);
    assert.equal(h.activeVideoPromptPlanner(),cli);
    assert.equal(h.dom('autoPlannerSelect').value,cli);
    assert.deepEqual([...h.visionPlannerCandidates()],[cli]);
    h.setVideoPromptPlanner(local);
    assert.equal(h.activeVideoPromptPlanner(),local);
    await h.load(data);
    assert.equal(h.current().planner,cli);
    assert.equal(h.dom('autoVideoPromptPlanner').value,local);
});
test('clean install can use CLI without injecting a platform, keeps full input and never submits through DeepSeek',async()=>{
    const h=setup({planner:cli});
    const providers=[];
    await h.load({...envData,providers});
    assert.equal(providers.length,0);
    assert.equal(h.dom('planner').value,cli);
    await h.requestLLM('任务','原稿','前置',true,['/assets/a.png'],cli,{allowThinking:true});
    const [dto]=h.requests;
    assert.equal(dto.provider,'codex');
    assert.equal(dto.model,'codex-default');
    assert.equal(dto.drama_codex,true);
    assert.equal(dto.allow_thinking,undefined);
    assert.deepEqual(dto.images,['/assets/a.png']);
    assert.match(dto.message,/任务.*前置.*原稿/s);
    assert.equal(dto.structured_plan,true);
});
test('disabled or missing CLI stays visible to saved projects and cannot fall back to a different provider',async()=>{
    for(const data of [{providers:[ds]}, {...envData,drama_codex_available:false},
        {...envData,providers:[ds,{id:'codex',protocol:'codex',enabled:false}]}]){
        const h=setup({planner:cli,videoPromptPlanner:cli});
        await h.load(data);
        assert.equal(h.current().planner,cli);
        assert.equal(h.dom('autoPlannerSelect').value,cli);
        assert.equal(h.activeVideoPromptPlanner(),cli);
        assert.equal(h.dom('homePlanner').value,flash);
        await assert.rejects(h.requestLLM('任务','原稿','',true,[],cli),/GPT CLI/);
        assert.equal(h.requests.length,0);
    }
});
test('saved local Qwen choice does not become a cloud request on another computer',async()=>{
    const h=setup({planner:local});
    await h.load();
    assert.equal(h.current().planner,local);
    assert.equal(h.activeVideoPromptPlanner(),local);
    await assert.rejects(h.requestLLM('任务','原稿','',true,[],local),/关闭|未启用|不可用/);
    assert.equal(h.requests.length,0);
});
test('custom CLI platform keeps the explicit model and refuses an ID reused by a non-CLI platform',async()=>{
    const p={id:'my-local',protocol:'codex',chat_models:[actual]};
    const selected=JSON.stringify([p.id,actual,'codex']);
    const h=setup({planner:selected});
    await h.load({...envData,providers:[p,ds]});
    assert.equal(h.dom('planner').value,selected);
    assert.equal(h.dom('homePlanner').options.find(o=>o.textContent==='GPT CLI').value,JSON.stringify([p.id,'codex-default','codex']));
    await h.requestLLM('任务','原稿','',true,[],selected);
    assert.equal(h.requests[0].provider,p.id);
    assert.equal(h.requests[0].model,actual);
    assert.equal(h.requests[0].drama_codex,true);
    h.setProjectPlanner(selected);
    await h.load({...envData,providers:[{...p,protocol:'openai'},ds]});
    await assert.rejects(h.requestLLM('任务','原稿','',true,[],selected),/GPT CLI/);
    assert.equal(h.requests.length,1);
});
