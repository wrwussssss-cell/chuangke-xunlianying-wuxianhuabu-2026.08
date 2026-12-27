import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../static/' + file,import.meta.url),'utf8');
const studio = read('js/drama-studio.js');
const html = read('drama-studio.html');
const cli = JSON.stringify(['codex','codex-default']);
const deep = JSON.stringify(['deepseek','deepseek-flash']);
const old = JSON.stringify(['codex','gpt-old']);
const custom = JSON.stringify(['second','gpt-saved','codex']);
const baseIds = ['planner','autoPlannerSelect'];
const videoIds = ['videoPromptPlanner','autoVideoPromptPlanner'];
const data = {
    providers:[
        {id:'deepseek',name:'DeepSeek',chat_models:['deepseek-flash']},
        {id:'second',protocol:'codex',chat_models:['gpt-saved']},
        {id:'codex',protocol:'codex',chat_models:['gpt-old','gpt-image-2']},
    ],
    drama_codex_available:true,drama_codex_models:['gpt-a','gpt-b','gpt-c','gpt-a']
};
function setup(initial={}){
    const fields=new Map(),calls=[];
    function field(id){
        if(!fields.has(id)) fields.set(id,{value:'',options:[],dataset:{},classList:{toggle(){}},
            replaceChildren(...items){this.options=items;this.value=items[0]?.value || '';},
            add(item){this.options.push(item);}
        });
        return fields.get(id);
    }
    const ctx={
        document:{getElementById:field},location:{hash:''},window:{},initial,
        Option:class {constructor(textContent,value){Object.assign(this,{textContent,value,dataset:{}});}},
        setTimeout,clearTimeout,AbortController,
        async fetch(path,options){
            if(path==='/api/providers') return {ok:true,json:async()=>ctx.data};
            assert.equal(path,'/api/canvas-llm');
            calls.push(JSON.parse(options.body));
            return {ok:true,json:async()=>({text:'{"ok":true}'})};
        }
    };
    const api=runInNewContext(studio.replace(/\binit\(\);\s*\}\)\(\);\s*$/u,`
        project=initial; refreshActions=()=>{}; commit=p=>{project=p;};
        return { loadModels, requestLLM, setProjectPlanner, activeVideoPromptPlanner,
            switchCard(next){
                project=next;
                showSavedTextChoices(next);
                $('planner').value=next.planner;
                syncVideoPromptPlannerUI();
            }
        };
    })();`),ctx);
    return {...api,field,calls,
        load(d=data){ctx.data=d;return api.loadModels();},
        single(id,expected){
            const items=field(id).options.filter(o=>o.textContent.startsWith('GPT CLI'));
            assert.deepEqual(items.map(o=>o.value),[expected],id);
            return items[0];
        }
    };
}
test('five selectors offer one CLI entry, even with multiple providers and model refresh',async()=>{
    const h=setup({planner:deep});
    for(let k=0;k<2;k++){
        await h.load();
        for(const id of ['homePlanner',...baseIds,...videoIds]) assert.equal(h.single(id,cli).textContent,'GPT CLI');
    }
    h.setProjectPlanner(cli);
    await h.requestLLM('task','input','',true,[],h.activeVideoPromptPlanner());
    assert.equal(h.calls[0].model,'codex-default');
    assert.equal(h.calls[0].drama_codex,true);
});
test('two different saved CLI models stay pinned without leaking to the new project form or another card',async()=>{
    const h=setup({planner:old,videoPromptPlanner:custom});
    await h.load();
    h.single('homePlanner',cli);
    for(const [ids,target] of [[baseIds,old],[videoIds,custom]]){
        for(const id of ids){h.single(id,target);assert.equal(h.field(id).value,target);}
        await h.requestLLM('task','input','',true,[],target);
    }
    assert.deepEqual(h.calls.map(x=>[x.provider,x.model]),[['codex','gpt-old'],['second','gpt-saved']]);
    h.switchCard({planner:deep});
    for(const id of [...baseIds,...videoIds]) h.single(id,cli);
    assert.equal(h.activeVideoPromptPlanner(),deep);
});
test('missing saved model is not replaced or sent to a different provider',async()=>{
    const h=setup({planner:old});
    await h.load({...data,providers:[data.providers[0],data.providers[1]]});
    assert.match(h.single('planner',old).textContent,/不可用/);
    await assert.rejects(h.requestLLM('task','input','',true,[],old),/GPT CLI/);
    assert.equal(h.calls.length,0);
    h.setProjectPlanner(deep);
    h.single('planner',JSON.stringify(['second','codex-default','codex']));
});
test('delivery belongs to the project header only and retains its action and busy lock',()=>{
    const header=html.match(/<header class="project-context">[\s\S]*?<\/header>/)[0];
    assert.equal(html.match(/id="openDelivery"/g)?.length,1);
    assert.match(header,/id="projectTools"[\s\S]*id="openDelivery"[^>]*>视频项目交付<\/button>/);
    assert.doesNotMatch(html+studio,/openVideos|打开视频归档/);
    assert.ok(studio.includes("$('openDelivery').addEventListener('click',()=>openDelivery())"));
    assert.match(studio,/\[[^\n]*'openDelivery'[^\n]+disabled = busy/);
    assert.match(studio,/openSegmentActions\(episodeIds \? '全自动 · 交付' : '视频项目交付'\)/);
    assert.match(html,/id="archiveVideo"/);
});
