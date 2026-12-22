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

    function countSpokenChars(text) {
        return [...String(text || '').normalize('NFKC').matchAll(/[\p{L}\p{N}]/gu)].length;
    }

    function isPronounName(name) {
        return /^(?:我|你|他|她|它|咱们|我们|你们|他们|她们|本人|自己|对方|众人|大家)$/u.test(String(name || '').trim());
    }

    function findAssetByName(assets, kind, rawName) {
        const target = cleanText(rawName, 100);
        if (!target) return null;
        const exact = assets.find(a => a.kind === kind && a.name === target);
        if (exact) return exact;
        const key = nameKey(target);
        if (!key) return null;
        return assets.find(a => {
            if (a.kind !== kind) return false;
            if (nameKey(a.name) === key) return true;
            if (kind === 'character' && a.characterName && nameKey(a.characterName) === key && !/[（(].*造型[）)]|·[^·]+造型$/u.test(a.name)) return true;
            return Array.isArray(a.aliases) && a.aliases.some(al => nameKey(al) === key);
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
            const characterName = kind === 'character' ? (cleanText(raw?.characterName, 80) || name.replace(/[（(][^）)]*造型[）)]$/u, '').trim() || name) : '';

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

    function bindSegmentAssets(rawSeg, dialogue, assets) {
        const ids = [];
        const add = asset => { if (asset && !ids.includes(asset.id)) ids.push(asset.id); };

        // 1. 人物：模型指定的 characters + 本段发声且在资产库中存在的角色（未建卡路人如「大姨」不强行建卡、不报错！）
        for (const name of (Array.isArray(rawSeg?.characters) ? rawSeg.characters : [])) {
            add(findAssetByName(assets, 'character', name));
        }
        for (const line of dialogue) {
            const speakerAsset = findAssetByName(assets, 'character', line.speaker);
            if (speakerAsset) add(speakerAsset);
        }

        // 2. 场景：主场景 + 闪回/过渡多场景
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

        // 3. 物品
        for (const pName of (Array.isArray(rawSeg?.props) ? rawSeg.props : [])) {
            add(findAssetByName(assets, 'prop', pName));
        }

        return { assets: ids, sceneId };
    }

    async function planEpisodeAndAssets(ctx) {
        const { episode, scriptText, settings = '', context = '', project, llm, message, uid, newAsset, isCancelled } = ctx;
        const source = cleanText(scriptText || episode?.adaptedScript || '', 50000);
        if (!source) throw new Error('本集缺少可拆段的正文内容。');

        const promptDoc = await engine.loadPrompt('02-拆段与资产.md');
        const existingAssetsSummary = {
            characters: (project?.assets || []).filter(a => a.kind === 'character').map(a => ({
                name: a.name, englishName: a.englishName || '', gender: a.gender || '', visualType: a.visualType || 'human', aliases: a.aliases || [],
            })),
            scenes: (project?.assets || []).filter(a => a.kind === 'scene').map(a => a.name),
            props: (project?.assets || []).filter(a => a.kind === 'prop').map(a => a.name),
        };

        if (isCancelled?.()) throw new Error('已停止拆解。');
        message?.('正在按标准剧本拆段并提取「' + (episode?.title || '本集') + '」核心资产…');

        const system = promptDoc + (settings ? '\n\n' + settings : '');
        const payload = {
            episodeTitle: episode?.title || '',
            style: project?.style || '真人写实',
            ratio: project?.ratio || '9:16',
            existingAssets: existingAssetsSummary,
            context: context || undefined,
            script: source,
        };

        const raw = await llm(system, JSON.stringify(payload), context || '', true);
        if (!Array.isArray(raw?.segments) || !raw.segments.length) {
            throw new Error('模型未返回有效的视频段落列表，请重试。');
        }

        const mergedAssets = mergeExtractedAssets(project?.assets || [], raw.assets || {}, newAsset);
        const segments = raw.segments.map((item, idx) => {
            const segSource = cleanText(item?.source, 4000);
            const dialogue = normalizeDialogueList(item?.dialogue, segSource);
            const bound = bindSegmentAssets(item, dialogue, mergedAssets);
            const spokenChars = dialogue.reduce((n, l) => n + countSpokenChars(l.text), 0);
            const rawSec = Number(item?.seconds);
            const seconds = Number.isFinite(rawSec) && rawSec >= 4 && rawSec <= 60
                ? Math.round(rawSec)
                : Math.max(10, Math.min(15, Math.ceil(spokenChars / 3.8 + 2)));
            return {
                id: uid(),
                title: cleanText(item?.title, 60) || ('第 ' + (idx + 1) + ' 段'),
                seconds,
                naturalSeconds: Number((spokenChars / 3.8 + 2).toFixed(2)),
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
                boundaryAfter: cleanText(item?.boundaryAfter, 20) || 'continuous',
                assetPlanPending: false,
                engineVersion: 'clean-v1',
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

        const promptDoc = await engine.loadPrompt('02-拆段与资产.md');
        message?.('正在为「' + (episode?.title || '本集') + '」重新识别核心资产与段落绑定…');

        const system = promptDoc +
            '\n\n【本次任务模式：仅重新提取本集资产与绑定】请严格按输入的 segments 编号（不改动、不增删任何段落）提取 `assets`（characters / scenes / props）以及 `bindings`：`[{"segmentId":"...","scene":"主场景名","scenes":["主场景名"],"characters":["角色名"],"props":["物品名"]}]`。只返回 JSON。' +
            (settings ? '\n' + settings : '');
        const payload = {
            episodeTitle: episode.title,
            style: project?.style || '真人写实',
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
        findAssetByName,
        mergeExtractedAssets,
        normalizeDialogueList,
        bindSegmentAssets,
        planEpisodeAndAssets,
        reextractEpisodeAssets,
    };
})();
