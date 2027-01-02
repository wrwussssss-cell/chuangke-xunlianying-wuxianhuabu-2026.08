import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const js = readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
const html = readFileSync(new URL('../static/drama-studio.html',import.meta.url),'utf8');
test('Tela sampling player switches clips without altering the adopted movie',()=>{
    const panel = {hidden:true}, urls = [];
    const player = {dataset:{},set src(url){urls.push(url);}, play:async()=>{},pause(){},load(){},
        removeAttribute(key){assert.equal(key,'src');}};
    const context = {$:id=>({telaSampling:panel,telaSamplingVideo:player})[id]};
    runInNewContext(js.slice(js.indexOf('function renderTelaSampling('),js.indexOf('function renderVideoTask(')),context);
    const update = context.renderTelaSampling;
    const task = 'tela_0000000000000001';
    update(task,'1234',true);
    assert.equal(urls[0],'/api/canvas-video/tela/'+task+'/preview?v=1234');
    player.onloadeddata();
    assert.equal(panel.hidden,false);
    update(task,'1234',true);
    assert.equal(urls.length,1);
    const stale = player.onloadeddata;
    update('tela_0000000000000002','1235',true);
    stale();
    assert.equal(panel.hidden,true);
    player.onloadeddata();
    assert.equal(panel.hidden,false);
    update(task,'1235',false);
    assert.equal(panel.hidden,true);
    update('other','123',true);
    assert.equal(urls.length,2);
    assert.match(html,/id="telaLivePreview"/);
    assert.match(html,/id="telaSamplingVideo" autoplay muted playsinline loop/);
    assert.match(js,/live_preview:value\('telaLivePreview'\)/);
});
