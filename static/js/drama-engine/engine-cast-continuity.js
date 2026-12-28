// Track a change of name without renaming a previous episode or generating a new portrait.
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine ||= {};
    const word = value => String(value || '').normalize('NFKC').replace(/[\s“”"'「」『』，。！、？…,.!?：:]/gu,'').toLowerCase();
    const escape = value => String(value).replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&');
    const temporary = name => {
        const value = word(name);
        return Boolean(value && (engine.skills?.isGenericRoleAlias?.(value) ||
            /(?:少女|少年|男孩|女孩|男生|女生|小孩|孩子|男童|女童|青年|男子|女子|男人|女人|老人|姑娘|大叔|阿姨|黑衣人|神秘人|陌生人|蒙面人|无名氏|路人|护士|医生|司机|店员|保安|服务员|警察|老板|女孩儿|小朋友|小伙子|少年郎|老者)(?:[甲乙丙丁一二三四五\dABab]|\([^)]+\))?$/u.test(value)));
    };
    const names = a => [...new Set([a.name,...(a.aliases || []),...(a.identityHints || [])].filter(n=>typeof n==='string' && n.trim()))];
    const gender = a => {
        const g = String(a.gender || '');
        return /女|^female$/iu.test(g) ? 'f' : /男|^male$/iu.test(g) ? 'm' :
            /少女|女子|女孩|姑娘|女生|女人/u.test(a.name) ? 'f' :
            /少年|男子|男孩|男生|男人/u.test(a.name) ? 'm' : '';
    };
    const isCast = a => a?.kind === 'character' && !a.archived && !a.deletedAt && a.entityType !== 'voice_only' && a.visualType !== 'non_human_icon';
    const used = ep => new Set((ep.segments || []).flatMap(s=>s.archived || s.deletedAt ? [] : s.assets || []));
    const inFlight = a => Boolean(a?.imageTask || a?.imageRequest);
    const selected = a => (a?.versions || []).find(v=>v.id && v.id === a.adopted);
    const picture = a => {
        if (a?.referenceMode==='text') return null;
        const v = selected(a);
        return v && !v.identityIssue && /^\/(?:assets|output|api\/storage-files)\//u.test(v.url) && !v.url.includes('\\') ? v : null;
    };
    const alternative = a => Boolean(a.appearanceEvidence || a.lookReason || a.stageLook ||
        (!temporary(a.name) && engine.plan?.qualifierKey?.(a.name)) ||
        /(?:造型|换装|幼年|童年|少年时期|老年|易容|变装|伪装|婚服|穿越后|年后)/u.test(a.name));
    const asksName = text=>/(?:你|您)(?:是叫|叫什么|的名字|贵姓|怎么称呼)/u.test(word(text));
    const nameAnswer = name=>new RegExp('^(?:我叫|我的名字是|我就是|我名叫)?'+escape(word(name))+'$','u');
    const sharedName = (a,b)=>names(a).some(n=>names(b).some(s=>word(s)===word(n)));
    function sharedPlace(source,target) {
        return names(source).some(n=>{
            if (!n.endsWith(source.name)) return false;
            const place = word(n.slice(0,-source.name.length).replace(/(?:里的|中的|内的|旁的|的)$/u,''));
            return place.length>=2 && word(target.description).includes(place);
        });
    }

    // The first scene can span several future segments. Read real script lines
    // before any segment ids exist. Never manufacture bindings for this check.
    function openingExchange(ep) {
        const text = ep.adaptedScript || ep.script;
        if (!text || !engine.script?.parseScriptLines || !asksName(text)) return null;
        const rows = engine.script.parseScriptLines(text);
        const end = rows.findIndex((line,i)=>i>0 && line.kind==='heading');
        const opening = end<0 ? rows : rows.slice(0,end);
        const questions = opening.filter(line=>line.kind==='dialogue' && asksName(line.dialogueText));
        if (!questions.length) return ()=>false;
        const question = questions[0], i = opening.indexOf(question), answer = opening[i+1];
        const cast = opening.filter(line=>line.kind==='cast').flatMap(line=>
            line.text.normalize('NFKC').split(/[:、,\s]+/u).slice(1).filter(Boolean));
        const speakers = new Set([...cast,...opening.filter(line=>line.kind==='dialogue').map(line=>line.speaker)]);
        const action = opening.slice(0,i).findLast(line=>line.kind==='action');
        const answerLabel = answer?.text.normalize('NFKC').split(':')[0].trim();
        return (source,target)=>{
            if (questions.length!==1 || !action?.text.includes(source.name) || !question.speaker ||
                question.speaker===source.name || question.speaker===target.name ||
                answer?.kind!=='dialogue' || answer.speaker!==target.name || answerLabel!==answer.speaker ||
                action.text.includes(target.name) || !nameAnswer(target.name).test(word(answer.dialogueText))) return false;
            // A response by someone else, a third person in the cast or a
            // second unnamed participant makes the intended addressee uncertain.
            return speakers.size===2 && speakers.has(question.speaker) && speakers.has(target.name) &&
                !/闪回|闪切|回忆/u.test(action.text);
        };
    }

    function reveal(ep, earlier, target) {
        const role = escape(earlier.name), name = escape(target.name);
        // No match across a different sentence or a second speaker.
        const explicit = new RegExp(role+'[，,：: ]{0,2}(?:原来|其实|的)?(?:真名(?:是|叫|为)?|名叫|本名(?:叫|是|为)?|叫做|就是|原名为|名为|叫|[（(](?:原名|真名)?)[为叫是：: “「"]{0,3}'+name+'(?=$|[”」"），。！？、,!?\\s)；：:])','u');
        const intro = nameAnswer(target.name);
        const stated = new RegExp(role+'(?:说|回答|答道|自我介绍)?[：:，,\\s“「"]{1,4}(?:我叫|我的名字是|我名叫)'+name+'(?=$|[”」"），。！？、,!?\\s)；：:])','u');
        let direct = false, asked = false, mentioned = false, conflict = false;
        const raw = [ep.originalSource,ep.adaptedScript,ep.script].filter(x=>typeof x==='string');
        for (const seg of ep.segments || []) {
            if(seg.deletedAt || seg.archived) continue;
            let previous = null;
            const source = String(seg.source || '');
            raw.push(source);
            const here = source.includes(earlier.name) && !/闪回|闪切|回忆/u.test(source);
            if (here && seg.assets?.includes(target.id)) mentioned = true;
            for (const line of seg.dialogue || []) {
                const speaker = word(line.speaker);
                const answer = intro.test(word(line.text));
                if (speaker === word(earlier.name) && answer && /我叫|我的名字|我就是|我名叫/u.test(line.text)) direct = true;
                if ((line.characterId ? line.characterId === target.id : speaker === word(target.name)) && answer &&
                    asksName(previous?.text) && !previous.voiceover && !line.voiceover &&
                    here && seg.assets?.includes(target.id)) {
                    asked = true;
                    if (!previous.speaker || word(previous.speaker)===word(earlier.name) ||
                        word(previous.speaker)===word(target.name) || previous.characterId===earlier.id ||
                        previous.characterId===target.id) conflict = true;
                }
                previous = line;
            }
            if (seg.assets?.includes(target.id) && seg.assets.includes(earlier.id)) conflict = true;
        }
        const another = new RegExp('(?:另(?:外)?(?:一|两)?[个位名]?|其他|第二[个位名]?|两[个位名]|又一[个位名]?|并非|不是|不叫|不是那个)[^，。！？\\n]{0,5}'+role,'u');
        for (const text of raw) {
            if (explicit.test(text) || stated.test(text)) direct = true;
            if (another.test(text) || new RegExp(role+'(?:不是|并非|不是那个|并不是|和|与|看向|拉住)'+name+'|'+name+'(?:不是|并非|和|与|看向|拉住)'+role,'u').test(text)) conflict = true;
        }
        return {direct,asked,mentioned,conflict};
    }
    const locked = s => Boolean(s.task || s.requestKey || s.outputs?.length || s.adopted || s.archived || s.deletedAt);
    const distinct = (a,b) => Boolean(a.id && b.castDistinct?.includes(a.id) || b.id && a.castDistinct?.includes(b.id));
    function sameLook(a,b) {
        return !distinct(a,b) && !alternative(a) && !alternative(b) &&
            !a.castLink && !b.castLink && !a.storyEvidence && !b.storyEvidence &&
            !(gender(a) && gender(b) && gender(a) !== gender(b)) &&
            !(a.visualType && b.visualType && a.visualType !== b.visualType) &&
            !(a.resolvedName && a.resolvedName !== b.name) && !(b.resolvedName && b.resolvedName !== a.name);
    }

    // Use the existing reveal check before allocating cards. Only the current
    // episode can supply the missing relationship. A generic name never becomes
    // a synonym in the global catalogue.
    function canonicalGroups(groups, links, project, ep, warnings, verifiedScenes = []) {
        if (!ep?.id) return groups;
        const result = {};
        const exchange = openingExchange(ep);
        const index = project.episodes?.findIndex(e=>e.id===ep.id) ?? -1;
        const last = project.episodes?.[index-1]?.segments?.findLast(s=>!s.archived && !s.deletedAt);
        const headings = engine.script?.extractScriptHeadings?.(ep.adaptedScript) || [];
        const verifiedHeading = (h,id) => verifiedScenes.some(v=>v.assetId===id &&
            v.aliases.includes(h.fullLabel) && (!v.intExt || !h.intExt || v.intExt===h.intExt));
        const script = [ep.adaptedScript, ep.originalSource, ep.script,...(ep.segments || []).map(s=>s.source)].filter(Boolean);
        const rows = Array.isArray(links) ? links.filter(l=>l && typeof l.name==='string' && l.name.trim() &&
            typeof l.assetId==='string' && typeof l.evidence==='string' && l.evidence.trim() &&
            script.some(text=>text.includes(l.evidence)) && (l.evidence.includes(l.name) ||
                (l.kind==='scene' && verifiedScenes.some(v=>v.assetId===l.assetId && v.aliases.includes(l.name))))) : [];
        for (const [group,kind] of [['characters','character'],['scenes','scene'],['props','prop']]) {
            // Ignore internal state from model output. Only this pass may create
            // verified name mappings or assign an existing card's persistent id.
            const incoming = groups[group].filter(a=>typeof a?.name==='string' && a.name.trim()).map(a=>{
                const {assetId,resolvedName,episodeNames,localNames,...fields} = a;
                return {...fields,kind};
            });
            const existing = (project.assets || []).filter(a=>a.kind===kind && !a.archived && !a.deletedAt);
            const pool = existing.concat(incoming);
            const assignments = new Map();
            const candidates = new Map();
            const unlisted = new Map();
            // Full-catalogue replies often repeat a known card alongside its
            // newly revealed name. The echo is not a second identity candidate.
            // Preserve both inputs for the normal non-destructive metadata merge.
            const cast = kind==='character' ? pool.filter(a=>existing.includes(a) ||
                !existing.some(old=>old.name===a.name && sameLook(old,a) &&
                    !a.castDistinct?.length && !a.resolvedName)) : [];
            const roles = cast.filter(a=>temporary(a.name));
            const people = cast.filter(a=>!temporary(a.name));
            const verified = (role,person)=>{
                if (roles.filter(a=>a.name===role.name).length>1 || people.filter(a=>a.name===person.name).length>1) return false;
                if (role.id && existing.some(a=>a.castLink?.sourceId===role.id)) return false;
                const cue = reveal({...ep,segments:[]},role,person);
                if (cue.conflict) return false;
                if (cue.direct) return true;
                if (!existing.includes(role) || !last?.assets?.includes(role.id) || !exchange?.(role,person)) return false;
                const peers = roles.filter(a=>last.assets.includes(a.id) && exchange(a,person));
                return peers.length===1 && (sharedName(role,person) || sharedPlace(role,person) ||
                    last.source?.includes(role.name));
            };
            const suggest = (source,target) => {
                if (source === target || source.name === target.name || inFlight(source) || inFlight(target)) return;
                if (kind === 'character' && !sameLook(source,target)) return;
                if (kind === 'scene') {
                    const direct = headings.filter(h=>h.sceneName===source.name || h.fullLabel===source.name);
                    if (!target.aliases?.includes(source.name) && direct.some(h=>!verifiedHeading(h,target.id))) return;
                    const heading = direct[0];
                    if (!engine.plan.compatibleScenes({...source,timeOfDay:source.timeOfDay || heading?.timeOfDay,
                        intExt:source.intExt || heading?.intExt},target)) return;
                }
                if (!candidates.has(source)) candidates.set(source,new Set());
                candidates.get(source).add(target);
            };
            for (const link of rows.filter(l=>l.kind===kind)) {
                // An echoed card is not a second persistent scene ID.
                const catalogue = kind==='scene' && existing.some(a=>a.id===link.assetId) ? existing : pool;
                const targets = catalogue.filter(a=>a.id===link.assetId);
                if (targets.length !== 1) continue;
                // A verified heading can be cited by its short or full label.
                // Resolve the actual row before falling back to an unlisted alias.
                const heading = kind==='scene' && headings.find(h=>
                    (link.name===h.sceneName || link.name===h.fullLabel) &&
                    link.evidence.includes(h.raw) && verifiedHeading(h,link.assetId));
                const matches = a=>a.name===link.name || (heading && (a.name===heading.sceneName || a.name===heading.fullLabel));
                const sources = incoming.filter(matches);
                if (sources.length > 1 || existing.some(matches)) continue;
                if (heading && sources.length && !engine.plan.compatibleScenes(sources[0],{...heading,name:heading.fullLabel})) continue;
                const target = targets[0];
                if (!unlisted.has(link.name)) unlisted.set(link.name,{kind,name:link.name});
                const source = sources[0] || unlisted.get(link.name);
                if (kind==='character') {
                    if (temporary(source.name)===temporary(target.name)) continue;
                    const [role,named] = temporary(source.name) ? [source,target] : [target,source];
                    if (!link.evidence.includes(named.name) || !link.evidence.includes(role.name) || !verified(role,named)) continue;
                }
                suggest(source,target);
            }
            if (kind === 'character') {
                for (const role of roles) {
                    for (const person of people) {
                        if (existing.includes(role) && existing.includes(person)) continue;
                        if (!script.some(text=>text.includes(role.name) && text.includes(person.name))) continue;
                        if (!verified(role,person)) continue;
                        if (existing.includes(role)) suggest(person,role);
                        else suggest(role,person);
                    }
                }
            }
            for (const [source,options] of candidates) {
                if (options.size!==1) continue;
                const [target] = options;
                if (candidates.has(target)) continue;
                if (kind==='character' && temporary(target.name) &&
                    [...candidates].some(([other,set])=>other!==source && other.name!==source.name && set.has(target))) continue;
                assignments.set(source,target);
            }
            const keep = incoming.filter(row=>!assignments.has(row));
            for (const target of new Set(assignments.values())) {
                const extra = [...assignments].filter(([,t])=>t===target).map(([a])=>a.name);
                const entry = existing.includes(target) ? {kind,name:target.name,assetId:target.id,gender:target.gender,
                    visualType:target.visualType,timeOfDay:target.timeOfDay} : target;
                if (kind === 'character') {
                    entry.episodeNames = {...target.episodeNames,[ep.id]:[...new Set([...(target.episodeNames?.[ep.id] || []),...extra])]};
                    if (temporary(target.name)) entry.resolvedName = extra[0];
                    entry.identityHints = [...new Set([...(target.identityHints || []),...extra])];
                } else {
                    if (kind==='scene') {
                        for (const [view,owner] of assignments) {
                            if (owner===target) Object.assign(entry,engine.plan.sceneFacts(entry,view));
                        }
                    }
                    const confirmed = kind==='scene' && verifiedScenes.find(v=>v.assetId===target.id &&
                        headings.some(h=>v.aliases.includes(h.fullLabel) && (extra.includes(h.fullLabel) || extra.includes(h.sceneName))));
                    if (confirmed) {
                        entry.timeOfDay = confirmed.timeOfDay;
                        entry.intExt = confirmed.intExt;
                    }
                    entry.aliases = [...new Set([...(target.aliases || []),...extra])];
                }
                if (entry!==target) keep.push(entry);
            }
            if (assignments.size < candidates.size) warnings.push('有多个资产可能对应同一称呼，请核对「'+
                [...candidates.keys()].filter(a=>!assignments.has(a)).map(a=>a.name).join('、')+'」。');
            result[group] = keep;
        }
        return result;
    }

    function remapSegment(seg, mapping, assets) {
        if (!mapping?.size || locked(seg) || seg.prompt || seg.cameraReviewPending || seg.storyboardData) return seg;
        const byId = new Map(assets.map(a=>[a.id,a]));
        const replacements = new Map();
        for (const [id,nextId] of mapping) {
            const a = byId.get(id), b = byId.get(nextId);
            if (!a || !b || a.kind!==b.kind || a===b || b.archived || b.deletedAt ||
                seg.versions?.[id] || inFlight(a) || inFlight(b) || distinct(a,b)) continue;
            replacements.set(id,nextId);
        }
        if (!replacements.size) return seg;
        let changed = false;
        const replace = id => {
            if (!replacements.has(id)) return id;
            changed = true;
            return replacements.get(id);
        };
        const replaceList = ids=>[...new Set(ids.map(replace))];
        const next = {...seg,assets:replaceList(seg.assets || [])};
        if (seg.versions) {
            next.versions = {...seg.versions};
            for (const id of replacements.keys()) delete next.versions[id];
        }
        if (seg.sceneId) next.sceneId = replace(seg.sceneId);
        if (Array.isArray(seg.chenyuRefs)) next.chenyuRefs = replaceList(seg.chenyuRefs);
        if (seg.presence) {
            next.presence = {...seg.presence};
            for (const field of ['presentCharacterIds','departedCharacterIds','presentPropIds','removedPropIds']) {
                if (Array.isArray(seg.presence[field])) next.presence[field] = replaceList(seg.presence[field]);
            }
        }
        if (Array.isArray(seg.dialogue)) next.dialogue = seg.dialogue.map(line=>{
            const matches = !line.characterId && line.speaker ? assets.filter(a=>isCast(a) &&
                seg.assets?.includes(a.id) && a.name===line.speaker) : [];
            const id = line.characterId || (matches.length===1 ? matches[0].id : '');
            if (!replacements.has(id)) return line;
            const characterId = replace(id);
            return {...line,characterId,speaker:byId.get(characterId).name};
        });
        if (!changed) return seg;
        if (seg.plannedBeats) delete next.plannedBeats;
        return next;
    }

    // Old projects can predate identity tracking. Rebind only verified duplicates
    // in editable shots. Keep every original card, image and other episode intact.
    function reconcileEpisode(project,episodeId) {
        const unchanged = {project,changed:false};
        const ep = project.episodes.find(e=>e.id===episodeId);
        if (!ep?.segments?.length) return unchanged;
        const current = used(ep);
        const earlier = new Set(project.episodes.slice(0,project.episodes.indexOf(ep)).flatMap(e=>[...used(e)]));
        const assets = project.assets.filter(a=>!a.archived && !a.deletedAt && (current.has(a.id) || earlier.has(a.id)));
        const mappings = new Map();
        const movable = a => current.has(a.id) && !earlier.has(a.id) && !a.versions?.length && !a.adopted &&
            !a.voiceAudio?.url && !inFlight(a) && a.referenceMode!=='text' && !a.castLink;
        const people = assets.filter(isCast);
        for (const role of people.filter(a=>temporary(a.name))) {
            if (people.filter(a=>a.name===role.name).length!==1) continue;
            const candidates = people.filter(a=>{
                if (temporary(a.name) || !sameLook(role,a) || inFlight(a) ||
                    people.some(other=>other!==a && other.name===a.name) || !(current.has(role.id) || current.has(a.id))) return false;
                const cue = reveal(ep,role,a);
                return !cue.conflict && (cue.direct || role.resolvedName===a.name || a.episodeNames?.[ep.id]?.includes(role.name));
            });
            if (candidates.length!==1) continue;
            const [person] = candidates;
            if (movable(role)) mappings.set(role.id,person.id);
            // Preserve the existing confirmation / voice inheritance path for an adopted portrait.
            else if (movable(person) && !earlier.has(person.id) && !(earlier.has(role.id) && role.adopted)) mappings.set(person.id,role.id);
        }
        for (const a of assets) {
            if (a.kind==='character' || !movable(a) || !engine.plan?.findMergeTarget) continue;
            const other = assets.filter(x=>x!==a && x.kind===a.kind && !inFlight(x) &&
                (x.name!==a.name || (a.kind==='scene' && earlier.has(x.id) && x.adopted)));
            const target = engine.plan.findMergeTarget(other,a.name,a.aliases,{kind:a.kind,row:a});
            if (target && (!movable(target) || assets.indexOf(target)<assets.indexOf(a))) mappings.set(a.id,target.id);
        }
        if (!mappings.size) return unchanged;
        const segments = ep.segments.map(s=>remapSegment(s,mappings,assets));
        if (segments.every((s,i)=>s===ep.segments[i])) return unchanged;
        const episodes = project.episodes.map(e=>e===ep ? {...ep,segments,assetsConfirmed:false} : e);
        return {project:{...project,episodes},changed:true};
    }

    function proposals(project, ep, {manualId = ''} = {}) {
        const episodes = project.episodes || [], index = episodes.findIndex(e=>e.id===ep?.id);
        if (index < 1) return [];
        const current = used(ep), previous = new Map(), actors = project.assets.filter(isCast);
        for (let i=0;i<index;i++) for (const id of used(episodes[i])) previous.set(id,i);
        const result = [];
        const exchange = openingExchange(ep);
        const first = ep.segments?.[0]?.assets || [], last = episodes[index-1].segments?.at(-1)?.assets || [];
        for (const target of actors) {
            if (!current.has(target.id) || inFlight(target) || target.referenceMode === 'text') continue;
            if (manualId ? manualId !== target.id : (target.castLink || previous.has(target.id))) continue;
            const candidates = [];
            for (const source of actors) {
                if (target.id===source.id || !previous.has(source.id) || source.castLink?.sourceId===target.id) continue;
                if (!manualId && distinct(source,target)) continue;
                if (!manualId && source.resolvedName && source.resolvedName!==target.name) continue;
                const gap = index-previous.get(source.id);
                const hint = sharedName(target,source);
                const provisional = temporary(source.name) || /身份未明|未写明姓名|不知姓名|暂无姓名|暂称|尚未揭/u.test(source.description || '');
                const sameBase = target.characterName && word(target.characterName) === word(source.name);
                const cue = reveal(ep,source,target);
                if (!manualId && !provisional && !hint && !sameBase && !cue.direct) continue;
                const boundary = gap===1 && last.includes(source.id) && first.includes(target.id);
                const mismatch = gender(target) && gender(source) && gender(target)!==gender(source);
                const location = sharedPlace(source,target);
                const near = cue.mentioned || location || (boundary && !temporary(target.name));
                if (!manualId && !hint && !sameBase && !cue.direct && !cue.asked && (!near || mismatch)) continue;
                const taken = actors.some(x=>x.id!==target.id && x.castLink?.sourceId===source.id);
                if (!manualId && !hint && !cue.direct && !cue.asked && taken) continue;
                const usable = picture(source);
                const canAuto = Boolean(usable && !taken && !mismatch && !cue.conflict && !alternative(target) && !alternative(source) &&
                    !temporary(target.name) && !inFlight(source) && !target.versions?.length && !target.voiceAudio?.url &&
                    !source.castDistinct?.includes(target.id) && !target.storyEvidence && !source.storyEvidence &&
                    !ep.segments.some(s=>s.assets?.includes(target.id) && (s.task || s.requestKey || s.outputs?.length)) &&
                    (!usable.style || !project.style || usable.style===project.style) &&
                    (cue.direct || (cue.asked && boundary && (!exchange || exchange(source,target)) && (location || hint || source.name.length>2))));
                const reason = cue.conflict ? '两人可能同时出场' : taken ? '往集人物已关联其他名字' : mismatch ? '人物设定有冲突' :
                    cue.direct ? '原稿或对白明确揭示姓名' : cue.asked ? '同段出现旧称呼和问名回答' :
                    hint || sameBase ? '别名或人物主档有关联' : location ? '称呼与地点吻合' :
                    boundary ? '两集交界处先后出场' : '需核对人物关系';
                candidates.push({source,episodeNumber:previous.get(source.id)+1,reason,canAuto,picture:usable});
            }
            if (candidates.length) result.push({target,candidates,automatic: !manualId && candidates.length===1 && candidates[0].canAuto});
        }
        // Competing new names must never silently inherit the same face.
        for (const row of result) if (row.automatic && result.some(other=>other!==row &&
            other.candidates.some(c=>c.source.id===row.candidates[0].source.id))) row.automatic=false;
        return result;
    }
    function adjustVoice(seg, target, next) {
        if (seg.task || seg.requestKey || seg.outputs?.length || seg.adopted || !seg.assets?.includes(target.id)) return seg;
        const pending = seg.cameraReviewPending;
        const refs = pending?.compiledRefs || [];
        const voice = next.voice || '';
        const updated = refs.map(r=>r.id===target.id ? {...r,voice} : r);
        const prompt = (seg.prompt || '').split('\n').map(line=>{
            if (!target.voice || !voice || voice===target.voice || !/^<Subject\s*\d+>，S\d+ (?:永远是说话人|为画外声)。/u.test(line)) return line;
            const id = Number(line.match(/S(\d+)/u)?.[1]);
            const ref = refs.find(r=>r.subject===id);
            const asset = ref?.id || seg.promptPictures?.[id-1]?.asset;
            if (asset!==target.id) return line;
            const marker = '始终使用一种固定的声音：', pos = line.indexOf(marker);
            return pos<0 ? line : line.slice(0,pos+marker.length)+voice.replace(/[；;，,。.\s]+$/u,'')+'。';
        }).join('\n');
        return {...seg,...(seg.prompt ? {prompt} : {}),...(pending ? {cameraReviewPending:{...pending,compiledRefs:updated}} : {})};
    }

    function sharedSources(ids, assets) {
        // Resolve only an explicit link on this shot. Never use a generic word as a global alias.
        const sources = new Map();
        for (const target of assets) {
            if(!target.castLink || !ids.includes(target.id)) continue;
            const source = assets.find(a=>a.id===target.castLink.sourceId);
            if(source && (target.castLink.mode==='same' ||
                (temporary(source.name) && !alternative(target) && !alternative(source)))) sources.set(source.id,target);
        }
        return sources;
    }
    function uniqueCast(ep,assets) {
        let changed = false;
        const segments = ep.segments.map(s=>{
            if(s.task || s.requestKey || s.adopted || s.outputs?.length) return s;
            const merged = sharedSources(s.assets || [],assets);
            const removed = (s.assets || []).filter(id=>merged.has(id));
            if(!removed.length) return s;
            changed = true;
            const versions = {...s.versions};
            for(const id of removed) delete versions[id];
            const dialogue = (s.dialogue || []).map(d=>{
                const old = removed.find(id=>d.characterId===id || (!d.characterId &&
                    word(d.speaker)===word(assets.find(a=>a.id===id)?.name)));
                return old ? {...d,speaker:merged.get(old).name,characterId:merged.get(old).id} : d;
            });
            return {...s,assets:s.assets.filter(id=>!merged.has(id)),versions,dialogue,
                ...(Array.isArray(s.chenyuRefs) ? {chenyuRefs:[...new Set(s.chenyuRefs.map(id=>merged.get(id)?.id || id))]} : {})};
        });
        return changed ? {...ep,segments} : ep;
    }
    // Decisions are scoped to asset IDs. Never rename an earlier character or replace its media.
    function apply(project, episodeId, row, choice, uid) {
        const ep = project.episodes.find(e=>e.id===episodeId);
        const target = project.assets.find(a=>a.id===row.target.id);
        if (!ep || !used(ep).has(target?.id) || !target || inFlight(target)) throw new Error('人物或任务已变化，请重新核对。');
        if (choice.mode==='different') {
            const distinct = [...new Set([...(target.castDistinct || []),...row.candidates.map(c=>c.source.id)])];
            return {...project,assets:project.assets.map(a=>a===target ? {...a,castDistinct:distinct} : a)};
        }
        const source = project.assets.find(a=>a.id===choice.sourceId);
        if (!source || !row.candidates.some(c=>c.source.id===source.id) || inFlight(source) ||
            !['same','look'].includes(choice.mode)) throw new Error('原角色仍在出图或已变化，请核对后再继续。');
        const reuse = choice.mode==='same', pic = picture(source);
        if (reuse && !pic) throw new Error('原人物没有可用定妆图，请先为原人物选图。');
        const link = {sourceId:source.id,mode:choice.mode,episodeId,sourceVersionId:pic?.id || ''};
        const next = {...target,castLink:link,voice:source.voice || target.voice || '',
            ...(source.voiceAudio?.url ? {voiceAudio:{...source.voiceAudio}} : {})};
        if (reuse) {
            if (selected(target)?.url!==pic.url && selected(target) && project.episodes.some(e=>
                e.segments?.some(s=>s.assets?.includes(target.id) && (s.adopted || s.task || s.requestKey || s.outputs?.length)))){
                throw new Error('已有视频采用这张图。请保留已选图并继承声线，不要变更历史成片。');
            }
            const existing = (target.versions || []).find(v=>v.url===pic.url && !v.identityIssue);
            const version = existing || {...pic,id:uid(),sourceKind:'inherited',sourceAssetId:source.id,sourceVersionId:pic.id};
            if (!existing) {
                delete version.generation;
                next.versions=[...(target.versions || []),version];
            }
            next.adopted = version.id;
            next.appearance = source.appearance || target.appearance;
            next.topFace = source.topFace || target.topFace;
        }
        const assets = project.assets.map(a=>a===target ? next : a);
        const episodes = project.episodes.map(e=>{
            if(e!==ep) return e;
            return uniqueCast({...e,segments:e.segments.map(s=>adjustVoice(s,target,next))},assets);
        });
        const entries = project.bible?.characters;
        const sameName = entries?.filter(c=>c.name===target.name);
        const uniqueName = sameName?.length===1 && assets.filter(a=>isCast(a) && a.name===target.name).length===1;
        const bible = entries ? {...project.bible,characters:entries.map(c=>
            (c.assetId ? c.assetId===target.id : c.id===target.id || (uniqueName && c.name===target.name))
                ? {...c,voice:next.voice,...(reuse && next.appearance ? {appearance:next.appearance} : {})} : c)} : project.bible;
        return {...project,assets,episodes,...(bible ? {bible} : {})};
    }
    engine.castContinuity = {temporary,proposals,apply,picture,uniqueCast,sharedSources,canonicalGroups,reconcileEpisode,remapSegment};
})();
