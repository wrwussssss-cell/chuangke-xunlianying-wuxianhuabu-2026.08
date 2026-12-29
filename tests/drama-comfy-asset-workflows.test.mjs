import {sandbox} from './drama-system-capture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'static/js/drama-studio.js'), 'utf8');

function extractHelpers() {
    const start = source.indexOf('const DRAMA_COMFY_AUTO_3WAY_ID =');
    const end = source.indexOf('async function checkComfyAutoConnect(');
    assert.ok(start > 0 && end > start, 'Should locate drama comfy asset routing helpers');
    const snippet = `
        let project = { style: '真人写实' };
        let workflowList = [];
        let config = {};
        function effectiveConfig(kind){ return config[kind] || null; }
        function assetPromptBody(prompt){ return String(prompt || '').replace(/^(?:制作画风|定妆构图|出图主体)[：:].*$/gmu,'').trim(); }
        function styleDirective(style = project.style){
            return style === '3D 漫剧'
                ? '3D 漫剧，统一使用风格化三维角色、道具和环境，使用三维动画材质、造型与灯光。'
                : '真人写实，使用真实人物、环境和摄影光影。';
        }
        function characterGender(asset){ return asset?.gender || '女性'; }
        ${source.slice(start, end)}
        ({
            DRAMA_COMFY_AUTO_3WAY_ID,
            DRAMA_COMFY_PRESETS,
            isDramaAuto3WayRoute,
            hasDramaComfyPresets,
            defaultDramaAuto3WayConfig,
            resolveImageMappingForAsset,
            isTurnaroundSingleStageWorkflow,
            adaptCharacterPromptForComfyTurnaround,
            splitPropNegativePrompt,
            inferComfyBindingsFromWorkflow,
            setStyle(s){ project.style = s; },
        });
    `;
    return vm.runInNewContext(snippet,{requireCleanEngine:()=>sandbox().engine});
}

test('3-way ComfyUI asset routing matches scene/prop (both styles), 3D character, and live-action character', () => {
    const h = extractHelpers();
    const autoCfg = h.defaultDramaAuto3WayConfig();
    assert.equal(h.isDramaAuto3WayRoute(autoCfg), true);

    // Scene & prop always route to MOSS regardless of 3D漫剧 vs 真人写实
    for (const style of ['真人写实', '3D 漫剧']) {
        const sceneRoute = h.resolveImageMappingForAsset({ kind: 'scene', name: '写字楼' }, style, autoCfg);
        assert.equal(sceneRoute.name, 'drama-moss-scene-prop.json');
        assert.equal(sceneRoute.outputNode, '22');

        const propRoute = h.resolveImageMappingForAsset({ kind: 'prop', name: '验收单' }, style, autoCfg);
        assert.equal(propRoute.name, 'drama-moss-scene-prop.json');
        assert.equal(propRoute.outputNode, '22');
    }

    // 3D漫剧 character routes to MOSS+Krea2+Qwen2.1
    const char3d = h.resolveImageMappingForAsset({ kind: 'character', name: '林昭' }, '3D 漫剧', autoCfg);
    assert.equal(char3d.name, 'drama-3d-char-moss-krea2-qwen21.json');
    assert.equal(char3d.outputNode, '45');
    assert.equal(h.isTurnaroundSingleStageWorkflow(char3d), true);

    // 真人写实 character routes to Krea2+SeedVR2+Qwen2.1
    const charLive = h.resolveImageMappingForAsset({ kind: 'character', name: '林昭' }, '真人写实', autoCfg);
    assert.equal(charLive.name, 'drama-live-char-krea2-seedvr2-qwen21.json');
    assert.equal(charLive.outputNode, '210');
    assert.equal(h.isTurnaroundSingleStageWorkflow(charLive), true);
});

test('F-07 仅在真人 ComfyUI 加一次尾词，3D 原样交给工作流', () => {
    const h = extractHelpers();
    const multiViewPrompt = [
        '制作画风：真人写实，使用真实人物、环境和摄影光影。',
        '出图主体：林昭，女性',
        '定妆构图：16:9 横版同一人物定妆图，左侧胸腰以上近景，右侧近正面和正背面两张等高全身。',
        '林昭是一位28岁中国女性建筑设计师，黑长直发，身穿米白衬衫与深灰西装裤。',
        '16:9 横构图。左半幅是胸腰以上的近景，右半幅从左到右放等高的近正面全身和正背面全身，三处是同一个人。',
        '近景细节：杏眼，眼神克制平静，皮肤自然哑光质感。',
        '正背面全身：后脑黑发垂落，视角为正背，衣物与近正面同一套。',
    ].join('\n\n');

    const adapted = h.adaptCharacterPromptForComfyTurnaround(multiViewPrompt, { kind: 'character', name: '林昭', gender: '女性' }, '真人写实');
    const tail=sandbox().engine.assetPrompt.CHAR_LORA_TAIL;
    assert.equal(adapted,multiViewPrompt.slice(0,-1)+'，'+tail);
    assert.equal(h.adaptCharacterPromptForComfyTurnaround(adapted,{kind:'character'},'真人写实'),adapted);
    const sheet=multiViewPrompt+'\n\n负面提示词：文字、水印';
    h.setStyle('3D 漫剧');
    const a={kind:'character'};
    assert.equal(h.adaptCharacterPromptForComfyTurnaround(sheet,a,'3D 漫剧'),sheet);
    for(const providerKind of ['gpt-image','comfyui']){
        assert.equal(h.splitPropNegativePrompt(sheet,a,{providerKind}).prompt,sheet);
    }
    const split=h.splitPropNegativePrompt(sheet,a,{providerKind:'comfyui',bind:{negative:'2'}});
    assert.equal(split.prompt,multiViewPrompt);
    assert.equal(split.negativePrompt,'文字、水印');
});

test('splitPropNegativePrompt never outputs negative prompt for characters, and protects requested visible text on props', () => {
    const h = extractHelpers();
    const mossRoute = h.defaultDramaAuto3WayConfig().routes.sceneProp;
    const charRes = h.splitPropNegativePrompt('一位中国女性，哑光皮肤。\n\n负面提示词：油光', { kind: 'character', name: '林昭' }, mossRoute);
    assert.equal(charRes.negativePrompt, '');
    assert.doesNotMatch(charRes.prompt, /负面提示词/);

    const raw = '一个深色主题邮件窗口，产品展示图，正文写着「别签验收单」，45度角悬浮展示。\n\n负面提示词：人物，手，多余文字，图标。';
    const res = h.splitPropNegativePrompt(raw, { kind: 'prop', name: '匿名邮件', storyEvidence: { kind: 'mail', text: ['别签验收单'] } }, mossRoute);
    assert.doesNotMatch(res.prompt, /负面提示词/);
    assert.match(res.negativePrompt, /人物，手，多余文字，图标/);
    assert.doesNotMatch(res.negativePrompt, /\btext\b/i);
    const explicit = h.splitPropNegativePrompt(raw, { kind:'prop', name:'匿名邮件', visibleText:['别签验收单'] }, mossRoute);
    assert.deepEqual(explicit,res);
    const blank = h.splitPropNegativePrompt(raw, {kind:'prop',name:'信封',visibleText:[]},mossRoute);
    assert.notEqual(blank.negativePrompt,res.negativePrompt);
});
