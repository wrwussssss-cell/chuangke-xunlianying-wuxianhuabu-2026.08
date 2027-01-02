import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const js=readFileSync(new URL('../static/js/drama-studio.js', import.meta.url),'utf8');
const html=readFileSync(new URL('../static/drama-studio.html', import.meta.url),'utf8');
const source=js.slice(js.indexOf('const telaProfileKeys ='),js.indexOf('async function loadTelaBackendConfig('));
test('snapshot retains both LoRA windows and restores a complete route without writing config',()=>{
    const fields={}, el=id=>fields[id]??={value:'',replaceChildren(){},classList:{toggle(){}}};
    const a={checkpoint:'one',lora:'fast',lora_stage:{mode:'all'},lora2:'style',lora2_stage:{mode:'last50'},
        lora2_mode:'branch',ref_modifier:'max',steps:8,knots:'',shift:'12/6',sampler:'lcm',
        spark:'on',vram_budget:'auto',text_encoder:'enc',models_dir:'skip'};
    const c={$:el,choice:s=>s,value:id=>el(id).value,syncTelaDramaSize(){},
        fillTelaPresetFields:(id,p)=>c.applied={id,p},confirm:()=>true,
        collectTelaBackendPayload:()=>({default_model:'m',presets:{m:a},live_preview:true,audio:'generate'})};
    runInNewContext(source,c);
    el('telaMegapixels').value='0.9';
    const snapshot=c.telaProfileSnapshot();
    assert.equal(snapshot.megapixels,.9);
    assert.equal(snapshot.models_dir,undefined);
    assert.equal(snapshot.lora2_stage.mode,'last50');
    assert(!c.sameTelaProfile(snapshot,{...snapshot,shift:'12/3'}));
    c.testProfile=snapshot;
    runInNewContext("telaLibrary={profiles:[{name:'8',id:'e',settings:testProfile}]};telaRouteSnapshot={...testProfile,knots:'1,.8,0',sampler:'euler'}",c);
    el('telaProfile').value='e';
    c.switchTelaProfile();
    assert.equal(c.applied.p.knots,'');
    assert.equal(c.applied.p.sampler,'lcm');
    assert.equal(el('telaLivePreview').value,'on');
    assert.equal(el('telaMegapixels').value,'0.9');
    el('telaProfile').value='';
    c.switchTelaProfile();
    assert.equal(c.applied.p.knots,'1,.8,0');
    assert.equal(c.applied.p.sampler,'euler');
});
test('profile controls are restricted to the local Tela panel',()=>{
    const bar=html.slice(html.indexOf('id="telaUpdates"'),html.indexOf('id="telaModel"'));
    for(const id of ['telaProfile','telaProfileManage','telaProfileNew','telaProfileRestore']){
        assert.ok(bar.includes('id="'+id+'"'));
    }
    assert.match(source,/revision:telaLibrary.revision/);
    assert.match(source,/api\/tela\/profiles/);
});
