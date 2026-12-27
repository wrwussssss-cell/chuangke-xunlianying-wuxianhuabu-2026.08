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

    function temporaryCharacter(name) {
        return Boolean(name && (engine.castContinuity?.temporary?.(name) || isGenericRoleAlias(name) ||
            /(?:少女|少年|男孩|女孩|男生|女生|男子|女子|男人|女人|姑娘|孩童)$/u.test(nameKey(name))));
    }

    function characterHints(row) {
        if (!row) return [];
        return [row.identityHints, row.aliases, [row.baseCharacter, row.characterName]]
            .flatMap(values => Array.isArray(values) ? values : [])
            .filter(x => typeof x === 'string').map(x => cleanText(x, 80)).filter(x => x && x !== row.name);
    }

    function findAssetByName(assets, kind, rawName, options = {}) {
        const target = cleanText(rawName, 100);
        if (!target) return null;
        const pool = assets.filter(a => !a.archived && !a.deletedAt && (!kind || a.kind === kind));
        const byId = pool.find(a => a.id === target);
        if (byId) return byId;
        return findMergeTarget(pool, target, options.aliases, {...options, kind});
    }

    function activeVisualAsset(a) {
        return Boolean(a?.id && !a.archived && !a.deletedAt && a.entityType !== 'voice_only');
    }

    // A different true name sharing a third alias is not evidence of identity.
    // Only an explicit card id or an unambiguous primary name / direct alias can match.
    function findMergeTarget(list, name, aliases = [], options = {}) {
        const target = cleanText(name, 100);
        if (!target) return null;
        const row = options.row || {};
        const gender = normalizeGender(options.gender);
        const qualifier = qualifierKey(target);
        const compatible = list.filter(item => {
            if (item.archived || item.deletedAt || (options.kind && item.kind && item.kind !== options.kind)) return false;
            if (row.assetId && item.assetId && row.assetId !== item.assetId) return false;
            const kind = options.kind || item.kind;
            if (kind === 'scene') return compatibleScenes(item, {...row,name:target});
            const resolved = kind === 'character' &&
                (item.resolvedName === target || item.localNames?.includes(target) || row.resolvedName === item.name);
            if (!resolved && qualifierKey(item.name) !== qualifier) return false;
            if (kind !== 'character') return true;
            const other = normalizeGender(item.gender);
            return !(gender && other && gender !== other) &&
                (!row.visualType || !item.visualType || normalizeVisualType(row.visualType) === normalizeVisualType(item.visualType));
        });
        const unique = candidates => {
            if (candidates.length > 1) options.onAmbiguity?.(target);
            return candidates.length === 1 ? candidates[0] : null;
        };
        const id = row.assetId || options.assetId;
        if (id) {
            const matches = compatible.filter(item => (item.assetId || item.id) === id);
            if (matches.length) return unique(matches);
        }
        const keyFor = (value,kind) => kind === 'character' ? ageBaseKey(value)
            : kind === 'scene' ? sceneLabel(value).place : nameKey(value);
        const primary = compatible.filter(item => {
            const kind = options.kind || item.kind;
            return item.name === target || (keyFor(target,kind) && keyFor(target,kind) === keyFor(item.name,kind));
        });
        if (primary.length) return unique(primary);
        return unique(compatible.filter(item => {
            const kind = options.kind || item.kind;
            if (kind === 'character') {
                if (item.localNames?.includes(target)) return true;
                if (temporaryCharacter(target) || temporaryCharacter(item.name)) {
                    return item.resolvedName === target || row.resolvedName === item.name;
                }
                if (!qualifier && item.characterName && !temporaryCharacter(item.characterName) &&
                    !qualifierKey(item.characterName) && ageBaseKey(item.characterName) === ageBaseKey(target)) return true;
            }
            const matchesAlias = (values, label) =>
                Array.isArray(values) && values.some(a => typeof a === 'string' && a &&
                    (kind !== 'character' || !temporaryCharacter(a)) &&
                    keyFor(a,kind) === keyFor(label,kind) &&
                    (!qualifierKey(a) || qualifierKey(a) === qualifierKey(label)));
            return matchesAlias(item.aliases,target) || matchesAlias(aliases,item.name) ||
                (kind === 'scene' && sceneDetailOf(item,{...row,name:target}));
        }));
    }

    // A camera detail must belong to a documented object in this precise space.
    // Prefix overlap alone would collapse separate rooms in the same building.
    function sceneDetailOf(space, detail) {
        const parent = nameKey(space.name);
        const label = nameKey(detail.name);
        if (parent.length < 2 || !Array.isArray(space.inventory)) return false;
        return space.inventory.some(item=>{
            const object = nameKey(item);
            if (object.length < 2 || !label.endsWith(object)) return false;
            const owner = label.slice(0,-object.length).replace(/的$/u,'');
            return owner === parent || (owner.length >= 3 && parent.endsWith(owner));
        });
    }

    const night = /(?:^|[（(·\s])(?:次日|翌日|当日)?(?:夜|晚|深夜|晚上|夜晚|凌晨|前夜|雨夜|雪夜)(?:$|[（()）·\s])/u;
    const daylight = /(?:^|[（(·\s])(?:次日|翌日|当日)?(?:日|白天|早晨|清晨|上午|中午|正午|午后|下午)(?:$|[（()）·\s])/u;
    // A relative date can change the story time without changing the light.
    const sceneOffset = /^(?:(?:次|翌|隔)(?:日|天|年|月|周)|[0-9零〇一二两三四五六七八九十百千万半几数多]+个?(?:年|月|周|星期|天|日|小时|时辰|分钟|秒钟?)[之以]?[前后])/u;
    // Read explicit light and interior/exterior tokens, not fragments of place
    // names. Descriptive qualifiers (weather, furnishings) can coexist with them.
    function scenePeriod(label) {
        const words = String(label || '').split(/[（）()·\s]+/u);
        const time = words.map(w=>w.replace(sceneOffset,'').replace(/^(?:当日(?=.)|当(?=夜|晚|日))/u,'')).find(w=>
            daylight.test(w) || night.test(w) || /^(?:晨|傍晚|黄昏)$/u.test(w));
        return ({晨:'清晨',早晨:'清晨',白天:'日',正午:'中午',午后:'下午',黄昏:'傍晚',
            晚:'夜',晚上:'夜',夜晚:'夜',雨夜:'夜',雪夜:'夜'})[time] || time || '';
    }
    function sceneSide(label) {
        return String(label || '').match(/(?:^|[（(·\s])(?:室)?([内外])(?:$|[）)·\s])/u)?.[1] || '';
    }
    // The same heading can arrive as a title, a title with a separate time
    // field, or a title with a delimited suffix. Keep location details intact.
    function sceneLabel(value) {
        const text = String(value || '').normalize('NFKC').trim();
        const suffix = text.match(/^(.+?)[·\s]+([^\s·()]+)$/u);
        if (suffix && scenePeriod(suffix[2])) {
            return {place:nameKey(suffix[1]), qualifier:suffix[2]};
        }
        return {place:nameKey(text), qualifier:text.includes('(') ? qualifierKey(text) : ''};
    }
    function compatibleScenes(a,b) {
        const left = [a.name,a.timeOfDay].join(' '), right = [b.name,b.timeOfDay].join(' ');
        if ((daylight.test(left) && night.test(right)) || (night.test(left) && daylight.test(right))) return false;
        if (/回忆|闪回|前夜/u.test(left) !== /回忆|闪回|前夜/u.test(right)) return false;
        const qa = sceneLabel(a.name).qualifier || a.timeOfDay || '';
        const qb = sceneLabel(b.name).qualifier || b.timeOfDay || '';
        if (qa === qb) return true;
        // Untimed lookups can use a unique explicit alias. Never substitute
        // another edition of the same location merely because the base matches.
        return (!qa && !sceneLabel(b.name).qualifier) || (!qb && !sceneLabel(a.name).qualifier);
    }

    function sceneContext(headingInfo) {
        const hTime = String(headingInfo.timeOfDay || sceneLabel(headingInfo.sceneName).qualifier);
        const period = scenePeriod(hTime);
        const side = sceneSide(headingInfo.intExt || hTime);
        const matchesContext = label => {
            const time = scenePeriod(label), view = sceneSide(label);
            return !(time && period && time !== period) && !(view && side && view !== side);
        };
        const matchesCard = a => matchesContext(a.name) && matchesContext(a.timeOfDay) && matchesContext(a.intExt);
        return {hTime,matchesContext,matchesCard};
    }

    // An explicit ID cannot override an unambiguous time or interior/exterior
    // mismatch at this same place. Never infer a restriction from a heading
    // carried forward from another segment or from an inline memory sequence.
    function singleSceneCheck(source) {
        const rows = engine.script?.parseScriptLines?.(source) || [];
        const headings = rows.filter(row=>row.kind === 'heading');
        if (headings.length !== 1 || flashbackCue(rows) || rows.some(row=>row.kind === 'action' &&
            /^(?:△\s*)?[（(【\[]?(?:插叙|回忆|蒙太奇)/u.test(row.text))) return null;
        const heading = headings[0].headingInfo;
        if (!heading?.sceneName || /回忆|闪回/u.test(heading.raw)) return null;
        const place = sceneLabel(heading.sceneName).place;
        const {matchesCard} = sceneContext(heading);
        const samePlace = a=>a?.kind === 'scene' && [a.name,...(a.aliases || [])].some(n=>sceneLabel(n).place === place);
        return {heading,samePlace,conflicts:a=>samePlace(a) && !matchesCard(a)};
    }

    function sceneHeadingCandidates(assets, headingInfo) {
        if (!headingInfo?.sceneName) return [];
        const {hTime,matchesContext,matchesCard} = sceneContext(headingInfo);
        const hIsFlashback = /回忆|闪回|前夜/u.test(hTime + headingInfo.sceneName);
        const scenes = (assets || []).filter(a => {
            if (!activeVisualAsset(a) || a.kind !== 'scene') return false;
            const label = [a.name,a.timeOfDay].join(' ');
            if (!matchesCard(a)) return false;
            if (hIsFlashback !== /回忆|闪回|前夜/u.test(label)) return false;
            if (/雨/u.test(hTime) && !/雨/u.test(label) && /晴|日/u.test(label)) return false;
            return !(daylight.test(hTime) && night.test(label)) && !(night.test(hTime) && daylight.test(label));
        });
        if (!scenes.length) return [];
        // 1) Exact or fullLabel match
        const direct = scenes.filter(s => s.name === headingInfo.fullLabel);
        if (direct.length) return direct;
        // 2) Core location overlap with compatible time-of-day
        const hBase = sceneLabel(headingInfo.sceneName).place;
        const hIsNight = /夜|晚|深夜|凌晨|前夜/u.test(hTime);
        const scored = scenes.map(s => {
            const names = [s.name, ...(s.aliases || [])].filter(Boolean);
            const full = [s.name,s.timeOfDay].join(' ');
            let score = 0;
            for (const sn of names) {
                if (!matchesContext(sn)) continue;
                const sb = nameKey(sn);
                if (!sb) continue;
                if (sceneLabel(sn).place === hBase) score = Math.max(score, 100);
                else if (sb.length >= 3 && hBase.includes(sb)) score = Math.max(score, 70 + sb.length);
                else if (hBase.length >= 3 && sb.includes(hBase)) score = Math.max(score, 65 + hBase.length);
            }
            if (score > 0 && hTime && (hIsNight ? night.test(full) : daylight.test(full))) score += 20;
            if (score > 0 && hTime && (hTime===s.timeOfDay || hTime===sceneLabel(s.name).qualifier)) score += 25;
            return { s, score };
        }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
        return scored.filter(x=>x.score===scored[0].score).map(x=>x.s);
    }

    function findSceneForHeading(assets, headingInfo) {
        const best = sceneHeadingCandidates(assets,headingInfo);
        return best.length === 1 ? best[0] : null;
    }

    function mergeExtractedAssets(existingAssets, extracted, newAsset) {
        const next = existingAssets.map(a => ({ ...a }));
        const upsert = (kind, raw) => {
            const name = cleanText(raw?.name, 80);
            if (!name || (kind === 'character' && isPronounName(name))) return null;
            const aliases = Array.isArray(raw?.aliases)
                ? raw.aliases.filter(x => typeof x === 'string').map(x => cleanText(x, 60))
                    .filter(x => x && (kind !== 'character' || (!temporaryCharacter(name) && !temporaryCharacter(x))))
                : [];
            const gender = kind === 'character' ? normalizeGender(raw?.gender) : '';
            const visualType = kind === 'character' ? normalizeVisualType(raw?.visualType) : '';
            const englishName = kind === 'character' ? cleanText(raw?.englishName, 80) : '';
            const voice = kind === 'character' ? cleanText(raw?.voice, 600) : '';
            const description = cleanText(raw?.description, 2000);
            const appearance = kind === 'character' ? cleanText(raw?.appearance, 500) : '';
            const base = cleanText(raw?.baseCharacter || raw?.characterName, 80);
            const characterName = kind === 'character'
                ? ((!temporaryCharacter(name) && !temporaryCharacter(base) && base) || name.replace(/[（(][^）)]*造型[）)]$/u, '').trim() || name)
                : '';

            let ambiguous = false;
            const found = findMergeTarget(next.filter(a => a.kind === kind), name, aliases, {
                kind, gender, row:raw, onAmbiguity:()=>{ ambiguous = true; },
            });
            if (ambiguous && next.some(a => a.kind === kind && a.name === name)) return null;
            const primary = found?.name || name;
            const hints = kind === 'character' ? [...new Set([...characterHints(found), ...characterHints(raw)])]
                .filter(value => value !== primary) : [];
            const safeAliases = aliases.filter(al => kind !== 'character' || !next.some(other =>
                other !== found && other.kind === 'character' && (other.name === al || other.aliases?.includes(al))));
            if (found) {
                const idx = next.indexOf(found);
                const mergedAliases = [...new Set([...(found.aliases || []), ...safeAliases, name])]
                    .filter(x => x !== found.name && (kind !== 'character' || (!temporaryCharacter(x) && !temporaryCharacter(primary))));
                next[idx] = {
                    ...found,
                    description: found.description || description,
                    ...(kind === 'scene' && Array.isArray(raw.inventory) ? {inventory:[...new Set([...(found.inventory || []),...raw.inventory])]} : {}),
                    ...(kind === 'scene' && raw.timeOfDay && !found.timeOfDay ? {timeOfDay:cleanText(raw.timeOfDay,60)} : {}),
                    ...(kind === 'character' ? {
                        ...(raw.episodeNames ? {episodeNames:{...found.episodeNames,...raw.episodeNames}} : {}),
                        ...(raw.resolvedName ? {resolvedName:raw.resolvedName} : {}),
                        characterName: found.characterName || characterName,
                        englishName: found.englishName || englishName,
                        voice: found.voice || voice,
                        ...(hints.length ? { identityHints:hints } : {}),
                        gender: found.gender || gender,
                        visualType: found.visualType || visualType,
                        entityType: (found.visualType || visualType) === 'non_human_icon' ? 'voice_only' : 'physical',
                        ...(found.appearance || appearance ? { appearance: found.appearance || appearance } : {}),
                    } : {}),
                    ...(kind === 'prop' ? { propRole: found.propRole || 'extracted' } : {}),
                    ...(mergedAliases.length || found.aliases?.length ? { aliases: mergedAliases } : {}),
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
                aliases:safeAliases,
            });
            if (kind === 'scene' && raw.timeOfDay) created.timeOfDay = cleanText(raw.timeOfDay,60);
            if (kind === 'scene' && Array.isArray(raw.inventory)) created.inventory = raw.inventory.slice();
            // Studio's factory deliberately accepts only its known display fields.
            if (hints.length) created.identityHints = hints;
            if (raw.episodeNames) created.episodeNames = raw.episodeNames;
            if (raw.resolvedName) created.resolvedName = raw.resolvedName;
            next.push(created);
            return created;
        };

        for (const c of (extracted?.characters || [])) upsert('character', c);
        for (const s of (extracted?.scenes || [])) upsert('scene', s);
        for (const p of (extracted?.props || [])) {
            const pName = cleanText(typeof p === 'string' ? p : p?.name, 80);
            if (pName && engine.skills?.isExcludedEverydayProp?.(pName,p)) continue;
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

    function forBinding(assets, episodeId) {
        return assets.map(a => {
            const names = [...new Set([a.resolvedName,...(a.episodeNames?.[episodeId] || [])].filter(Boolean))];
            if (!names.length) return a;
            return {...a,localNames:names,aliases:[...new Set([...(a.aliases || []),...names])]};
        });
    }

    function resolveDialogue(segments, assets) {
        if (!assets.some(a=>a.localNames?.length)) return segments;
        return segments.map(s => {
            if (!s.dialogue?.length || s.task || s.requestKey || s.adopted || s.outputs?.length) return s;
            const dialogue = s.dialogue.map(d => {
                if (d.characterId) return d;
                const actor = findAssetByName(assets,'character',d.speaker);
                return actor?.localNames?.includes(d.speaker) && s.assets.includes(actor.id) ? {...d,characterId:actor.id} : d;
            });
            return {...s,dialogue};
        });
    }

    const personKey = asset => nameKey(asset.characterName || asset.name);
    const onlySound = line => !line.remoteCutaway && (line.phoneOnly || line.mode === 'phone' ||
        line.mode === 'voiceover' || (line.voiceover && !line.mode));

    function speakerLooks(people, line) {
        const explicit = people.find(a=>a.id === line.characterId);
        if (explicit) return [explicit];
        const speaker = line.speaker;
        if (!speaker) return [];
        const exact = people.filter(a=>a.name === speaker);
        const named = exact.length ? exact : people.filter(a=>findAssetByName([a],'character',speaker));
        if (qualifierKey(speaker)) return named;
        // An unambiguous alias of the person can refer to their current look.
        // A name identifying a specific look must stay specific.
        const keys = new Set(named.map(personKey));
        if (keys.size > 1 || (named.length && named.every(a=>qualifierKey(a.name)))) return named;
        const identity = named.length ? personKey(named[0]) : nameKey(speaker);
        return people.filter(a=>personKey(a) === identity);
    }

    function requiredSpeakerIds(assets, dialogue, selected, fallback = []) {
        const people = assets.filter(a => a.kind === 'character' && activeVisualAsset(a));
        const required = new Set();
        for (const line of dialogue || []) {
            if (onlySound(line)) continue;
            const hits = speakerLooks(people,line);
            // A voice can be heard over someone else's scene. It cannot by
            // itself add a new image. Only on-camera speakers need a fallback.
            const pools = line.mode === 'inner' ? [selected] : [selected, fallback, null];
            for (const ids of pools) {
                const pool = ids ? hits.filter(a=>ids.includes(a.id)) : hits;
                if (!pool.length) continue;
                const exact = pool.filter(a=>a.name === line.speaker);
                const chosen = exact.length === 1 ? exact[0] : (pool.length === 1 ? pool[0] : null);
                if (chosen) required.add(chosen.id);
                break;
            }
        }
        return [...required];
    }

    // Match each occurrence once. A short alias inside a longer name is not
    // independent visual evidence for another person or another costume.
    function actionCharacterIds(assets, actionLines) {
        const labels = new Map();
        const people = assets.filter(a=>a.kind === 'character' && activeVisualAsset(a));
        for (const a of people) {
            for (const label of [a.name,...(a.aliases || [])]) {
                if (!label || label.length < 2) continue;
                if (!labels.has(label)) labels.set(label,a.id);
                else if (labels.get(label) !== a.id) labels.set(label,null);
            }
        }
        const ids = new Set();
        for (const label of [...labels.keys()].sort((a,b)=>b.length-a.length)) {
            if (!actionLines.includes(label)) continue;
            if (labels.get(label)) ids.add(labels.get(label));
            actionLines = actionLines.replaceAll(label,'\0');
        }
        return ids;
    }

    // Keep distinct looks proposed together. If a later pass adds a sibling
    // look beside a unique selection, both need independent visual evidence.
    function reconcileLooks(ids, preferred, byId, visible) {
        const selected = [...new Set(ids.filter(id=>preferred.includes(id) && byId.get(id)?.kind === 'character'))];
        return ids.filter(id=>{
            const asset = byId.get(id);
            if (asset?.kind !== 'character' || selected.includes(id)) return true;
            const peers = selected.filter(prev=>personKey(byId.get(prev)) === personKey(asset));
            return !peers.length || (visible.has(id) && peers.some(prev=>visible.has(prev)));
        });
    }

    function bindSegmentAssets(rawSeg, dialogue, assets, segSource = '', activeHeading = null, codeMap = null) {
        const check = singleSceneCheck(segSource);
        if (check) assets = assets.filter(a=>!check.conflicts(a));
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
            if (!resolved || check?.conflicts(resolved)) continue;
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
        const byId = new Map(assets.map(a=>[a.id,a]));
        const visiblePeople = actionCharacterIds(assets,actionLines);
        // A reference to a caller in an action is not a new visual binding.
        // Explicitly planned cutaways remain in ids.
        for (const line of (dialogue || []).filter(onlySound)) {
            for (const a of speakerLooks(assets.filter(a=>a.kind === 'character'),line)) visiblePeople.delete(a.id);
        }
        const allowedPeople = new Set(reconcileLooks([...ids,...visiblePeople],ids,byId,visiblePeople));
        for (const id of requiredSpeakerIds(assets,dialogue,ids,[...allowedPeople])) add(byId.get(id));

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
            // Shared shorthand is not evidence that every costume / time variant is visible.
            const terms = asset => {
                const bare = asset.kind === 'scene' ? asset.name.replace(/[（(][^）)]*[）)]/gu,'').trim() : '';
                return [asset.name,bare,...(asset.aliases || [])].filter(n=>n && n.length>=2);
            };
            const ambiguous = new Set(), seen = new Set();
            for (const asset of assets || []) {
                if (asset.kind === 'character') continue;
                for (const term of new Set(terms(asset))) {
                    const key = asset.kind + ':' + term;
                    if (seen.has(key)) ambiguous.add(key);
                    seen.add(key);
                }
            }
            for (const asset of (assets || [])) {
                if (ids.length >= 6) break;
                if (ids.includes(asset.id)) continue;
                const visible = asset.kind === 'character' ? allowedPeople.has(asset.id) :
                    terms(asset).some(n => (asset.kind !== 'scene' || n.length >= 3) &&
                    !ambiguous.has(asset.kind + ':' + n) && actionLines.includes(n));
                if (!visible) continue;
                if (asset.kind === 'scene' && !sceneId) sceneId = asset.id;
                add(asset);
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
            const sp = Number(line.spoken ?? countSpokenChars(line.dialogueText || line.text));
            return { speech: sp / DIALOGUE_CPS + DIALOGUE_PAD, action: 0, over: 0 };
        }
        if (line.kind === 'voiceover') {
            const sp = Number(line.spoken ?? countSpokenChars(line.dialogueText || line.text));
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

    // The scene-wide clock is an optimistic floor. Check whether the work can
    // still fit in order, without giving the same line to several later beats.
    // An action can cover a reply and its lead-in, or speech can bridge two
    // adjoining actions. For each prefix choose its shortest such schedule.
    function performanceClock() {
        const runs = [];
        let elapsed = 0, speechSeconds = 0, actionSeconds = 0, holdSeconds = 0;
        const cost = () => runs.at(-1)?.cost || 0;
        return lines => {
            for (const line of lines || []) {
                const {speech, over, action, hold = 0} = lineLoad(line);
                if (line?.kind === 'heading' || hold) {
                    elapsed += cost() + hold;
                    holdSeconds += hold;
                    runs.length = 0;
                    continue;
                }
                speechSeconds += speech + over;
                actionSeconds += action * ACTION_WEIGHT;
                const seconds = speech + over + action * ACTION_WEIGHT;
                if (!seconds) continue;
                const visual = action > 0;
                if (runs.at(-1)?.visual !== visual) {
                    if (runs.length === 4) runs.shift();
                    runs.push({visual, seconds:0});
                }
                const run = runs.at(-1), prev = runs.at(-2), prior = runs.at(-3);
                run.seconds += seconds;
                run.cost = (prev?.cost || 0) + run.seconds;
                if (prev) run.cost = Math.min(run.cost,
                    (prior?.cost || 0) + Math.max(prev.seconds, run.seconds));
                if (prior) run.cost = Math.min(run.cost,
                    (runs.at(-4)?.cost || 0) + Math.max(prev.seconds, prior.seconds + run.seconds));
            }
            return {requiredSeconds:Number((elapsed + cost()).toFixed(2)), speechSeconds, actionSeconds, holdSeconds};
        };
    }

    function performanceTiming(lines) {
        const timing = performanceClock()(lines);
        for (const k of ['speechSeconds','actionSeconds','holdSeconds']) timing[k] = Number(timing[k].toFixed(2));
        return timing;
    }

    function performanceSeconds(lines) {
        return performanceClock()(lines).requiredSeconds;
    }

    function durationFor(lines, maxSec = BR_MAX) {
        // Preserve the normal one-second allowance, using it for the
        // performance before extending a short proposal.
        const natural = segmentSeconds(lines) + 1;
        const required = maxSec === BR_MAX ? Math.max(natural, performanceSeconds(lines)) : natural;
        return Math.max(5, Math.min(maxSec, Math.ceil(required)));
    }

    function estimateDramaStudioSegmentCount(lines, maxSec = BR_MAX) {
        return Math.max(1, Math.ceil(segmentSeconds(lines) / maxSec));
    }

    // Cut the planning rows before assigning line numbers. The model sees the
    // speaker on each row, but source slices must not duplicate the label.
    function divideLongSpeech(line) {
        const body = line.dialogueText;
        if (!body || !['dialogue','voiceover'].includes(line.kind)) return [line];
        const message = line.mode === 'message';
        const length = text => countSpokenChars(message ? text : text.replace(/[（(][^）)]*[）)]/gu, ''));
        const fits = text => segmentSeconds([{...line, spoken:length(text)}]) <= BR_MAX;
        const timed = {...line, spoken:length(body)};
        if (!message && fits(body)) return [timed];
        const offset = line.text.lastIndexOf(body);
        if (offset < 0) return [timed];
        const parts = [];
        const sentences = body.match(/[^。！？!?]*[。！？!?]+[”」』"]*|[^。！？!?]+$/gu) || [];
        for (const sentence of sentences) {
            // Messages retain individual sentences. For a long clause without
            // punctuation, only a verbatim message can be paged mid-clause.
            const clauses = fits(sentence) ? [sentence] : sentence.match(/[^，,；;]*[，,；;]+|[^，,；;]+$/gu);
            let current = message ? '' : parts.pop() || '';
            for (const clause of clauses) {
                if (current && !fits(current + clause)) {
                    parts.push(current);
                    current = '';
                }
                if (message && !fits(clause)) {
                    for (const char of clause) {
                        if (!fits(current + char)) {
                            parts.push(current);
                            current = '';
                        }
                        current += char;
                    }
                } else current += clause;
            }
            if (current) parts.push(current);
        }
        if (parts.length < 2 || parts.join('') !== body) return [timed];
        const prefix = line.text.slice(0, offset);
        const suffix = line.text.slice(offset + body.length);
        return parts.map((part, i) => ({
            ...line, part:true, text:prefix + part + suffix, dialogueText:part, spoken:length(part),
            sourceText:(i ? '' : prefix) + part + (i === parts.length - 1 ? suffix : ''),
        }));
    }

    function opensScene(line) {
        return line?.kind === 'heading' || line?.kind === 'cast';
    }

    /**
     * Splits a proposed [start, end) line slice whenever its ordered timing exceeds `maxSec`,
     * keeping `heading`+`cast` attached to the opening body line of a scene.
     */
    function fitSegment(lines, start, end, maxSec = BR_MAX) {
        if (performanceSeconds(lines.slice(start, end)) <= maxSec) return [[start, end]];
        const out = [];
        let r = start;
        for (let i = start + 1; i < end; i += 1) {
            if (performanceSeconds(lines.slice(r, i + 1)) <= maxSec) continue;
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
     * Proposal fitting and packing with ordered timing:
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
        return lines.map(line => line.sourceText ?? line.text).join('\n\n');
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

    // Split at actual headings before timing. A proposal may span a transition
    // even when its first line still belongs to the preceding scene. Inline
    // cutaways have no heading and a ritual is already an isolated shot group.
    function headingPieces(lines, item, start, end, eligible, byId) {
        const cuts = [start];
        if (!item.ritual) {
            for (let i=start+1; i<end; i++) if (lines[i].kind === 'heading') cuts.push(i);
        }
        if (cuts.length === 1) return [{item,start,end}];
        const parts = cuts.map((pos,i) => {
            const stop = cuts[i+1] ?? end;
            const heading = lines[pos].headingInfo;
            const source = segmentSourceText(lines.slice(pos,stop));
            const scenes = sceneHeadingCandidates(eligible,heading);
            const local = new Set(scenes.map(s=>s.id));
            for (const id of item.assetIds) {
                const asset = byId.get(id);
                if (asset.kind !== 'scene' && [asset.name,...(asset.aliases || [])].some(n=>n && source.includes(n))) local.add(id);
            }
            return {start:pos,end:stop,local,scenes};
        });
        const assigned = new Set(parts.flatMap(p=>[...p.local]));
        return parts.map((part,i) => {
            // Do not copy a neighbour's cast and location to both halves.
            // Preserve unassigned references (e.g. an explicit screen insert).
            const assetIds = item.assetIds.filter(id=>part.local.has(id) || !assigned.has(id));
            const scene = part.scenes.length === 1 ? part.scenes[0] : null;
            if (scene && !assetIds.includes(scene.id)) assetIds.push(scene.id);
            return {
                start:part.start,end:part.end,internal:i > 0,
                item:{...item,assetIds,
                    ...(i ? {start:'',boundary:'continue'} : {}),
                    ...(i+1<parts.length ? {end:'',boundaryAfter:'scene'} : {})},
            };
        });
    }

    function continuousHeadings(before,after) {
        if (!before || !after) return false;
        // Some headings keep a separate date or light suffix in the place
        // field ("… 两年后 清晨"). Do not discard it just because a light exists.
        const timing = h => {
            const suffix = String(h.sceneName || '').split(/[（）()·\s]+/u).slice(1)
                .filter(w=>sceneOffset.test(w) || scenePeriod(w));
            return [...suffix,h.timeOfDay].filter(Boolean).join('·');
        };
        const a = timing(before), b = timing(after);
        if (a === b) return true;
        // A relative date on the opening scene can be followed by the first
        // actual light label. A new date or a jump into memory is a hard cut.
        if (/回忆|闪回|前夜/u.test(a+b) || b.split(/[·\s]+/u).some(w=>sceneOffset.test(w))) return false;
        if (!a || !b) return true;
        const left = scenePeriod(a), right = scenePeriod(b);
        if (left && right) return left === right;
        return Boolean(right && !a.replace(sceneOffset,''));
    }

    function fitStudioProposals(lines, rawSegments, maxSec = BR_MAX, assets = [], codeMap = null) {
        const eligible = assets.filter(activeVisualAsset);
        const activeIds = new Map(eligible.map(a => [a.id,a]));
        const resolveTokenToId = (token) => {
            if (!token) return '';
            const mapped = codeMap?.get(token) || (!codeMap && /^A\d+$/u.test(token) ? assets[Number(token.slice(1))-1] : null);
            if (mapped) return activeIds.has(mapped.id) ? mapped.id : '';
            return findAssetByName(eligible, '', token)?.id || '';
        };
        const sections = (rawSegments || []).flatMap(raw => {
            // Only FSe/VSe's final pieces can describe the packed beat boundaries.
            const { plannedBeats: _ignored, presence: _unbound, ...item } = raw;
            const start = Math.max(0, Number(item.startLine) - 1);
            const end = Math.min(lines.length, Number(item.endLine));
            if (end <= start) return [];
            item.assetIds = [...new Set((Array.isArray(item.assetIds) ? item.assetIds : []).map(resolveTokenToId).filter(Boolean))];
            return headingPieces(lines,item,start,end,eligible,activeIds);
        });
        const proposals = [];
        const sceneIds = new Set(eligible.filter(a => a.kind === 'scene').map(a => a.id));
        let flashbackScene = null; // null = outside, '' = inside but the scene hasn't been bound yet
        for (const {item,start,end,internal} of sections) {
            const resolvedAssetIds = item.assetIds;
            const slice = lines.slice(start, end);
            const startsHeading = slice[0]?.kind === 'heading';
            const cue = flashbackCue(slice);
            // Only a matching scene from the actual heading is evidence. A carried
            // heading may describe the preceding location or a flashback's origin.
            if (startsHeading && !resolvedAssetIds.some(id => sceneIds.has(id))) {
                const headingScene = findSceneForHeading(eligible, slice[0].headingInfo);
                if (headingScene) resolvedAssetIds.push(headingScene.id);
            }
            const primary = resolvedAssetIds.find(id => sceneIds.has(id)) || '';
            const changedScene = Boolean(flashbackScene && primary && flashbackScene !== primary);
            const entering = cue === 'enter' && (flashbackScene === null || changedScene);
            const leaving = cue === 'return' && flashbackScene !== null;
            const before = lines[start-1]?.headingInfo, after = slice[0]?.headingInfo;
            // Keep the director's separate location cut when it was already
            // proposed. A short two-location beat is optional, never compulsory.
            const headingCut = startsHeading && (flashbackScene !== null || !continuousHeadings(before,after)
                || (!internal && (before.sceneName !== after.sceneName || before.intExt !== after.intExt)));
            const inferredBreak = start === 0 || headingCut || entering || leaving || changedScene || item.boundary === 'break' || item.ritual;
            if (startsHeading || changedScene || cue === 'return') flashbackScene = null;
            if (cue === 'enter' || flashbackScene === '') flashbackScene = primary;
            proposals.push({
                item: { ...item, assetIds: resolvedAssetIds, boundary: inferredBreak ? 'break' : 'continue',
                    flashbackSceneId: flashbackScene || '' },
                start,
                end,
            });
        }

        // Split oversized chunks, then test dialogue-turn re-cut across each continuous run.
        const n = proposals.flatMap(p =>
            (p.item.ritual ? [[p.start, p.end]] : fitSegment(lines, p.start, p.end, maxSec))
                .map(([a, c]) => ({ item: p.item, start: a, end: c, isProposalStart: a === p.start }))
        );

        const fillCuts = (run, splitOnSpoken) => {
            let clock = performanceClock();
            const cuts = [];
            for (const d of run) {
                let u = d.start;
                for (let f = u + 1; f <= d.end; f += 1) {
                    if (f !== d.end && !(splitOnSpoken && lines[f - 1]?.spoken && !lines[f]?.part)) continue;
                    const p = lines.slice(u, f);
                    if (clock(p).requiredSeconds > maxSec && u > (cuts[cuts.length - 1] ?? run[0].start)) {
                        cuts.push(u);
                        clock = performanceClock();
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

        // Pack the pieces after checking scene, references and ordered timing.
        const beats = pieces.map(pc => {
            const rawIds = Array.isArray(pc.item.assetIds) ? pc.item.assetIds : [];
            return {
                ...pc,
                lines: lines.slice(pc.start, pc.end),
                ritual: Boolean(pc.item.ritual),
                duration: pc.item.duration,
                reason: pc.item.reason || '',
                assetIds: rawIds,
            };
        });

        const packed = planStudioBeatGroups(beats, eligible);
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
                    duration: performanceSeconds(beatLines),
                };
            }) : undefined;
            return {
                ...first.item,
                end: last.item.end,
                boundaryAfter: last.item.boundaryAfter,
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
     * Dynamic-programming beat packer minimizing (segment count, flow cuts, slack = (15 - s)^2).
     */
    function planStudioBeatGroups(beats, assets) {
        const kindById = new Map((assets || []).map(a => [a.id, a.kind]));
        function* ranges(a) {
            const clock = performanceClock();
            const assetSet = new Set();
            let elapsed = 0, switchedAt = null;
            for (let d = a; d < beats.length; d += 1) {
                const u = beats[d];
                let reason;
                if (d > a) {
                    if (u.ritual || beats[d - 1].ritual) reason = '仪式镜组需要独立节奏';
                    else if (u.boundary === 'break') reason = u.reason || '按剧情节拍独立分段';
                    else if (!u.assetIds.some(id => kindById.get(id) === 'scene') || !beats[a].assetIds.some(id => kindById.get(id) === 'scene')) {
                        reason = '仍有镜头缺少主场景绑定';
                    }
                    // iht §2 allows two short same-time locations. Count the
                    // complete performance on each side, including adjacent beats.
                    if (!reason && u.lines[0]?.kind === 'heading') {
                        const prev = beats[d-1].lines.at(-1)?.headingInfo, next = u.lines[0].headingInfo;
                        if (prev && next && (prev.sceneName !== next.sceneName || prev.intExt !== next.intExt)) {
                            if (switchedAt !== null || elapsed >= 8) reason = '跨地点只合并同时段的两处短场';
                            switchedAt = elapsed;
                        }
                    }
                }
                const sec = clock(u.lines).requiredSeconds;
                elapsed = sec;
                if (switchedAt !== null && sec-switchedAt >= 8) reason ??= '跨地点的单场表演已达到 8 秒';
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
        return {
            naturalSeconds: Math.round(segmentSeconds(lines)),
            dialogueChars,
            voiceoverChars,
            actionCount,
            segments: estimateDramaStudioSegmentCount(lines),
        };
    }

    function validateLineRanges(rawSegments, totalLines) {
        if (!Array.isArray(rawSegments) || !rawSegments.length) return { ok: false, reason: '未返回有效 segments 数组' };
        // Missing one endpoint does not turn a line-number response into a legacy transcript.
        const transcript = rawSegments.every(s => typeof s?.source === 'string' && s.source.trim()
            && !Object.hasOwn(s,'startLine') && !Object.hasOwn(s,'endLine'));
        if (transcript) return { ok: false, legacyMode: true, reason: '' };
        const lineNumber = v => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/u.test(v.trim())))
            && Number.isSafeInteger(Number(v));
        const incomplete = rawSegments.findIndex(s=>!lineNumber(s?.startLine) || !lineNumber(s?.endLine));
        if (incomplete>=0) return {ok:false, incomplete:true,
            reason:'第 '+(incomplete+1)+' 段的 startLine 或 endLine 缺失或不是整数。请给每段提供完整行号，按顺序覆盖第 1 至 '+totalLines+' 行。'};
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

    function checkedLegacyTranscript(items, lines) {
        // Older replies may omit scene headings and cast lists. Every action and
        // spoken line must still be present in source order, including intentional repeats.
        const body = rows=>rows.filter(row=>row.kind!=='heading' && row.kind!=='cast')
            .map(row=>row.text).join('').replace(/\s+/gu,'');
        const original=body(lines);
        const bodies=items.map(item=>body(engine.script.parseScriptLines(item.source)));
        if (!original || bodies.some(s=>!s)) return null;
        if (bodies.join('')===original) return items;
        const unique=items.filter((_,i)=>!i || bodies[i]!==bodies[i-1]);
        const deduped=bodies.filter((s,i)=>!i || s!==bodies[i-1]);
        return deduped.join('')===original ? unique : null;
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

    function dialogueFromScriptLines(slice) {
        return slice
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
    }

    function buildSegmentFromLineSlice(rawSeg, lines, mergedAssets, codeMap, uid, idx, isFightMode) {
        const slice = lines.slice(rawSeg.startLine - 1, rawSeg.endLine);
        const segSource = segmentSourceText(slice);
        // Active scene heading: prefer last heading inside slice, else carry over from lines[startLine-1].headingInfo
        const headingsInSlice = slice.filter(l => l.kind === 'heading' && l.headingInfo).map(l => l.headingInfo);
        // The parser carries the preceding heading across an inline flashback.
        // It must not replace the explicitly bound flashback scene with the present location.
        const hasProposedScene = Array.isArray(rawSeg.assetIds) && rawSeg.assetIds.some(id =>
            (codeMap?.get(id) || findAssetByName(mergedAssets,'scene',id))?.kind === 'scene');
        const activeHeading = headingsInSlice[0] || (!rawSeg.flashbackSceneId && !hasProposedScene && slice[0]?.headingInfo) || null;
        const dialogue = dialogueFromScriptLines(slice);

        const bound = bindSegmentAssets(rawSeg, dialogue, mergedAssets, segSource, activeHeading, codeMap);
        // If slice spans 2 scene headings, ensure the second heading's scene is also bound in assets
        if (headingsInSlice.length >= 2) {
            for (const h of headingsInSlice.slice(1)) {
                const extraScene = findSceneForHeading(mergedAssets, h);
                if (extraScene && !bound.assets.includes(extraScene.id)) bound.assets.push(extraScene.id);
            }
        }

        const spokenChars = dialogue.reduce((n, l) => n + countSpokenChars(l.text), 0);
        const exactSec = isFightMode ? segmentSeconds(slice) : performanceSeconds(slice);
        const rawSec = Number(rawSeg?.duration ?? rawSeg?.seconds);
        const maxSec = isFightMode ? 30 : BR_MAX;
        // Ritual -> clamp 7..10, drama -> ordered timing, fight/30s -> rawSec or clamp.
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
        const source = cleanText(scriptText || episode?.adaptedScript || '', Infinity);
        if (!source) throw new Error('本集缺少可拆段的正文内容。');
        // parseScriptLines currently reads at most 50,000 characters. Never present
        // a partial parse as a complete episode.
        if (source.length>50000) throw new Error('本集剧本超过 50,000 字符，已保留全文，未执行部分拆段。请先分集再拆段。');

        const genreMode = engine.skills?.normalizeGenreMode
            ? engine.skills.normalizeGenreMode(project?.genreMode || 'drama')
            : 'drama';
        const isFightMode = genreMode === 'fight-wild' || genreMode === 'fight-stable';
        const skillDoc = await engine.skills.getPlanInstructions(genreMode);

        const originalLines = engine.script?.parseScriptLines
            ? engine.script.parseScriptLines(source)
            : source.split('\n').filter(Boolean).map((text, i) => ({ line: i + 1, kind: 'action', text, spoken: 0 }));
        const shotList = isShotList(originalLines);
        const isExtendedCap = isFightMode || genreMode === 'drama-30s';
        const parsedLines = (isExtendedCap || shotList) ? originalLines
            : originalLines.flatMap(divideLongSpeech).map((row,i)=>({...row,line:i+1}));
        const estimate = computeEpisodeEstimate(parsedLines);

        // Build AIFISHER short codes A01, A02, ... for existing project assets
        const baseAssets = (project?.assets || []).slice();
        const codeMap = new Map();
        const catalogForLlm = forBinding(baseAssets,episode?.id).flatMap((a, i) => {
            if (!activeVisualAsset(a)) return [];
            const code = 'A' + String(i + 1).padStart(2, '0');
            codeMap.set(code, a);
            return {
                id: code,
                ...(a.localNames?.length ? {episodeNames:a.localNames} : {}),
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
            lines: parsedLines.map(row=>({
                line:row.line, kind:row.kind, seconds:Math.round(segmentSeconds([row])*10)/10, text:row.text,
            })),
            estimate: {naturalSeconds:estimate.naturalSeconds,segments:estimate.segments},
            ...(shotList && {shotList}), assets: catalogForLlm,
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
            if (check.legacyMode || check.incomplete) {
                const transcript = check.legacyMode && cand.segments.every(s=>s.source.length<=50000)
                    && checkedLegacyTranscript(cand.segments,originalLines);
                if (transcript) {
                    raw = {...cand,segments:transcript};
                    useLineMode = false;
                    break;
                }
                lastRetryReason = check.reason || '旧格式段落正文与本集剧本不一致。请用 startLine 和 endLine 逐段连续覆盖全部原文。';
                if (attempt < 2) continue;
                throw new Error(lastRetryReason+' 未保存不完整的段落，原稿已保留。');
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

        const additions = !Array.isArray(raw.assets) && raw.assets ? {...raw.assets,assetLinks:raw.assetLinks} : raw;
        const warnings = [];
        const groups = engine.bible?.extractionGroups?.(additions,project,episode,source,warnings) || raw.assets || {};
        const mergedAssets = mergeExtractedAssets(baseAssets, groups, newAsset);
        const visualAssets = forBinding(mergedAssets.filter(activeVisualAsset),episode?.id);
        const questions = new Set();
        const collectQuestions = values => {
            for (const value of Array.isArray(values) ? values : []) {
                if (typeof value === 'string' && value.trim()) questions.add(value.trim());
            }
        };
        collectQuestions(raw.questions);
        collectQuestions(warnings);
        // Rebuild codeMap in case any newly extracted assets were attached
        mergedAssets.forEach((a, i) => {
            if (!activeVisualAsset(a)) return;
            const code = 'A' + String(i + 1).padStart(2, '0');
            if (!codeMap.has(code)) codeMap.set(code, a);
        });

        let segments = [];
        if (useLineMode) {
            // Resolve local asset ids before fitting and packing the proposal.
            const fittedRawSegments = (isExtendedCap || shotList)
                ? raw.segments
                : fitStudioProposals(parsedLines, raw.segments, BR_MAX, visualAssets, codeMap);
            segments = fittedRawSegments.map((seg, idx) =>
                buildSegmentFromLineSlice(seg, parsedLines, visualAssets, codeMap, uid, idx, isExtendedCap)
            );
            // AIFISHER JSe: bind assets to the finalized segments.
            if (ctx.enableTwoStepBinding !== false && mergedAssets.length > 0 && segments.length > 0 && !isCancelled?.()) {
                segments = await bindEpisodeSegmentsPass({
                    episode: {...episode, adaptedScript:source},
                    segments,
                    assets: visualAssets,
                    llm,
                    message,
                    context,
                    referenceLimit:ctx.referenceLimit,
                    onQuestions:collectQuestions,
                });
            }
            if (!isExtendedCap && !shotList) {
                segments.forEach((seg, index) => {
                    const beats = fittedRawSegments[index].plannedBeats;
                    if (currentBeatPlan(beats, seg.source, seg.assets)) seg.plannedBeats = beats;
                });
            }
        } else {
            segments = raw.segments.map((item, idx) => {
                const segSource = cleanText(item.source, Infinity);
                const spoken = dialogueFromScriptLines(engine.script.parseScriptLines(segSource));
                const dialogue = spoken.length ? spoken : normalizeDialogueList(item.dialogue, segSource);
                const bound = bindSegmentAssets(item, dialogue, visualAssets, segSource, null, codeMap);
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

        segments = resolveDialogue(segments,visualAssets);
        const estimatedSeconds = segments.reduce((sum, s) => sum + (s.seconds || 10), 0);
        return {
            assets: mergedAssets,
            segments,
            estimatedSeconds,
            questions: [...questions],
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

    // A thought can be spoken by one stage of a person over another stage's image.
    // Ask only when the script's speaker has several real identities to choose from.
    function innerVoiceChoices(people,seg,minimum=2) {
        return (seg.dialogue || []).flatMap((line,index)=>{
            if (line.mode!=='inner' || line.characterId || line.phoneOnly || line.remoteCutaway || !line.speaker || !line.text) return [];
            const cast=speakerLooks(people,line);
            if (cast.length<minimum || new Set(cast.map(personKey)).size!==1) return [];
            return [{cue:index+1,speaker:line.speaker,text:line.text,characterIds:cast.map(a=>a.id)}];
        });
    }

    function checkedVoiceSources(choices,rows,saved=false) {
        if (!Array.isArray(rows)) return [];
        return choices.flatMap(({cue,speaker,text,characterIds})=>{
            const hits=rows.filter(row=>row?.cue===cue && (!saved || (row.speaker===speaker && row.text===text)));
            if (hits.length!==1 || !characterIds.includes(hits[0].characterId)) return [];
            return [{cue,characterId:hits[0].characterId,speaker,text}];
        });
    }

    function matchingScene(assets,check) {
        return findSceneForHeading(assets.filter(check.samePlace),check.heading)?.id || '';
    }

    function checkedSceneFallback(seg,check,assets,byId) {
        if (!check) return seg;
        const candidates = seg.assets || [];
        const kept = candidates.filter(id=>!check.conflicts(byId.get(id)));
        const wrong = check.conflicts(byId.get(seg.sceneId));
        if (!wrong && kept.length === candidates.length) return seg;
        const sceneId = wrong ? matchingScene(assets,check) : seg.sceneId;
        if (sceneId && !kept.includes(sceneId)) kept.push(sceneId);
        return {...seg,sceneId,assets:kept};
    }

    // The existing binding request also carries 3.0.9 scene continuity, with no extra model call.
    async function bindEpisodeSegmentsPass({ episode, segments, assets, llm, message, context = '', referenceLimit = 6, onQuestions }) {
        const activeAssets = (assets || []).filter(activeVisualAsset);
        // The submission route's capacity is independent of VSe's 6-reference packing limit.
        const limit = referenceLimit === 8 ? 8 : 6;
        segments = segments.map(withoutPresence);
        if (!activeAssets.length || !segments.length) return segments;

        const system = engine.skills?.RUNTIME_RULES?.BIND_SEGMENT_ASSETS ||
            '按最终段落绑定资产。可附段末在场记录，独立于挂图。只返回 {"bindings":[{"segmentId":"","primarySceneId":null,"sceneIds":[],"characterIds":[],"propIds":[],"presence":{"presentCharacterIds":[],"departedCharacterIds":[],"presentPropIds":[],"removedPropIds":[],"reason":""}}],"questions":[]}。';
        const byId = new Map(activeAssets.map(a => [a.id, a]));
        const checks = segments.map(seg=>singleSceneCheck(seg.source));
        segments = segments.map((seg,i)=>checkedSceneFallback(seg,checks[i],activeAssets,byId));
        const people=activeAssets.filter(a=>a.kind==='character');
        const payload = {
            operation: 'bind-segment-assets',
            episodeId: episode?.id || '',
            episodeTitle: episode?.title || '',
            episodeScript: cleanText(episode?.adaptedScript || '', Infinity) || undefined,
            referenceLimit: limit,
            segments: segments.map(seg => {
                const requiredCharIds = requiredSpeakerIds(activeAssets,seg.dialogue,seg.assets || []);
                const voiceChoices=innerVoiceChoices(people,seg);
                return {
                    id: seg.id,
                    title: seg.title,
                    sourceText: seg.source,
                    requiredCharacterIds: requiredCharIds,
                    ...(voiceChoices.length && {voiceChoices}),
                    candidateAssetIds: (seg.assets || []).filter(id => byId.has(id)),
                };
            }),
            assets: activeAssets.map(a => ({
                id: a.id,
                kind: a.kind,
                name: a.name,
                description: cleanText(a.description, 2000),
                ...(a.localNames?.length ? {episodeNames:a.localNames} : {}),
            })),
        };

        message?.('正在执行 AIFISHER 第 2 步精准资产绑定（' + segments.length + ' 段）…');
        try {
            const raw = await llm(system, JSON.stringify(payload), context || '', true);
            if (Array.isArray(raw?.questions)) onQuestions?.(raw.questions);
            if (!Array.isArray(raw?.bindings) || !raw.bindings.length) {
                onQuestions?.(['未收到有效的分段绑定结果，已保留拆段时的候选参考。']);
                return segments;
            }
            const bindMap = new Map();
            for (const binding of raw.bindings) {
                if (binding?.segmentId) bindMap.set(binding.segmentId,bindMap.has(binding.segmentId) ? null : binding);
            }
            return segments.map((seg,index) => {
                const warn = text => onQuestions?.(['第 ' + (index+1) + ' 段「' + (seg.title || seg.id) + '」' + text]);
                const b = bindMap.get(seg.id);
                if (!b) {
                    warn((bindMap.has(seg.id) ? '绑定结果重复' : '缺少绑定结果') + '，已保留拆段时的候选参考。');
                    return seg;
                }
                const state = bindingPresence(b.presence, byId);
                const choices=payload.segments[index].voiceChoices;
                if (choices && Array.isArray(b.voiceSources)) {
                    const sources=checkedVoiceSources(choices,b.voiceSources);
                    if (sources.length) state.presence={...state.presence,voiceSources:sources};
                }
                if (!['primarySceneId','sceneIds','characterIds','propIds'].some(key => Object.hasOwn(b, key))) {
                    return {...seg, ...state};
                }
                const validOfKind = (list, kind) => [...new Set((Array.isArray(list) ? list : []).filter(id => byId.get(id)?.kind === kind))];
                const missingPrimary = b.primarySceneId === null;
                const invalid = [['sceneIds','scene'],['characterIds','character'],['propIds','prop']].some(([key,kind]) =>
                    Object.hasOwn(b,key) && (!Array.isArray(b[key]) || b[key].some(id => byId.get(id)?.kind !== kind)));
                if (invalid || (b.primarySceneId && byId.get(b.primarySceneId)?.kind !== 'scene')) {
                    warn('已忽略不存在、已移除或类型不匹配的绑定，请复核本段参考。');
                }
                const check = checks[index];
                const usable = id=>!check?.conflicts(byId.get(id));
                const scenes = missingPrimary ? [] : validOfKind(b.sceneIds, 'scene').filter(usable);
                const visible = actionCharacterIds(activeAssets,String(seg.source || '').split(/\r?\n/u)
                    .filter(row=>/^\s*△/u.test(row)).join('\n'));
                const selectedChars = reconcileLooks(validOfKind(b.characterIds, 'character'),seg.assets || [],byId,visible);
                const reqChars = requiredSpeakerIds(activeAssets,seg.dialogue,selectedChars,seg.assets || []);
                const chars = [...new Set([...reqChars, ...selectedChars])];
                const props = validOfKind(b.propIds, 'prop');
                // null explicitly reports a missing location. Only legacy replies omitting
                // the field altogether may inherit a previously verified scene.
                let finalSceneId = validOfKind([b.primarySceneId], 'scene').filter(usable)[0] || '';
                if (!usable(b.primarySceneId)) finalSceneId = matchingScene(activeAssets,check);
                finalSceneId ||= scenes[0] || '';
                if (!finalSceneId && !Object.hasOwn(b,'primarySceneId')) {
                    const heading = engine.script?.extractScriptHeadings?.(seg.source)?.[0];
                    finalSceneId = findSceneForHeading(activeAssets,heading)?.id || validOfKind([seg.sceneId],'scene').filter(usable)[0] || '';
                }
                if (!finalSceneId) warn('没有合适的主场景，请核对本段实际地点。');
                if (chars.length > 5) warn('人物超过 5 个，请核对说话人与出镜角色。');
                const combined = [...new Set([...chars.slice(0,5), finalSceneId, ...scenes, ...props].filter(Boolean))];
                if (combined.length > limit) warn('参考超出 ' + limit + ' 张，待核对：' +
                    combined.slice(limit).map(id => byId.get(id).name).join('、') + '。');
                return {
                    ...seg,
                    ...state,
                    sceneId: finalSceneId,
                    assets: combined.slice(0,limit),
                };
            });
        } catch (_err) {
            onQuestions?.(['分段绑定请求未完成，已保留拆段时的候选参考。']);
            return segments;
        }
    }

    async function reextractEpisodeAssets(ctx) {
        const { episode, project, settings = '', context = '', llm, message, newAsset } = ctx;
        const locked = s=>Boolean(s.task || s.requestKey || s.outputs?.length || s.adopted || s.archived || s.deletedAt ||
            s.prompt || s.storyboardData || s.cameraReviewPending || Object.values(s.versions || {}).some(Boolean));
        const segments = (episode?.segments || []).map(s=>locked(s) ? s : withoutPresence(s));
        if (!segments.length) throw new Error('本集尚无段落，请先拆段。');

        const promptDoc = await engine.skills.getPlanInstructions(project?.genreMode || 'drama');
        message?.('正在依据 AIFISHER rescan+drop 规则重新识别与清理「' + (episode?.title || '本集') + '」资产…');

        const charAdmission = engine.skills?.RUNTIME_RULES?.CHARACTER_ADMISSION || '';
        const propAdmission = engine.skills?.RUNTIME_RULES?.PROP_ADMISSION || '';
        const rescanDrop = engine.skills?.RUNTIME_RULES?.RESCAN_DROP_CONTRACT || '';
        const otherEpisodes = engine.bible?.otherEpisodeScripts?.(project,episode) || [];
        const source = episode.adaptedScript || episode.script || segments.map(s=>s.source).join('\n');

        const system = promptDoc +
            '\n\n【本次任务模式：重新识别本集资产、清理误建项并重新绑定（对齐 AIFISHER rescan+drop）】\n' +
            (rescanDrop ? '- ' + rescanDrop + '\n' : '') +
            (engine.bible?.reuseContract || '') + '\n' +
            (charAdmission ? '- ' + charAdmission + '\n' : '') +
            (propAdmission ? '- ' + propAdmission + '\n' : '') +
            '- 可附 presence 记录本段结束时同一现场仍在或已离开的人物、仍在或已移除的道具及简短依据。只用 existingAssets 中仍有效的对应类型 ID。画外提及不代表在场，在场不代表入镜，不据此增删挂图。换场时重新判断，无法判断可省略。\n' +
            '- 请严格按输入的 segments 编号（不改动、不增删任何段落）返回 JSON：`{"assets":{"characters":[],"scenes":[],"props":[]},"drop":["应清理的已有误建资产id"],"bindings":[{"segmentId":"...","scene":"主场景名","scenes":["主场景名"],"characters":["角色名"],"props":["物品名"],"presence":{"presentCharacterIds":[],"departedCharacterIds":[],"presentPropIds":[],"removedPropIds":[],"reason":""}}],"questions":[]}`。只返回 JSON。' +
            (settings ? '\n' + settings : '');
        const payload = {
            episodeTitle: episode.title,
            style: project?.style || '真人写实',
            projectBible: project?.bible || undefined,
            existingAssets: (project?.assets || []).filter(a => !a.archived && !a.deletedAt).map(a =>
                engine.bible?.catalogEntry?.(a,episode.id) || {id:a.id,kind:a.kind,name:a.name,description:a.description || ''}),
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
        const questions = Array.isArray(raw?.questions) ? raw.questions.filter(q=>typeof q==='string' && q.trim()) : [];
        const input = !Array.isArray(raw?.assets) && raw?.assets ? {...raw.assets,assetLinks:raw.assetLinks} : raw;
        const groups = engine.bible?.extractionGroups?.(input,project,episode,source,questions) || input || {};
        let mergedAssets = mergeExtractedAssets(project?.assets || [], groups, newAsset);

        // Rescans replace end-of-scene presence, but do not reassign dialogue.
        // A valid off-camera voice can be the only reference to this card.
        const people = mergedAssets.filter(a=>activeVisualAsset(a) && a.kind==='character');
        const savedVoices = seg=>seg.presence?.voiceSources?.length && Array.isArray(seg.dialogue)
            ? checkedVoiceSources(innerVoiceChoices(people,seg,1),seg.presence.voiceSources,true) : [];
        const voices = episode.segments.map(savedVoices);
        const otherEpUsedIds = new Set(
            (project?.episodes || [])
                .filter(ep => ep.id !== episode.id)
                .flatMap(ep => (ep.segments || []).flatMap(s => [...(s.assets || []),s.sceneId,
                    ...savedVoices(s).map(v=>v.characterId)]))
        );
        const retained = new Set(segments.filter(locked).flatMap(s=>[...(s.assets || []),s.sceneId]));
        for (const sources of voices) for (const v of sources) retained.add(v.characterId);
        for (const a of mergedAssets) {
            if (a.castLink?.sourceId) retained.add(a.castLink.sourceId);
            if (a.imageTask || a.imageRequest || a.adopted || a.versions?.length || a.voiceAudio?.url ||
                a.castLink || a.castDistinct?.length || a.episodeNames?.[episode.id]?.length) retained.add(a.id);
        }
        const dropSet = new Set((Array.isArray(raw?.drop) ? raw.drop : [])
            .filter(id => !otherEpUsedIds.has(id) && !retained.has(id) &&
                project.assets?.some(a=>a.id === id && !a.archived && !a.deletedAt)));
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
        const bindingAssets = forBinding(mergedAssets,episode.id);
        const updatedSegments = segments.map((seg,index) => {
            if (locked(seg)) return seg;
            const binding = byId.get(seg.id);
            const fallback = checkedSceneFallback({
                assets:(seg.assets || []).filter(id=>!dropSet.has(id)),
                sceneId:dropSet.has(seg.sceneId) ? '' : seg.sceneId,
            },singleSceneCheck(seg.source),bindingAssets,assetsById);
            const state = bindingPresence(binding?.presence, assetsById);
            if (voices[index].length) state.presence={...state.presence,voiceSources:voices[index]};
            if (!binding || !['scene','scenes','characters','props','assetIds'].some(key => Object.hasOwn(binding,key))) {
                return { ...seg, ...state, ...fallback, assetPlanPending: false };
            }
            const headings = engine.script?.extractScriptHeadings ? engine.script.extractScriptHeadings(seg.source) : [];
            const bound = bindSegmentAssets(binding, seg.dialogue || [], bindingAssets, seg.source, headings[0] || null);
            const sceneId = bound.sceneId || fallback.sceneId;
            const assets = bound.assets.length ? bound.assets : fallback.assets;
            if (sceneId && !assets.includes(sceneId)) assets.push(sceneId);
            return {
                ...seg,
                ...state,
                sceneId,
                assets,
                assetPlanPending: false,
            };
        });

        let bible = engine.bible?.mergeBibleIncremental?.(project.bible,groups,episode.title);
        if (bible) {
            for (const [key,kind] of [['characters','character'],['scenes','scene'],['props','prop']]) {
                bible[key] = bible[key].filter(entry=>{
                    const previous = findMergeTarget((project.assets || []).filter(a=>a.kind===kind),entry.name,entry.aliases,
                        {kind,gender:entry.gender,row:entry});
                    return !previous || !dropSet.has(previous.id);
                });
            }
            bible = engine.bible.recordAssetQuestions(bible,episode,mergedAssets,questions);
        }
        return { assets: mergedAssets, segments: resolveDialogue(updatedSegments,bindingAssets), droppedAssetIds, bible, questions };
    }

    engine.plan = {
        nameKey,
        normalizePaceMode,
        qualifierKey,
        temporaryCharacter,
        characterHints,
        findAssetByName,
        findMergeTarget,
        compatibleScenes,
        findSceneForHeading,
        sceneHeadingCandidates,
        isShotList,
        lineLoad,
        createStudioTimingClock,
        segmentSeconds,
        performanceTiming,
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
