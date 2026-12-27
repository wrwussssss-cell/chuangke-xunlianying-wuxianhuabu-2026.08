import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
const js=readFileSync(new URL('../static/js/drama-studio.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../static/drama-studio.html',import.meta.url),'utf8');
const fn=name=>js.slice(js.indexOf('function '+name+'('),js.indexOf('\nfunction ',js.indexOf('function '+name+'(')));
const warn=runInNewContext(fn('countSpoken')+'\n'+fn('telaSpeechWarning')+'\ntelaSpeechWarning');
test('counts spoken lines from the current prompt, ignoring shot notes and language tags',()=>{
    const t='[Shot 1] 镜头说明\n<d>[Chinese]一二三四五六七八九十。</d>\n';
    const text=t.repeat(6)+'<d>[中文]好！</d>';
    assert.match(warn(text,14,[]),/7 句，约 61 字/);
    assert.equal(warn(text,15,[]),'');
    assert.equal(warn(t,14,[]),'');
    assert.equal(warn(t.repeat(6),15,[{voiceover:false}]),'');
    assert.match(warn(t.repeat(6),15,[{voiceover:true}]),/6 句，约 60 字/);
});
test('stays quiet without measurable Chinese speech or a valid duration',()=>{
    for(const prompt of ['',null,'镜头说明'.repeat(80),'<d>[English]Hello there</d>','<d>[Chinese]未写完']){
        assert.equal(warn(prompt,1,[]),'');
    }
    assert.equal(warn('<d>中文</d>',0,[]),'');
    assert.equal(warn('<d>中文</d>',NaN,[]),'');
});
test('shows a non-blocking message independent of the render controls',()=>{
    assert.match(html,/<small id="telaSpeechHint" hidden>/);
    assert.match(js,/isTelaVideoRoute\(\) \|\| isColabTelaVideoRoute\(\)\)\s*\? telaSpeechWarning/u);
    assert.match(js,/speechHint\.hidden = !hint/);
});
