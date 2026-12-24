/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    function cleanText(value, limit = 2000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function nameKey(name) {
        return String(name || '')
            .normalize('NFKC')
            .replace(/[（(][^）)]*[）)]/gu, '')
            .replace(/[\s·•・\-—_'"“”‘’「」『』《》【】\[\],，.。:：;；!！?？]/gu, '')
            .toLowerCase();
    }

    function normalizeGender(value) {
        const s = String(value || '').trim().toLowerCase();
        if (/^(?:女|女性|female|woman|girl|f)$/u.test(s)) return '女';
        if (/^(?:男|男性|male|man|boy|m)$/u.test(s)) return '男';
        return '';
    }

    function normalizeVisualType(value) {
        const s = String(value || '').trim().toLowerCase();
        if (s === 'non_human_icon' || s === 'non-human-icon' || s === 'icon' || s === 'non_human') return 'non_human_icon';
        if (s === 'human' || s === 'person') return 'human';
        return 'human';
    }

    function normalizePaceMode(value) {
        const s = String(value || '').trim().toLowerCase();
        if (s === 'performance' || s === 'closeup' || s === 'emotion' || s === '表演特写') return 'performance';
        return 'dialogue';
    }

    const VALID_BOUNDARIES = new Set([
        'continuous', 'scene', 'time', 'time_short', 'time_long',
        'parallel', 'flashback', 'flashback_in', 'flashback_out',
        'match', 'sound_lead',
    ]);

    function normalizeBoundary(value) {
        const s = String(value || '').trim().toLowerCase();
        if (VALID_BOUNDARIES.has(s)) return s;
        if (/场景切/u.test(s)) return 'scene';
        if (/短时跳/u.test(s)) return 'time_short';
        if (/长时跳/u.test(s)) return 'time_long';
        if (/平行切/u.test(s)) return 'parallel';
        if (/闪回出|闪回结束/u.test(s)) return 'flashback_out';
        if (/闪回/u.test(s)) return 'flashback_in';
        if (/匹配切/u.test(s)) return 'match';
        if (/声音先导/u.test(s)) return 'sound_lead';
        return 'continuous';
    }

    function countSpokenChars(text) {
        return [...String(text || '').normalize('NFKC').matchAll(/[\p{L}\p{N}]/gu)].length;
    }

    function isPronounName(name) {
        return /^(?:我|你|他|她|它|咱们|我们|你们|他们|她们|本人|自己|对方|众人|大家)$/u.test(String(name || '').trim());
    }

    function qualifierKey(name) {
        const m = String(name || '').normalize('NFKC').match(/[（(]([^）)]+)[）)]/u);
        return m ? m[1].replace(/\s+/gu, '').toLowerCase() : '';
    }

    function findAssetByName(assets, kind, rawName) {
        const target = cleanText(rawName, 100);
        if (!target) return null;
        const exact = assets.find(a => a.kind === kind && a.name === target);
        if (exact) return exact;
        const key = nameKey(target);
        if (!key) return null;
        const targetQual = qualifierKey(target);
        return assets.find(a => {
            if (a.kind !== kind) return false;
            const itemQual = qualifierKey(a.name);
            if (nameKey(a.name) === key && targetQual === itemQual) return true;
            if (kind === 'character' && !targetQual && a.characterName && nameKey(a.characterName) === key && !itemQual) return true;
            return Array.isArray(a.aliases) && a.aliases.some(al => nameKey(al) === key && targetQual === qualifierKey(al));
        }) || null;
    }

    function mergeExtractedAssets(existingAssets, extracted, newAsset) {
        const next = existingAssets.map(a => ({ ...a }));
        const upsert = (kind, raw) => {
            const name = cleanText(raw?.name, 80);
            if (!name || (kind === 'character' && isPronounName(name))) return null;
            const aliases = Array.isArray(raw?.aliases) ? raw.aliases.map(x => cleanText(x, 60)).filter(Boolean) : [];
            const gender = kind === 'character' ? normalizeGender(raw?.gender) : '';
            const visualType = kind === 'character' ? normalizeVisualType(raw?.visualType) : '';
            const englishName = kind === 'character' ? cleanText(raw?.englishName, 80) : '';
            const voice = kind === 'character' ? cleanText(raw?.voice, 600) : '';
            const description = cleanText(raw?.description, 2000);
            const characterName = kind === 'character'
                ? (cleanText(raw?.baseCharacter || raw?.characterName, 80) || name.replace(/[（(][^）)]*造型[）)]$/u, '').trim() || name)
                : '';

            const found = findAssetByName(next, kind, name) || aliases.map(al => findAssetByName(next, kind, al)).find(Boolean);
            if (found) {
                const idx = next.indexOf(found);
                const mergedAliases = [...new Set([...(found.aliases || []), ...aliases, ...(found.name !== name ? [name] : [])])].filter(x => x !== found.name);
                next[idx] = {
                    ...found,
                    description: found.description || description,
                    ...(kind === 'character' ? {
                        characterName: found.characterName || characterName,
                        englishName: found.englishName || englishName,
                        voice: found.voice || voice,
                        gender: found.gender || gender,
                        visualType: found.visualType || visualType,
                        entityType: (found.visualType || visualType) === 'non_human_icon' ? 'voice_only' : 'physical',
                    } : {}),
                    ...(kind === 'prop' ? { propRole: found.propRole || 'extracted' } : {}),
                    ...(mergedAliases.length ? { aliases: mergedAliases } : {}),
                };
                return next[idx];
            }
            const created = newAsset({
                kind,
                name,
                description,
                characterName: kind === 'character' ? characterName : undefined,
                englishName: kind === 'character' ? englishName : undefined,
                voice: kind === 'character' ? voice : undefined,
                gender: kind === 'character' ? gender : undefined,
                visualType: kind === 'character' ? visualType : undefined,
                entityType: kind === 'character' ? (visualType === 'non_human_icon' ? 'voice_only' : 'physical') : undefined,
                propRole: kind === 'prop' ? 'extracted' : undefined,
                aliases,
            });
            next.push(created);
            return created;
        };

        for (const c of (extracted?.characters || [])) upsert('character', c);
        for (const s of (extracted?.scenes || [])) upsert('scene', s);
        for (const p of (extracted?.props || [])) upsert('prop', p);
        return next;
    }

    function normalizeDialogueList(rawDialogue, source) {
        if (!Array.isArray(rawDialogue)) return [];
        const src = String(source || '');
        return rawDialogue.map(item => {
            const speaker = cleanText(item?.speaker, 60);
            const text = cleanText(item?.text, 1000);
            if (!speaker || !text) return null;
            const mode = cleanText(item?.mode, 20).toLowerCase();
            const isInner = mode === 'inner' || new RegExp(speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?:内心声|心声|内心独白)[：:]', 'u').test(src);
            const isMessage = mode === 'message' || new RegExp(speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[（(]消息(?:画外音)?[）)][：:]', 'u').test(src);
            const isPhone = mode === 'phone' || item?.phoneOnly === true || new RegExp(speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[（(]电话(?:画外音|那头|中|里)?[）)][：:]', 'u').test(src);
            const voiceover = Boolean(item?.voiceover || isInner || isMessage || isPhone);
            return {
                speaker,
                text,
                voiceover,
                mode: isInner ? 'inner' : isMessage ? 'message' : isPhone ? 'phone' : (voiceover ? 'voiceover' : 'spoken'),
                ...(isMessage ? { remoteCutaway: true } : {}),
                ...(isPhone ? { phoneOnly: true } : {}),
                keepVoiceover: isInner ? '原稿标注内心独白' : isMessage ? '原稿明确标注消息画外音' : isPhone ? '原稿明确标注电话画外音' : (voiceover ? '原稿标注画外音' : ''),
            };
        }).filter(Boolean);
    }

    function bindSegmentAssets(rawSeg, dialogue, assets, segSource = '') {
        const ids = [];
        const add = asset => { if (asset && !ids.includes(asset.id)) ids.push(asset.id); };

        for (const name of (Array.isArray(rawSeg?.characters) ? rawSeg.characters : [])) {
            add(findAssetByName(assets, 'character', name));
        }
        for (const line of dialogue) {
            const speakerAsset = findAssetByName(assets, 'character', line.speaker);
            if (speakerAsset) add(speakerAsset);
        }

        const sceneNames = [
            ...(rawSeg?.scene ? [rawSeg.scene] : []),
            ...(Array.isArray(rawSeg?.scenes) ? rawSeg.scenes : []),
        ];
        let sceneId = '';
        for (const sName of sceneNames) {
            const found = findAssetByName(assets, 'scene', sName);
            if (found) {
                if (!sceneId) sceneId = found.id;
                add(found);
            }
        }

        for (const pName of (Array.isArray(rawSeg?.props) ? rawSeg.props : [])) {
            add(findAssetByName(assets, 'prop', pName));
        }

        // 兜底补绑（仅扫描 △ 画面动作/闪回描写行，排除「人物：」表头、纯对白与内心声，上限 6 项）：
        // 1) 闪回/动作行明确出镜的总表人物与场景必补绑，防漏参考图；
        // 2) 总表关键物品仅按精确全名或显式别名（≥2字，不再盲目按「的」截短防误绑通用词）在 △ 画面行出现时补绑。
        const actionLines = String(segSource || '')
            .split(/\r?\n/u)
            .filter(line => /^\s*△/u.test(line))
            .join('\n');
        if (actionLines) {
            for (const asset of (assets || [])) {
                if (ids.length >= 6) break;
                if (ids.includes(asset.id)) continue;
                if (asset.kind === 'character') {
                    const names = [asset.name, ...(asset.aliases || [])].filter(n => n && n.length >= 2);
                    if (names.some(n => actionLines.includes(n))) add(asset);
                } else if (asset.kind === 'scene') {
                    const bare = asset.name.replace(/[（(][^）)]*[）)]/gu, '').trim();
                    const names = [asset.name, bare, ...(asset.aliases || [])].filter(n => n && n.length >= 3);
                    if (names.some(n => actionLines.includes(n))) {
                        if (!sceneId) sceneId = asset.id;
                        add(asset);
                    }
                } else if (asset.kind === 'prop') {
                    const names = [asset.name, ...(asset.aliases || [])].filter(n => n && n.length >= 2);
                    if (names.some(n => actionLines.includes(n))) add(asset);
                }
            }
        }

        return { assets: ids, sceneId };
    }

    async function planEpisodeAndAssets(ctx) {
        const { episode, scriptText, settings = '', context = '', project, llm, message, uid, newAsset, isCancelled } = ctx;
        const source = cleanText(scriptText || episode?.adaptedScript || '', 50000);
        if (!source) throw new Error('本集缺少可拆段的正文内容。');

        const promptDoc = await engine.loadPrompt('03-拆段与资产绑定.md');
        const projectBible = project?.bible ? {
            characters: (project.bible.characters || []).map(c => ({
                name: c.name, baseCharacter: c.baseCharacter, englishName: c.englishName,
                gender: c.gender, visualType: c.visualType, aliases: c.aliases, stageLook: c.stageLook,
            })),
            scenes: (project.bible.scenes || []).map(s => ({
                name: s.name, aliases: s.aliases, timeOfDay: s.timeOfDay,
            })),
            props: (project.bible.props || []).map(p => ({
                name: p.name, aliases: p.aliases, role: p.role,
            })),
        } : undefined;
        const existingAssetsSummary = {
            characters: (project?.assets || []).filter(a => a.kind === 'character').map(a => ({
                name: a.name, englishName: a.englishName || '', gender: a.gender || '', visualType: a.visualType || 'human', aliases: a.aliases || [],
            })),
            scenes: (project?.assets || []).filter(a => a.kind === 'scene').map(a => a.name),
            props: (project?.assets || []).filter(a => a.kind === 'prop').map(a => a.name),
        };

        if (isCancelled?.()) throw new Error('已停止拆解。');
        message?.('正在依据项目资产总表拆分「' + (episode?.title || '本集') + '」段落并绑定资产…');

        const system = promptDoc + (settings ? '\n\n' + settings : '');
        const payload = {
            episodeTitle: episode?.title || '',
            style: project?.style || '真人写实',
            ratio: project?.ratio || '9:16',
            projectBible,
            existingAssets: existingAssetsSummary,
            context: context || undefined,
            script: source,
        };

        const nonSpaceSourceLen = source.replace(/\s+/gu, '').length;
        let raw = null;
        let bestRaw = null;
        let bestScore = Infinity;
        let lastRetryReason = '';
        for (let attempt = 0; attempt < 3; attempt++) {
            const reqSystem = attempt === 0 ? system : (system + '\n\n【上次拆段未通过，必须重拆】' + lastRetryReason);
            const reqPayload = attempt === 0 ? payload : { ...payload, retryReason: lastRetryReason };
            const cand = await llm(reqSystem, JSON.stringify(reqPayload), context || '', true);
            if (!Array.isArray(cand?.segments) || !cand.segments.length) {
                if (attempt < 2) {
                    lastRetryReason = '未返回有效 segments 数组，请按 JSON 格式返回完整段落列表。';
                    continue;
                }
                if (bestRaw) break;
                throw new Error('模型未返回有效的视频段落列表，请重试。');
            }
            const overloaded = [];
            let tinyCount = 0;
            let totalSpoken = 0;
            let severeCount = 0;
            cand.segments.forEach((seg, idx) => {
                const segSrc = cleanText(seg?.source, 4000);
                const dlg = normalizeDialogueList(seg?.dialogue, segSrc);
                const chars = dlg.reduce((n, l) => n + countSpokenChars(l.text), 0);
                totalSpoken += chars;
                if (chars > 65) severeCount += 1;
                if (chars > 54) overloaded.push(`P${String(idx + 1).padStart(2, '0')}（${chars}字）`);
                if (chars < 15 && segSrc.length < 120) tinyCount += 1;
            });
            const targetSegs = Math.max(7, Math.min(18, Math.round(totalSpoken / 45) || 8));
            const idealMaxSegs = Math.max(10, Math.min(20, targetSegs + 2));
            const tooFew = nonSpaceSourceLen >= 1100 && cand.segments.length < Math.min(targetSegs - 1, 14);
            const tooMany = nonSpaceSourceLen <= 2400 && (cand.segments.length > idealMaxSegs || tinyCount >= 3);
            const score = severeCount * 100 + overloaded.length * 25 + tinyCount * 15 + (tooFew ? 40 : 0) + (tooMany ? 40 : 0);
            if (score < bestScore) {
                bestScore = score;
                bestRaw = cand;
            }
            if (attempt < 2 && (overloaded.length || tooFew || tooMany)) {
                const parts = [];
                if (overloaded.length) parts.push(`以下段落有效口播超载：${overloaded.join('、')}，请把超过 54 字的段落按自然句号/问号拆到相邻两段（每段 35–52 字，严禁出现 65 字以上巨型段）`);
                if (tooFew) parts.push(`本集总口播约 ${totalSpoken} 字，当前只拆了 ${cand.segments.length} 段过于拥挤，请均匀拆成约 ${targetSegs} 段（每段 12–15 秒、35–52 字）`);
                if (tooMany) parts.push(`本集拆出 ${cand.segments.length} 段（含 ${tinyCount} 个碎片短段）过碎，请合并碎片收拢到约 ${targetSegs} 段`);
                lastRetryReason = parts.join('；') + '。保持原文 100% 覆盖不删戏。';
                continue;
            }
            break;
        }
        raw = bestRaw;

        const mergedAssets = mergeExtractedAssets(project?.assets || [], raw.assets || {}, newAsset);
        const expandOverloadedRawSegments = async (rawList) => {
            const out = [];
            for (const item of rawList) {
                const segSource = cleanText(item?.source, 4000);
                const dlg = normalizeDialogueList(item?.dialogue, segSource);
                const spoken = dlg.reduce((n, l) => n + countSpokenChars(l.text), 0);
                if (spoken <= 72 || dlg.length < 2) {
                    out.push(item);
                    continue;
                }
                const pieces = Math.max(2, Math.min(5, Math.ceil(spoken / 48)));
                const splitSystem = '你是短剧段落拆分编辑。以下单个段落有效口播达 ' + spoken + ' 字，远超 15 秒容量上限（48–52 字）。' +
                    '请按自然话轮与动作节拍，将其均匀拆成 ' + pieces + ' 个连续段落（每段 10–15 秒、30–54 字口播），保持原场次、角色、场景、道具和全部原文对白/动作 100% 完整不删戏。' +
                    '仅输出合法 JSON：{"segments":[{"title":"","seconds":12,"paceMode":"dialogue","summary":"","scene":"","scenes":[],"characters":[],"props":[],"source":"","dialogue":[{"speaker":"","text":"","mode":"spoken","voiceover":false}],"start":"","end":"","boundaryAfter":"continuous"}]}。';
                try {
                    const splitRes = await llm(splitSystem, JSON.stringify({
                        targetPieces: pieces,
                        segment: {
                            title: item.title,
                            scene: item.scene,
                            scenes: item.scenes,
                            characters: item.characters,
                            props: item.props,
                            source: segSource,
                            dialogue: dlg,
                            boundaryAfter: item.boundaryAfter,
                        },
                    }), '', true);
                    if (Array.isArray(splitRes?.segments) && splitRes.segments.length >= 2) {
                        splitRes.segments.forEach((sub, sIdx) => {
                            out.push({
                                ...sub,
                                scene: sub.scene || item.scene,
                                scenes: Array.isArray(sub.scenes) && sub.scenes.length ? sub.scenes : item.scenes,
                                characters: Array.isArray(sub.characters) && sub.characters.length ? sub.characters : item.characters,
                                props: Array.isArray(sub.props) ? sub.props : item.props,
                                boundaryAfter: sIdx === splitRes.segments.length - 1 ? (sub.boundaryAfter || item.boundaryAfter) : (sub.boundaryAfter || 'continuous'),
                            });
                        });
                        continue;
                    }
                } catch (_) {}
                out.push(item);
            }
            return out;
        };

        const balancedRawSegments = await expandOverloadedRawSegments(raw.segments);
        const segments = balancedRawSegments.map((item, idx) => {
            const segSource = cleanText(item?.source, 4000);
            const dialogue = normalizeDialogueList(item?.dialogue, segSource);
            const bound = bindSegmentAssets(item, dialogue, mergedAssets, segSource);
            const spokenChars = dialogue.reduce((n, l) => n + countSpokenChars(l.text), 0);
            const rawSec = Number(item?.seconds);
            const seconds = Number.isFinite(rawSec) && rawSec >= 10 && rawSec <= 20
                ? Math.round(rawSec)
                : Math.max(10, Math.min(15, Math.ceil(spokenChars / 3.5 + 2)));
            const paceMode = spokenChars > 36 ? 'dialogue' : normalizePaceMode(item?.paceMode);
            return {
                id: uid(),
                title: cleanText(item?.title, 60) || ('第 ' + (idx + 1) + ' 段'),
                seconds,
                paceMode,
                summary: cleanText(item?.summary, 400),
                shortReason: cleanText(item?.shortReason, 200),
                naturalSeconds: Number((spokenChars / 3.5 + 2).toFixed(2)),
                spokenChars,
                source: segSource,
                dialogue,
                dialogueVersion: 1,
                sceneId: bound.sceneId,
                assets: bound.assets,
                versions: {},
                outputs: [],
                start: cleanText(item?.start, 300),
                end: cleanText(item?.end, 300),
                boundaryAfter: normalizeBoundary(item?.boundaryAfter),
                assetPlanPending: false,
                engineVersion: 'clean-v2',
            };
        });

        const estimatedSeconds = segments.reduce((sum, s) => sum + (s.seconds || 10), 0);
        return {
            assets: mergedAssets,
            segments,
            estimatedSeconds,
            synopsis: cleanText(raw?.synopsis || episode?.synopsis || '', 400),
        };
    }

    async function reextractEpisodeAssets(ctx) {
        const { episode, project, settings = '', context = '', llm, message, newAsset } = ctx;
        const segments = episode?.segments || [];
        if (!segments.length) throw new Error('本集尚无段落，请先拆段。');

        const promptDoc = await engine.loadPrompt('03-拆段与资产绑定.md');
        message?.('正在依据项目资产总表为「' + (episode?.title || '本集') + '」重新识别与绑定资产…');

        const system = promptDoc +
            '\n\n【本次任务模式：仅重新提取本集资产与绑定】请严格按输入的 segments 编号（不改动、不增删任何段落）提取 `assets`（characters / scenes / props）以及 `bindings`：`[{"segmentId":"...","scene":"主场景名","scenes":["主场景名"],"characters":["角色名"],"props":["物品名"]}]`。只返回 JSON。' +
            (settings ? '\n' + settings : '');
        const payload = {
            episodeTitle: episode.title,
            style: project?.style || '真人写实',
            projectBible: project?.bible || undefined,
            existingAssets: {
                characters: (project?.assets || []).filter(a => a.kind === 'character').map(a => a.name),
                scenes: (project?.assets || []).filter(a => a.kind === 'scene').map(a => a.name),
                props: (project?.assets || []).filter(a => a.kind === 'prop').map(a => a.name),
            },
            segments: segments.map((s, i) => ({
                index: i + 1,
                segmentId: s.id,
                title: s.title,
                source: s.source,
                dialogue: s.dialogue || [],
            })),
        };

        const raw = await llm(system, JSON.stringify(payload), context || '', true);
        const mergedAssets = mergeExtractedAssets(project?.assets || [], raw?.assets || {}, newAsset);
        const byId = new Map((raw?.bindings || []).map(b => [b?.segmentId, b]));

        const updatedSegments = segments.map(seg => {
            const binding = byId.get(seg.id);
            if (!binding) return { ...seg, assetPlanPending: false };
            const bound = bindSegmentAssets(binding, seg.dialogue || [], mergedAssets);
            return {
                ...seg,
                sceneId: bound.sceneId || seg.sceneId,
                assets: bound.assets.length ? bound.assets : seg.assets,
                assetPlanPending: false,
            };
        });

        return { assets: mergedAssets, segments: updatedSegments };
    }

    engine.plan = {
        nameKey,
        normalizePaceMode,
        findAssetByName,
        mergeExtractedAssets,
        normalizeDialogueList,
        bindSegmentAssets,
        planEpisodeAndAssets,
        reextractEpisodeAssets,
    };
})();
