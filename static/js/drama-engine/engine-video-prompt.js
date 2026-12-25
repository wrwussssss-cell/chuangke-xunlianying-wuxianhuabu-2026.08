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

    function nameKey(name) {
        return String(name || '')
            .normalize('NFKC')
            .replace(/[（(][^）)]*[）)]/gu, '')
            .replace(/[\s·•・\-—_'"“”‘’「」『』《》【】\[\],，.。:：;；!！?？]/gu, '')
            .toLowerCase();
    }

    function stripSheetBoilerplate(text) {
        let out = String(text || '')
            .replace(/\r?\n\s*负面提示词[：:][\s\S]*$/u, '')
            .replace(/画面左侧是超大人物脸部胸像[^。]*。?/gu, '')
            .replace(/纯白色背景[，,]?\s*3D次世代动漫渲染[^。]*非对称剪影设计。?/gu, '')
            .replace(/画面(?:由|分为)?[^。；\n]*(?:左侧[^。；\n]*近景|三视图|四视图|正背面|多视图|定妆)[^。；\n]*[。；]?/gu, '')
            .replace(/16\s*[:：]\s*9\s*横版[^。]*(?:四视图|三视图|三张全身|同脸|定妆)[^。]*。?/gu, '')
            .replace(/三个视图统一[：:][^。]*。?/gu, '')
            .replace(/正面交代三个身份锚点[^。]*。?/gu, '')
            .replace(/85mm\s*人像镜头感[^。]*。?/gu, '')
            .replace(/(?:背景为|场景为)?(?:纯灰|浅灰|纯色|干净|纯白)[^。；\n]*(?:摄影棚|棚拍|无缝纸|接触阴影)?背景[^。；\n]*[。；]?/gu, '')
            .replace(/(?:近景及正面图中|背面图中可见|正面与背面均|三处为同一人物|四处视图为同一角色)[^。；\n]*[，,]?/gu, '')
            .replace(/最高画质[，,]\s*杰作[，,]\s*超精细[，,]?\s*/gu, '')
            .replace(/[，,]?\s*全身可见[，,]\s*从头到脚都在画面内[，,]\s*正常透视[，,]\s*50mm标准镜头[，,]?/gu, '')
            .replace(/[，,]{2,}/gu, '，')
            .replace(/[。]{2,}/gu, '。')
            .replace(/\s*\n+\s*/gu, ' ')
            .trim();
        // Keep `<Subject N>` appearance header crisp (matching AIFISHER 120-280 char appearance anchor)
        if (out.length > 320) {
            const cut = out.slice(0, 320);
            const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'));
            out = (lastStop >= 120 ? cut.slice(0, lastStop + 1) : cut).trim();
        }
        return out;
    }

    // Port of AIFISHER 3.0.9 pk(e, t): endState is hidden continuity metadata and must NEVER appear in the compiled video prompt
    function stripEndStateLine(text) {
        return String(text || '')
            .replace(/(?:\r?\n|^)[ \t]*末帧状态[：:][^\r\n]*/gu, '')
            .replace(/\n{3,}/gu, '\n\n')
            .trim();
    }

    function stripFixedTail(prompt) {
        return stripEndStateLine(
            String(prompt || '')
                .replace(/\n*\s*【\s*禁止项\s*】[\s\S]*$/u, '')
                .replace(/^\s*制作画风[：:][^\r\n]*\r?\n?/gmu, '')
                .trim()
        );
    }

    function cleanVoiceText(voice) {
        return String(voice || '')
            .replace(/[①②③④⑤⑥⑦⑧⑨⑩]\s*/gu, '')
            .replace(/[；;，,。.\s]*(?:负向边界|负面边界|禁止)[：:][^。\n]*/gu, '')
            .replace(/[；;]{2,}/gu, '；')
            .replace(/[。\s]+$/u, '')
            .trim();
    }

    function sanitizeSpokenText(text) {
        // Per prompt-contract.md & validate_prompt_contract.py: final dialogue lines must never contain ellipsis.
        return String(text || '')
            .replace(/\s+/gu, ' ')
            .replace(/(?:…+|\.{3,})/gu, '，')
            .replace(/，{2,}/gu, '，')
            .replace(/^，+|，+$/gu, '')
            .trim();
    }

    function countEffectiveChars(text) {
        return [...String(text || '').normalize('NFKC').matchAll(/[\p{L}\p{N}]/gu)].length;
    }

    function isCharacterRef(ref) {
        return ref?.kind === '人物' || ref?.kind === 'character';
    }

    function isSceneRef(ref) {
        return ref?.kind === '场景' || ref?.kind === 'scene';
    }

    function isPropRef(ref) {
        return ref?.kind === '物品' || ref?.kind === 'prop';
    }

    function buildReferenceHeader(segment, references) {
        const blocks = (references || []).map(item => {
            if (isSceneRef(item)) {
                return '<Subject ' + item.subject + '>是' + item.name + '场景。';
            }
            if (isPropRef(item)) {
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
            .replace(/^[ \t]*(?!<Subject)[^\r\n<>]{1,16}[ \t]*[（(]S(\d+)[）)][ \t]*says([ \t]+in[ \t]+an[ \t]+off-screen[ \t]+voiceover)?[ \t]*[:：]/gimu,
                (_, s, vo) => '<Subject ' + Number(s) + '> (S' + Number(s) + ') says' + (vo ? ' in an off-screen voiceover:' : ':'))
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

    function extractEndState(prompt) {
        const body = stripFixedTail(prompt);
        const m = body.match(/末帧状态[：:]\s*([^\r\n]+)/u);
        return m ? cleanText(m[1], 400) : '';
    }

    function extractStaging(prompt) {
        const body = stripFixedTail(prompt);
        const m = body.match(/人物站位[：:]\s*([\s\S]*?)(?=\n\s*\[Shot\s+1\]|$)/u);
        return m ? cleanText(m[1], 500) : '';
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
        const people = (references || []).filter(isCharacterRef);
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
                characterId: matched ? (matched.id || ('char_' + matched.subject)) : '',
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

    function resolveRef(token, pool) {
        if (token == null || token === '' || !Array.isArray(pool) || !pool.length) return null;
        const raw = String(token).trim();
        if (!raw) return null;
        // Direct id / exact name / englishName
        let hit = pool.find(r => r.id === raw || r.name === raw || (r.englishName && r.englishName.toLowerCase() === raw.toLowerCase()));
        if (hit) return hit;
        // Subject / S number shorthand (e.g. "S1", "Subject 2", "2")
        const numMatch = raw.match(/^(?:<)?(?:Subject\s*|S|char_|scene_|prop_)?(\d+)(?:>)?$/i);
        if (numMatch) {
            const sub = Number(numMatch[1]);
            hit = pool.find(r => r.subject === sub);
            if (hit) return hit;
        }
        // Normalized nameKey match
        const key = nameKey(raw);
        if (key) {
            hit = pool.find(r => nameKey(r.name) === key || (r.characterName && nameKey(r.characterName) === key));
            if (hit) return hit;
            hit = pool.find(r => key.length >= 2 && (nameKey(r.name).includes(key) || key.includes(nameKey(r.name))));
            if (hit) return hit;
        }
        return null;
    }

    function normalizeStructuredStoryboard(raw, references, mappedDialogue) {
        if (!raw || typeof raw !== 'object') return null;
        const blocking = cleanText(raw.blocking || raw.staging, 1800).replace(/^人物站位[：:]\s*/u, '').trim();
        const endState = cleanText(raw.endState || raw.end_state, 600).replace(/^末帧状态[：:]\s*/u, '').trim();
        const rawShots = Array.isArray(raw.shots) ? raw.shots : [];
        if (!rawShots.length) return null;

        const charPool = (references || []).filter(isCharacterRef);
        const scenePool = (references || []).filter(isSceneRef);
        const shots = [];

        for (const item of rawShots) {
            if (typeof item === 'string') {
                // Backward-compatible fallback if a model returns string shots instead of structured objects
                const text = cleanText(item, 2400).replace(/^\[Shot\s+\d+\]\s*/iu, '').trim();
                if (!text) continue;
                shots.push({ sceneId: '', action: text, dialogue: [], rawTextMode: true });
                continue;
            }
            if (!item || typeof item !== 'object') continue;
            const action = cleanText(item.action || item.visual || item.text, 2200)
                .replace(/^\[Shot\s+\d+\]\s*/iu, '')
                .replace(/^画面切(?:到|回)<Subject\s*\d+>[^\r\n]*\r?\n?/iu, '')
                .replace(/\r?\n?末帧状态[：:][^\r\n]*$/u, '')
                .trim();
            if (!action) continue;
            const resolvedScene = resolveRef(item.sceneId || item.scene, scenePool);
            const dlgList = [];
            for (const d of (Array.isArray(item.dialogue) ? item.dialogue : [])) {
                if (!d || typeof d !== 'object') continue;
                const text = sanitizeSpokenText(d.text || d.line || '');
                if (!text) continue;
                const charRef = resolveRef(d.characterId || d.speaker || d.subject, charPool);
                // Cross-check planned dialogue mode so spoken lines aren't accidentally flipped to voiceover
                const plannedMatch = (mappedDialogue || []).find(p =>
                    sanitizeSpokenText(p.text) === text || (p.text && text && (p.text.includes(text) || text.includes(p.text)))
                );
                const voiceover = typeof d.voiceover === 'boolean'
                    ? d.voiceover
                    : Boolean(plannedMatch?.voiceover);
                dlgList.push({
                    characterId: charRef ? (charRef.id || ('char_' + charRef.subject)) : '',
                    speaker: cleanText(d.speaker || charRef?.name || d.characterId, 60),
                    text,
                    voiceover,
                });
            }
            shots.push({
                sceneId: resolvedScene ? (resolvedScene.id || resolvedScene.name) : cleanText(item.sceneId || item.scene, 80),
                action,
                dialogue: dlgList,
                rawTextMode: false,
            });
        }
        if (!shots.length) return null;
        return { blocking, shots, endState };
    }

    /**
     * Deterministic prompt compiler (modeled directly on AIFISHER 3.0.9 `y0e`):
     * Takes structured `{ blocking, shots: [{ sceneId, action, dialogue }], endState }` + references
     * and deterministically emits `<Subject N>` header, `人物站位：`, `[Shot 1..N]`,
     * automatic `画面切到/切回<Subject N>场景名场景。`, `<Subject m> (Sm) says:` / voiceover lines,
     * `末帧状态：`, and verbatim fixed tail.
     */
    function compileSegmentPrompt({ segment, references, storyboard, mappedDialogue }) {
        const allRefs = (references || []).map(r => ({ ...r }));
        const sceneRefs = allRefs.filter(isSceneRef);
        const charRefs = allRefs.filter(isCharacterRef);

        // Identify actually used references so ghost assets never pollute the left panel or header
        const usedOrigSubjects = new Set();
        for (const shot of (storyboard?.shots || [])) {
            const sRef = resolveRef(shot.sceneId, sceneRefs);
            if (sRef) usedOrigSubjects.add(sRef.subject);
            for (const d of (shot.dialogue || [])) {
                const cRef = resolveRef(d.characterId || d.speaker, charRefs);
                if (cRef) usedOrigSubjects.add(cRef.subject);
            }
            const act = String(shot.action || '');
            for (const m of act.matchAll(/<Subject\s*(\d+)>/giu)) {
                usedOrigSubjects.add(Number(m[1]));
            }
            for (const r of allRefs) {
                const bare = String(r.name || '').replace(/[（(][^）)]*[）)]/gu, '').trim();
                const shortProp = r.kind === 'prop' && bare.includes('的') ? bare.split('的').pop().trim() : '';
                if ((bare && bare.length >= 2 && act.includes(bare)) || (shortProp && shortProp.length >= 2 && act.includes(shortProp))) {
                    usedOrigSubjects.add(r.subject);
                }
            }
        }
        for (const d of (mappedDialogue || [])) {
            if (d.subject) usedOrigSubjects.add(d.subject);
        }
        if (sceneRefs.length === 1) usedOrigSubjects.add(sceneRefs[0].subject);
        if (![...usedOrigSubjects].some(sub => sceneRefs.some(s => s.subject === sub)) && sceneRefs[0]) {
            usedOrigSubjects.add(sceneRefs[0].subject);
        }

        const keptRaw = allRefs.filter(r => usedOrigSubjects.has(r.subject));
        const activePool = keptRaw.length ? keptRaw : allRefs;
        const subjectRemap = new Map();
        const compiledRefs = activePool.map((r, idx) => {
            subjectRemap.set(r.subject, idx + 1);
            return { ...r, subject: idx + 1 };
        });
        const prunedAssetIds = keptRaw.length > 0 && keptRaw.length < allRefs.length
            ? compiledRefs.map(r => r.id).filter(Boolean)
            : null;

        const activeChars = compiledRefs.filter(isCharacterRef);
        const activeScenes = compiledRefs.filter(isSceneRef);
        const primaryScene = activeScenes.find(s => s.id && s.id === segment?.sceneId) || activeScenes[0] || null;
        let currentScene = primaryScene;

        const header = buildReferenceHeader(segment, compiledRefs);
        const blocks = [];
        if (header) blocks.push(header);
        if (storyboard.blocking) blocks.push('人物站位：' + storyboard.blocking);

        const remapInlineTags = (txt) => String(txt || '')
            .replace(/<Subject(\s*)(\d+)>/giu, (_, sp, num) => `<__SUB__${sp}${subjectRemap.get(Number(num)) || num}__>`)
            .replace(/\(S(\d+)\)/gu, (_, num) => `(__S__${subjectRemap.get(Number(num)) || num}__)`)
            .replace(/<__SUB__(\s*)(\d+)__>/gu, '<Subject$1$2>')
            .replace(/\(__S__(\d+)__\)/gu, '(S$1)');

        storyboard.shots.forEach((shot, idx) => {
            const lines = [`[Shot ${idx + 1}]`];
            if (shot.rawTextMode) {
                lines.push(normalizeSpeechLines(remapInlineTags(shot.action)));
            } else {
                const shotScene = resolveRef(shot.sceneId, activeScenes) || currentScene;
                if (activeScenes.length >= 2 && shotScene && (
                    (idx === 0 && primaryScene && shotScene.subject !== primaryScene.subject) ||
                    (currentScene && shotScene.subject !== currentScene.subject)
                )) {
                    const verb = primaryScene && shotScene.subject === primaryScene.subject && idx > 0 ? '切回' : '切到';
                    lines.push(`画面${verb}<Subject ${shotScene.subject}>${shotScene.name}场景。`);
                }
                if (shotScene) currentScene = shotScene;

                lines.push(remapInlineTags(shot.action));
                for (const d of (shot.dialogue || [])) {
                    const cRef = resolveRef(d.characterId || d.speaker, activeChars);
                    const cleanLine = sanitizeSpokenText(d.text);
                    if (!cleanLine) continue;
                    if (cRef) {
                        if (d.voiceover) {
                            lines.push(`<Subject ${cRef.subject}> (S${cRef.subject}) says in an off-screen voiceover: <d>[Chinese]${cleanLine}</d>`);
                        } else {
                            lines.push(`<Subject ${cRef.subject}> (S${cRef.subject}) says:`);
                            lines.push(`<d>[Chinese]${cleanLine}</d>`);
                        }
                    } else if (d.speaker) {
                        lines.push(`${d.speaker}（声源在画面中或画外，嗓音按剧本里此人的年龄、性别和情绪）：“${cleanLine}”`);
                    }
                }
            }

            if (idx === storyboard.shots.length - 1) {
                // endState stays strictly in hidden segment.endState for next-segment continuity (matching AIFISHER 3.0.9 pk()), NEVER emitted into the video prompt body!
                if (segment?.holdFinalFrame && segment?.finalFrameDescription) {
                    lines.push('末帧停在此：' + cleanText(segment.finalFrameDescription, 400).replace(/\s+/gu, ' '));
                }
            }
            blocks.push(stripEndStateLine(lines.join('\n')));
        });

        blocks.push(VIDEO_TAIL);
        return {
            prompt: blocks.join('\n\n'),
            header,
            body: blocks.slice(header ? 1 : 0, -1).join('\n\n'),
            compiledRefs,
            prunedAssetIds,
            endState: storyboard.endState || '',
        };
    }

    /**
     * Deterministic contract validator (port of 3.0.9 `validate_prompt_contract.py` + `I0e`).
     */
    function validateCompiledPrompt({ storyboard, compiled, mappedDialogue, seconds, paceMode }) {
        const errors = [];
        const text = String(compiled?.prompt || '');
        const refs = compiled?.compiledRefs || [];
        const charCount = refs.filter(isCharacterRef).length;
        const maxSub = refs.length;

        if (!storyboard?.blocking) errors.push('缺少人物站位（blocking）');
        const shotCount = (storyboard?.shots || []).length;
        if (!shotCount) errors.push('缺少有效 Shot 镜头');
        const sceneCount = refs.filter(isSceneRef).length;
        const maxShots = paceMode === 'performance' ? 4 : (sceneCount >= 2 || Number(seconds) >= 14 ? 7 : 6);
        if (Number(seconds) >= 10 && Number(seconds) <= 15 && shotCount > maxShots) {
            errors.push(`本段 ${seconds} 秒输出了 ${shotCount} 镜过多（上限 ${maxShots} 镜），请合并相邻镜头并保留全部台词与动作`);
        }
        if (!storyboard?.endState && !/末帧状态[：:]/u.test(text)) {
            errors.push('缺少末帧状态（endState），请写明最后一个镜头结束时人物与道具状态以便下段承接');
        }

        // Port of AIFISHER 3.0.9 Hpt + kut: forbid hand-written <Subject>/<d>/says tags or echoed spoken lines inside shot.action
        (storyboard?.shots || []).forEach((shot, i) => {
            if (shot?.rawTextMode) return;
            const act = String(shot?.action || '');
            // Strip sanctioned unregistered-extra inline voice format before checking
            const actWithoutExtra = act.replace(/[^\s。！？\n]{1,16}（声源在画面中[^）\n]*）[：:]\s*“[^”\n]+”/gu, '');
            if (/<\/?(?:Subject|Picture|Audio|Video|d)(?:\s|\d|>)|<[^>\n]{1,12}>\s*\(S\d+\)\s*says/iu.test(actWithoutExtra)) {
                errors.push(`Shot ${i + 1} 的 action 禁止手写 <Subject>/(SN) says/<d> 标签，请仅通过 dialogue 数组交付台词`);
            } else if (/(?:说|开口|问|答|喊|叫|念|嘀咕|补完最后一句|接了一句|says?)[：:]\s*(?:[^。！？\n]{2,}|$)|(?:说|问|答|喊|叫|念|嘀咕)[^。！？\n]{0,16}[“"「『][^”"」』]+[”"」』]/iu.test(actWithoutExtra)) {
                errors.push(`Shot ${i + 1} 的 action 中夹带或复述了台词（如「说：… / 开口：…」），请删除台词复述，已建卡角色台词只放进 dialogue 数组`);
            }
        });

        // Check subject bounds
        for (const m of text.matchAll(/<Subject\s*(\d+)>/giu)) {
            const n = Number(m[1]);
            if (n < 1 || n > maxSub) {
                errors.push(`出现越界编号 <Subject ${n}>（当前仅有 1–${maxSub}）`);
                break;
            }
        }

        // Check speaker tags map to characters & sequential shots
        const shotNums = [...text.matchAll(/^\[Shot\s+(\d+)\]/gmu)].map(m => Number(m[1]));
        if (!shotNums.length || shotNums.some((n, i) => n !== i + 1)) {
            errors.push('Shot 编号必须从 1 开始连续递增');
        }
        for (const m of text.matchAll(/^<Subject\s+(\d+)>\s*\(S(\d+)\)\s*says/gmu)) {
            const sub = Number(m[1]);
            const spk = Number(m[2]);
            if (sub !== spk) errors.push(`<Subject ${sub}> 与 (S${spk}) 编号不一致`);
            const targetRef = refs.find(r => r.subject === sub);
            if (targetRef && !isCharacterRef(targetRef)) errors.push(`场景或道具 <Subject ${sub}> 不能作为说话人`);
        }

        // Check dialogue coverage & ellipsis prohibition
        const dLines = [...text.matchAll(/<d>\[Chinese\]([^<\r\n]+)<\/d>/gu)].map(m => m[1]);
        if (dLines.some(line => /(?:…+|\.{3,})/.test(line))) {
            errors.push('成品台词禁止出现省略号，请将停顿写入动作描述');
        }
        const plannedBound = (mappedDialogue || []).filter(d => !d.inlineExtra && d.subject);
        if (plannedBound.length > 0 && dLines.length === 0) {
            errors.push(`本段有 ${plannedBound.length} 条已建卡角色的台词/心声，但分镜 shots[].dialogue 中未输出对应发声`);
        } else if (plannedBound.length > 0) {
            const plannedChars = plannedBound.reduce((n, d) => n + countEffectiveChars(d.text), 0);
            const actualChars = dLines.reduce((n, line) => n + countEffectiveChars(line), 0);
            if (plannedChars >= 12 && actualChars < plannedChars * 0.72) {
                errors.push(`分镜漏掉了部分台词（计划 ${plannedChars} 字，实出仅 ${actualChars} 字），请把 dialogue 清单中的每句台词完整放入对应镜头的 dialogue 数组`);
            }
        }

        // Check spoken lines not all flipped into voiceover
        const plannedSpoken = plannedBound.filter(d => !d.voiceover);
        if (plannedSpoken.length > 0) {
            const hasOnScreenSays = /^<Subject\s+\d+>\s*\(S\d+\)\s*says:\s*$/mu.test(text);
            if (!hasOnScreenSays && charCount > 0) {
                errors.push('本段存在现场开口对白（voiceover: false），但全部被标成了画外音，请将现场开口对白设为 voiceover: false');
            }
        }

        // Check fixed tail
        const tailIdx = text.indexOf(VIDEO_TAIL);
        if (tailIdx < 0) errors.push('固定禁止项与强制声明不完整');

        return { ok: errors.length === 0, errors };
    }

    async function composeFightSegmentPrompt(ctx, genreMode) {
        const { segment, episode, references, project, llm, message, llmOptions } = ctx;
        const skillDoc = await engine.skills.getVideoPromptInstructions(genreMode);
        const header = buildReferenceHeader(segment, references);
        const segIndex = (episode?.segments || []).findIndex(s => s.id === segment.id);
        const prevSeg = segIndex > 0 ? episode.segments[segIndex - 1] : null;
        const modeName = genreMode === 'fight-stable' ? '武戏·一镜到底稳定版' : '武戏·仙侠疯癫多镜版';

        const payload = {
            genreMode,
            style: project?.style || '3D 漫剧',
            ratio: project?.ratio || '9:16',
            episodeTitle: episode?.title || '',
            title: segment.title,
            seconds: segment.seconds || 15,
            source: segment.source,
            previousEndState: prevSeg?.endState || (prevSeg?.prompt ? extractEndState(prevSeg.prompt) || extractLastShot(prevSeg.prompt) : undefined),
            references: (references || []).map(r => ({
                subject: r.subject,
                kind: r.kind,
                name: r.name,
                definition: stripSheetBoilerplate(r.definition || ''),
            })),
        };

        const system = skillDoc +
            '\n\n## 工作台输出格式要求\n' +
            `- 当前路线为【${modeName}】，总时长严格等于 ${payload.seconds} 秒，所有动作节拍时间连续且总和等于 ${payload.seconds} 秒。\n` +
            '- 只输出合法 JSON：`{"prompt":"完整武戏视频提示词正文（按 Skill 模板结构书写，不重复写顶部的 <Subject> 映射与末尾【禁止项】）","endState":"末帧双方位置、武器状态、胜负/受力结果与空间锚点"}`。';

        message?.('正在按 3.0.9 ' + modeName + ' Skill 编排第 ' + (segIndex + 1) + ' 段动作分镜…');
        const plannerOverride = llmOptions?.planner;
        const raw = await llm(system, JSON.stringify(payload), '', true, [], plannerOverride, '编写武戏提示词 · ' + segment.title, llmOptions || {});
        const body = stripFixedTail(cleanText(raw?.prompt, 12000));
        if (!body) throw new Error('模型未返回有效的武戏提示词，请重试。');
        const endState = cleanText(raw?.endState, 500);
        const fullPrompt = [header, body, VIDEO_TAIL].filter(Boolean).join('\n\n');
        return {
            prompt: fullPrompt,
            header,
            body,
            endState,
            dialogue: [],
            paceMode: 'action',
        };
    }

    async function composeSegmentVideoPrompt(ctx) {
        const { segment, episode, references, project, llm, message, llmOptions } = ctx;
        const genreMode = engine.skills?.normalizeGenreMode
            ? engine.skills.normalizeGenreMode(project?.genreMode || 'drama')
            : 'drama';
        if (genreMode === 'fight-wild' || genreMode === 'fight-stable') {
            return composeFightSegmentPrompt(ctx, genreMode);
        }

        const skillDoc = engine.skills?.getVideoPromptInstructions
            ? await engine.skills.getVideoPromptInstructions('drama')
            : await engine.loadPrompt('05-视频分镜提示词.md');

        const segIndex = (episode?.segments || []).findIndex(s => s.id === segment.id);
        const prevSeg = segIndex > 0 ? episode.segments[segIndex - 1] : null;
        const nextSeg = segIndex >= 0 ? episode.segments[segIndex + 1] : null;
        const sameSceneAsPrev = Boolean(prevSeg && prevSeg.sceneId && (prevSeg.sceneId === segment.sceneId || (segment.assets || []).includes(prevSeg.sceneId)));
        const sameScenePreviousStaging = findSameScenePreviousStaging(episode, segIndex, segment);
        const paceMode = segment.paceMode === 'performance' ? 'performance' : 'dialogue';

        const mappedDialogue = mapDialogueToSubjects(segment.dialogue || [], references);
        const prevEndState = prevSeg?.endState || (prevSeg?.prompt ? (extractEndState(prevSeg.prompt) || extractLastShot(prevSeg.prompt)) : (prevSeg?.end || undefined));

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
            previousEndState: prevEndState,
            sameSceneAsPrevious: sameSceneAsPrev,
            sameScenePreviousStaging: sameScenePreviousStaging || undefined,
            nextSegmentHint: nextSeg ? cleanText(nextSeg.title + '：' + (nextSeg.start || nextSeg.source), 200) : undefined,
            sameSceneEpisodeContext: gatherSameSceneFacts(episode, segment) || undefined,
            references: (references || []).map(r => {
                const bKind = isCharacterRef(r) ? 'character' : isSceneRef(r) ? 'scene' : 'prop';
                const bEntry = engine.bible?.findBibleEntry
                    ? engine.bible.findBibleEntry(project, { kind: bKind, name: r.name })
                    : null;
                return {
                    id: r.id || (bKind + '_' + r.subject),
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

        const runtimeContract = engine.skills?.RUNTIME_RULES?.VIDEO_STORYBOARD_RUNTIME || '';
        const system = [
            skillDoc,
            runtimeContract,
            '## 工作台结构化分镜交付合同（严格遵守）\n' +
            '你只需专注导演调度与表演，**不要在 JSON 里手写 `<Subject N>`、`(SN) says:`、`<d>[Chinese]`、`画面切到<Subject N>`、`末帧状态：` 或【禁止项】尾部**——这些格式标签将由程序编译器根据你的结构化字段 100% 精确编译！\n' +
            '仅输出合法 JSON：\n' +
            '```json\n' +
            '{\n' +
            '  "blocking": "150-300字纯空间人物站位（单场景写清时间/轴线/左右关系/道具状态；多场景或闪回按空间分段写清；同场连续段承接上段末帧）",\n' +
            '  "shots": [\n' +
            '    {\n' +
            '      "sceneId": "本镜所在场景的 references[].id 或准确场景名（切换场景或进入/退出闪回时务必写明对应场景）",\n' +
            '      "action": "本镜完整画面描写（景别与机位 -> 主导动作与物理因果 -> 1-3个表演信号 -> 音效：具体环境与动作音效；用自然中文人名，不用引号复述台词；若有未建卡路人说话则按 说话人（声源在画面中或画外，具体嗓音）：“原文” 写在 action 末尾）",\n' +
            '      "dialogue": [\n' +
            '        { "characterId": "说话人的 references[].id 或准确角色名", "text": "逐字台词（长句按逗号拆到相邻镜头，不含省略号）", "voiceover": false }\n' +
            '      ]\n' +
            '    }\n' +
            '  ],\n' +
            '  "endState": "最后一个镜头结束时人物的位置、姿态、视线、接触关系、道具状态与仍在进行的持续动作（隐藏供下一段接戏，不进视频提示词正文）"\n' +
            '}\n' +
            '```\n' +
            '要求：\n' +
            '1. `dialogue` 清单中的每一条已建卡角色台词和内心声必须 100% 分配到对应镜头的 `shots[i].dialogue` 中，不得漏句，内心声/OS 一律 `voiceover: true`（单人场景也不改自语）。\n' +
            '2. 无对白的动作/反应/空镜镜头 `dialogue` 为 `[]`；未在 `references` 中建卡的路人/群演短句直接按 `说话人（声源在画面中或画外，具体嗓音）：“原文”` 写进 `action` 末尾，不放进 `dialogue`。',
        ].filter(Boolean).join('\n\n---\n\n');

        const progressTag = segIndex >= 0 ? '第 ' + (segIndex + 1) + '/' + episode.segments.length + ' 段' : '本段';
        message?.('正在按 3.0.9 合同 + 编译器编排' + progressTag + '视频提示词…');

        let lastErrors = [];
        let bestResult = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            const reqSystem = attempt === 0
                ? system
                : (system + '\n\n【上次分镜校验未通过，必须逐项修正】\n- ' + lastErrors.join('\n- '));
            const reqPayload = attempt === 0 ? payload : { ...payload, retryErrors: lastErrors };
            const plannerOverride = llmOptions?.planner;
            const raw = await llm(reqSystem, JSON.stringify(reqPayload), '', true, [], plannerOverride, '编写视频提示词 · ' + segment.title, llmOptions || {});
            const storyboard = normalizeStructuredStoryboard(raw, references, mappedDialogue);
            if (!storyboard) {
                lastErrors = ['未返回有效的结构化分镜 JSON（需要 blocking、shots 数组与 endState）。'];
                continue;
            }
            const compiled = compileSegmentPrompt({ segment, references, storyboard, mappedDialogue });
            const check = validateCompiledPrompt({
                storyboard,
                compiled,
                mappedDialogue,
                seconds: payload.seconds,
                paceMode,
            });
            bestResult = {
                prompt: compiled.prompt,
                header: compiled.header,
                body: compiled.body,
                endState: compiled.endState,
                storyboard,
                dialogue: mappedDialogue,
                paceMode,
                ...(compiled.prunedAssetIds ? { prunedAssetIds: compiled.prunedAssetIds } : {}),
            };
            if (check.ok) {
                return bestResult;
            }
            lastErrors = check.errors;
        }
        if (bestResult) return bestResult;
        throw new Error(lastErrors.join('；') || '未能生成有效的视频分镜提示词。');
    }

    engine.videoPrompt = {
        VIDEO_TAIL,
        stripSheetBoilerplate,
        stripEndStateLine,
        stripFixedTail,
        buildReferenceHeader,
        normalizeSpeechLines,
        mapDialogueToSubjects,
        sanitizeSpokenText,
        extractEndState,
        compileSegmentPrompt,
        validateCompiledPrompt,
        composeSegmentVideoPrompt,
    };
})();
