/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const VIDEO_PROHIBITIONS = '文字/UI/水印/Logo/角标/可读文字/真实UI';
    const VIDEO_DECLARATION = '无背景音乐,仅保留环境音与人声和音效;画面禁字幕/文字/水印/Logo;禁止可读文字(指画面字幕文字,不含人声台词)';
    const VIDEO_TAIL = ['【禁止项】', VIDEO_PROHIBITIONS, '【强制声明】', VIDEO_DECLARATION].join('\n\n');

    function cleanText(value, limit = 6000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function stripSheetBoilerplate(text) {
        return String(text || '')
            .replace(/画面(?:由|分为)?[^。；\n]*(?:左侧[^。；\n]*近景|三视图|正背面|多视图|定妆)[^。；\n]*[。；]?/gu, '')
            .replace(/(?:背景为|场景为)?(?:纯灰|浅灰|纯色|干净)[^。；\n]*(?:摄影棚|棚拍)?背景[^。；\n]*[。；]?/gu, '')
            .replace(/(?:近景及正面图中|背面图中可见|正面与背面均|三处为同一人物)[^。；\n]*[，,]?/gu, '')
            .replace(/[。]{2,}/gu, '。')
            .trim();
    }

    function stripFixedTail(prompt) {
        return String(prompt || '')
            .replace(/\n*\s*【\s*禁止项\s*】[\s\S]*$/u, '')
            .replace(/^\s*制作画风[：:][^\r\n]*\r?\n?/gmu, '')
            .trim();
    }

    function cleanVoiceText(voice) {
        return String(voice || '')
            .replace(/[①②③④⑤⑥⑦⑧⑨⑩]\s*/gu, '')
            .replace(/[；;，,。.\s]*(?:负向边界|负面边界|禁止)[：:][^。\n]*/gu, '')
            .replace(/[；;]{2,}/gu, '；')
            .replace(/[。\s]+$/u, '')
            .trim();
    }

    function buildReferenceHeader(segment, references) {
        const blocks = (references || []).map(item => {
            if (item.kind === '场景' || item.kind === 'scene') {
                return '<Subject ' + item.subject + '>是' + item.name + '场景。';
            }
            if (item.kind === '物品' || item.kind === 'prop') {
                return '<Subject ' + item.subject + '>是' + item.name + '道具。';
            }
            const desc = stripSheetBoilerplate(item.definition || '').replace(/[。\s]+$/u, '');
            const en = item.englishName ? item.englishName + '是' : '';
            const head = '<Subject' + item.subject + '>' + en + item.name + (desc ? '，' + desc + '。' : '。');
            const voiceText = cleanVoiceText(item.voice || '');
            const voiceLine = voiceText
                ? '<Subject' + item.subject + '>，S' + item.subject + ' 永远是说话人。S' + item.subject + '始终使用一种固定的声音：' + voiceText + '。'
                : '';
            return [head, voiceLine].filter(Boolean).join('\n');
        });
        return blocks.join('\n\n');
    }

    function normalizeSpeechLines(text) {
        return String(text || '')
            .replace(/^[ \t]*Voice[ \t]+continues[ \t]*:[ \t]*<Subject\s*(\d+)>[ \t]*(?:[（(]S\1[）)])?\.?[ \t]*\r?\n[ \t]*<d>[ \t]*(?:\[Chinese\])?[ \t]*([^<>\r\n]+)<\/d>[ \t]*$/gimu,
                (_, s, words) => '<Subject ' + Number(s) + '> (S' + Number(s) + ') says in an off-screen voiceover: <d>[Chinese]' + words.trim() + '</d>')
            .replace(/^[ \t]*<Subject\s*(\d+)>[ \t]*(?:[（(]S\1[）)])?[ \t]*says[ \t]+in[ \t]+an[ \t]+off-screen[ \t]+voiceover[ \t]*[:：][ \t]*(?:\r?\n[ \t]*)?<d>[ \t]*(?:\[Chinese\])?[ \t]*([^<>\r\n]+)<\/d>[ \t]*$/gimu,
                (_, s, words) => '<Subject ' + Number(s) + '> (S' + Number(s) + ') says in an off-screen voiceover: <d>[Chinese]' + words.trim() + '</d>')
            .replace(/^[ \t]*<Subject\s*(\d+)>[ \t]*(?:[（(]S\1[）)])?[ \t]*says[ \t]*[:：][ \t]*(?:\r?\n[ \t]*)?<d>[ \t]*(?:\[Chinese\])?[ \t]*([^<>\r\n]+)<\/d>[ \t]*$/gimu,
                (_, s, words) => '<Subject ' + Number(s) + '> (S' + Number(s) + ') says:\n<d>[Chinese]' + words.trim() + '</d>');
    }

    function extractLastShot(prompt) {
        const body = stripFixedTail(prompt);
        const parts = body.split(/(?=^\[Shot\s+\d+\])/mu);
        return parts.length > 1 ? cleanText(parts[parts.length - 1], 500) : cleanText(body.slice(-400), 400);
    }

    function extractStaging(prompt) {
        const body = stripFixedTail(prompt);
        const m = body.match(/人物站位[：:]\s*([\s\S]*?)(?=\n\s*\[Shot\s+1\]|$)/u);
        return m ? cleanText(m[1], 450) : '';
    }

    function findSameScenePreviousStaging(episode, segIndex, segment) {
        if (!segment || !Array.isArray(episode?.segments) || segIndex <= 0) return '';
        const segAssets = new Set([...(segment.assets || []), ...(segment.sceneId ? [segment.sceneId] : [])]);
        for (let i = segIndex - 1; i >= 0; i -= 1) {
            const candidate = episode.segments[i];
            if (!candidate?.prompt) continue;
            const sharedScene = (segment.sceneId && candidate.sceneId === segment.sceneId)
                || (candidate.sceneId && segAssets.has(candidate.sceneId));
            if (sharedScene) {
                const st = extractStaging(candidate.prompt);
                if (st) return st;
            }
        }
        return '';
    }

    function mapDialogueToSubjects(rawDialogue, references) {
        const people = (references || []).filter(r => r.kind === '人物' || r.kind === 'character');
        const nameKey = engine.plan?.nameKey || (s => String(s || '').trim().toLowerCase());
        return (rawDialogue || []).map((line, index) => {
            const key = nameKey(line.speaker);
            const matched = people.find(p =>
                nameKey(p.name) === key ||
                (p.characterName && nameKey(p.characterName) === key)
            );
            const mode = line.mode || (line.remoteCutaway ? 'message' : line.phoneOnly ? 'phone' : line.voiceover ? 'inner' : 'spoken');
            return {
                cue: index + 1,
                speaker: line.speaker,
                subject: matched ? matched.subject : null,
                text: line.text,
                mode,
                voiceover: Boolean(line.voiceover || mode === 'inner' || mode === 'message' || mode === 'phone'),
                remoteCutaway: Boolean(matched && (mode === 'message' || line.remoteCutaway)),
                inlineExtra: !matched,
            };
        });
    }

    function gatherSameSceneFacts(episode, segment) {
        if (!segment?.sceneId || !Array.isArray(episode?.segments)) return '';
        const text = episode.segments
            .filter(s => s.sceneId === segment.sceneId)
            .map(s => String(s.source || '').trim())
            .join('\n');
        return cleanText(text, 1600);
    }

    async function composeSegmentVideoPrompt(ctx) {
        const { segment, episode, references, project, llm, message, llmOptions } = ctx;
        const promptDoc = await engine.loadPrompt('05-视频分镜提示词.md');

        const segIndex = (episode?.segments || []).findIndex(s => s.id === segment.id);
        const prevSeg = segIndex > 0 ? episode.segments[segIndex - 1] : null;
        const nextSeg = segIndex >= 0 ? episode.segments[segIndex + 1] : null;
        const sameSceneAsPrev = Boolean(prevSeg && prevSeg.sceneId && (prevSeg.sceneId === segment.sceneId || (segment.assets || []).includes(prevSeg.sceneId)));
        const sameScenePreviousStaging = findSameScenePreviousStaging(episode, segIndex, segment);
        const paceMode = segment.paceMode === 'performance' ? 'performance' : 'dialogue';

        const mappedDialogue = mapDialogueToSubjects(segment.dialogue || [], references);
        const header = buildReferenceHeader(segment, references, mappedDialogue);

        const payload = {
            style: project?.style || '真人写实',
            visualTone: project?.visualTone || '通透明亮',
            ratio: project?.ratio || '9:16',
            episodeTitle: episode?.title || '',
            segmentIndex: segIndex + 1,
            segmentTotal: (episode?.segments || []).length,
            title: segment.title,
            seconds: segment.seconds || 12,
            paceMode,
            summary: segment.summary || undefined,
            transitionFromPrevious: prevSeg?.boundaryAfter || undefined,
            transitionToNext: segment.boundaryAfter || undefined,
            source: segment.source,
            start: segment.start || undefined,
            end: segment.end || undefined,
            previousSegmentLastShot: prevSeg?.prompt ? extractLastShot(prevSeg.prompt) : (prevSeg?.end || undefined),
            sameSceneAsPrevious: sameSceneAsPrev,
            sameScenePreviousStaging: sameScenePreviousStaging || undefined,
            nextSegmentHint: nextSeg ? cleanText(nextSeg.title + '：' + (nextSeg.start || nextSeg.source), 200) : undefined,
            sameSceneEpisodeContext: gatherSameSceneFacts(episode, segment) || undefined,
            references: (references || []).map(r => {
                const bKind = (r.kind === '人物' || r.kind === 'character') ? 'character'
                    : (r.kind === '场景' || r.kind === 'scene') ? 'scene'
                        : 'prop';
                const bEntry = engine.bible?.findBibleEntry
                    ? engine.bible.findBibleEntry(project, { kind: bKind, name: r.name })
                    : null;
                return {
                    subject: r.subject,
                    kind: r.kind,
                    name: r.name,
                    englishName: r.englishName || undefined,
                    baseCharacter: bEntry?.baseCharacter && bEntry.baseCharacter !== r.name ? bEntry.baseCharacter : undefined,
                    stageLook: bEntry?.stageLook || undefined,
                    spatialAnchors: bKind === 'scene' ? (bEntry?.spatialAnchors || undefined) : undefined,
                    hasImage: Boolean(r.picture),
                    definition: stripSheetBoilerplate(r.definition || ''),
                    voice: r.voice || undefined,
                };
            }),
            dialogue: mappedDialogue,
            holdFinalFrame: segment.holdFinalFrame ? segment.finalFrameDescription : undefined,
        };

        const system = promptDoc +
            '\n\n只输出合法 JSON：`{"staging":"150–260字完整人物站位","shots":["[Shot 1]\\n...","[Shot 2]\\n..."]}`。' +
            '\n注意：每条 `shots[i]` 是一个完整镜头纯文本（以 `[Shot N]` 起行，包含画面描写、`音效：…` 以及该镜头的发声行）。' +
            '严禁在输出中编造 `references` 里不存在的 `<Subject N>` 编号；`inlineExtra: true` 的路人/系统广播请用自然语言行内写法。';

        const progressTag = segIndex >= 0 ? '第 ' + (segIndex + 1) + '/' + episode.segments.length + ' 段' : '本段';
        message?.('正在编排' + progressTag + '电影级视频提示词…');

        let lastErr = '';
        for (let attempt = 0; attempt < 2; attempt++) {
            const reqSystem = attempt === 0 ? system : (system + '\n\n【上次分镜未通过，必须修正】' + lastErr);
            const reqPayload = attempt === 0 ? payload : { ...payload, retryReason: lastErr };
            const plannerOverride = llmOptions?.planner;
            const raw = await llm(reqSystem, JSON.stringify(reqPayload), '', true, [], plannerOverride, '编写视频提示词 · ' + segment.title, llmOptions || {});
            const stagingRaw = cleanText(raw?.staging, 1500);
            const shotsRaw = Array.isArray(raw?.shots)
                ? raw.shots.map((s, idx) => {
                    const txt = typeof s === 'string' ? cleanText(s, 2000) : cleanText(s?.text || s?.visual || '', 2000);
                    return /^\[Shot\s+\d+\]/iu.test(txt) ? txt : '[Shot ' + (idx + 1) + ']\n' + txt;
                }).filter(Boolean)
                : [];
            const fallbackBody = typeof raw?.prompt === 'string' ? stripFixedTail(raw.prompt) : '';

            let body = '';
            if (shotsRaw.length) {
                const stagingLine = stagingRaw
                    ? (/^人物站位[：:]/u.test(stagingRaw) ? stagingRaw : '人物站位：' + stagingRaw)
                    : '';
                body = [stagingLine, ...shotsRaw].filter(Boolean).join('\n\n');
            } else if (/\[Shot\s+\d+\]/iu.test(fallbackBody)) {
                body = fallbackBody;
            }

            if (!body || !/\[Shot\s+1\]/iu.test(body)) {
                lastErr = '未返回有效的 [Shot 1] 分镜结构，请按 JSON 格式返回 staging 与 shots 数组。';
                continue;
            }

            const normalizedBody = normalizeSpeechLines(body);
            const maxSub = (references || []).length;
            const invalidSub = [...normalizedBody.matchAll(/<Subject\s*(\d+)>/giu)]
                .map(m => Number(m[1]))
                .find(n => n < 1 || n > maxSub);
            if (invalidSub !== undefined) {
                lastErr = '出现了左侧参考栏不存在的 <Subject ' + invalidSub + '>（当前仅有 Subject 1–' + maxSub + '），请修正编号或改用自然语言路人写法。';
                continue;
            }

            const shotCount = [...normalizedBody.matchAll(/^[ \t]*(?:#{1,6}[ \t]*)?\[Shot[ \t]+\d+\]/gimu)].length;
            const maxShots = paceMode === 'performance' ? 4 : 5;
            if (payload.seconds >= 10 && payload.seconds <= 15 && shotCount > maxShots) {
                lastErr = paceMode === 'performance'
                    ? '本段为情绪表演特写段（' + payload.seconds + ' 秒），返回了 ' + shotCount + ' 镜过多。请压缩为 2–3 镜（最多 4 镜），把 5–8 秒留给主表演特写镜。'
                    : '本段 ' + payload.seconds + ' 秒返回了 ' + shotCount + ' 镜。常规请用 3–4 镜，强冲突快切最多 5 镜。请合并相邻镜头，完整保留台词和动作。';
                continue;
            }

            const holdLine = segment.holdFinalFrame && segment.finalFrameDescription
                ? '末帧停在此：' + cleanText(segment.finalFrameDescription, 400).replace(/\s+/gu, ' ')
                : '';
            const fullPrompt = [header, normalizedBody, holdLine, VIDEO_TAIL].filter(Boolean).join('\n\n');
            return {
                prompt: fullPrompt,
                header,
                body: normalizedBody,
                dialogue: mappedDialogue,
                paceMode,
            };
        }
        throw new Error(lastErr || '未能生成有效的视频分镜提示词。');
    }

    engine.videoPrompt = {
        VIDEO_TAIL,
        stripSheetBoilerplate,
        stripFixedTail,
        buildReferenceHeader,
        normalizeSpeechLines,
        mapDialogueToSubjects,
        composeSegmentVideoPrompt,
    };
})();
