/* global window, fetch */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const PROMPT_DIR = '/static/drama-prompts/';

    async function loadPrompt(fileName) {
        if (typeof engine.promptLoader === 'function') {
            return String(await engine.promptLoader(fileName) || '').trim();
        }
        const url = PROMPT_DIR + encodeURIComponent(fileName) + '?t=' + Date.now();
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) throw new Error('无法读取外置提示词文件：' + fileName + '（HTTP ' + resp.status + '）');
        return String(await resp.text() || '').trim();
    }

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
        return ['clean-v1', kind || '剧本', text.length, text.slice(0, 80), text.slice(-80)].join('::');
    }

    function normalizeDropped(raw) {
        if (!Array.isArray(raw)) return [];
        return raw.map(item => {
            if (typeof item === 'string') return { text: cleanText(item, 200), reason: '标题/备注' };
            return { text: cleanText(item?.text, 200), reason: cleanText(item?.reason, 40) || '标题/备注' };
        }).filter(item => item.text);
    }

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
                originalSource: rawSource,
                hash,
                reused: true,
            };
        }

        const promptDoc = await loadPrompt('01-剧本整理.md');
        const existingCharacters = (project?.assets || [])
            .filter(a => a.kind === 'character')
            .map(a => ({ name: a.characterName || a.name, gender: a.gender || '', description: cleanText(a.description, 120) }));
        const existingScenes = (project?.assets || [])
            .filter(a => a.kind === 'scene')
            .map(a => a.name);

        const chunks = splitIntoChunks(rawSource, 12000);
        const scriptParts = [];
        const droppedAll = [];
        let summary = '';

        for (let i = 0; i < chunks.length; i++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const partTag = chunks.length > 1 ? '（第 ' + (i + 1) + '/' + chunks.length + ' 段）' : '';
            message?.('正在整理「' + (episode?.title || '本集') + '」为标准可拍剧本' + partTag + '…');
            const payload = {
                episodeTitle: episode?.title || '',
                kind,
                part: chunks.length > 1 ? (i + 1) + '/' + chunks.length : undefined,
                existingCharacters: existingCharacters.length ? existingCharacters : undefined,
                existingScenes: existingScenes.length ? existingScenes : undefined,
                context: context || undefined,
                source: chunks[i],
            };
            const system = promptDoc + (settings ? '\n\n' + settings : '');
            const raw = await llm(system, JSON.stringify(payload), context || '', true);
            const script = cleanText(raw?.script || raw?.adaptedScript || '', 50000);
            if (!script || script.length < Math.min(20, chunks[i].length)) {
                throw new Error('模型未返回有效的标准剧本，请重试。');
            }
            scriptParts.push(script);
            if (!summary && raw?.summary) summary = cleanText(raw.summary, 240);
            droppedAll.push(...normalizeDropped(raw?.droppedText));
        }

        return {
            script: scriptParts.join('\n\n').trim(),
            summary,
            droppedText: droppedAll,
            originalSource: rawSource,
            hash,
            reused: false,
        };
    }

    engine.loadPrompt = loadPrompt;
    engine.cleanText = cleanText;
    engine.script = {
        scriptHash,
        splitIntoChunks,
        adaptEpisodeScript,
    };
})();
