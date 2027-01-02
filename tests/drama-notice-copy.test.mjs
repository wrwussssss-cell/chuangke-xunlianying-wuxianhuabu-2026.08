import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../static/js/' + name, import.meta.url), 'utf8');
const ui = read('drama-studio.js');
const notice = vm.runInNewContext(ui.slice(ui.indexOf('function studioNoticeText('), ui.indexOf('function message(text,')) + '\nstudioNoticeText');

test('进度与规则读取提示使用面向用户的中文', () => {
    const plan = read('drama-engine/engine-plan.js');
    const video = read('drama-engine/engine-video-prompt.js');
    const rules = read('drama-engine/engine-skills.js');
    assert.ok(plan.includes("正在划分「' + (episode?.title || '本集') + '」段落并绑定资产…"));
    assert.ok(video.includes("正在识别场景图「' + asset.name + '」空间布局…"));
    assert.ok(video.includes("正在编排第 ' + (segIndex + 1) + ' 段分镜与视频提示词…"));
    assert.ok(rules.includes("无法读取内置编排规则文件："));
    for (const source of [plan, video, rules, ui]) {
        const lines = source.split('\n').filter(s => /^\s*(?:if\s*\(.{0,220}?\)\s*)?(?:throw new Error|(?:\w+\.)?(?:message|progress|alert|set)(?:\?\.)?)\(/.test(s));
        assert.doesNotMatch(lines.join('\n'), /AIFISHER|3\.0\.9|\biht\b|\bSkill\b|scenePhotoLayouts/i);
    }
});

test('历史进度和旧错误只在展示时转换，保留标题和段号', () => {
    assert.equal(notice('正在按 AIFISHER iht 行号分段骨架划分「关窗」段落并绑定资产…'), '正在划分「关窗」段落并绑定资产…');
    assert.equal(notice('正在按 3.0.9 写实 Skill 编排第 12 段分镜…'), '正在编排第 12 段分镜与视频提示词…');
    assert.equal(notice('正在识别场景图「厨房」空间布局方位（scenePhotoLayouts）…'), '正在识别场景图「厨房」空间布局…');
    assert.doesNotMatch(notice('无法读取 3.0.9 Skill 文件：assets/SKILL.md'), /SKILL|3\.0\.9/i);
    assert.equal(notice('已保存「关窗」'), '已保存「关窗」');
});
