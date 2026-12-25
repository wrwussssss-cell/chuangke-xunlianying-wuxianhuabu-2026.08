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
        if (engine.skills?.isExcludedGenericExtra) return engine.skills.isExcludedGenericExtra(name);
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
        const srcLines = String(source || '').split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
        const stripPunct = s => String(s || '').replace(/[\s，,。\.、!！?？:：;；“”"'‘’…—–\-]/gu, '');
        return rawDialogue.map(item => {
            const speaker = cleanText(item?.speaker, 60);
            const text = cleanText(item?.text, 1000);
            if (!speaker || !text) return null;
            const escSpeaker = speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const cleanSnippet = stripPunct(text).slice(0, 12);
            // 逐行精准定位本句在原稿中的对应行，彻底杜绝同一角色有一句内心声就把该段全部开口台词都污染成画外音的 Bug！
            const matchedLine = cleanSnippet.length >= 2
                ? srcLines.find(line => stripPunct(line).includes(cleanSnippet))
                : '';
            const lineIsSpoken = Boolean(matchedLine && new RegExp('^' + escSpeaker + '[：:]', 'u').test(matchedLine));
            const lineIsInner = Boolean(matchedLine && new RegExp('^' + escSpeaker + '\\s*(?:内心声|心声|内心独白)[：:]', 'u').test(matchedLine));
            const lineIsMessage = Boolean(matchedLine && new RegExp('^' + escSpeaker + '[（(]消息(?:画外音)?[）)][：:]', 'u').test(matchedLine));
            const lineIsPhone = Boolean(matchedLine && new RegExp('^' + escSpeaker + '[（(]电话(?:画外音|那头|中|里)?[）)][：:]', 'u').test(matchedLine));

            const rawMode = cleanText(item?.mode, 20).toLowerCase();
            const isInner = lineIsInner || (!lineIsSpoken && !lineIsMessage && !lineIsPhone && rawMode === 'inner');
            const isMessage = lineIsMessage || (!lineIsSpoken && !lineIsInner && !lineIsPhone && rawMode === 'message');
            const isPhone = lineIsPhone || (!lineIsSpoken && !lineIsInner && !lineIsMessage && (rawMode === 'phone' || item?.phoneOnly === true));
            const voiceover = lineIsSpoken
                ? false
                : Boolean(isInner || isMessage || isPhone || (!matchedLine && item?.voiceover));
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

        const actionLines = String(segSource || '')
            .split(/\r?\n/u)
            .filter(line => /^\s*△/u.test(line))
            .join('\n');
        const speakerSet = new Set((dialogue || []).map(l => nameKey(l.speaker)));
        const hasActionText = actionLines.length > 0;

        const isPureFlashback = hasActionText
            && !/^\s*\d+-\d+[、\s]/mu.test(String(segSource || ''))
            && String(segSource || '').split(/\r?\n/u).filter(l => /^\s*△/u.test(l)).every(l => /闪切|闪回/u.test(l));
        const innerLines = String(segSource || '')
            .split(/\r?\n/u)
            .filter(line => /内心声[：:]/u.test(line))
            .join('\n');

        // 1) 人物：
        //    - 纯闪回段：仅保留在 △ 闪回画面出镜或发声的角色，剔除现实场景未出镜的幽灵角色；
        //    - 常规段：保留模型指定角色（即使 △ 行用「少女/她」代称也不误删），但剔除“只在内心声里被提及且未在 △ 出镜也未发声”的幽灵角色。
        for (const name of (Array.isArray(rawSeg?.characters) ? rawSeg.characters : [])) {
            const asset = findAssetByName(assets, 'character', name);
            if (!asset) continue;
            const charNames = [asset.name, ...(asset.aliases || [])].filter(n => n && n.length >= 2);
            const speaks = speakerSet.has(nameKey(asset.name)) || (asset.aliases || []).some(al => speakerSet.has(nameKey(al)));
            const inAction = !hasActionText || charNames.some(n => actionLines.includes(n));
            const mentionedOnlyInInner = !speaks && !inAction && charNames.some(n => innerLines.includes(n));
            if (isPureFlashback) {
                if (speaks || inAction) add(asset);
            } else if (!mentionedOnlyInInner) {
                add(asset);
            }
        }
        for (const line of dialogue) {
            const speakerAsset = findAssetByName(assets, 'character', line.speaker);
            if (speakerAsset) add(speakerAsset);
        }

        // 2) 场景：区分纯闪回段（正文全部是 △（闪切）且无主场景场头）与常规/多场景段，杜绝把现实场景误绑到纯闪回段

        const sceneNames = [
            ...(rawSeg?.scene ? [rawSeg.scene] : []),
            ...(Array.isArray(rawSeg?.scenes) ? rawSeg.scenes : []),
        ];
        let sceneId = '';
        for (const sName of sceneNames) {
            const found = findAssetByName(assets, 'scene', sName);
            if (!found) continue;
            if (isPureFlashback) {
                const bare = found.name.replace(/[（(][^）)]*[）)]/gu, '').trim();
                const matchesFb = [found.name, bare, ...(found.aliases || [])].filter(n => n && n.length >= 3).some(n => actionLines.includes(n));
                if (!matchesFb) continue;
            }
            if (!sceneId) sceneId = found.id;
            add(found);
        }

        for (const pName of (Array.isArray(rawSeg?.props) ? rawSeg.props : [])) {
            add(findAssetByName(assets, 'prop', pName));
        }

        // 3) 兜底补绑（仅扫描 △ 画面动作/闪回描写行，上限 6 项）：
        //    确保闪回/动作行明确出镜的总表人物、场景与精确道具不漏绑，且绝不按「的」截短防误绑。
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

        // 若纯闪回过滤后未命中任何场景，回退使用第一个有效场景避免空场景
        if (!sceneId && sceneNames.length) {
            const fallback = findAssetByName(assets, 'scene', sceneNames[0]);
            if (fallback) { sceneId = fallback.id; add(fallback); }
        }

        return { assets: ids, sceneId };
    }

    async function planEpisodeAndAssets(ctx) {
        const { episode, scriptText, settings = '', context = '', project, llm, message, uid, newAsset, isCancelled } = ctx;
        const source = cleanText(scriptText || episode?.adaptedScript || '', 50000);
        if (!source) throw new Error('本集缺少可拆段的正文内容。');

        const genreMode = engine.skills?.normalizeGenreMode
            ? engine.skills.normalizeGenreMode(project?.genreMode || 'drama')
            : 'drama';
        const isFightMode = genreMode === 'fight-wild' || genreMode === 'fight-stable';
        const skillDoc = engine.skills?.getPlanInstructions
            ? await engine.skills.getPlanInstructions(genreMode)
            : await engine.loadPrompt('03-拆段与资产绑定.md');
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
        message?.('正在按 3.0.9 Skill 拆分「' + (episode?.title || '本集') + '」段落并绑定资产…');

        const jsonContract = isFightMode
            ? '\n\n## 工作台武戏分段输出合同\n' +
              '- 按动作交锋与阶段升级把本集划分为连续动作段落（每段 12–30 秒，按真实动作负荷定秒数，不套用文戏 48 字对白限制），保持原文完整覆盖。\n' +
              '- 绑定本段实际出镜的 `projectBible` 人物、场景与兵器道具。\n' +
              '- 仅输出合法 JSON：`{"synopsis":"本集概要","segments":[{"title":"","seconds":15,"paceMode":"dialogue","summary":"起势+交锋升级+胜负落点","shortReason":"","source":"","dialogue":[{"speaker":"","text":"","voiceover":false,"mode":"spoken|inner|message|phone"}],"scene":"","scenes":[],"characters":[],"props":[],"start":"起始站位与兵器","end":"出口状态与受力结果","boundaryAfter":"continuous|scene|time_short|time_long|parallel|flashback_in|flashback_out|match|sound_lead"}]}`。'
            : '\n\n## 工作台分段与资产绑定输出合同（严格遵循上方 plan-reading.md + 运行时覆盖规则）\n' +
              '- ' + (engine.skills?.RUNTIME_RULES?.DIVISION_TIMING || '画内台词按每秒 5 字、内心声按每秒 4 字计时；同地同时间装满 15 秒再切，最后一段不少于 5 秒。') + '\n' +
              '- ' + (engine.skills?.RUNTIME_RULES?.CHARACTER_ADMISSION || '甲乙丙丁路人群演不建人物卡。') + '\n' +
              '- ' + (engine.skills?.RUNTIME_RULES?.PROP_ADMISSION || '每件核心道具单独建卡，日常普通物件不建卡。') + '\n' +
              '- 所有段落 `source` 依次拼接 100% 覆盖本集剧本，严禁相邻两段重复粘贴同一段原文；绝不把单句台词、单句内心反应或 2 句群演议论拆成独立碎片段。\n' +
              '- 只绑定本段真实出镜或发声的 `projectBible` 资产（纯闪回段只绑闪回人物/场景，不误绑未出镜的现实角色/场景；多场景/闪回段在 `scenes` 列出本段实际拍到的全部场景）。\n' +
              '- `dialogue` 严格逐行区分现场开口（`voiceover:false, mode:"spoken"`）与内心声/电话/消息画外音（`voiceover:true`，单人场景内心声也保持 `voiceover:true`）。\n' +
              '- 本步只交付大纲，严禁提前输出 `shots`、`blocking`、`<Subject>` 或视频尾部。\n' +
              '- 仅输出合法 JSON：`{"synopsis":"本集概要","segments":[{"title":"","seconds":12,"paceMode":"dialogue|performance","summary":"事件+关系变化+结尾落点","shortReason":"","source":"","dialogue":[{"speaker":"","text":"","voiceover":false,"mode":"spoken|inner|message|phone"}],"scene":"","scenes":[],"characters":[],"props":[],"start":"起始站位与道具","end":"结尾落点与状态","boundaryAfter":"continuous|scene|time_short|time_long|parallel|flashback_in|flashback_out|match|sound_lead"}]}`。';

        const system = skillDoc + jsonContract + (settings ? '\n\n' + settings : '');
        const payload = {
            episodeTitle: episode?.title || '',
            style: project?.style || '真人写实',
            genreMode,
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
            if (isFightMode) {
                bestRaw = cand;
                break;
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
                if (chars > 88) severeCount += 1;
                if (chars > 72) overloaded.push(`P${String(idx + 1).padStart(2, '0')}（${chars}字）`);
                if (chars < 18 && segSrc.length < 180) tinyCount += 1;
            });
            const targetSegs = Math.max(6, Math.min(11, Math.round(totalSpoken / 56) || 8));
            const idealMaxSegs = Math.max(9, Math.min(12, targetSegs + 2));
            const tooFew = nonSpaceSourceLen >= 1300 && cand.segments.length < Math.min(targetSegs - 1, 7);
            const tooMany = nonSpaceSourceLen <= 2600 && (cand.segments.length > idealMaxSegs || tinyCount >= 2);
            const score = severeCount * 100 + overloaded.length * 25 + tinyCount * 30 + (tooFew ? 35 : 0) + (tooMany ? 55 : 0);
            if (score < bestScore) {
                bestScore = score;
                bestRaw = cand;
            }
            if (attempt < 2 && (overloaded.length || tooFew || tooMany)) {
                const parts = [];
                if (overloaded.length) parts.push(`以下段落有效口播超载：${overloaded.join('、')}，请把超过 72 字的段落按完整话轮拆到相邻两段（每段 40–65 字）`);
                if (tooFew) parts.push(`本集总口播约 ${totalSpoken} 字，当前只拆了 ${cand.segments.length} 段偏少，请均匀拆成约 ${targetSegs} 个完整戏剧回合段（每段 12–15 秒、40–65 字）`);
                if (tooMany) parts.push(`本集拆出 ${cand.segments.length} 段（含 ${tinyCount} 个过短碎片段）太碎，请将无对白过场（如楼下进门）与短反应合并进相邻完整回合，收拢到约 ${targetSegs} 段（不超过 ${idealMaxSegs} 段）`);
                lastRetryReason = parts.join('；') + '。保持原文 100% 覆盖不删戏。';
                continue;
            }
            break;
        }
        raw = bestRaw;

        const stripNorm = s => String(s || '').replace(/\s+/gu, '');
        const dedupeRawSegments = (list) => {
            const out = [];
            for (const item of (Array.isArray(list) ? list : [])) {
                const cur = stripNorm(item?.source);
                if (!cur) continue;
                const prev = out.length ? stripNorm(out[out.length - 1]?.source) : '';
                if (prev && (cur === prev || (cur.length >= 30 && prev.includes(cur)) || (prev.length >= 30 && cur.includes(prev) && cur.length <= prev.length * 1.15))) {
                    continue;
                }
                out.push(item);
            }
            return out.length ? out : list;
        };

        const HARD_MERGE_BLOCKERS = new Set(['scene', 'time_long', 'flashback_in', 'flashback_out', 'parallel']);
        const mergeTinySameSceneSegments = (list) => {
            if (!Array.isArray(list) || list.length <= 2) return list;
            const calc = (seg) => {
                const src = cleanText(seg?.source, 4000);
                const dlg = normalizeDialogueList(seg?.dialogue, src);
                const spoken = dlg.reduce((n, l) => n + countSpokenChars(l.text), 0);
                return { src, dlg, spoken };
            };
            const sameScene = (a, b) => {
                const sa = nameKey(a?.scene || (Array.isArray(a?.scenes) ? a.scenes[0] : ''));
                const sb = nameKey(b?.scene || (Array.isArray(b?.scenes) ? b.scenes[0] : ''));
                return Boolean(sa && sb && sa === sb);
            };
            const combine = (a, b) => {
                const srcA = cleanText(a?.source, 4000);
                const srcB = cleanText(b?.source, 4000);
                const mergedSource = srcA && srcB ? (srcA + '\n\n' + srcB) : (srcA || srcB);
                const mergedDlg = [...(Array.isArray(a?.dialogue) ? a.dialogue : []), ...(Array.isArray(b?.dialogue) ? b.dialogue : [])];
                const uniq = (x, y) => [...new Set([...(Array.isArray(x) ? x : []), ...(Array.isArray(y) ? y : [])].filter(Boolean))];
                return {
                    ...a,
                    title: cleanText((a?.title || '') + (b?.title && b.title !== a?.title ? '·' + b.title : ''), 60),
                    seconds: Math.min(15, Math.max(12, Math.round(((Number(a?.seconds) || 12) + (Number(b?.seconds) || 12)) * 0.6))),
                    summary: [a?.summary, b?.summary].filter(Boolean).join('；').slice(0, 400),
                    source: mergedSource,
                    dialogue: mergedDlg,
                    scenes: uniq(a?.scenes, b?.scenes),
                    characters: uniq(a?.characters, b?.characters),
                    props: uniq(a?.props, b?.props),
                    end: b?.end || a?.end || '',
                    boundaryAfter: b?.boundaryAfter || a?.boundaryAfter || 'continuous',
                };
            };
            let arr = list.slice();
            let changed = true;
            while (changed && arr.length > 2) {
                changed = false;
                for (let i = 0; i < arr.length; i++) {
                    const cur = calc(arr[i]);
                    const isTiny = (cur.spoken < 22 && cur.src.length < 180) || (cur.spoken < 12 && cur.src.length < 240);
                    if (!isTiny) continue;
                    const canPrev = i > 0 && sameScene(arr[i - 1], arr[i]) && !HARD_MERGE_BLOCKERS.has(normalizeBoundary(arr[i - 1]?.boundaryAfter));
                    const canNext = i + 1 < arr.length && sameScene(arr[i], arr[i + 1]) && !HARD_MERGE_BLOCKERS.has(normalizeBoundary(arr[i]?.boundaryAfter));
                    let target = -1;
                    if (canPrev && canNext) {
                        const prevStat = calc(arr[i - 1]);
                        const nextStat = calc(arr[i + 1]);
                        if (prevStat.spoken + cur.spoken <= 72 && prevStat.src.length + cur.src.length <= 560 && prevStat.spoken <= nextStat.spoken) target = i - 1;
                        else if (nextStat.spoken + cur.spoken <= 72 && nextStat.src.length + cur.src.length <= 560) target = i + 1;
                    } else if (canPrev) {
                        const prevStat = calc(arr[i - 1]);
                        if (prevStat.spoken + cur.spoken <= 72 && prevStat.src.length + cur.src.length <= 560) target = i - 1;
                    } else if (canNext) {
                        const nextStat = calc(arr[i + 1]);
                        if (nextStat.spoken + cur.spoken <= 72 && nextStat.src.length + cur.src.length <= 560) target = i + 1;
                    }
                    if (target === i - 1) {
                        arr.splice(i - 1, 2, combine(arr[i - 1], arr[i]));
                        changed = true;
                        break;
                    } else if (target === i + 1) {
                        arr.splice(i, 2, combine(arr[i], arr[i + 1]));
                        changed = true;
                        break;
                    }
                }
            }
            return arr;
        };

        const mergedAssets = mergeExtractedAssets(project?.assets || [], raw.assets || {}, newAsset);
        const expandOverloadedRawSegments = async (rawList) => {
            const out = [];
            for (const item of rawList) {
                const segSource = cleanText(item?.source, 4000);
                const dlg = normalizeDialogueList(item?.dialogue, segSource);
                const spoken = dlg.reduce((n, l) => n + countSpokenChars(l.text), 0);
                if (spoken <= 95 || dlg.length < 2) {
                    out.push(item);
                    continue;
                }
                const pieces = Math.max(2, Math.min(4, Math.ceil(spoken / 60)));
                const splitSystem = '你是短剧段落拆分编辑。以下单个段落有效口播达 ' + spoken + ' 字，超过 15 秒容量。' +
                    '请按完整话轮与动作节拍，将其拆成 ' + pieces + ' 个连续段落（每段 12–15 秒、42–65 字口播，绝不切碎，且严禁多段复制同一段原文），保持原场次、角色、场景、道具和全部原文对白/动作 100% 完整不删戏。' +
                    '仅输出合法 JSON：{"segments":[{"title":"","seconds":14,"paceMode":"dialogue","summary":"","scene":"","scenes":[],"characters":[],"props":[],"source":"","dialogue":[{"speaker":"","text":"","mode":"spoken","voiceover":false}],"start":"","end":"","boundaryAfter":"continuous"}]}。';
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
                        const dedupedSplit = dedupeRawSegments(splitRes.segments);
                        const splitTotalLen = dedupedSplit.reduce((n, s) => n + stripNorm(s?.source).length, 0);
                        const origLen = stripNorm(segSource).length;
                        if (dedupedSplit.length >= 2 && splitTotalLen <= Math.max(origLen * 1.4, origLen + 120)) {
                            dedupedSplit.forEach((sub, sIdx) => {
                                out.push({
                                    ...sub,
                                    scene: sub.scene || item.scene,
                                    scenes: Array.isArray(sub.scenes) && sub.scenes.length ? sub.scenes : item.scenes,
                                    characters: Array.isArray(sub.characters) && sub.characters.length ? sub.characters : item.characters,
                                    props: Array.isArray(sub.props) ? sub.props : item.props,
                                    boundaryAfter: sIdx === dedupedSplit.length - 1 ? (sub.boundaryAfter || item.boundaryAfter) : (sub.boundaryAfter || 'continuous'),
                                });
                            });
                            continue;
                        }
                    }
                } catch (_) {}
                out.push(item);
            }
            return out;
        };

        const rawClean = dedupeRawSegments(raw.segments);
        const balancedRawSegments = isFightMode ? rawClean : mergeTinySameSceneSegments(dedupeRawSegments(await expandOverloadedRawSegments(rawClean)));
        const segments = balancedRawSegments.map((item, idx) => {
            const segSource = cleanText(item?.source, 4000);
            const dialogue = normalizeDialogueList(item?.dialogue, segSource);
            const bound = bindSegmentAssets(item, dialogue, mergedAssets, segSource);
            const spokenChars = dialogue.reduce((n, l) => n + countSpokenChars(l.text), 0);
            const naturalSpeechSec = dialogue.reduce((n, l) => n + countSpokenChars(l.text) / (l.voiceover ? 4 : 5), 0);
            const rawSec = Number(item?.seconds);
            const maxSec = isFightMode ? 30 : 15;
            const seconds = Number.isFinite(rawSec) && rawSec >= 8 && rawSec <= maxSec
                ? Math.round(rawSec)
                : Math.max(10, Math.min(maxSec, Math.ceil(naturalSpeechSec + 2)));
            const paceMode = spokenChars > 36 ? 'dialogue' : normalizePaceMode(item?.paceMode);
            return {
                id: uid(),
                title: cleanText(item?.title, 60) || ('第 ' + (idx + 1) + ' 段'),
                seconds,
                paceMode,
                summary: cleanText(item?.summary, 400),
                shortReason: cleanText(item?.shortReason, 200),
                naturalSeconds: Number((naturalSpeechSec + 2).toFixed(2)),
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

        const promptDoc = engine.skills?.getPlanInstructions
            ? await engine.skills.getPlanInstructions(project?.genreMode || 'drama')
            : await engine.loadPrompt('03-拆段与资产绑定.md');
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
