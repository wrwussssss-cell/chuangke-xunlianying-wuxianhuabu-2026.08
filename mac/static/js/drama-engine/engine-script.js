/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    function cleanText(value, limit = 6000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function splitIntoChunks(text, maxChars = 12000) {
        const raw = String(text || '').trim();
        if (!raw || raw.length <= maxChars) return raw ? [raw] : [];
        const chunks = [];
        let cursor = 0;
        while (cursor < raw.length) {
            if (raw.length - cursor <= maxChars) {
                chunks.push(raw.slice(cursor).trim());
                break;
            }
            let cut = raw.lastIndexOf('\n\n', cursor + maxChars);
            if (cut <= cursor + Math.floor(maxChars * 0.5)) cut = raw.lastIndexOf('\n', cursor + maxChars);
            if (cut <= cursor + Math.floor(maxChars * 0.5)) cut = cursor + maxChars;
            chunks.push(raw.slice(cursor, cut).trim());
            cursor = cut;
        }
        return chunks.filter(Boolean);
    }

    function scriptHash(source, kind) {
        const text = String(source || '').trim();
        return ['skill-3.0.9', kind || '剧本', text.length, text.slice(0, 80), text.slice(-80)].join('::');
    }

    function normalizeDropped(raw) {
        if (!Array.isArray(raw)) return [];
        return raw.map(item => {
            if (typeof item === 'string') return { text: cleanText(item, 200), reason: '非剧情标注' };
            return { text: cleanText(item?.text, 200), reason: cleanText(item?.reason, 40) || '非剧情标注' };
        }).filter(item => item.text);
    }

    function normalizeAdaptedVoiceovers(raw) {
        if (!Array.isArray(raw)) return [];
        return raw.map(item => ({
            speaker: cleanText(item?.speaker, 60),
            line: cleanText(item?.line || item?.text, 300),
            sourceEvidence: cleanText(item?.sourceEvidence || item?.evidence, 300),
        })).filter(item => item.line);
    }

    function buildCrossBatchContext(project, episode) {
        const bible = project?.bible || null;
        const assets = Array.isArray(project?.assets) ? project.assets : [];

        const existingCharacters = (bible?.characters?.length ? bible.characters : assets.filter(a => a.kind === 'character')).map(c => ({
            name: c.name || c.characterName || '',
            aliases: Array.isArray(c.aliases) && c.aliases.length ? c.aliases : undefined,
            gender: c.gender || undefined,
            stageLook: c.stageLook || undefined,
            description: cleanText(c.description, 120) || undefined,
        })).filter(c => c.name);

        const existingScenes = (bible?.scenes?.length ? bible.scenes : assets.filter(a => a.kind === 'scene')).map(s => ({
            name: s.name || '',
            aliases: Array.isArray(s.aliases) && s.aliases.length ? s.aliases : undefined,
        })).filter(s => s.name);

        const existingProps = (bible?.props?.length ? bible.props : assets.filter(a => a.kind === 'prop')).map(p => ({
            name: p.name || '',
            aliases: Array.isArray(p.aliases) && p.aliases.length ? p.aliases : undefined,
        })).filter(p => p.name);

        const episodes = Array.isArray(project?.episodes) ? project.episodes : [];
        const curIdx = episode?.id ? episodes.findIndex(e => e.id === episode.id) : episodes.length;
        const priorPool = (curIdx > 0 ? episodes.slice(0, curIdx) : [])
            .filter(ep => cleanText(ep?.synopsis, 300))
            .slice(-5)
            .map((ep, idx) => ({
                title: cleanText(ep.title, 80) || ('前序第 ' + (idx + 1) + ' 集'),
                synopsis: cleanText(ep.synopsis, 240),
            }));

        const hasBible = existingCharacters.length || existingScenes.length || existingProps.length;
        return {
            existingBible: hasBible ? {
                characters: existingCharacters,
                scenes: existingScenes,
                props: existingProps,
            } : undefined,
            previousEpisodes: priorPool.length ? priorPool : undefined,
        };
    }

    const JSON_OUTPUT_CONTRACT =
        '\n\n## 工作台输出格式要求（严格遵守）\n' +
        '- 严格按上方 Skill 完成整理/改编，若 `existingBible` 已存在既有角色与场景名称，沿用其标准称谓保持跨集一致。\n' +
        '- 当小说原稿中出现交代前因、暗中作案、回忆或过往经历的插叙段落（例如「前天夜里亲手下毒」「小时候去蹭饭」「那年母亲惨死」），必须将其写成可视化的 `△（闪切）` 画面行（明确写出闪回地点、时间与关键动作/道具，如 `△（闪切）前夜昏暗的牛棚里，柳翠娘蹲在牛槽前，把半包碾碎的断肠草拌进麦麸。`），再配角色内心声画外音，严禁压缩成纯一句内心声跳过画面。\n' +
        '- 仅输出合法 JSON（禁止额外说明文字）：\n' +
        '`{"script":"完整标准可拍剧本纯文本（含场次标题、人物行、△动作行、角色：台词、角色内心声：、独立音效行）","summary":"本集一句话梗概","droppedText":[{"text":"剥离的非剧情原文","reason":"原因"}],"adaptedVoiceovers":[{"speaker":"角色名","line":"内心声原句","sourceEvidence":"原稿依据"}]}`';

    async function adaptEpisodeScript(ctx) {
        const { episode, outlineEntry, settings = '', context = '', kind = '剧本', project, llm, message, isCancelled } = ctx;
        const rawSource = String(outlineEntry?.originalSource || episode?.originalSource || outlineEntry?.source || '').trim();
        if (!rawSource) return null;

        const hash = scriptHash(rawSource, kind);
        if (episode?.adaptedScript && episode.adaptedSourceHash === hash) {
            return {
                script: episode.adaptedScript,
                summary: episode.synopsis || '',
                droppedText: episode.droppedText || [],
                adaptedVoiceovers: episode.adaptedVoiceovers || [],
                originalSource: rawSource,
                hash,
                reused: true,
            };
        }

        const skillDoc = engine.skills?.getScriptInstructions
            ? await engine.skills.getScriptInstructions(kind)
            : await engine.loadPrompt('01-剧本整理.md');
        const crossBatch = buildCrossBatchContext(project, episode);

        const chunks = splitIntoChunks(rawSource, 12000);
        const scriptParts = [];
        const droppedAll = [];
        const adaptedVoiceoversAll = [];
        let summary = '';

        for (let i = 0; i < chunks.length; i++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const partTag = chunks.length > 1 ? '（第 ' + (i + 1) + '/' + chunks.length + ' 段）' : '';
            message?.('正在按 3.0.9 Skill 整理「' + (episode?.title || '本集') + '」为标准可拍剧本' + partTag + '…');
            const payload = {
                episodeTitle: episode?.title || '',
                kind,
                part: chunks.length > 1 ? (i + 1) + '/' + chunks.length : undefined,
                existingBible: crossBatch.existingBible,
                previousEpisodes: crossBatch.previousEpisodes,
                context: context || undefined,
                source: chunks[i],
            };
            const baseSystem = skillDoc + JSON_OUTPUT_CONTRACT + (settings ? '\n\n' + settings : '');
            const hasMemoryCues = kind === '小说' && /(?:回忆|小时候|前夜|前天夜里|前天|昨夜|昨晚|那夜|那晚|多年前|几年前|恍惚间出现|眼前恍惚|记忆中|过往|曾经被|想当初|根本不是.*而是)/u.test(chunks[i]);
            let raw = null;
            let script = '';
            for (let attempt = 0; attempt < 2; attempt++) {
                const reqSystem = attempt === 0
                    ? baseSystem
                    : (baseSystem + '\n\n【重试修正】原稿包含回忆/过往画面信息，请依 Skill「看得见的演出来」原则，将回忆空间与画面写为 `△（闪切）…` 并把闪回中出镜的人物列入本场 `人物：` 行。');
                raw = await llm(reqSystem, JSON.stringify(payload), context || '', true);
                script = cleanText(raw?.script || raw?.adaptedScript || '', 50000);
                if (!script || script.length < Math.min(20, chunks[i].length)) {
                    if (attempt === 0) continue;
                    throw new Error('模型未返回有效的标准剧本，请重试。');
                }
                if (attempt === 0 && hasMemoryCues && !/闪切|闪回/u.test(script)) {
                    continue;
                }
                break;
            }
            scriptParts.push(script);
            if (!summary && raw?.summary) summary = cleanText(raw.summary, 240);
            droppedAll.push(...normalizeDropped(raw?.droppedText || raw?.removed));
            adaptedVoiceoversAll.push(...normalizeAdaptedVoiceovers(raw?.adaptedVoiceovers));
        }

        return {
            script: scriptParts.join('\n\n').trim(),
            summary,
            droppedText: droppedAll,
            adaptedVoiceovers: adaptedVoiceoversAll,
            originalSource: rawSource,
            hash,
            reused: false,
        };
    }

    if (typeof engine.loadPrompt !== 'function') {
        engine.loadPrompt = async function loadPrompt(fileName) {
            if (typeof engine.promptLoader === 'function') {
                return String(await engine.promptLoader(fileName) || '').trim();
            }
            const resp = await fetch('/static/drama-prompts/' + encodeURIComponent(fileName) + '?t=' + Date.now(), { cache: 'no-store' });
            if (!resp.ok) throw new Error('无法读取外置提示词文件：' + fileName + '（HTTP ' + resp.status + '）');
            return String(await resp.text() || '').trim();
        };
    }
    engine.cleanText = cleanText;
    engine.script = {
        scriptHash,
        splitIntoChunks,
        buildCrossBatchContext,
        adaptEpisodeScript,
    };
})();
