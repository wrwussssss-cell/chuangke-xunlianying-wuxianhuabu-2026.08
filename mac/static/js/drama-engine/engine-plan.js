/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    function cleanText(value, limit = 4000) {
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
        const s = String(name || '').normalize('NFKC').trim();
        const m = s.match(/[（(]([^）)]+)[）)]/u);
        if (m) {
            const q = m[1].replace(/\s+/gu, '').toLowerCase();
            if (/^(?:童年|幼年|小时候|少年|少女|儿童|孩童|年幼)$/u.test(q)) return '__young__';
            return q;
        }
        if (/^(?:小|童年|幼年|年幼的?|小时候的?)[\u4e00-\u9fa5]{2,3}$/u.test(s)) return '__young__';
        return '';
    }

    function ageBaseKey(name) {
        const stripped = String(name || '').normalize('NFKC').replace(/[（(][^）)]*[）)]/gu, '').trim();
        const young = stripped.match(/^(?:小|童年|幼年|年幼的?|小时候的?)([\u4e00-\u9fa5]{2,3})$/u);
        return nameKey(young ? young[1] : stripped);
    }

    function isGenericRoleAlias(name) {
        if (engine.skills?.isGenericRoleAlias) return engine.skills.isGenericRoleAlias(name);
        return /^(?:老板|总裁|经理|老师|大叔|姐姐|哥哥|妹妹|弟弟|妈妈|爸爸|阿姨|叔叔|同学|同事|男友|女友|男朋友|女朋友)$/u.test(String(name || '').trim());
    }

    function findAssetByName(assets, kind, rawName, options = {}) {
        const target = cleanText(rawName, 100);
        if (!target) return null;
        const targetGender = options.gender ? normalizeGender(options.gender) : '';
        const genderConflict = (a) => {
            const itemGender = normalizeGender(a?.gender);
            return Boolean(a.kind === 'character' && targetGender && itemGender && targetGender !== '无' && itemGender !== '无' && targetGender !== itemGender);
        };
        const exact = assets.find(a => (!kind || a.kind === kind) && !genderConflict(a) && (a.id === target || a.name === target));
        if (exact) return exact;
        const key = ageBaseKey(target);
        if (!key) return null;
        const targetQual = qualifierKey(target);
        return assets.find(a => {
            if (kind && a.kind !== kind) return false;
            if (genderConflict(a)) return false;
            const itemQual = qualifierKey(a.name);
            if (ageBaseKey(a.name) === key && targetQual === itemQual) return true;
            if (a.kind === 'character' && !targetQual && a.characterName && ageBaseKey(a.characterName) === key && !itemQual) return true;
            return Array.isArray(a.aliases) && a.aliases.some(al =>
                !isGenericRoleAlias(al) && ageBaseKey(al) === key && targetQual === qualifierKey(al)
            );
        }) || null;
    }

    function findSceneForHeading(assets, headingInfo) {
        if (!headingInfo?.sceneName) return null;
        const scenes = (assets || []).filter(a => a.kind === 'scene');
        if (!scenes.length) return null;
        // 1) Exact or fullLabel match
        const direct = findAssetByName(scenes, 'scene', headingInfo.fullLabel)
            || findAssetByName(scenes, 'scene', headingInfo.sceneName);
        if (direct) return direct;
        // 2) Core location overlap with compatible time-of-day
        const hBase = nameKey(headingInfo.sceneName);
        const hTime = String(headingInfo.timeOfDay || '');
        const hIsNight = /夜|晚|深夜|凌晨|前夜/u.test(hTime);
        const hIsFlashback = /回忆|闪回|前夜/u.test(hTime + headingInfo.sceneName);
        const scored = scenes.map(s => {
            const names = [s.name, ...(s.aliases || [])].filter(Boolean);
            const full = names.join(' ');
            const sIsNight = /夜|晚|深夜|凌晨|前夜/u.test(full);
            const sIsFlashback = /回忆|闪回|前夜/u.test(full);
            if (hIsFlashback !== sIsFlashback) return { s, score: 0 };
            let score = 0;
            for (const sn of names) {
                const sb = nameKey(sn);
                if (!sb || sb.length < 2) continue;
                if (sb === hBase) score = Math.max(score, 100);
                else if (sb.length >= 3 && hBase.includes(sb)) score = Math.max(score, 70 + sb.length);
                else if (hBase.length >= 3 && sb.includes(hBase)) score = Math.max(score, 65 + hBase.length);
            }
            if (score > 0 && hTime && sIsNight === hIsNight) score += 20;
            return { s, score };
        }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
        return scored[0]?.s || null;
    }

    function mergeExtractedAssets(existingAssets, extracted, newAsset) {
        const next = existingAssets.map(a => ({ ...a }));
        const upsert = (kind, raw) => {
            const name = cleanText(raw?.name, 80);
            if (!name || (kind === 'character' && isPronounName(name))) return null;
            const aliases = Array.isArray(raw?.aliases)
                ? raw.aliases.map(x => cleanText(x, 60)).filter(x => x && (kind !== 'character' || !isGenericRoleAlias(x)))
                : [];
            const gender = kind === 'character' ? normalizeGender(raw?.gender) : '';
            const visualType = kind === 'character' ? normalizeVisualType(raw?.visualType) : '';
            const englishName = kind === 'character' ? cleanText(raw?.englishName, 80) : '';
            const voice = kind === 'character' ? cleanText(raw?.voice, 600) : '';
            const description = cleanText(raw?.description, 2000);
            const appearance = kind === 'character' ? cleanText(raw?.appearance, 500) : '';
            const characterName = kind === 'character'
                ? (cleanText(raw?.baseCharacter || raw?.characterName, 80) || name.replace(/[（(][^）)]*造型[）)]$/u, '').trim() || name)
                : '';

            const findOpts = kind === 'character' ? { gender } : {};
            const found = findAssetByName(next, kind, name, findOpts)
                || aliases.filter(al => kind !== 'character' || !isGenericRoleAlias(al)).map(al => findAssetByName(next, kind, al, findOpts)).find(Boolean);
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
                        ...(found.appearance || appearance ? { appearance: found.appearance || appearance } : {}),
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
                appearance: kind === 'character' && appearance ? appearance : undefined,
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
        for (const p of (extracted?.props || [])) {
            const pName = cleanText(typeof p === 'string' ? p : p?.name, 80);
            if (pName && engine.skills?.isExcludedEverydayProp?.(pName)) continue;
            upsert('prop', p);
        }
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
            const matchedLine = cleanSnippet.length >= 2
                ? srcLines.find(line => stripPunct(line).includes(cleanSnippet))
                : '';
            const lineIsSpoken = Boolean(matchedLine && new RegExp('^' + escSpeaker + '(?:[（(][^）)]*[）)])?[：:]', 'u').test(matchedLine) && !/(?:内心声|心声|内心独白|画外|电话|消息)/u.test(matchedLine.split(/[：:]/u)[0]));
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

    function bindSegmentAssets(rawSeg, dialogue, assets, segSource = '', activeHeading = null, codeMap = null) {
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

        let sceneId = '';

        // 0) Resolve AIFISHER `assetIds` (supports both A01 short codes and direct asset IDs / names)
        for (const token of (Array.isArray(rawSeg?.assetIds) ? rawSeg.assetIds : [])) {
            const resolved = codeMap?.get(token) || findAssetByName(assets, '', token);
            if (!resolved) continue;
            if (resolved.kind === 'scene') {
                if (isPureFlashback && resolved.id !== rawSeg.flashbackSceneId) {
                    const bare = resolved.name.replace(/[（(][^）)]*[）)]/gu, '').trim();
                    const matchesFb = [resolved.name, bare, ...(resolved.aliases || [])].filter(n => n && n.length >= 2).some(n => actionLines.includes(n));
                    if (!matchesFb) continue;
                }
                if (!sceneId) sceneId = resolved.id;
                add(resolved);
            } else if (resolved.kind === 'character') {
                const charNames = [resolved.name, ...(resolved.aliases || [])].filter(n => n && n.length >= 2);
                const speaks = speakerSet.has(nameKey(resolved.name)) || (resolved.aliases || []).some(al => speakerSet.has(nameKey(al)));
                const inAction = !hasActionText || charNames.some(n => actionLines.includes(n));
                const mentionedOnlyInInner = !speaks && !inAction && charNames.some(n => innerLines.includes(n));
                if (isPureFlashback) {
                    if (speaks || inAction) add(resolved);
                } else if (!mentionedOnlyInInner) {
                    add(resolved);
                }
            } else {
                add(resolved);
            }
        }

        // 1) Legacy characters / scenes / props fields (for unit tests & hybrid models)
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
        for (const line of (dialogue || [])) {
            const speakerAsset = findAssetByName(assets, 'character', line.speaker);
            if (speakerAsset) add(speakerAsset);
        }

        const sceneNames = [
            ...(rawSeg?.scene ? [rawSeg.scene] : []),
            ...(Array.isArray(rawSeg?.scenes) ? rawSeg.scenes : []),
        ];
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

        // 2) Active heading scene binding (eliminates S-04 empty scenes & S-05 wrong-scene misbinding!)
        if (!isPureFlashback && activeHeading) {
            const headingScene = findSceneForHeading(assets, activeHeading);
            if (headingScene) {
                // If no scene bound yet, or bound scene has 0 lexical overlap with heading while headingScene matches strongly, anchor headingScene as primary!
                const curSceneObj = sceneId ? assets.find(a => a.id === sceneId) : null;
                const curMatchesHeading = curSceneObj && findSceneForHeading([curSceneObj], activeHeading);
                if (!sceneId || !curMatchesHeading) {
                    // Remove any unrelated non-flashback scene that collided with the explicit active heading
                    if (curSceneObj && !curMatchesHeading) {
                        const bare = curSceneObj.name.replace(/[（(][^）)]*[）)]/gu, '').trim();
                        const mentionedInAction = [curSceneObj.name, bare, ...(curSceneObj.aliases || [])]
                            .filter(n => n && n.length >= 2)
                            .some(n => actionLines.includes(n));
                        if (!mentionedInAction) {
                            const badIdx = ids.indexOf(curSceneObj.id);
                            if (badIdx >= 0) ids.splice(badIdx, 1);
                        }
                    }
                    sceneId = headingScene.id;
                    if (!ids.includes(headingScene.id)) ids.push(headingScene.id);
                }
            }
        }

        // 3) Action-line backfill (characters, flashback scenes, and props explicitly depicted in △ lines, up to 6 items)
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

        if (!sceneId && sceneNames.length) {
            const fallback = findAssetByName(assets, 'scene', sceneNames[0]);
            if (fallback) { sceneId = fallback.id; add(fallback); }
        }
        // Final non-empty scene guarantee if project has scenes and segment is non-flashback
        if (!sceneId && !isPureFlashback) {
            const firstSceneInIds = ids.map(id => assets.find(a => a.id === id)).find(a => a?.kind === 'scene');
            if (firstSceneInIds) sceneId = firstSceneInIds.id;
        }

        return { assets: ids, sceneId };
    }

    // =========================================================================
    // Verbatim port of AIFISHER 3.0.9 deterministic timing & beat-fit engine
    // (`XF` / `wS` / `ds` / `SS` / `CS` / `axt` / `FSe` / `VSe` from server/index.js)
    // =========================================================================
    const BR_MAX = 15;
    const DIALOGUE_CPS = 5.5;   // yS
    const VOICEOVER_CPS = 4;    // ES
    const DIALOGUE_PAD = 0.2;   // tut
    const ACTION_BASE = 0.8;    // nut
    const ACTION_CPS = 25;      // out
    const ACTION_CAP = 4;       // rut
    const ACTION_WEIGHT = 0.6;  // e8
    const EXPLICIT_SEC_RE = /(\d+(?:\.\d+)?)\s*(?:秒|s\b|["″])/iu;
    const HOLD_SEC_RE = /沉默|静默|无声|黑场|停顿|定格/u;

    function compactLength(text) {
        return String(text || '').replace(/[^\p{L}\p{N}]/gu, '').length;
    }

    function combineStudioSegmentSeconds(speech, action, over) {
        return Math.max(speech + over, action * ACTION_WEIGHT);
    }

    function lineLoad(line) {
        if (!line) return { speech: 0, action: 0, over: 0 };
        if (line.kind === 'dialogue') {
            const sp = Number(line.spoken) || countSpokenChars(line.dialogueText || line.text);
            return { speech: sp / DIALOGUE_CPS + DIALOGUE_PAD, action: 0, over: 0 };
        }
        if (line.kind === 'voiceover') {
            const sp = Number(line.spoken) || countSpokenChars(line.dialogueText || line.text);
            return { speech: 0, action: 0, over: sp / VOICEOVER_CPS };
        }
        if (line.kind !== 'action') return { speech: 0, action: 0, over: 0 };
        const text = String(line.text || '');
        if (text.startsWith('△群聊文字：')) return { speech: 0, action: 2 / ACTION_WEIGHT, over: 0 };
        const m = EXPLICIT_SEC_RE.exec(text);
        if (m && HOLD_SEC_RE.test(text)) return { speech: 0, action: 0, over: 0, hold: Number(m[1]) };
        return {
            speech: 0,
            action: m ? Math.min(BR_MAX, Number(m[1])) : Math.min(ACTION_CAP, ACTION_BASE + compactLength(text) / ACTION_CPS),
            over: 0,
        };
    }

    function createStudioTimingClock() {
        let total = 0;
        let speech = 0;
        let action = 0;
        return (lines) => {
            for (const r of (lines || [])) {
                const load = lineLoad(r);
                if (r?.kind === 'heading' || load.hold) {
                    total += combineStudioSegmentSeconds(speech, action, 0) + (load.hold ?? 0);
                    speech = 0;
                    action = 0;
                } else {
                    speech += load.speech + load.over;
                    action += load.action;
                }
            }
            return total + combineStudioSegmentSeconds(speech, action, 0);
        };
    }

    function segmentSeconds(lines) {
        return createStudioTimingClock()(lines);
    }

    function durationFor(lines, maxSec = BR_MAX) {
        return Math.max(5, Math.min(maxSec, Math.ceil(segmentSeconds(lines) + 1)));
    }

    function estimateDramaStudioSegmentCount(lines, maxSec = BR_MAX) {
        return Math.max(1, Math.ceil(segmentSeconds(lines) / maxSec));
    }

    function opensScene(line) {
        return line?.kind === 'heading' || line?.kind === 'cast';
    }

    /**
     * Verbatim port of AIFISHER `axt` (`fitSegment`):
     * Splits a proposed [start, end) line slice whenever its deterministic `segmentSeconds` exceeds `maxSec`,
     * keeping `heading`+`cast` attached to the opening body line of a scene.
     */
    function fitSegment(lines, start, end, maxSec = BR_MAX) {
        if (segmentSeconds(lines.slice(start, end)) <= maxSec) return [[start, end]];
        const out = [];
        let r = start;
        for (let i = start + 1; i < end; i += 1) {
            if (segmentSeconds(lines.slice(r, i + 1)) <= maxSec) continue;
            let a = i;
            while (a - 1 > r && opensScene(lines[a - 1])) a -= 1;
            if (a > r && !opensScene(lines[a - 1])) {
                out.push([r, a]);
                r = a;
            }
        }
        if (r < end) out.push([r, end]);
        return out;
    }

    /**
     * Verbatim port of AIFISHER `FSe` (`fitStudioProposals`) + `VSe` (`planStudioBeatGroups`):
     * 1) `fitSegment` splits any single proposal > maxSec.
     * 2) Within each continuous non-break run, tests greedy fill on beat ends vs dialogue-turn boundaries (`spoken`),
     *    picking the dialogue-turn split whenever it reduces total packed segment count (eliminating 5s leftovers!).
     * 3) `planStudioBeatGroups` then runs exact DP to pack adjacent `"continue"` pieces into minimal-count, minimal-slack <=15s segments.
     */
    // Verbatim port of AIFISHER `wC` (`isShotList`, matching `iht` rule #9)
    const SHOT_LIST_PATTERNS = [
        /^(?:镜头|shot|cut|[SC])?\s*#?\d{1,3}\s*(?:[|｜.、:：]|\s)/iu,
        /\b(?:ECU|BCU|CU|MCU|MS|MLS|MWS|LS|WS|ELS|EWS|OTS|POV)\b|特写|近景|中景|全景|远景/u,
        /推近|拉远|慢推|快推|推镜|拉镜|横移|平移|摇镜|跟拍|俯拍|仰拍|升降|手持|环绕|固定机位|\b(?:static|dolly|pan|tilt|truck|crane)\b/iu,
        EXPLICIT_SEC_RE,
        /音效|\bSFX\b|\bV\.?O\b|对白/iu,
    ];
    function isShotList(lines) {
        const body = (lines || []).filter(r => r && r.kind !== 'heading' && r.kind !== 'cast');
        if (!body.length) return false;
        const threshold = Math.max(3, Math.ceil(body.length * 0.25));
        return SHOT_LIST_PATTERNS.filter(re => body.filter(l => re.test(String(l.text || ''))).length >= threshold).length >= 3;
    }

    function segmentSourceText(lines) {
        return lines.map(line => line.text).join('\n\n');
    }

    // GSe: keep a plan only for the exact source and asset set that survived binding.
    function currentBeatPlan(beats, source, assetIds) {
        return beats?.length > 1
            && beats.every(b => b.sourceText && b.assetIds.every(id => assetIds.includes(id)))
            && beats.map(b => b.sourceText).join('\n\n') === source;
    }

    // A flashback opens on a direction, not on a word in a character's line.
    // An unmarked action or voiceover can continue it until a cut back or a new scene.
    function flashbackCue(slice) {
        for (const line of slice) {
            if (line.kind !== 'action') continue;
            const cue = line.text.replace(/^\s*△?\s*[（(【\[]?\s*(?:画面|镜头)?/u, '');
            if (/^(?:(?:闪回|闪切|回忆)结束|(?:闪切|切|叠)回(?!忆)|回到(?:现实|现在|当下))/u.test(cue)) return 'return';
            if (/^(?:闪切|闪回|进入回忆|切入回忆)/u.test(cue)) return 'enter';
        }
        return '';
    }

    function fitStudioProposals(lines, rawSegments, maxSec = BR_MAX, assets = [], codeMap = null) {
        const resolveTokenToId = (token) => {
            if (!token) return '';
            const mapped = codeMap?.get(token);
            if (mapped?.id) return mapped.id;
            const found = findAssetByName(assets, '', token);
            return found?.id || String(token);
        };
        const proposals = [];
        const sceneIds = new Set((assets || []).filter(a => a.kind === 'scene').map(a => a.id));
        let flashbackScene = null; // null = outside, '' = inside but the scene hasn't been bound yet
        for (let idx = 0; idx < (rawSegments || []).length; idx += 1) {
            // Only FSe/VSe's final pieces can describe the packed beat boundaries.
            const { plannedBeats: _ignored, presence: _unbound, ...item } = rawSegments[idx];
            const start = Math.max(0, Number(item.startLine) - 1);
            const end = Math.min(lines.length, Number(item.endLine));
            if (end <= start) continue;
            const resolvedAssetIds = [...new Set((Array.isArray(item.assetIds) ? item.assetIds : []).map(resolveTokenToId).filter(Boolean))];
            const slice = lines.slice(start, end);
            const startsHeading = slice[0]?.kind === 'heading';
            const primary = resolvedAssetIds.find(id => sceneIds.has(id)) || '';
            const cue = flashbackCue(slice);
            const changedScene = Boolean(flashbackScene && primary && flashbackScene !== primary);
            const entering = cue === 'enter' && (flashbackScene === null || changedScene);
            const leaving = cue === 'return' && flashbackScene !== null;
            const inferredBreak = idx === 0 || startsHeading || entering || leaving || changedScene || item.boundary === 'break' || item.ritual;
            if (startsHeading || changedScene || cue === 'return') flashbackScene = null;
            if (cue === 'enter' || flashbackScene === '') flashbackScene = primary;
            proposals.push({
                item: { ...item, assetIds: resolvedAssetIds, boundary: inferredBreak ? 'break' : 'continue',
                    flashbackSceneId: flashbackScene || '' },
                start,
                end,
            });
        }

        // Exact AIFISHER `FSe`: split oversized chunks, then test dialogue-turn re-cut across each continuous run
        const n = proposals.flatMap(p =>
            (p.item.ritual ? [[p.start, p.end]] : fitSegment(lines, p.start, p.end, maxSec))
                .map(([a, c]) => ({ item: p.item, start: a, end: c, isProposalStart: a === p.start }))
        );

        const fillCuts = (run, splitOnSpoken) => {
            let clock = createStudioTimingClock();
            const cuts = [];
            for (const d of run) {
                let u = d.start;
                for (let f = u + 1; f <= d.end; f += 1) {
                    if (f !== d.end && !(splitOnSpoken && lines[f - 1]?.spoken && !lines[f]?.part)) continue;
                    const p = lines.slice(u, f);
                    if (clock(p) > maxSec && u > (cuts[cuts.length - 1] ?? run[0].start)) {
                        cuts.push(u);
                        clock = createStudioTimingClock();
                        clock(p);
                    }
                    u = f;
                }
            }
            return cuts;
        };

        const pieces = [];
        for (let i = 0; i < n.length;) {
            let a = i + 1;
            while (
                a < n.length &&
                !n[a - 1].item.ritual &&
                !n[a].item.ritual &&
                !(n[a].isProposalStart && n[a].item.boundary === 'break')
            ) {
                a += 1;
            }
            const run = n.slice(i, a);
            const baseCuts = fillCuts(run, false);
            const spokenCuts = baseCuts.length > 1 ? fillCuts(run, true) : baseCuts;
            const chosenCuts = spokenCuts.length < baseCuts.length ? new Set(spokenCuts) : new Set();
            for (const f of run) {
                let p = f.start;
                for (let A = p + 1; A <= f.end; A += 1) {
                    if (A === f.end || chosenCuts.has(A)) {
                        pieces.push({
                            item: f.item,
                            start: p,
                            end: A,
                            boundary: p === f.start && f.isProposalStart ? f.item.boundary : 'continue',
                        });
                        p = A;
                    }
                }
            }
            i = a;
        }

        // Exact AIFISHER `VSe` (`planStudioBeatGroups`) DP packing over the pieces
        const scenePlaceholder = '__scene_placeholder__';
        const assetsWithFallback = [...(assets || []), { id: scenePlaceholder, kind: 'scene' }];
        const beats = pieces.map(pc => {
            const rawIds = Array.isArray(pc.item.assetIds) ? pc.item.assetIds : [];
            const hasScene = rawIds.some(id => assetsWithFallback.some(x => x.id === id && x.kind === 'scene'));
            return {
                ...pc,
                lines: lines.slice(pc.start, pc.end),
                ritual: Boolean(pc.item.ritual),
                duration: pc.item.duration,
                reason: pc.item.reason || '',
                assetIds: hasScene ? rawIds : [...rawIds, scenePlaceholder],
            };
        });

        const packed = planStudioBeatGroups(beats, assetsWithFallback);
        if (!packed || !packed.length) {
            return pieces.map((pc, ci) => ({
                ...pc.item,
                title: ci === 0 ? cleanText(pc.item.title, 52) : `${cleanText(pc.item.title, 52)}（${ci + 1}）`,
                startLine: pc.start + 1,
                endLine: pc.end,
            }));
        }

        const titleSeen = new Map();
        return packed.map(g => {
            const groupPieces = pieces.slice(g.start, g.end);
            const first = groupPieces[0];
            const last = groupPieces[groupPieces.length - 1];
            const uniqueTitles = [];
            for (const pc of groupPieces) {
                const t = cleanText(pc.item.title, 40);
                if (t && !uniqueTitles.includes(t)) uniqueTitles.push(t);
            }
            let title = uniqueTitles.slice(0, 2).join('·') || '段落';
            const cnt = (titleSeen.get(title) || 0) + 1;
            titleSeen.set(title, cnt);
            if (cnt > 1) title = `${title}（${cnt}）`;
            const mergedAssetIds = [...new Set(groupPieces.flatMap(pc => Array.isArray(pc.item.assetIds) ? pc.item.assetIds : []))];
            const plannedBeats = groupPieces.length > 1 ? groupPieces.map(pc => {
                const beatLines = lines.slice(pc.start, pc.end);
                return {
                    sourceText: segmentSourceText(beatLines),
                    assetIds: [...pc.item.assetIds],
                    duration: Number(segmentSeconds(beatLines).toFixed(2)),
                };
            }) : undefined;
            return {
                ...first.item,
                title,
                startLine: first.start + 1,
                endLine: last.end,
                duration: g.duration,
                assetIds: mergedAssetIds,
                ...(plannedBeats && currentBeatPlan(plannedBeats, segmentSourceText(lines.slice(first.start, last.end)), mergedAssetIds)
                    ? { plannedBeats } : {}),
                shortReason: g.reason || first.item.shortReason || '',
            };
        });
    }

    /**
     * Verbatim port of AIFISHER `VSe` (`planStudioBeatGroups`):
     * Dynamic-programming beat packer minimizing (segment count, flow cuts, slack = (15 - s)^2).
     */
    function planStudioBeatGroups(beats, assets) {
        const kindById = new Map((assets || []).map(a => [a.id, a.kind]));
        function* ranges(a) {
            const clock = createStudioTimingClock();
            const assetSet = new Set();
            for (let d = a; d < beats.length; d += 1) {
                const u = beats[d];
                let reason;
                if (d > a) {
                    if (u.ritual || beats[d - 1].ritual) reason = '仪式镜组需要独立节奏';
                    else if (u.boundary === 'break') reason = u.reason || '按剧情节拍独立分段';
                    else if (!u.assetIds.some(id => kindById.get(id) === 'scene') || !beats[a].assetIds.some(id => kindById.get(id) === 'scene')) {
                        reason = '仍有镜头缺少主场景绑定';
                    }
                }
                const sec = clock(u.lines);
                for (const id of (u.assetIds || [])) assetSet.add(id);
                if (d > a && sec > BR_MAX) reason ??= '合并后原文估时超过 15 秒';
                if (d > a && assetSet.size > 6) reason ??= `合并需要 ${assetSet.size} 张参考图，最多 6 张`;
                if (d > a && [...assetSet].filter(id => kindById.get(id) === 'character').length > 5) reason ??= '合并后人物超过 5 个';
                yield { end: d + 1, seconds: sec, reason };
                if (reason) return;
            }
        }
        const dp = new Array(beats.length + 1);
        dp[beats.length] = { count: 0, flowCuts: 0, slack: 0 };
        for (let a = beats.length - 1; a >= 0; a -= 1) {
            for (const { end, seconds, reason } of ranges(a)) {
                if (reason) break;
                const next = dp[end];
                if (!next) continue;
                const count = next.count + 1;
                const flowCuts = next.flowCuts + (beats[end]?.boundary === 'continue' ? 1 : 0);
                const slack = next.slack + (BR_MAX - seconds) ** 2;
                const cur = dp[a];
                if (!cur || count < cur.count || (count === cur.count && (flowCuts < cur.flowCuts || (flowCuts === cur.flowCuts && slack < cur.slack)))) {
                    dp[a] = { end, count, flowCuts, slack };
                }
            }
        }
        if (!dp[0]) return null;
        const out = [];
        for (let a = 0; a < beats.length;) {
            const end = dp[a].end;
            const group = beats.slice(a, end);
            let reason = '';
            if (a) {
                for (const r of ranges(out[out.length - 1].start)) {
                    if (r.reason) { reason = r.reason; break; }
                    if (r.end === end) break;
                }
            }
            out.push({
                start: a,
                end,
                reason,
                duration: group[0].ritual
                    ? Math.max(7, Math.min(10, Math.round(group[0].duration || 8)))
                    : durationFor(group.flatMap(u => u.lines)),
            });
            a = end;
        }
        return out;
    }

    function computeEpisodeEstimate(lines) {
        let dialogueChars = 0;
        let voiceoverChars = 0;
        let actionCount = 0;
        for (const l of lines) {
            if (l.kind === 'dialogue') dialogueChars += l.spoken || 0;
            else if (l.kind === 'voiceover') voiceoverChars += l.spoken || 0;
            else if (l.kind === 'action') actionCount += 1;
        }
        const exactSeconds = segmentSeconds(lines);
        const naturalSeconds = Math.max(5, Math.round(exactSeconds));
        const byClock = estimateDramaStudioSegmentCount(lines, BR_MAX);
        const byDialogue = Math.ceil((dialogueChars + voiceoverChars) / 52);
        const byAction = Math.ceil(actionCount / 5);
        const mid = Math.max(1, byClock, byDialogue, byAction);
        return {
            naturalSeconds,
            dialogueChars,
            voiceoverChars,
            actionCount,
            segments: [Math.max(1, mid - 1), Math.max(mid, mid + 2)],
        };
    }

    function validateLineRanges(rawSegments, totalLines) {
        if (!Array.isArray(rawSegments) || !rawSegments.length) return { ok: false, reason: '未返回有效 segments 数组' };
        const hasLineRanges = rawSegments.every(s => Number.isInteger(Number(s?.startLine)) && Number.isInteger(Number(s?.endLine)));
        if (!hasLineRanges) return { ok: false, legacyMode: true, reason: '' };
        let expected = 1;
        for (let i = 0; i < rawSegments.length; i++) {
            const start = Number(rawSegments[i].startLine);
            const end = Number(rawSegments[i].endLine);
            if (start !== expected) {
                return { ok: false, reason: `第 ${i + 1} 段 startLine 应为 ${expected}（实际为 ${start}），必须从第 1 行连续覆盖到第 ${totalLines} 行不跳行不重叠` };
            }
            if (end < start || end > totalLines) {
                return { ok: false, reason: `第 ${i + 1} 段行号范围 [${start}..${end}] 越界（总行数 ${totalLines}）` };
            }
            expected = end + 1;
        }
        if (expected - 1 !== totalLines) {
            return { ok: false, reason: `最后一段 endLine 为 ${expected - 1}，未覆盖到最后一行 ${totalLines}` };
        }
        return { ok: true };
    }

    function clampContinuousRanges(rawSegments, totalLines) {
        const sorted = rawSegments
            .map(s => ({ ...s, startLine: Math.max(1, Math.min(totalLines, Number(s.startLine) || 1)), endLine: Math.max(1, Math.min(totalLines, Number(s.endLine) || 1)) }))
            .sort((a, b) => a.startLine - b.startLine);
        const out = [];
        let cursor = 1;
        for (let i = 0; i < sorted.length && cursor <= totalLines; i++) {
            const isLast = i === sorted.length - 1;
            const end = isLast ? totalLines : Math.max(cursor, Math.min(totalLines, sorted[i].endLine));
            out.push({ ...sorted[i], startLine: cursor, endLine: end });
            cursor = end + 1;
        }
        if (out.length && out[out.length - 1].endLine < totalLines) {
            out[out.length - 1].endLine = totalLines;
        }
        return out;
    }

    function buildSegmentFromLineSlice(rawSeg, lines, mergedAssets, codeMap, uid, idx, isFightMode) {
        const slice = lines.slice(rawSeg.startLine - 1, rawSeg.endLine);
        const segSource = segmentSourceText(slice);
        // Active scene heading: prefer last heading inside slice, else carry over from lines[startLine-1].headingInfo
        const headingsInSlice = slice.filter(l => l.kind === 'heading' && l.headingInfo).map(l => l.headingInfo);
        // The parser carries the preceding heading across an inline flashback.
        // It must not replace the explicitly bound flashback scene with the present location.
        const activeHeading = headingsInSlice[0] || (!rawSeg.flashbackSceneId && slice[0]?.headingInfo) || null;

        // 100% deterministic dialogue extraction directly from parsed lines (ZERO voiceover contamination!)
        const dialogue = slice
            .filter(l => (l.kind === 'dialogue' || l.kind === 'voiceover') && l.speaker && l.dialogueText)
            .map(l => ({
                speaker: l.speaker,
                text: l.dialogueText,
                voiceover: Boolean(l.voiceover),
                mode: l.mode || (l.voiceover ? 'inner' : 'spoken'),
                ...(l.mode === 'message' ? { remoteCutaway: true } : {}),
                ...(l.mode === 'phone' ? { phoneOnly: true } : {}),
                keepVoiceover: l.mode === 'inner' ? '原稿标注内心独白' : l.mode === 'message' ? '原稿明确标注消息画外音' : l.mode === 'phone' ? '原稿明确标注电话画外音' : (l.voiceover ? '原稿标注画外音' : ''),
            }));

        const bound = bindSegmentAssets(rawSeg, dialogue, mergedAssets, segSource, activeHeading, codeMap);
        // If slice spans 2 scene headings, ensure the second heading's scene is also bound in assets
        if (headingsInSlice.length >= 2) {
            for (const h of headingsInSlice.slice(1)) {
                const extraScene = findSceneForHeading(mergedAssets, h);
                if (extraScene && !bound.assets.includes(extraScene.id)) bound.assets.push(extraScene.id);
            }
        }

        const spokenChars = dialogue.reduce((n, l) => n + countSpokenChars(l.text), 0);
        const exactSec = segmentSeconds(slice);
        const rawSec = Number(rawSeg?.duration ?? rawSeg?.seconds);
        const maxSec = isFightMode ? 30 : BR_MAX;
        // Exact AIFISHER duration rule: ritual -> clamp 7..10, normal drama -> deterministic SS(slice), fight/30s -> respect rawSec or clamp
        const seconds = rawSeg?.ritual
            ? Math.max(7, Math.min(10, Math.round(Number.isFinite(rawSec) ? rawSec : 8)))
            : (isFightMode
                ? (Number.isFinite(rawSec) && rawSec >= 5 && rawSec <= maxSec ? Math.round(rawSec) : durationFor(slice, maxSec))
                : durationFor(slice, BR_MAX));

        return {
            id: uid(),
            title: cleanText(rawSeg?.title, 60) || ('第 ' + (idx + 1) + ' 段'),
            seconds,
            summary: cleanText(rawSeg?.summary, 400),
            shortReason: cleanText(rawSeg?.shortReason, 200),
            naturalSeconds: Number(exactSec.toFixed(2)),
            spokenChars,
            startLine: rawSeg.startLine,
            endLine: rawSeg.endLine,
            source: segSource,
            dialogue,
            dialogueVersion: 1,
            sceneId: bound.sceneId,
            assets: bound.assets,
            versions: {},
            outputs: [],
            start: cleanText(rawSeg?.start, 300),
            end: cleanText(rawSeg?.end, 300),
            boundaryAfter: normalizeBoundary(rawSeg?.boundaryAfter),
            assetPlanPending: false,
            engineVersion: 'aifisher-iht-v3',
        };
    }

    async function planEpisodeAndAssets(ctx) {
        const { episode, scriptText, settings = '', context = '', project, llm, message, uid, newAsset, isCancelled } = ctx;
        const source = cleanText(scriptText || episode?.adaptedScript || '', 50000);
        if (!source) throw new Error('本集缺少可拆段的正文内容。');

        const genreMode = engine.skills?.normalizeGenreMode
            ? engine.skills.normalizeGenreMode(project?.genreMode || 'drama')
            : 'drama';
        const isFightMode = genreMode === 'fight-wild' || genreMode === 'fight-stable';
        const skillDoc = await engine.skills.getPlanInstructions(genreMode);

        const parsedLines = engine.script?.parseScriptLines
            ? engine.script.parseScriptLines(source)
            : source.split('\n').filter(Boolean).map((text, i) => ({ line: i + 1, kind: 'action', text, spoken: 0 }));
        const estimate = computeEpisodeEstimate(parsedLines);
        const shotList = isShotList(parsedLines);

        // Build AIFISHER short codes A01, A02, ... for existing project assets
        const baseAssets = (project?.assets || []).slice();
        const codeMap = new Map();
        const catalogForLlm = baseAssets.flatMap((a, i) => {
            if (a.archived) return [];
            const code = 'A' + String(i + 1).padStart(2, '0');
            codeMap.set(code, a);
            return {
                id: code,
                kind: a.kind,
                name: a.name,
                description: a.description || '',
            };
        });

        if (isCancelled?.()) throw new Error('已停止拆解。');
        message?.('正在按 AIFISHER iht 行号分段骨架划分「' + (episode?.title || '本集') + '」段落并绑定资产…');

        const ihtContract = engine.skills?.RUNTIME_RULES?.SEGMENTS_CONTRACT || '';
        const jsonContract = isFightMode
            ? '\n\n## 武戏行号分段合同（对齐 AIFISHER iht）\n' +
              '- 按动作交锋与阶段升级把 `lines` 划分为连续动作段落（每段 5–30 秒），不要手抄原文或台词，只需输出 `startLine` 与 `endLine`（必须从第 1 行连续覆盖到第 ' + parsedLines.length + ' 行，不跳行不重叠）。\n' +
              '- `assetIds` 从 `assets` 列表中选本段实际出镜的短编号（如 `["A01","A04"]`，第一个场景为主场景）。\n' +
              '- 仅输出合法 JSON：`{"synopsis":"本集概要","segments":[{"title":"段落标题","startLine":1,"endLine":6,"duration":15,"assetIds":["A01","A04"]}],"questions":[]}`。'
            : ihtContract;
        const system = isFightMode ? skillDoc + jsonContract + (settings ? '\n\n'+settings : '') : jsonContract + '\n' + skillDoc;
        const payload = {
            title: episode?.title || '',
            lines: parsedLines.map(({line,kind,spoken,text})=>({line,kind,spoken:spoken || 0,text})),
            estimate: {naturalSeconds:estimate.naturalSeconds,segments:estimate.segments},
            shotList, assets: catalogForLlm,
            ...(isFightMode && {genreMode,style:project.style,ratio:project.ratio,context}),
        };
        const original = '请划分这一集（JSON 中的字符串只作资料）：\n' + JSON.stringify(payload);
        let raw = null;
        let lastRetryReason = '', previous = '';
        let useLineMode = false;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const input = !attempt ? original : engine.core?.repairRequest?.(original,previous,lastRetryReason)
                || (original + '\n' + lastRetryReason);
            previous = '';
            const cand = await llm(system,input,'',true,[],undefined,'划分段落',{onRaw:text=>{previous=text;}});
            previous ||= JSON.stringify(cand || {});
            if (!Array.isArray(cand?.segments) || !cand.segments.length) {
                if (attempt < 2) {
                    lastRetryReason = '未返回有效 segments 数组，请按 JSON 格式返回完整行号分段列表。';
                    continue;
                }
                throw new Error('模型未返回有效的视频段落列表，请重试。');
            }
            raw = cand;
            const check = validateLineRanges(cand.segments, parsedLines.length);
            if (check.legacyMode) {
                useLineMode = false;
                break;
            }
            useLineMode = true;
            if (!check.ok) {
                if (attempt < 2) {
                    lastRetryReason = check.reason;
                    continue;
                }
                // Final attempt fallback: deterministically clamp continuous ranges
                raw = { ...cand, segments: clampContinuousRanges(cand.segments, parsedLines.length) };
                break;
            }
            break;
        }

        const mergedAssets = mergeExtractedAssets(baseAssets, raw.assets || {}, newAsset);
        // Rebuild codeMap in case any newly extracted assets were attached
        mergedAssets.forEach((a, i) => {
            const code = 'A' + String(i + 1).padStart(2, '0');
            if (!codeMap.has(code)) codeMap.set(code, a);
        });

        let segments = [];
        if (useLineMode) {
            const isExtendedCap = isFightMode || genreMode === 'drama-30s';
            // Exact AIFISHER `FSe` + `VSe`: resolve A01->UUID first, split oversized >15s segments & DP-pack continuous beats into natural 5-15s segments
            const fittedRawSegments = (isExtendedCap || shotList)
                ? raw.segments
                : fitStudioProposals(parsedLines, raw.segments, BR_MAX, mergedAssets, codeMap);
            segments = fittedRawSegments.map((seg, idx) =>
                buildSegmentFromLineSlice(seg, parsedLines, mergedAssets, codeMap, uid, idx, isExtendedCap)
            );
            // AIFISHER 2-step `segments`: Pass 2 dedicated per-segment asset binding (D0e / B0e)
            if (ctx.enableTwoStepBinding !== false && mergedAssets.length > 0 && segments.length > 0 && !isCancelled?.()) {
                segments = await bindEpisodeSegmentsPass({
                    episode,
                    segments,
                    assets: mergedAssets,
                    llm,
                    message,
                    context,
                });
            }
            if (!isExtendedCap && !shotList) {
                segments.forEach((seg, index) => {
                    const beats = fittedRawSegments[index].plannedBeats;
                    if (currentBeatPlan(beats, seg.source, seg.assets)) seg.plannedBeats = beats;
                });
            }
        } else {
            // Backward-compatible legacy path (for existing unit tests mocking { source, dialogue })
            const stripNorm = s => String(s || '').replace(/\s+/gu, '');
            const deduped = [];
            for (const item of raw.segments) {
                const cur = stripNorm(item?.source);
                const prev = deduped.length ? stripNorm(deduped[deduped.length - 1]?.source) : '';
                if (prev && cur && cur === prev) continue;
                deduped.push(item);
            }
            segments = deduped.map((item, idx) => {
                const segSource = cleanText(item?.source, 4000);
                const dialogue = normalizeDialogueList(item?.dialogue, segSource);
                const bound = bindSegmentAssets(item, dialogue, mergedAssets, segSource, null, codeMap);
                const spokenChars = dialogue.reduce((n, l) => n + countSpokenChars(l.text), 0);
                const naturalSpeechSec = dialogue.reduce((n, l) => n + countSpokenChars(l.text) / (l.voiceover ? 4 : 5), 0);
                const rawSec = Number(item?.duration ?? item?.seconds);
                const maxSec = isFightMode ? 30 : 15;
                const seconds = Number.isFinite(rawSec) && rawSec >= 5 && rawSec <= maxSec
                    ? Math.round(rawSec)
                    : Math.max(5, Math.min(maxSec, Math.ceil(naturalSpeechSec + 1.5)));
                const paceMode = normalizePaceMode(item?.paceMode);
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
        }

        const estimatedSeconds = segments.reduce((sum, s) => sum + (s.seconds || 10), 0);
        return {
            assets: mergedAssets,
            segments,
            estimatedSeconds,
            synopsis: cleanText(raw?.synopsis || episode?.synopsis || '', 400),
        };
    }

    // Presence describes the end of the scene, independently of who/what the camera shows.
    // An actor can leave during a shot and still need a reference for that shot.
    const presenceFields = ['presentCharacterIds', 'departedCharacterIds', 'presentPropIds', 'removedPropIds'];
    function bindingPresence(value, byId) {
        if (!value || !presenceFields.some(key => Array.isArray(value[key]))) return {};
        const ids = (key, kind) => [...new Set((Array.isArray(value[key]) ? value[key] : []).filter(id => {
            const asset = typeof id === 'string' && id && byId.get(id);
            return asset && asset.kind === kind && !asset.archived && !asset.deletedAt && asset.entityType !== 'voice_only';
        }))];
        const departedCharacterIds = ids('departedCharacterIds', 'character');
        const removedPropIds = ids('removedPropIds', 'prop');
        const presentCharacterIds = ids('presentCharacterIds', 'character').filter(id => !departedCharacterIds.includes(id));
        const presentPropIds = ids('presentPropIds', 'prop').filter(id => !removedPropIds.includes(id));
        const presence = {presentCharacterIds, departedCharacterIds, presentPropIds, removedPropIds};
        // Keep explicit empty sets. If every supplied ID was invalid, the state is unknown.
        if (presenceFields.some(key => value[key]?.length) && !presenceFields.some(key => presence[key].length)) return {};
        presence.reason = typeof value.reason === 'string' ? cleanText(value.reason, 400) : '';
        return {presence};
    }

    // A new binding pass supersedes the previous snapshot even for legacy replies without presence.
    function withoutPresence(segment) {
        if (!Object.hasOwn(segment, 'presence')) return segment;
        const {presence, ...rest} = segment;
        return rest;
    }

    // The existing binding request also carries 3.0.9 scene continuity, with no extra model call.
    async function bindEpisodeSegmentsPass({ episode, segments, assets, llm, message, context = '' }) {
        const activeAssets = (assets || []).filter(a => a && !a.archived);
        segments = segments.map(withoutPresence);
        if (!activeAssets.length || !segments.length) return segments;

        const system = engine.skills?.RUNTIME_RULES?.BIND_SEGMENT_ASSETS ||
            '按最终段落绑定资产。可附段末在场记录，独立于挂图。只返回 {"bindings":[{"segmentId":"","primarySceneId":null,"sceneIds":[],"characterIds":[],"propIds":[],"presence":{"presentCharacterIds":[],"departedCharacterIds":[],"presentPropIds":[],"removedPropIds":[],"reason":""}}],"questions":[]}。';
        const byId = new Map(activeAssets.map(a => [a.id, a]));
        const payload = {
            operation: 'bind-segment-assets',
            episodeId: episode?.id || '',
            episodeTitle: episode?.title || '',
            episodeScript: cleanText(episode?.adaptedScript || '', 12000) || undefined,
            segments: segments.map(seg => {
                const requiredCharIds = [...new Set(
                    (seg.dialogue || [])
                        .map(d => findAssetByName(activeAssets, 'character', d.speaker)?.id)
                        .filter(Boolean)
                )];
                return {
                    id: seg.id,
                    title: seg.title,
                    sourceText: seg.source,
                    requiredCharacterIds: requiredCharIds,
                    candidateAssetIds: seg.assets || [],
                };
            }),
            assets: activeAssets.map(a => ({
                id: a.id,
                kind: a.kind,
                name: a.name,
                description: cleanText(a.description, 160),
            })),
        };

        message?.('正在执行 AIFISHER 第 2 步精准资产绑定（' + segments.length + ' 段）…');
        try {
            const raw = await llm(system, JSON.stringify(payload), context || '', true);
            if (!Array.isArray(raw?.bindings) || !raw.bindings.length) return segments;
            const bindMap = new Map(raw.bindings.map(b => [b?.segmentId, b]));
            return segments.map(seg => {
                const b = bindMap.get(seg.id);
                if (!b) return seg;
                const state = bindingPresence(b.presence, byId);
                if (!['primarySceneId','sceneIds','characterIds','propIds'].some(key => Object.hasOwn(b, key))) {
                    return {...seg, ...state};
                }
                const reqChars = (seg.dialogue || [])
                    .map(d => findAssetByName(activeAssets, 'character', d.speaker)?.id)
                    .filter(Boolean);
                const validOfKind = (list, kind) => [...new Set((Array.isArray(list) ? list : []).filter(id => byId.get(id)?.kind === kind))];
                const primaryScene = b.primarySceneId && byId.get(b.primarySceneId)?.kind === 'scene' ? b.primarySceneId : '';
                const extraScenes = validOfKind(b.sceneIds, 'scene').filter(id => id !== primaryScene);
                const chars = [...new Set([...reqChars, ...validOfKind(b.characterIds, 'character')])].slice(0, 5);
                const props = validOfKind(b.propIds, 'prop');

                // Verify explicit heading scene takes precedence if primaryScene missing/misaligned
                const headings = engine.script?.extractScriptHeadings ? engine.script.extractScriptHeadings(seg.source) : [];
                let finalSceneId = primaryScene || seg.sceneId || '';
                if (headings[0]) {
                    const headingScene = findSceneForHeading(activeAssets, headings[0]);
                    if (headingScene && (!finalSceneId || !findSceneForHeading([byId.get(finalSceneId)].filter(Boolean), headings[0]))) {
                        finalSceneId = headingScene.id;
                    }
                }
                const combined = [];
                for (const id of [...chars, ...(finalSceneId ? [finalSceneId] : []), ...extraScenes, ...props]) {
                    if (id && !combined.includes(id) && combined.length < 6) combined.push(id);
                }
                return {
                    ...seg,
                    ...state,
                    sceneId: finalSceneId || seg.sceneId,
                    assets: combined.length ? combined : seg.assets,
                };
            });
        } catch (_err) {
            return segments;
        }
    }

    async function reextractEpisodeAssets(ctx) {
        const { episode, project, settings = '', context = '', llm, message, newAsset } = ctx;
        const segments = (episode?.segments || []).map(withoutPresence);
        if (!segments.length) throw new Error('本集尚无段落，请先拆段。');

        const promptDoc = await engine.skills.getPlanInstructions(project?.genreMode || 'drama');
        message?.('正在依据 AIFISHER rescan+drop 规则重新识别与清理「' + (episode?.title || '本集') + '」资产…');

        const charAdmission = engine.skills?.RUNTIME_RULES?.CHARACTER_ADMISSION || '';
        const propAdmission = engine.skills?.RUNTIME_RULES?.PROP_ADMISSION || '';
        const rescanDrop = engine.skills?.RUNTIME_RULES?.RESCAN_DROP_CONTRACT || '';
        const otherEpisodes = (project?.episodes || [])
            .filter(ep => ep.id !== episode.id && (ep.adaptedScript || ep.synopsis))
            .slice(-4)
            .map(ep => ({ title: ep.title, script: cleanText(ep.adaptedScript || ep.synopsis, 1200) }));

        const system = promptDoc +
            '\n\n【本次任务模式：重新识别本集资产、清理误建项并重新绑定（对齐 AIFISHER rescan+drop）】\n' +
            (rescanDrop ? '- ' + rescanDrop + '\n' : '') +
            (charAdmission ? '- ' + charAdmission + '\n' : '') +
            (propAdmission ? '- ' + propAdmission + '\n' : '') +
            '- 可附 presence 记录本段结束时同一现场仍在或已离开的人物、仍在或已移除的道具及简短依据。只用 existingAssets 中仍有效的对应类型 ID。画外提及不代表在场，在场不代表入镜，不据此增删挂图。换场时重新判断，无法判断可省略。\n' +
            '- 请严格按输入的 segments 编号（不改动、不增删任何段落）返回 JSON：`{"assets":{"characters":[],"scenes":[],"props":[]},"drop":["应清理的已有误建资产id"],"bindings":[{"segmentId":"...","scene":"主场景名","scenes":["主场景名"],"characters":["角色名"],"props":["物品名"],"presence":{"presentCharacterIds":[],"departedCharacterIds":[],"presentPropIds":[],"removedPropIds":[],"reason":""}}],"questions":[]}`。只返回 JSON。' +
            (settings ? '\n' + settings : '');
        const payload = {
            episodeTitle: episode.title,
            style: project?.style || '真人写实',
            projectBible: project?.bible || undefined,
            existingAssets: (project?.assets || []).filter(a => !a.archived).map(a => ({
                id: a.id, kind: a.kind, name: a.name, description: cleanText(a.description, 120),
            })),
            otherEpisodes: otherEpisodes.length ? otherEpisodes : undefined,
            segments: segments.map((s, i) => ({
                index: i + 1,
                segmentId: s.id,
                title: s.title,
                source: s.source,
                dialogue: s.dialogue || [],
            })),
        };

        const raw = await llm(system, JSON.stringify(payload), context || '', true);
        let mergedAssets = mergeExtractedAssets(project?.assets || [], raw?.assets || {}, newAsset);

        // AIFISHER `drop` cleanup: safely remove dropped mis-extracted assets NOT used by any other episode!
        const otherEpUsedIds = new Set(
            (project?.episodes || [])
                .filter(ep => ep.id !== episode.id)
                .flatMap(ep => (ep.segments || []).flatMap(s => [...(s.assets || []), ...(s.sceneId ? [s.sceneId] : [])]))
        );
        const idOrNameToId = new Map();
        for (const a of mergedAssets) {
            idOrNameToId.set(a.id, a.id);
            if (a.name) idOrNameToId.set(a.name.trim(), a.id);
        }
        const dropSet = new Set(
            (Array.isArray(raw?.drop) ? raw.drop : [])
                .map(entry => idOrNameToId.get(String(entry || '').trim()))
                .filter(id => id && !otherEpUsedIds.has(id))
        );
        const droppedAssetIds = [];
        if (dropSet.size) {
            mergedAssets = mergedAssets.filter(a => {
                if (dropSet.has(a.id)) {
                    droppedAssetIds.push(a.id);
                    return false;
                }
                return true;
            });
        }

        const byId = new Map((Array.isArray(raw?.bindings) ? raw.bindings : []).map(b => [b?.segmentId, b]));
        const assetsById = new Map(mergedAssets.map(a => [a.id, a]));
        const updatedSegments = segments.map(seg => {
            const binding = byId.get(seg.id);
            const fallbackAssets = (seg.assets || []).filter(id => !dropSet.has(id));
            const fallbackSceneId = dropSet.has(seg.sceneId) ? '' : seg.sceneId;
            const state = bindingPresence(binding?.presence, assetsById);
            if (!binding || !['scene','scenes','characters','props','assetIds'].some(key => Object.hasOwn(binding,key))) {
                return { ...seg, ...state, sceneId: fallbackSceneId, assets: fallbackAssets, assetPlanPending: false };
            }
            const headings = engine.script?.extractScriptHeadings ? engine.script.extractScriptHeadings(seg.source) : [];
            const bound = bindSegmentAssets(binding, seg.dialogue || [], mergedAssets, seg.source, headings[0] || null);
            return {
                ...seg,
                ...state,
                sceneId: bound.sceneId || fallbackSceneId,
                assets: bound.assets.length ? bound.assets : fallbackAssets,
                assetPlanPending: false,
            };
        });

        return { assets: mergedAssets, segments: updatedSegments, droppedAssetIds };
    }

    engine.plan = {
        nameKey,
        normalizePaceMode,
        findAssetByName,
        findSceneForHeading,
        isShotList,
        lineLoad,
        createStudioTimingClock,
        segmentSeconds,
        durationFor,
        estimateDramaStudioSegmentCount,
        fitSegment,
        fitStudioProposals,
        planStudioBeatGroups,
        computeEpisodeEstimate,
        validateLineRanges,
        mergeExtractedAssets,
        normalizeDialogueList,
        bindSegmentAssets,
        bindingPresence,
        bindEpisodeSegmentsPass,
        planEpisodeAndAssets,
        reextractEpisodeAssets,
    };
})();
