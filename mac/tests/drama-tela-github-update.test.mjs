import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = file => readFileSync(new URL('../static/' + file,import.meta.url),'utf8');
const js = read('js/drama-studio.js');
const code = js.slice(js.indexOf('let telaReleaseOffer ='), js.indexOf('function telaDramaMegapixels('));
const exe = 'tools/tela/v0.6.1-cu134/bin/tela.exe';
function page(available=true, busy=false){
    const fields = new Map(), calls = [];
    const $ = id => {
        if(!fields.has(id)) fields.set(id,{value:'',disabled:false, hidden:false});
        return fields.get(id);
    };
    $('telaExe').value=exe;
    $('generationRoute').value='tela';
    const cfg={github_updates:true,config:{tela_exe:exe}};
    const model = {$,set:(id,text)=>{$(id).text=text;},value:id=>$(id).value,
        location:{hostname:'localhost'},configRequest:1,telaBackendState:cfg,
        post:body=>body,setTimeout,clearTimeout,
        api:async (path,body)=>{
            calls.push(path);
            if(path.endsWith('check-update')) return {current:'0.6.1',version:'0.6.4',variant:'cu134',
                tela_exe:exe,sha256:'abc',size:635787666,available,busy};
            assert.equal(path,'/api/tela/install');
            assert.equal(body.sha256,'abc');
            return {version:'0.6.4',tela_exe:'new.exe',previous_exe:exe};
        }};
    runInNewContext(code,model);
    model.resetTelaUpdate(cfg);
    return {model,$,calls};
}
test('visible GitHub check outside advanced settings, explicit second click installs', async()=>{
    const html = read('drama-studio.html');
    assert.ok(html.indexOf('id="checkTelaRelease"') > html.indexOf('id="telaGeneration"'));
    assert.ok(html.indexOf('id="checkTelaRelease"') < html.indexOf('id="telaAdvanced"'));
    const {model,$,calls}=page();
    await model.installTelaRelease();
    assert.deepEqual(calls,['/api/tela/check-update']);
    assert.equal($('installTelaRelease').hidden,false);
    assert.match($('installTelaRelease').textContent,/0\.6\.4/);
    await Promise.all([model.installTelaRelease(),model.installTelaRelease()]);
    assert.equal(calls.length,2);
    assert.equal($('telaExe').value,'new.exe');
    assert.equal($('saveConfig').disabled,false);
});
test('no switch offered on busy, current, nonlocal or old server',async()=>{
    for(const [available,busy] of [[true,true],[false,false]]){
        const {model,$}=page(available,busy);
        await model.installTelaRelease();
        assert.equal($('installTelaRelease').hidden,true);
    }
    const {model,$}=page();
    model.resetTelaUpdate({});
    assert.equal($('checkTelaRelease').disabled,true);
    model.location.hostname='example.invalid';
    model.resetTelaUpdate(model.telaBackendState);
    assert.equal($('checkTelaRelease').hidden,true);
});
test('changed path or failed install does not overwrite the user selection',async()=>{
    const {model,$,calls}=page();
    await model.installTelaRelease();
    $('telaExe').value='local.exe';
    await model.installTelaRelease();
    assert.equal(calls.length,1);
    $('telaExe').value=exe;
    await model.installTelaRelease();
    model.api=async()=>{throw new Error('SHA-256');};
    await model.installTelaRelease();
    assert.equal($('telaExe').value,exe);
    assert.match($('telaReleaseStatus').text,/SHA-256/);
    assert.equal($('checkTelaRelease').disabled,false);
});
