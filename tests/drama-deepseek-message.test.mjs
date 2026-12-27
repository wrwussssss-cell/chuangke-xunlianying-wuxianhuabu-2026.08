import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = name=>readFileSync(new URL('../static/js/'+name,import.meta.url),'utf8');
function harness(){
    const requests = [];
    const env = {
        window:{}, document:{getElementById:()=>({})}, location:{hash:''},
        AbortController, setTimeout, clearTimeout,
        async fetch(path,opts){
            assert.equal(path,'/api/canvas-llm');
            requests.push(JSON.parse(opts.body));
            return {ok:true, json:async()=>({text:requests.length===1 ? '{' : '{"ok":true}'})};
        },
    };
    runInNewContext(source('drama-engine/aifisher-core.js'),env);
    const run = runInNewContext(source('drama-studio.js').replace(/\binit\(\);\s*\}\)\(\);\s*$/u,
        'return requestLLM;})();'),env);
    return {run,requests};
}
test('短剧 DeepSeek 把任务、前置资料和本次输入按顺序放入唯一用户消息，修复回合保留资料及图片',async()=>{
    const {run,requests}=harness();
    const result=await run('全局要求','当次稿件','上集背景',true,['/assets/reference.png'],
        JSON.stringify(['deepseek','deepseek-flash']));
    assert.equal(result.ok,true);
    assert.equal(requests.length,2);
    for(const r of requests){
        assert.equal(r.system_prompt,'');
        assert.deepEqual(r.messages,[]);
        assert.ok(r.message.startsWith('全局要求\n\n【任务输入】\n\n剧本前置资料，仅供了解人物或场景，不属于本次分段正文。\n上集背景\n\n'));
        assert.ok(r.message.includes('当次稿件'));
        assert.equal(r.message.split('全局要求').length,2);
        assert.equal(r.message.split('上集背景').length,2);
        assert.equal(r.allow_thinking,true);
        assert.equal(r.structured_plan,true);
        assert.deepEqual(r.images,['/assets/reference.png']);
    }
    assert.notEqual(requests[0].message, requests[1].message);
});
test('无前置资料不产生空段落，其他线路保留原始角色',async()=>{
    const {run,requests}=harness();
    await run('任务','剧本','',true,[],JSON.stringify(['deepseek','deepseek-v4-pro']),{allowThinking:false});
    assert.equal(requests[0].message,'任务\n\n【任务输入】\n\n剧本');
    assert.ok(!requests[0].allow_thinking);
    await run('请求','正文','背景',true,[],JSON.stringify(['other','model']));
    const req = requests.at(-1);
    assert.equal(req.system_prompt,'请求');
    assert.equal(req.message,'正文');
    assert.equal(req.messages.length,1);
    assert.equal(req.messages[0].role,'user');
    assert.ok(req.messages[0].content.endsWith('背景'));
});
