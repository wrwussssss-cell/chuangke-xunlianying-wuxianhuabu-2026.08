import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const js = readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
const html = readFileSync(new URL('../static/drama-studio.html',import.meta.url),'utf8');
const fields = new Map();
function get(id){
    if(!fields.has(id)){
        fields.set(id,{value:'',dataset:{},toggleAttribute(){},append(){},replaceChildren(){}});
    }
    return fields.get(id);
}
const ctx = {$:get, value:id=>get(id).value, document:{createElement:()=>({})}, telaBackendState:null};
runInNewContext(js.slice(js.indexOf('function telaStageSteps('),js.indexOf('function fillTelaPresetFields('))+
    js.slice(js.indexOf('function collectTelaBackendPayload('),js.indexOf('async function runTelaDoctorCheck(')),ctx);

test('both LoRAs have independent stages and changing steps updates the highlighted interval',()=>{
    for(const id of ['telaLora','telaLora2']){
        for(const suffix of ['Stage','Range','Start','End','Track']){
            assert.equal(html.split('id="'+id+suffix+'"').length,2);
        }
        get(id).value = 'fixture.safetensors';
        get(id+'Mode').value = 'fold';
        ctx.fillTelaStage(id,{mode:id==='telaLora'?'all':'last50'});
    }
    get('telaModel').value = 'tela-ref2va-int8';
    get('telaSteps').value='8';
    ctx.syncTelaStages();
    assert.match(get('telaLora2Range').textContent,/5～8/);
    assert.equal(get('telaLora2Mode').value,'branch');
    assert.equal(get('telaLoraMode').value,'fold');
    get('telaSteps').value='12';
    ctx.syncTelaStages();
    assert.match(get('telaLora2Range').textContent,/7～12/);
    get('telaKnots').value='1,.8,.6,.4,0';
    ctx.syncTelaStages();
    assert.match(get('telaLora2Range').textContent,/3～4/);
    const payload=()=>ctx.collectTelaBackendPayload().presets['tela-ref2va-int8'];
    assert.equal(payload().lora2_stage.mode,'last50');
    get('telaLora2Stage').value='custom';
    get('telaLora2Start').value='2';
    get('telaLora2End').value='5';
    assert.throws(payload,/起止/);
    get('telaLora2End').value='3';
    assert.equal(payload().lora2_stage.start,2);
    get('telaLora2Stage').value='all';
    ctx.syncTelaStages();
    assert.equal(payload().lora2_mode,'fold');
    assert.equal(payload().lora2_stage.mode,'all');
});
test('step range endpoints and invalid inputs',()=>{
    const range=(mode,n)=>Array.from(ctx.telaStageRange({mode},n));
    assert.deepEqual(range('first50',5),[1,3]);
    assert.deepEqual(range('last30',8),[6,8]);
    assert.deepEqual(range('last50',1),[1,1]);
    assert.equal(ctx.telaStageRange({mode:'custom',start:2,end:1},8),null);
});
