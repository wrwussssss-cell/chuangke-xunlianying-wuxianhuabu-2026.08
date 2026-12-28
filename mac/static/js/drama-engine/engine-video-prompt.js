/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const VIDEO_TAIL = engine.core?.videoPromptTail || [
        '【禁止项】','画外字幕、叠加文字、非剧情界面、水印、Logo、角标',
        '【强制声明】','无背景音乐，仅保留环境音、人声和音效。画面中的文字仅限剧情需要的实物或屏幕原文。'
    ].join('\n\n');

    // Older bundled examples carry a blanket text ban. Align the examples
    // with the same fixed tail we actually compile, leaving source data alone.
    function currentContract(skill) {
        if (!engine.core?.legacyVideoDeclaration) return skill;
        const {videoProhibitions, videoDeclaration, legacyVideoProhibitions, legacyVideoDeclaration} = engine.core;
        return skill.replaceAll(legacyVideoProhibitions,videoProhibitions)
            .replaceAll(legacyVideoDeclaration,videoDeclaration);
    }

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

    function stripSheetBoilerplate(text, maxLen = 320) {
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
            .replace(/[，,]?\s*光影层次感[，,]电影质感[，,]艺术氛围[，,]高级的氛围感[，,]梦幻[，,。]*/gu, '')
            .replace(/[，,]{2,}/gu, '，')
            .replace(/[。]{2,}/gu, '。')
            .replace(/\s*\n+\s*/gu, ' ')
            .trim();
        // Keep `<Subject N>` appearance header crisp (matching AIFISHER 120-280 char appearance anchor)
        if (maxLen > 0 && out.length > maxLen) {
            const cut = out.slice(0, maxLen);
            const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'));
            out = (lastStop >= Math.min(120, Math.floor(maxLen * 0.5)) ? cut.slice(0, lastStop + 1) : cut).trim();
        }
        return out;
    }

    /**
     * Verbatim port of AIFISHER `f0e` (`withoutGpt3dSheet`) + single-source `<Subject>` appearance resolver:
     * NEVER regex-slices 1,750-char `manju-3d` design prompts!
     * Priority order matching AIFISHER `mediaVersion.appearance` / `f0e`:
     *   1) Vision-verified adopted image appearance (`adoptedVersion.visualDescription`)
     *   2) Dedicated clean visual `asset.appearance` (100–160 chars: hair -> face/scar -> top -> waist -> bottom -> shoes)
     *   3) Clean `asset.description` (or `withoutGpt3dSheet(prompt)` ONLY for `gpt-3d` short look prompts).
     */
    const GPT3D_SHEET_PREFIX = '16:9 横版高精度 3D CG 漫剧角色设定图，半写实动漫造型，纯白背景。';
    const GPT3D_NONHUMAN_SHEET_PREFIX = '16:9 横版高精度 3D CG 漫剧非人角色设定图，纯白背景，无人类身体或人脸。';
    function withoutGpt3dSheet(promptText) {
        let t = String(promptText || '').trim();
        for (const p of [GPT3D_SHEET_PREFIX, GPT3D_NONHUMAN_SHEET_PREFIX]) {
            if (t.startsWith(p)) t = t.slice(p.length).trim();
        }
        t = t.replace(/\r?\n\r?\n(?:画面左侧\s*2\/3|左侧\s*2\/3|呈现主体正面)[\s\S]*$/u, '').trim();
        return t;
    }

    function resolveCharacterSubjectAppearance(asset) {
        if (!asset) return '';
        if (asset.kind !== 'character') {
            return stripSheetBoilerplate(asset.description || asset.prompt || '', 380);
        }
        const visionDesc = asset.adopted && engine.core?.pictureAppearance?.(asset,{version:asset.adopted});
        if (visionDesc) return visionDesc;
        const dedicatedApp = cleanText(asset.appearance || '', 420);
        if (dedicatedApp) return dedicatedApp;
        return stripSheetBoilerplate(asset.description || '', 380);
    }

    function extractStaticCharacterLook(assetOrPrompt) {
        if (assetOrPrompt && typeof assetOrPrompt === 'object') {
            return resolveCharacterSubjectAppearance(assetOrPrompt);
        }
        return stripSheetBoilerplate(withoutGpt3dSheet(assetOrPrompt), 380);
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

    function cleanMetaLeak(text) {
        return String(text || '')
            .replace(/[（(][^）)\n]*(?:sceneId|assets|无对应场景资产|没有对应场景|非人物资产|不建[^）)\n]*资产)[^）)\n]*[）)]/giu, '')
            .replace(/(?:^|[。；;\s])[^。；;\n]*(?:不建人物资产|不建场景资产|无对应场景资产|不写\s*sceneId)[^。；;\n]*[。；;]?/giu, (m) => (m.startsWith('。') || m.startsWith('；') ? m[0] : ''))
            .replace(/[，,；;、\s]*(?:不出现额外人声|无新增台词)[，,。；;]?/gu, (m) => (/[。；;]$/.test(m) ? '。' : ''))
            .replace(/[，,]{2,}/gu, '，')
            .replace(/[。]{2,}/gu, '。')
            .replace(/[；;]\s*。/gu, '。')
            .replace(/([：:])\s*[，,。]/gu, '$1')
            .trim();
    }

    function cleanVoiceText(voice) {
        return String(voice || '')
            .replace(/[①②③④⑤⑥⑦⑧⑨⑩]\s*/gu, '')
            .replace(/[；;，,。.\s]*(?:负向边界|负面边界|禁止)[：:][^。\n]*/gu, '')
            .replace(/[；;]{2,}/gu, '；')
            .replace(/[；;，,。.\s]+$/u, '')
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

    function inlineReference(ref,segment,asset) {
        return !segment?.versions?.[ref.id] && !ref.picture && ref.mode!=='image' &&
            (ref.inlineText===true || ref.referenceMode==='text' || asset?.referenceMode==='text');
    }

    function referenceDescription(item,segment,episode,references) {
        const anchors=isCharacterRef(item) ? engine.bible?.segmentLookAnchors?.(segment,item.id,episode,references) || [] : [];
        const appearance=stripSheetBoilerplate(item.definition || '',380);
        const facts=[appearance,...anchors].map(text=>text.replace(/[；;，,。.\s]+$/u,''));
        return facts.filter((text,i)=>text && !facts.slice(0,i).some(f=>f.includes(text))).join('，');
    }

    function inlineSpeech(ref,line) {
        const voice=cleanVoiceText(ref.voice).replace(/\s+/gu,' ').replace(/[（）]/gu,m=>m==='（'?'(':')');
        return ref.name+'（声源在'+(line.voiceover?'画外':'画面中')+(voice?'，'+voice:'')+'）：“'+sanitizeSpokenText(line.text)+'”';
    }

    function buildReferenceHeader(segment, references, speakingSubjects, episode) {
        const blocks = (references || []).filter(item=>!inlineReference(item,segment))
            .sort((a,b)=>Number(Boolean(a.voiceOnlyInSegment))-Number(Boolean(b.voiceOnlyInSegment))).map(item => {
            if (isSceneRef(item)) {
                return '<Subject ' + item.subject + '>是' + item.name + '场景。';
            }
            if (isPropRef(item)) {
                return '<Subject ' + item.subject + '>是' + item.name + '道具。';
            }
            const voiceText = speakingSubjects && !speakingSubjects.has(item.subject) ? '' : cleanVoiceText(item.voice || '');
            const voiceLine = voiceText || speakingSubjects?.has(item.subject)
                ? '<Subject' + item.subject + '>，S' + item.subject + ' 永远是说话人。' +
                    (voiceText ? 'S' + item.subject + '始终使用一种固定的声音：' + voiceText + '。' : '')
                : '';
            if (item.voiceOnlyInSegment) {
                const voHead = '<Subject' + item.subject + '>' + item.name + '是画外声音来源。本段仅闻其声，该人物始终不出镜。';
                return [voHead, voiceLine.replace(' 永远是说话人。',' 为画外声。')].filter(Boolean).join('\n');
            }
            const desc = referenceDescription(item,segment,episode,references);
            const en = item.englishName ? item.englishName + '是' : '';
            const head = '<Subject' + item.subject + '>' + en + item.name + (desc ? '，' + desc + '。' : '。');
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
        // stripFixedTail also removes legacy end-state metadata.
        const m = String(prompt || '').match(/^[ \t]*末帧状态[：:][ \t]*([^\r\n]+)/mu);
        return m ? cleanText(m[1], 400) : '';
    }

    function extractStaging(prompt) {
        const body = stripFixedTail(prompt);
        const m = body.match(/人物站位[：:]\s*([\s\S]*?)(?=\n\s*\[Shot\s+1\]|$)/u);
        return m ? cleanText(m[1], 500) : '';
    }

    const fullNameKey=value=>String(value || '').normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
    const unique=rows=>rows.length===1 ? rows[0] : null;
    function withProjectIdentity(ref,assets) {
        const match=ref.id ? assets.find(a=>a.id===ref.id) :
            unique(assets.filter(a=>isCharacterRef(a) && fullNameKey(a.name)===fullNameKey(ref.name)));
        return {...ref,id:ref.id || match?.id,characterName:ref.characterName || match?.characterName,
            aliases:ref.aliases || match?.aliases || []};
    }
    function characterPool(references,projectAssets) {
        const people=(references || []).filter(r=>isCharacterRef(r) && !r.archived);
        const cast=(projectAssets || []).filter(r=>isCharacterRef(r) && !r.archived);
        const selected=people.map(r=>withProjectIdentity(r,cast));
        return {selected,all:[...selected,...cast.filter(r=>!selected.some(p=>p.id===r.id))]};
    }

    // A stage name includes its qualifier. A shared English name or family
    // name is not enough to pick a voice from two different performances.
    function namedPerson(name,people,allowBase=true) {
        const key=fullNameKey(name);
        if (!key) return null;
        const exact=people.filter(r=>fullNameKey(r.name)===key);
        if (exact.length) return unique(exact);
        const aliases=people.filter(r=>fullNameKey(r.englishName)===key ||
            (r.aliases || []).some(alias=>fullNameKey(alias)===key));
        if (aliases.length) return unique(aliases);
        if (!allowBase || nameKey(name)!==key) return null;
        return unique(people.filter(r=>nameKey(r.name)===key || nameKey(r.characterName)===key));
    }

    // The current character's thoughts can use a stage costume. A separate
    // narrator, an explicit speaker ID and a role shared by multiple actors
    // must not be inferred from the closest face in a shot.
    function innerVoiceOwner(line,selected,all,cue,{presence,visible}={}) {
        if (line.mode!=='inner' || line.characterId || line.phoneOnly || line.remoteCutaway) return null;
        const key=fullNameKey(line.speaker);
        if (!key) return null;
        // The validated binding belongs to this exact utterance. A changed script,
        // removed role or ambiguous legacy record cannot redirect the voice.
        const sources=Array.isArray(presence?.voiceSources) ? presence.voiceSources : [];
        const source=unique(sources.filter(s=>s?.cue===cue && s.speaker===line.speaker && s.text===line.text));
        const choice=source && all.find(p=>p.id===source.characterId);
        const exact=namedPerson(line.speaker,all,false);
        const personKey=engine.plan?.nameKey || nameKey;
        const identity=p=>personKey(p?.characterName || p?.name);
        if (choice && identity(choice) && identity(choice)===(identity(exact) || personKey(line.speaker))) {
            return {actor:choice};
        }
        const samePerson=p=>!p.voiceOnlyInSegment && fullNameKey(p.characterName || p.name)===key;
        const family=selected.filter(samePerson);
        const onScreen=visible && all.filter(p=>samePerson(p) && visible.has(p.id));
        const actor=unique(onScreen?.length ? onScreen : family);
        if (!family.includes(actor)) return null;
        if (!actor || fullNameKey(actor.name)===key) return null;
        const base=all.filter(p=>fullNameKey(p.name)===key);
        if (base.length>1 || (base[0]?.characterName && fullNameKey(base[0].characterName)!==key)) return null;
        const explicit=(actor.aliases || []).some(alias=>fullNameKey(alias)===key);
        const present=presence?.presentCharacterIds?.includes(actor.id);
        // Presence alone is visual evidence. On old projects, keep a distinct
        // named voice unless the selected variant is explicitly the same speaker.
        if (!explicit && (!present || (base[0]?.voice && base[0].voice!==actor.voice))) return null;
        return {actor,templateId:base[0]?.id};
    }

    function mapDialogueToSubjects(rawDialogue, references, projectAssets = [], context) {
        const {selected,all}=characterPool(references,projectAssets);
        return (rawDialogue || []).map((line, index) => {
            const mode = line.mode || (line.remoteCutaway ? 'message' : line.phoneOnly ? 'phone' : line.voiceover ? 'inner' : 'spoken');
            const voiceover=Boolean(line.voiceover || ['inner','voiceover','message','phone'].includes(mode));
            const owner=innerVoiceOwner(line,selected,all,index+1,context);
            const person=owner?.actor || all.find(p=>p.id && p.id===line.characterId) ||
                (!voiceover && namedPerson(line.speaker,selected)) ||
                namedPerson(line.speaker,all,!voiceover);
            return {
                cue: index + 1,
                speaker: line.speaker,
                characterId: person ? (person.id || ('char_' + person.subject)) : '',
                ...(owner?.templateId && {templateId:owner.templateId}),
                subject: person?.subject ?? null,
                text: line.text,
                mode,
                voiceover,
                remoteCutaway: Boolean(person && (mode === 'message' || line.remoteCutaway)),
                phoneOnly: Boolean(mode === 'phone' || line.phoneOnly),
                inlineExtra: !person,
            };
        });
    }

    function gatherSameSceneFacts(episode, segment) {
        if (!segment?.sceneId || !Array.isArray(episode?.segments)) return '';
        return cleanText(episode.segments.filter(s => s.sceneId === segment.sceneId).map(s => String(s.source || '').trim()).join('\n'), 1600);
    }

    /**
     * Verbatim port of AIFISHER `precedingSceneText` (_Et + xWe):
     * When the current segment has no explicit scene heading, takes up to 800 chars of the tail
     * of the previous segment (after its last heading) so ongoing scene facts are never lost.
     */
    function extractPrecedingSceneText(episode, segIndex, segment) {
        if (!segment || segIndex <= 0 || !Array.isArray(episode?.segments)) return '';
        const curSrc = String(segment.source || '');
        if (/^\s*\d+-\d+[、.\s]/mu.test(curSrc)) return '';
        const prev = episode.segments.slice(0,segIndex).reverse().find(s=>!s.archived && !s.deletedAt);
        if (!prev?.source) return '';
        const lines = String(shootingText(episode,prev)).split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
        let lastHeadIdx = -1;
        lines.forEach((l, i) => { if (/^\d+-\d+[、.\s]/u.test(l)) lastHeadIdx = i; });
        const tailPool = lines.slice(lastHeadIdx + 1);
        return tailLines(tailPool);
    }

    function tailLines(lines) {
        const out = [];
        let used = -1;
        for (let i = lines.length-1; i >= 0; i--) {
            used += 1 + lines[i].length;
            if (used > 800) break;
            out.unshift(lines[i]);
        }
        return out.length ? out.join('\n') : (lines.at(-1) || '').slice(-800);
    }

    function collectScenePhotoLayouts(references, project) {
        const out = {};
        const projAssets = Array.isArray(project?.assets) ? project.assets : [];
        for (const r of (references || [])) {
            if (!isSceneRef(r) || r.mode === 'text' || r.textOnly) continue;
            const asset = projAssets.find(a => r.id ? a.id === r.id : a.name === r.name);
            const versionId = r.version || asset?.adopted;
            const image = asset?.versions?.find(v => v.id === versionId);
            if (!image) continue;
            const local = (!image.photoLayoutUrl || image.photoLayoutUrl === image.url) && image.photoLayout;
            const cached = asset.photoLayoutVersion === versionId &&
                (!asset.photoLayoutUrl || asset.photoLayoutUrl === image.url) && asset.photoLayout;
            const layout = String(local || cached || '').trim();
            if (layout) {
                out[r.name] = cleanText(layout, 600);
            }
        }
        return Object.keys(out).length ? out : undefined;
    }

    /**
     * Vision-assisted scene spatial layout analyzer (AIFISHER 3.0.9 `scenePhotoLayouts`):
     * Inspects an adopted scene reference image once per version to lock door/window/table/chair positions.
     */
    async function analyzeScenePhotoLayout({ asset, imageUrl, llm, message, planner }) {
        if (!asset || !imageUrl || typeof llm !== 'function') return '';
        message?.('正在识别场景图「' + asset.name + '」空间布局方位（scenePhotoLayouts）…');
        const sys = '你是影视美术场记。只客观描述这张场景参考图里的物理空间方位：门/出入口在画面哪侧、窗户/主光源在哪侧、主要桌椅/家具/标志物从左到右如何排布、纵深走向。禁止编造图中没有的物体或人物。只返回合法 JSON：`{"layout":"100-220字纯客观空间方位描述"}`。';
        try {
            const raw = await llm(sys, JSON.stringify({ sceneName: asset.name }), '', true, [imageUrl], planner, '识别场景方位 · ' + asset.name);
            return cleanText(raw?.layout || raw?.description || '', 600);
        } catch (_err) {
            return '';
        }
    }

    /**
     * Verbatim port of AIFISHER `Cmt` (unquoteSpokenWords):
     * Strips accidental quotation marks around spoken dialogue echoed inside shot.action.
     */
    const QUOTED_SPEECH_RE = /[“"「『]([^”"」』\n]{1,40})[”"」』]/gu;
    const bareWords = (s) => String(s || '').replace(/[^\p{L}\p{N}]/gu, '');
    function unquoteSpokenWords(shots) {
        if (!Array.isArray(shots)) return;
        const spokenList = shots
            .flatMap(s => Array.isArray(s?.dialogue) ? s.dialogue : [])
            .map(d => bareWords(d?.text))
            .filter(Boolean);
        if (!spokenList.length) return;
        for (const shot of shots) {
            if (!shot || typeof shot.action !== 'string') continue;
            const cues=Array.from(shot.action.matchAll(inlineCue));
            shot.action = shot.action.replace(QUOTED_SPEECH_RE, (full, inner, offset) => {
                if (cues.some(m=>offset>=m.index && offset<m.index+m[0].length)) return full;
                const bw = bareWords(inner);
                return bw && spokenList.some(sp => sp.includes(bw)) ? inner : full;
            });
        }
    }

    /**
     * Verbatim port of AIFISHER `q0e` + `_mt` (divideSentence + auto-split >15-char dialogue across adjacent silent shots
     * and mark voiceover=true when speaker is off-screen in that shot).
     */
    function divideSentence(text) {
        const parts = String(text || '').match(/[^，,；;。！？!?]+[，,；;。！？!?]*/gu) || [];
        if (parts.length < 2) return null;
        const half = countEffectiveChars(text) / 2;
        let left = '';
        let i = 0;
        while (i < parts.length - 1 && (!left || countEffectiveChars(left) < half)) {
            left += parts[i++];
        }
        return [left, parts.slice(i).join('')];
    }

    function autoDistributeLongDialogue(shots, refPool) {
        if (!Array.isArray(shots) || shots.length < 2) return;
        const isOffScreen = (shot, line) => {
            if (line.voiceover) return true;
            const ref = (refPool || []).find(r => r.id === line.characterId || r.name === line.characterId);
            if (!ref) return false;
            const bare = String(ref.name || '').replace(/[（(][^）)]*[）)]/gu, '').trim();
            return ![bare, ref.englishName].some(tok => tok && String(shot.action || '').includes(tok));
        };
        const available = (target, origin) => target && !target.dialogue?.length &&
            (target.sceneId || '')===(origin.sceneId || '') &&
            !inlineVoices(target.action).length;
        shots.forEach((shot, i) => {
            if (!Array.isArray(shot.dialogue) || shot.dialogue.length !== 1) return;
            const line = shot.dialogue[0];
            if (!line || typeof line.text !== 'string') return;
            const prev = shots[i - 1];
            const next = shots[i + 1];
            if (countEffectiveChars(line.text) > 15 && available(prev,shot)) {
                const split = divideSentence(line.text);
                if (split) {
                    prev.dialogue = [{ ...line, text: split[0], voiceover: isOffScreen(prev, line) }];
                    line.text = split[1];
                }
            }
            if (countEffectiveChars(line.text) > 15 && available(next,shot)) {
                const split = divideSentence(line.text);
                if (split) {
                    next.dialogue = [{ ...line, text: split[1], voiceover: isOffScreen(next, line) }];
                    line.text = split[0];
                }
            }
        });
    }

    // Only map roles in shots already bound to a confirmed successor. Keep spoken text verbatim.
    function linkedShotCast(storyboard, mappedDialogue, refs, assets, linked) {
        if (!linked?.size) return {storyboard,mappedDialogue};
        const ids = list => Array.isArray(list) ? [...new Set(list.map(id=>linked.get(id)?.id || id))] : list;
        const lines = list => !Array.isArray(list) ? list : list.map(line=>{
            let target = linked.get(line.characterId);
            if (!target && !line.characterId && line.speaker) {
                const previous = assets.filter(a=>a.kind==='character' && a.name===line.speaker);
                if (previous.length===1) target=linked.get(previous[0].id);
            }
            return target ? {...line,characterId:target.id,speaker:target.name,
                subject:refs.find(r=>r.id===target.id)?.subject} : line;
        });
        return {mappedDialogue:lines(mappedDialogue),storyboard:{...storyboard,
            characterIds:ids(storyboard.characterIds),voiceOnlyCharacterIds:ids(storyboard.voiceOnlyCharacterIds),
            shots:storyboard.shots.map(shot=>({...shot,visibleCharacterIds:ids(shot.visibleCharacterIds),
                dialogue:lines(shot.dialogue)}))}};
    }

    function resolveRef(token, pool) {
        if (token == null || token === '' || !Array.isArray(pool) || !pool.length) return null;
        const raw = String(token).trim();
        if (!raw) return null;
        let hit = pool.find(r => r.id === raw);
        if (hit) return hit;
        const exact=pool.filter(r=>r.name===raw);
        if (exact.length) return unique(exact);
        // Subject / S number shorthand (e.g. "S1", "Subject 2", "2")
        const numMatch = raw.match(/^(?:<)?(?:Subject\s*|S|char_|scene_|prop_)?(\d+)(?:>)?$/i);
        if (numMatch) {
            const sub = Number(numMatch[1]);
            hit = pool.find(r => r.subject === sub);
            if (hit) return hit;
        }
        if (pool.every(isCharacterRef)) return namedPerson(raw,pool);
        // Normalized location / object name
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
        const blocking = cleanMetaLeak(cleanText(raw.blocking || raw.staging, 1800).replace(/^人物站位[：:]\s*/u, '').trim());
        const endState = cleanText(raw.endState || raw.end_state, 2200).replace(/^末帧状态[：:]\s*/u, '').trim();
        const rawShots = Array.isArray(raw.shots) ? raw.shots : [];
        if (!rawShots.length) return null;

        const charPool = (references || []).filter(isCharacterRef);
        const scenePool = (references || []).filter(isSceneRef);
        const shots = [];

        for (const item of rawShots) {
            if (typeof item === 'string') {
                // Backward-compatible fallback if a model returns string shots instead of structured objects
                const text = cleanMetaLeak(cleanText(item, 2400).replace(/^\[Shot\s+\d+\]\s*/iu, '').trim());
                if (!text) continue;
                shots.push({ sceneId: '', action: text, dialogue: [], rawTextMode: true });
                continue;
            }
            if (!item || typeof item !== 'object') continue;
            const action = cleanMetaLeak(cleanText(item.action || item.visual || item.text, 2200)
                .replace(/^\[Shot\s+\d+\]\s*/iu, '')
                .replace(/^画面切(?:到|回)<Subject\s*\d+>[^\r\n]*\r?\n?/iu, '')
                .replace(/\r?\n?末帧状态[：:][^\r\n]*$/u, '')
                .trim());
            if (!action) continue;
            const resolvedScene = resolveRef(item.sceneId || item.scene || raw.sceneId, scenePool);
            const dlgList = [];
            for (const d of (Array.isArray(item.dialogue) ? item.dialogue : [])) {
                if (!d || typeof d !== 'object') continue;
                const text = sanitizeSpokenText(d.text || d.line || '');
                if (!text) continue;
                const charRef = resolveRef(d.characterId || d.speaker || d.subject, charPool);
                const planned = mappedDialogue.find(p => p.characterId === charRef?.id && dialogueKey(p.text)===dialogueKey(text));
                const voiceover = Boolean(planned?.voiceover || d.voiceover === true ||
                    (charRef && raw.voiceOnlyCharacterIds?.includes(charRef.id)));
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
                ...(Array.isArray(item.visibleCharacterIds) && {visibleCharacterIds:item.visibleCharacterIds}),
                rawTextMode: false,
            });
        }
        if (!shots.length) return null;
        const ids = key=>Array.isArray(raw[key]) ? raw[key].filter(id=>references.some(r=>r.id===id)) : [];
        // A missing manifest is a legacy board. An explicit empty manifest means no prop is visible.
        const propIds = Array.isArray(raw.propIds) ? raw.propIds.map(id=>resolveRef(id,references.filter(isPropRef))?.id).filter(Boolean) : undefined;
        const declaredScene=resolveRef(raw.sceneId,scenePool);
        return {blocking,shots,endState,...(typeof raw.sceneAxis==='string' && {sceneAxis:cleanText(raw.sceneAxis,360)}),characterIds:ids('characterIds'),propIds,
            voiceOnlyCharacterIds:ids('voiceOnlyCharacterIds'),sceneId:declaredScene?.id || ''};
    }

    function assetToRef(asset, subject) {
        const kindMap = { character: '人物', scene: '场景', prop: '物品' };
        const def = resolveCharacterSubjectAppearance(asset);
        return {
            id: asset.id,
            subject,
            kind: kindMap[asset.kind] || asset.kind,
            name: asset.name,
            characterName: asset.characterName || undefined,
            englishName: asset.englishName || '',
            voice: asset.voice || '',
            definition: def,
            aliases: asset.aliases || [],
        };
    }

    function isMentionedOffscreenOnly(actText, bareName) {
        if (!actText || !bareName) return false;
        const esc = bareName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Strip explicit off-screen / phone-only / behind-closed-door / off-screen shout phrases; if name still appears outside them, it's on screen!
        const stripped = actText
            .replace(new RegExp(`(?:门内|屋内|院内|屋里|房内)传(?:出|来)[^，。；\\n]{0,10}${esc}[^，。；\\n]{0,12}(?:画外|嘶喊|喊声|喝骂|咒骂|叫骂|怒骂|声音|话音)`, 'gu'), '')
            .replace(new RegExp(`(?:画外(?:的)?|未出镜(?:的)?|不在场(?:的)?|听筒里(?:的)?|电话里(?:的)?|无)${esc}(?:实体入画|的声音|说话|人影|嘶喊|喊声|喝骂|怒骂)?`, 'gu'), '')
            .replace(new RegExp(`${esc}的?画外(?:嘶喊|喊声|喝骂|咒骂|叫骂|怒骂|声音|话音|说话)?`, 'gu'), '')
            .replace(new RegExp(`${esc}(?:未出镜|不出镜|未露面|仅闻其声|留在画外|在画外|不在场|的声音|来电|电话里|发来的|(?:仅|只)(?:以|通过|在)[^，。；\\n]{0,18}(?:声音|电话|听筒|画外)[^，。；\\n]{0,6}|(?:仍)?(?:留在|待在|已在|睡在|关在)[^，。；\\n]{0,10}(?:卧室内|房间内|屋里|门内|门外|另一间))`, 'gu'), '');
        return !stripped.includes(bareName);
    }

    function visibleCast(shot,action,{selected,all}) {
        // An explicit empty list is a shot without people, not a missing field.
        if (Array.isArray(shot.visibleCharacterIds)) {
            return shot.visibleCharacterIds.map(id=>resolveRef(id,all)).filter(Boolean);
        }
        // Legacy boards have only prose. Consume complete, unambiguous names
        // before shorter substrings, so an alias cannot light up two variants.
        const names=new Set(all.flatMap(p=>[p.name,p.characterName,p.name?.replace(/[（(][^）)]*[）)]/gu,'').trim(),
            p.englishName,...(p.aliases || [])]).filter(n=>typeof n==='string' && n.length>=2));
        const seen=new Set();
        let rest=action.normalize('NFKC');
        for (const name of [...names].sort((a,b)=>b.length-a.length)) {
            const label=name.normalize('NFKC');
            if (!rest.includes(label)) continue;
            const person=namedPerson(name,all);
            if (person && !isMentionedOffscreenOnly(rest,label)) {
                const chosen=selected.filter(r=>nameKey(r.name)===nameKey(person.name));
                const ref=chosen.length===1 && nameKey(person.name)===fullNameKey(name) ? chosen[0] : person;
                seen.add(ref);
            }
            rest=rest.replaceAll(label,' ');
        }
        return [...seen];
    }

    /**
     * Deterministic bidirectional prompt compiler (modeled directly on AIFISHER 3.0.9 `y0e` + `Omt` + `pk`):
     * - Recovers missing cast and scenes, and uses the selected prop IDs for this segment.
     * - Auto-prunes unused ghost references & cleanly renumbers `<Subject 1..K>`
     * - Emits `<Subject N>` header, `人物站位：`, `[Shot 1..N]`, automatic `画面切到/切回<Subject N>场景名场景。`,
     *   `<Subject m> (Sm) says:` / voiceover lines, and verbatim fixed tail.
     * - Keeps `endState` strictly hidden in `compiled.endState` (NEVER inside video prompt body).
     */
    function compileSegmentPrompt({ segment, references, storyboard, mappedDialogue, projectAssets = [], project, episode }) {
        // 1) Bidirectional backfill from projectAssets (AIFISHER Omt rule: scene/character in shots auto-attaches even if missing from segment.assets!)
        const projPool = Array.isArray(projectAssets) ? projectAssets : [];
        // Text-only bindings still have distinct identities during cast selection.
        // Allocate private slots here and remove them before numbering the output.
        let nextSubject = Math.max(0,...(references || []).map(r=>Number(r.subject)||0))+1;
        const prepareRef = (ref,asset) => {
            const item={...ref,subject:ref.subject || nextSubject++};
            if (!inlineReference(ref,segment,asset)) {
                if (item.inlineText) delete item.inlineText;
                return item;
            }
            const definition=ref.definition || asset?.appearance || asset?.description || asset?.prompt || ref.description;
            return {...item,inlineText:true,referenceMode:'text',definition,aliases:ref.aliases || asset?.aliases,
                voice:ref.voice || asset?.voice || ''};
        };
        const allRefs = (references || []).map(r=>prepareRef(r,(project?.assets || projPool).find(a=>a.id===r.id)));
        const linked = engine.castContinuity?.sharedSources?.(allRefs.map(r=>r.id),projPool);
        ({storyboard,mappedDialogue} = linkedShotCast(storyboard,mappedDialogue,allRefs,projPool,linked));
        const hasAssetId = (id) => Boolean(id && allRefs.some(r => r.id === id));
        const pushBackfill = (asset) => {
            if (!asset || hasAssetId(asset.id)) return null;
            // Don't attach generic extras or disembodied-only mismatch
            if (asset.kind === 'character' && engine.skills?.isExcludedGenericExtra?.(asset.name)) return null;
            const source=inlineReference(asset,segment) ? {...asset,adopted:undefined} : asset;
            const added = prepareRef(assetToRef(source,nextSubject++),asset);
            allRefs.push(added);
            return added;
        };

        const projScenes = projPool.filter(a => a?.kind === 'scene');
        const projChars = projPool.filter(a => a?.kind === 'character' && !linked?.has(a.id));
        const performers=characterPool(references,projChars);
        const shotCast=new Map();

        const explicitProps = Array.isArray(storyboard.propIds) ? new Set(storyboard.propIds) : null;
        // 没有物品清单的历史分镜只复核本段候选，不能从动作行猜用其他集的图片。
        const propIds = explicitProps ?? new Set(segment?.assets || []);
        const props = projPool.filter(a=>a?.kind==='prop' && propIds.has(a.id));
        const propTerms = p => {
            const name = String(p.name || '').replace(/[（(][^）)]*[）)]/gu,'').replace(/[《》「」『』]/gu,'').trim();
            const short = name.includes('的') ? name.split('的').pop().trim() : '';
            return [name,short,...(Array.isArray(p.aliases) ? p.aliases : [])].filter(t=>t && t.length>=2);
        };
        const mainSceneId = storyboard.sceneId || segment?.sceneId;
        if (mainSceneId) pushBackfill(projScenes.find(s=>s.id===mainSceneId));
        if (explicitProps) for (const id of explicitProps) pushBackfill(props.find(p=>p.id===id));

        // Backfill any registered project character from mappedDialogue (e.g. off-screen phone caller 表姨妈)
        for (const d of (mappedDialogue || [])) {
            if (!d?.characterId || hasAssetId(d.characterId)) continue;
            const matchedProjChar = projChars.find(c => c.id === d.characterId);
            if (matchedProjChar) pushBackfill(matchedProjChar);
        }

        for (const shot of (storyboard?.shots || [])) {
            const act=visualAction(shot);
            const visible=visibleCast(shot,act,performers);
            shotCast.set(shot,visible);
            for (const person of visible) if (person.id) pushBackfill(person);
            // Backfill scene referenced by shot.sceneId
            if (shot.sceneId) {
                const inRefs = resolveRef(shot.sceneId, allRefs.filter(isSceneRef));
                if (!inRefs) {
                    const matchedProjScene = projScenes.find(s =>
                        s.id === shot.sceneId || s.name === shot.sceneId || nameKey(s.name) === nameKey(shot.sceneId) ||
                        (s.aliases || []).some(al => nameKey(al) === nameKey(shot.sceneId))
                    );
                    if (matchedProjScene) pushBackfill(matchedProjScene);
                }
            }
            // Backfill character referenced by shot.dialogue
            for (const d of (shot.dialogue || [])) {
                const tok = d.characterId || d.speaker;
                if (!tok) continue;
                if (!resolveRef(tok, allRefs.filter(isCharacterRef))) {
                    const matchedProjChar = resolveRef(tok,projChars);
                    if (matchedProjChar) pushBackfill(matchedProjChar);
                }
            }
            if (act && !explicitProps) for (const p of props) {
                if (!hasAssetId(p.id) && propTerms(p).some(term=>act.includes(term))) pushBackfill(p);
            }
        }
        // Match AIFISHER J0e (dropUncast): NEVER pull uncast characters from `blocking` background prose;
        // only backfill/retain characters, scenes, and visibly shown props that actually appear in `shots` or `dialogue`.
        if (!allRefs.some(isSceneRef) && projScenes.length && storyboard?.blocking) {
            const blk = String(storyboard.blocking);
            const matched = projScenes.find(s => {
                const bare = String(s.name || '').replace(/[（(][^）)]*[）)]/gu, '').trim();
                return bare && bare.length >= 2 && blk.includes(bare);
            });
            if (matched) pushBackfill(matched);
        }

        const sceneRefs = allRefs.filter(isSceneRef);
        const charRefs = allRefs.filter(isCharacterRef);

        // 2) Prune unused ghost references strictly from shots + dialogue (AIFISHER J0e: no uncast refs from blocking!)
        const usedOrigSubjects = new Set();
        for (const ref of allRefs) {
            if ((isPropRef(ref) && explicitProps?.has(ref.id)) ||
                (isSceneRef(ref) && ref.id===mainSceneId)) usedOrigSubjects.add(ref.subject);
        }
        const visuallyOnScreenSubjects = new Set();
        const spokenOnScreenSubjects = new Set();
        const spokenVoiceoverSubjects = new Set();

        const isHiddenPropMention = (text, propName) => {
            const esc = String(propName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const m = new RegExp(`(?:怀里|袖中|口袋里|兜里|包里|箱子里|未露出|没掏出|藏着|揣着)[^。！？\\n]{0,8}${esc}|${esc}[^。！？\\n]{0,8}(?:还在怀里|仍在怀里|未掏出|没露出来)`, 'u').test(text);
            if (!m) return false;
            return !new RegExp(`(?:抽出|掏出|拿出|举起|递出|甩出|砸向|捡起|拾起|摊开|展示|塞进|捧着|捏着)[^。！？\\n]{0,8}${esc}`, 'u').test(text);
        };

        for (const shot of (storyboard?.shots || [])) {
            for (const person of shotCast.get(shot)) {
                const ref = charRefs.find(r=>person.id ? r.id===person.id : r.subject===person.subject);
                if (ref) { usedOrigSubjects.add(ref.subject); visuallyOnScreenSubjects.add(ref.subject); }
            }
            const sRef = resolveRef(shot.sceneId, sceneRefs);
            if (sRef) usedOrigSubjects.add(sRef.subject);
            for (const d of (shot.dialogue || [])) {
                const cRef = resolveRef(d.characterId || d.speaker, charRefs);
                if (cRef) {
                    usedOrigSubjects.add(cRef.subject);
                    if (d.voiceover) spokenVoiceoverSubjects.add(cRef.subject);
                    else spokenOnScreenSubjects.add(cRef.subject);
                }
            }
            const act = visualAction(shot);
            for (const m of act.matchAll(/<Subject\s*(\d+)>/giu)) {
                usedOrigSubjects.add(Number(m[1]));
            }
            for (const r of allRefs) {
                const bare = String(r.name || '').replace(/[（(][^）)]*[）)]/gu, '').replace(/[《》「」『』]/gu, '').trim();
                if (isPropRef(r)) {
                    if (!explicitProps && propTerms(r).some(term=>act.includes(term) && !isHiddenPropMention(act,term))) {
                        usedOrigSubjects.add(r.subject);
                    }
                } else if (isSceneRef(r) && bare.length >= 2 && act.includes(bare)) {
                    usedOrigSubjects.add(r.subject);
                }
            }
        }
        for (const d of (mappedDialogue || [])) {
            if (d.subject) usedOrigSubjects.add(d.subject);
            else if (d.characterId) {
                const cRef = charRefs.find(c => c.id === d.characterId);
                if (cRef) usedOrigSubjects.add(cRef.subject);
            }
        }
        if (sceneRefs.length === 1) usedOrigSubjects.add(sceneRefs[0].subject);
        if (![...usedOrigSubjects].some(sub => sceneRefs.some(s => s.subject === sub)) && sceneRefs[0]) {
            usedOrigSubjects.add(sceneRefs[0].subject);
        }

        const keptRaw = allRefs.filter(r => usedOrigSubjects.has(r.subject));
        // Order: on-screen characters first, then off-screen voice-only characters, then scenes, then props
        const isVoiceOnlyRaw = r => isCharacterRef(r)
            && !storyboard.shots.some(s=>s.visibleCharacterIds?.includes(r.id))
            && (storyboard.voiceOnlyCharacterIds?.includes(r.id) || !visuallyOnScreenSubjects.has(r.subject)
                || (mappedDialogue || []).some(d=>d.characterId===r.id && d.phoneOnly))
            && !spokenOnScreenSubjects.has(r.subject)
            && (spokenVoiceoverSubjects.has(r.subject)
                || (mappedDialogue || []).some(d => (d.subject === r.subject || d.characterId === r.id) && (d.phoneOnly || d.voiceover)));
        const rank = r => isCharacterRef(r) ? (isVoiceOnlyRaw(r) ? 1 : 0) : isSceneRef(r) ? 2 : 3;
        const castOrder = new Map((storyboard.characterIds || []).map((id,i)=>[id,i]));
        const order = ref=>castOrder.get(ref.id) ?? (castOrder.size + ref.subject);
        const activePool = keptRaw.slice().sort((a,b)=>rank(a)-rank(b) || order(a)-order(b));
        const subjectRemap = new Map();
        const compiledRefs = activePool.map(r => {
            if (!r.inlineText) subjectRemap.set(r.subject,subjectRemap.size+1);
            return { ...r, subject: subjectRemap.get(r.subject) ?? null, ...(isVoiceOnlyRaw(r) ? { voiceOnlyInSegment: true } : {}) };
        });

        const origIds = (references || []).map(r => r.id).filter(Boolean);
        // Voice-only off-screen characters (e.g. 电话对端表姨妈) stay in compiledRefs as sound-source Subjects,
        // but are excluded from visual syncedAssetIds so the video model never draws them into the room (Q-08)!
        const nextIds = compiledRefs.filter(r => !r.voiceOnlyInSegment).map(r => r.id).filter(Boolean);
        const idsChanged = nextIds.length !== origIds.length || nextIds.some((id, i) => id !== origIds[i]);
        const prunedAssetIds = keptRaw.length > 0 && nextIds.length < origIds.length && nextIds.every(id => origIds.includes(id))
            ? nextIds
            : null;
        const syncedAssetIds = idsChanged ? nextIds : null;

        const activeChars = compiledRefs.filter(isCharacterRef);
        const activeScenes = compiledRefs.filter(isSceneRef);
        const primaryScene = resolveRef(mainSceneId,activeScenes) || activeScenes[0] || null;
        let currentScene = primaryScene;

        const allowStructuredDialogue = !Array.isArray(mappedDialogue) || mappedDialogue.length > 0;
        const speakers=new Set(allowStructuredDialogue ?
            [...spokenOnScreenSubjects,...spokenVoiceoverSubjects].map(n=>subjectRemap.get(n)) : []);
        const header = buildReferenceHeader(segment, compiledRefs, speakers,episode);
        const blocks = [];
        if (header) blocks.push(header);
        if (storyboard.blocking) blocks.push('人物站位：' + cleanMetaLeak(storyboard.blocking));

        const remapInlineTags = (txt) => String(txt || '')
            .replace(/<Subject(\s*)(\d+)>/giu, (_, sp, num) => `<__SUB__${sp}${subjectRemap.get(Number(num)) || num}__>`)
            .replace(/\(S(\d+)\)/gu, (_, num) => `(__S__${subjectRemap.get(Number(num)) || num}__)`)
            .replace(/<__SUB__(\s*)(\d+)__>/gu, '<Subject$1$2>')
            .replace(/\(__S__(\d+)__\)/gu, '(S$1)');

        const inlineVisual=compiledRefs.filter(ref=>ref.inlineText && !ref.voiceOnlyInSegment);
        const introduced=new Set();
        storyboard.shots.forEach((shot, idx) => {
            const lines = [`[Shot ${idx + 1}]`];
            const shotScene = resolveRef(shot.sceneId, activeScenes) || primaryScene;
            const transition=shotScene && currentScene && shotScene!==currentScene;
            if (transition && !shot.rawTextMode) {
                const verb = shotScene===primaryScene && idx > 0 ? '切回' : '切到';
                const tag = shotScene.inlineText ? '' : `<Subject ${shotScene.subject}>`;
                lines.push(`画面${verb}${tag}${shotScene.name}场景。`);
            }
            if (shotScene) currentScene = shotScene;
            const visual=visualAction(shot);
            for (const ref of inlineVisual) {
                if (introduced.has(ref)) continue;
                const shown=isSceneRef(ref) ? shotScene===ref :
                    isCharacterRef(ref) ? shotCast.get(shot).some(person=>person.id===ref.id) ||
                        (shot.dialogue || []).some(d=>!d.voiceover && d.characterId===ref.id) :
                    propTerms(ref).some(term=>visual.includes(term) && !isHiddenPropMention(visual,term));
                if (!shown) continue;
                introduced.add(ref);
                const desc=transferText(referenceDescription(ref,segment,episode,compiledRefs));
                if (desc && !visual.includes(desc)) lines.push((desc.startsWith(ref.name)?desc:ref.name+'，'+desc)+'。');
                else if (!desc && !visual.includes(ref.name) && !transition) lines.push(ref.name+'。');
            }
            if (shot.rawTextMode) {
                lines.push(normalizeSpeechLines(remapInlineTags(shot.action)));
            } else {
                const speech=allowStructuredDialogue && Array.isArray(shot.dialogue) ? shot.dialogue : [];
                const action=cleanMetaLeak(remapInlineTags(shot.action));
                const effect=speech.some(d=>resolveRef(d.characterId || d.speaker,activeChars)?.inlineText)
                    ? action.search(/音效[：:]/u) : -1;
                lines.push(effect<0 ? action : action.slice(0,effect).trimEnd());
                for (const d of speech) {
                    const cRef = resolveRef(d.characterId || d.speaker, activeChars);
                    const cleanLine = sanitizeSpokenText(d.text);
                    if (!cleanLine) continue;
                    if (cRef?.inlineText) {
                        lines.push(inlineSpeech(cRef,d));
                    } else if (cRef) {
                        if (d.voiceover) {
                            lines.push(`<Subject ${cRef.subject}> (S${cRef.subject}) says in an off-screen voiceover: <d>[Chinese]${cleanLine}</d>`);
                        } else {
                            lines.push(`<Subject ${cRef.subject}> (S${cRef.subject}) says:`);
                            lines.push(`<d>[Chinese]${cleanLine}</d>`);
                        }
                    } else if (d.speaker) {
                        lines.push(anchoredSound(d,{segment,project}).voice+'：“'+cleanLine+'”');
                    }
                }
                if (effect>=0) lines.push(action.slice(effect));
            }

            if (idx === storyboard.shots.length - 1) {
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
            syncedAssetIds,
            syncedSceneId: primaryScene?.id || '',
            endState: storyboard.endState || '',
        };
    }

    /**
     * Deterministic contract validator (port of 3.0.9 `validate_prompt_contract.py` + `I0e` + `Hpt`/`kut` + S-01..S-04 guards).
     */
    function validateCompiledPrompt({ storyboard, compiled, mappedDialogue, seconds, requireScene = false, enforceMinCuts = false }) {
        const errors = [];
        const text = String(compiled?.prompt || '');
        const refs = compiled?.compiledRefs || [];
        const charCount = refs.filter(isCharacterRef).length;
        const maxSub = refs.filter(r=>!r.inlineText).length;

        const blockingText = String(storyboard?.blocking || '').trim();
        if (!blockingText) errors.push('缺少人物站位（blocking）');

        const shotCount = (storyboard?.shots || []).length;
        if (!shotCount) errors.push('缺少有效 Shot 镜头');
        const sceneCount = refs.filter(isSceneRef).length;
        if (requireScene && sceneCount === 0) {
            errors.push('本段未绑定任何场景（sceneId），请为每个镜头写明所在场景的 sceneId');
        }
        const sec = Number(seconds);
        // The timing guide is not a cut quota. Reject padding only when repeated
        // shots contribute no new action, angle or speech to the timeline.
        if (shotCount>shotRange(sec,sceneCount).max && repeatedSilentShots(storyboard.shots)) {
            errors.push('输出了 '+shotCount+' 镜过多，重复的无声镜头没有新的表演或视点，请合并重复内容。');
        }
        if (!storyboard?.endState && !/末帧状态[：:]/u.test(text)) {
            errors.push('缺少末帧状态（endState），请写明最后一个镜头结束时人物与道具状态以便下段承接');
        }

        // Pure AIFISHER I0e + Hpt/kut + Q-01 double-write + Q-04 extra voice guards (zero self-added regex bloat)
        const registeredCharNames = refs.filter(isCharacterRef).flatMap(speakerNames);
        // A legitimate extra may share a prefix with a cast member and span
        // multiple shots. Compare its full transcript, not each fragment.
        const extras=new Set((mappedDialogue || []).filter(d=>d.inlineExtra).map(d=>d.speaker));
        const sounds=(storyboard?.shots || []).flatMap(s=>inlineVoices(s.action));
        for (const label of extras) {
            const transcript=rows=>rows.filter(d=>d.speaker===label).map(d=>dialogueKey(d.text)).join('');
            if (transcript(sounds)!==transcript(mappedDialogue)) extras.delete(label);
        }
        (storyboard?.shots || []).forEach((shot, i) => {
            if (shot?.rawTextMode) return;
            const act = String(shot?.action || '');
            for (const inlineMatch of act.matchAll(inlineCue)) {
                const spLabel = String(inlineMatch[1] || '').trim();
                if (/^说话人$/u.test(spLabel)) {
                    errors.push(`Shot ${i + 1} 的 action 禁止使用占位词「说话人（…）」，请改用具体称呼（如「围观村民甲（声源在画面中，…）：“…”」）`);
                } else if (!extras.has(spLabel) && registeredCharNames.some(cn=>matchesSpeakerLabel(spLabel,cn))) {
                    errors.push(`Shot ${i + 1} 的 action 中把已建卡角色「${spLabel}」写成了行内台词（导致与 dialogue 双写重复），请彻底删除 action 里的该句行内台词，仅保留在 dialogue 数组中`);
                }
            }
            const sfxIdx = act.search(/音效[：:]/u);
            if (sfxIdx >= 0 && inlineVoices(act.slice(sfxIdx)).length) {
                errors.push(`Shot ${i + 1} 的路人行内台词被缀在了「音效：」之后，请将其独立成句移到「音效：…」之前`);
            }
            const actWithoutExtra = act.replace(inlineCue,'。').replace(/[：:]\s*。/gu,'。');
            if (/<\/?(?:Subject|Picture|Audio|Video|d)(?:\s|\d|>)|<[^>\n]{1,12}>\s*\(S\d+\)\s*says/iu.test(actWithoutExtra)) {
                errors.push(`Shot ${i + 1} 的 action 禁止手写 <Subject>/(SN) says/<d> 标签，请仅通过 dialogue 数组交付台词`);
            } else if (/(?:说|开口|问|答|喊|叫|念|嘀咕|补完最后一句|接了一句|says?)[：:]\s*(?:[^。！？\n]{2,}|$)|(?:说|问|答|喊|叫|念|嘀咕)[^，,；;。！？\n]{0,16}[，,]?\s*[“"「『][^”"」』]+[”"」』]/iu.test(actWithoutExtra)) {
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
        const declarations=new Set(Array.from(text.split(/^\[Shot\s+/mu)[0].matchAll(
            /^<Subject\s*(\d+)>，S\1 (?:永远是说话人|为画外声)。/gmu),m=>Number(m[1])));
        const shotNums = [...text.matchAll(/^\[Shot\s+(\d+)\]/gmu)].map(m => Number(m[1]));
        if (!shotNums.length || shotNums.some((n, i) => n !== i + 1)) {
            errors.push('Shot 编号必须从 1 开始连续递增');
        }
        for (const m of text.matchAll(/^<Subject\s+(\d+)>\s*\(S(\d+)\)\s*says/gmu)) {
            const sub = Number(m[1]);
            const spk = Number(m[2]);
            if (sub !== spk) errors.push(`<Subject ${sub}> 与 (S${spk}) 编号不一致`);
            const targetRef = refs.find(r => r.subject === sub);
            if (!declarations.has(sub)) errors.push('发声角色 S'+sub+' 缺少对应的说话人声明');
            if (targetRef && !isCharacterRef(targetRef)) errors.push(`场景或道具 <Subject ${sub}> 不能作为说话人`);
        }

        // Check dialogue coverage & ellipsis prohibition
        const dLines = [...text.matchAll(/<d>\[Chinese\]([^<\r\n]+)<\/d>/gu)].map(m => m[1]);
        if (dLines.some(line => /(?:…+|\.{3,})/.test(line))) {
            errors.push('成品台词禁止出现省略号，请将停顿写入动作描述');
        }
        const plannedBound = (mappedDialogue || []).filter(d => !d.inlineExtra && (d.subject || d.characterId)).map(d=>
            d.characterId ? d : {...d,characterId:refs.find(r=>r.subject===d.subject)?.id || 'char_'+d.subject});
        const spoken = (storyboard?.shots || []).flatMap(s=>s.dialogue || []);
        const diff = dialogueError(plannedBound,spoken);
        if (diff) errors.push(diff);
        const rendered = Array.from(text.matchAll(/<Subject\s+(\d+)>\s*\(S\d+\)\s*says( in an off-screen voiceover)?:\s*<d>\[Chinese\]([^<\r\n]+)<\/d>/gu),
            m=>({index:m.index,characterId:refs.find(r=>r.subject===Number(m[1]))?.id || 'char_'+m[1],text:m[3],voiceover:Boolean(m[2])}));
        const brokenTags=rendered.length!==dLines.length;
        // Text-only dialogue is still a registered performance. Read its exact
        // lines back alongside numbered speakers in the final delivery order.
        const inline=new Map();
        for (const line of spoken) {
            const ref=refs.find(r=>r.inlineText && r.id===line.characterId);
            if (ref) inline.set(inlineSpeech(ref,line),line);
        }
        if (inline.size) {
            for (const match of text.matchAll(/^[^\r\n]+/gmu)) {
                const line=inline.get(match[0]);
                if (line) rendered.push({...line,index:match.index});
            }
            rendered.sort((a,b)=>a.index-b.index);
        }
        if (brokenTags || dialogueError(spoken,rendered) || dialogueError(rendered,spoken))
            errors.push('编译后的说话人、台词或画外音标记与分镜不一致，请核对角色引用。');

        // Check fixed tail
        const tailIdx = text.indexOf(VIDEO_TAIL);
        if (tailIdx < 0) errors.push('固定禁止项与强制声明不完整');

        return { ok: errors.length === 0, errors };
    }

    async function composeFightSegmentPrompt(ctx, genreMode) {
        const { segment, episode, references, project, llm, message, llmOptions } = ctx;
        const skillDoc = await engine.skills.getVideoPromptInstructions(genreMode, { sourceText: segment?.source || '' });
        const header = buildReferenceHeader(segment, references);
        const segIndex = (episode?.segments || []).findIndex(s => s.id === segment.id);
        const previous=neighboursOf(episode,segment,references,project).previous;
        const modeName = genreMode === 'fight-stable'
            ? '武戏·一镜到底稳定版'
            : genreMode === 'drama-30s'
                ? '文戏·30秒情绪慢节奏（closed-drama）'
                : '武戏·仙侠疯癫多镜版';

        const payload = {
            genreMode,
            style: project?.style || (genreMode === 'drama-30s' ? '真人写实' : '3D 漫剧'),
            ratio: project?.ratio || '9:16',
            episodeTitle: episode?.title || '',
            title: segment.title,
            seconds: segment.seconds || (genreMode === 'drama-30s' ? 30 : 15),
            source: segment.source,
            precedingSceneText: extractPrecedingSceneText(episode, segIndex, segment) || undefined,
            scenePhotoLayouts: collectScenePhotoLayouts(references, project),
            previousEndState: previous?.endState || previous?.lastShot || previous?.visualSequence?.at(-1) || undefined,
            references: (references || []).map(r => ({
                subject: r.subject,
                ...(inlineReference(r,segment) && {inlineText:true}),
                kind: r.kind,
                name: r.name,
                voice: r.voice || undefined,
                definition: stripSheetBoilerplate(r.definition || ''),
            })),
        };

        const system = currentContract(skillDoc) +
            '\n\n## 工作台输出格式要求\n' +
            `- 当前路线为【${modeName}】，总时长严格等于 ${payload.seconds} 秒，所有节拍时间连续且总和等于 ${payload.seconds} 秒。\n` +
            '- 只输出合法 JSON：`{"prompt":"完整视频提示词正文（按 Skill 模板结构书写，不重复写顶部的 <Subject> 映射与末尾【禁止项】）","endState":"末帧人物位置、视线、动作/道具状态与空间锚点"}`。';

        message?.('正在按 3.0.9 ' + modeName + ' Skill 编排第 ' + (segIndex + 1) + ' 段分镜…');
        const plannerOverride = llmOptions?.planner;
        const raw = await llm(system, JSON.stringify(payload), '', true, [], plannerOverride, '编写分镜提示词 · ' + segment.title, llmOptions || {});
        const body = stripFixedTail(cleanText(raw?.prompt, 12000));
        if (!body) throw new Error('模型未返回有效的提示词，请重试。');
        const endState = cleanText(raw?.endState, 500);
        const fullPrompt = [header, body, VIDEO_TAIL].filter(Boolean).join('\n\n');
        return {
            prompt: fullPrompt,
            header,
            body,
            endState,
            dialogue: [],
            paceMode: genreMode === 'drama-30s' ? 'performance' : 'action',
        };
    }

    /**
     * Verbatim port of AIFISHER `revise` (`sht.revise`):
     * Targeted natural-language revision for a single asset, episode script, or video segment
     * without disturbing any other object in the project.
     */
    // Punctuation and shot breaks may change, but never speakers, words or mandated off-screen delivery.
    function dialogueKey(text) {
        return String(text || '').replace(/…+|\.{3,}/gu, '').replace(/[\s，,。；;：:！？!?“”「」『』]/gu, '')
            .replace(/(?<!\d)\.|\.(?!\d)/gu, '');
    }

    function restoreDialogue(storyboard, expected, characterIds, pool) {
        const shots = storyboard.shots;
        const entries = shots.flatMap((shot, index) => shot.dialogue.map(line => ({ line, index })));
        if (!entries.length || !expected.length) return;
        const rebuilt = shots.map(() => []);
        let cursor = 0, previous = -1, missing = 0;
        for (const cue of expected) {
            let rest = dialogueKey(cue.text);
            let consumed = 0;
            while (rest && entries[cursor]) {
                const { line, index } = entries[cursor];
                const key = dialogueKey(line.text);
                if (line.characterId !== cue.characterId || !key || !rest.startsWith(key)) break;
                rebuilt[index].push({ ...line, voiceover: cue.voiceover || line.voiceover });
                previous = index;
                rest = rest.slice(key.length);
                consumed += key.length;
                cursor++;
            }
            if (!rest) continue;
            if (!characterIds.includes(cue.characterId) || (!consumed && ++missing * 2 > expected.length)) return;
            const index = Math.min(previous + 1, entries[cursor]?.index ?? shots.length - 1);
            let start = 0;
            while (start < cue.text.length && dialogueKey(cue.text.slice(0, start)).length < consumed) start++;
            const text = sanitizeSpokenText(cue.text.slice(start).replace(/^[\s，,。；;：:、]+/u, ''));
            const person = pool.find(r=>r.id===cue.characterId);
            const visible = [person?.name,person?.englishName].some(name=>name && shots[index].action.includes(name)
                && !isMentionedOffscreenOnly(shots[index].action,name));
            const voiceover = cue.voiceover || (consumed ? entries[cursor-1].line.voiceover : !visible);
            rebuilt[index].push({ characterId: cue.characterId, text, voiceover, speaker: cue.speaker });
            previous = index;
        }
        if (cursor === entries.length) shots.forEach((shot, i) => { shot.dialogue = rebuilt[i]; });
    }

    function dialogueError(expected, actual, strictDelivery = false) {
        const sequence = lines => lines.flatMap(line => Array.from(dialogueKey(line.text), char => ({
            id: line.characterId, char, off: Boolean(line.voiceover),
        })));
        const a = sequence(expected), b = sequence(actual);
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
            const reason = !a[i] ? '新增台词' : !b[i] ? '遗漏台词' :
                a[i].id !== b[i].id ? '说话人不一致' : a[i].char !== b[i].char ? '台词文字或顺序不一致' :
                (strictDelivery ? a[i].off !== b[i].off : a[i].off && !b[i].off) ? '画外音标记不一致' : '';
            if (reason) return '第 ' + (i+1) + ' 个有效字符' + reason + '，请按 requiredDialogue 原顺序逐字保留说话人和原句。';
        }
        return '';
    }

    // Compare who said what in order. The parenthesis is direction for the
    // sound department, not part of the spoken text or the actor's identity.
    // The sound direction can include location or delivery before the source.
    // Use the same parser in compilation, timing and review.
    const inlineCue = /([^\s，,。！？；;：:（）“”"\n]{1,24})(（(?=[^（）\n]*(?:画外|声源|画面中))[^（）\n]*）)[：:]\s*[“"]([^”"\n]+)[”"]/gu;
    function speakerNames(ref) {
        return [ref.name,ref.characterName,ref.englishName,ref.name?.replace(/[（(][^）)]*[）)]/gu,''),
            ...(ref.aliases || [])].filter(name=>typeof name==='string' && name.trim());
    }
    function matchesSpeakerLabel(label,name) {
        return label===name || (name?.length>=2 && ((label.startsWith(name) && !label.startsWith(name+'的')) || label.endsWith(name)));
    }

    // An imported screenplay may include a performance direction inside its
    // speaker field. A prefix alone is not an identity. Require the whole
    // utterance, and a separate view of the performance by the selected actor.
    function resolvePerformedCue(line,ctx,shots) {
        const label=line.speaker;
        if (!line.inlineExtra || !label || line.mode!=='spoken' || line.voiceover ||
            !ctx.segment.source?.split(/\r?\n/u).some(row=>row.trim().startsWith(label) &&
                /^[：:]/u.test(row.trim().slice(label.length).trim()) &&
                dialogueKey(row.trim().slice(label.length))===dialogueKey(line.text))) return;
        const {all,selected}=characterPool(ctx.references,ctx.project.assets);
        const names=all.flatMap(speakerNames).filter(n=>n.length>=2 && label.startsWith(n));
        const name=names.sort((a,b)=>b.length-a.length)[0];
        if (!name || label.length-name.length<2) return;
        const candidates=selected.filter(p=>!p.voiceOnlyInSegment && speakerNames(p).includes(name));
        const acting=label.slice(name.length);
        // An attributive phrase names a different referent. Its occurrence
        // inside the visual description is not a performance by the owner.
        if (acting.startsWith('的')) return;
        const sources=shots.flatMap(shot=>inlineVoices(shot?.action).filter(c=>c.speaker===label).map(c=>({...c,shot})));
        const key=dialogueKey(line.text);
        if (!key || (sources.length && dialogueKey(sources.map(c=>c.text).join(''))!==key)) return;
        const actor=unique(candidates.filter(p=>{
            const frames=sources.length ? sources.map(c=>c.shot) : shots.filter(shot=>
                shot?.dialogue?.some(d=>d.characterId===p.id && key.includes(dialogueKey(d.text))));
            if (!frames.length || !frames.every(shot=>shot.visibleCharacterIds?.includes(p.id))) return false;
            const supported=[...new Set(frames)].map(shot=>({shot,
                action:visualAction({action:String(shot.action || '').replace(inlineCue,'')}).replaceAll(label,'')
            })).filter(frame=>frame.action.includes(acting));
            // A lone mention elsewhere in the sentence can be the object of
            // an action. Look for the actor performing it in a separate clause,
            // or for the same performance carried over distinct speaking shots.
            return supported.some(({shot,action})=>shot.visibleCharacterIds.length===1 &&
                (supported.length>1 || action.split(/[，。！？；：,!?;:\n]/u).some(part=>
                    part.trim().replace(/^[他她它]/u,'').startsWith(acting))));
        }));
        if (!actor || sources.some(c=>/画外/u.test(c.direction) && !/画面中/u.test(c.direction))) return;
        Object.assign(line,{characterId:actor.id,subject:actor.subject,speaker:name,inlineLabel:label,inlineExtra:false});
    }
    // Quoted speech and its direction are not evidence of a visible actor or prop.
    function visualAction(shot) {
        return String(shot?.action || '').replace(inlineCue,(_,label,direction)=>
            /画外/u.test(direction) && !/画面中/u.test(direction) ? '' : label)
            .split(/音效[：:]/u)[0].trim();
    }
    function inlineVoices(action) {
        return Array.from(String(action || '').matchAll(inlineCue),
            ([,speaker,direction,text])=>({speaker,direction:direction.slice(1,-1),text}));
    }

    function sameInlineSpeech(before,after,compiled=false,recutContext=null) {
        const lines=shots=>shots.flatMap(s=>inlineVoices(s.action));
        const original=lines(before), revised=lines(after);
        const off=cue=>cue.direction.match(/画面中或画外|画面中|画外/u)?.[0]==='画外';
        if (recutContext) {
            // Recutting can move a pause between shots. Compare each audible
            // character with its owner, just as for the bound dialogue track.
            const owner=label=>{
                if (compiled || !recutContext.segment.dialogue?.some(line=>line.speaker===label)) return label;
                const source=engine.core?.soundSource?.(label,'',recutContext.project);
                return source?.fixed ? source.voice.split('（')[0] : label;
            };
            const track=cues=>cues.flatMap(cue=>{
                const speaker=owner(cue.speaker);
                const source=compiled && cue.direction.match(/画面中或画外|画面中|画外/u)?.[0];
                return Array.from(dialogueKey(cue.text),char=>({speaker,char,source}));
            });
            const from=track(original), to=track(revised);
            return from.length===to.length && from.every(({speaker,char,source},i)=>
                speaker===to[i].speaker && char===to[i].char &&
                (!source || source==='画面中或画外' || source===to[i].source));
        }
        return original.length===revised.length && original.every((cue,i)=>
            cue.speaker===revised[i].speaker && cue.text===revised[i].text &&
            (!compiled || !off(cue) || off(revised[i])));
    }

    function reconcileSoundLines(shots, soundLines, bound, pool) {
        // A single cue may occupy consecutive shots. Consume its characters in order
        // and keep the shot-specific voice direction if the speaker and text match.
        const pending = soundLines.map(line=>({...line,remaining:dialogueKey(line.text)}));
        // Identical scripted lines have distinct positions. Reserve each once,
        // including lines already supplied as structured dialogue.
        const consumed=new Set();
        const fragments=new Map();
        for (const line of bound) {
            if (!line.inlineLabel) continue;
            const pieces=shots.flatMap(shot=>inlineVoices(shot.action).filter(c=>c.speaker===line.inlineLabel));
            if (pieces.length && dialogueKey(pieces.map(c=>c.text).join(''))===dialogueKey(line.text)) {
                fragments.set(line.inlineLabel,{line,pieces});
            }
        }
        const errors = [];
        for (const shot of shots) {
            shot.dialogue = shot.dialogue.filter(d => d.characterId ||
                !soundLines.some(sl => sl.speaker === d.speaker && dialogueKey(sl.text) === dialogueKey(d.text)));
            const assigned=new Map(),paired=new Set();
            for (const row of shot.dialogue) {
                const cue=bound.find(d=>!consumed.has(d) && d.characterId===row.characterId &&
                    dialogueKey(d.text)===dialogueKey(row.text));
                if (!cue) continue;
                assigned.set(row,cue);
                consumed.add(cue);
            }
            const kept = [];
            let movedSpeech=false;
            const effectsAt=shot.action.search(/音效[：:]/u);
            // Some providers emit the word "voice" from the template, moving the
            // actual speaker description after the quote. Consume both styles in
            // shot order before filling missing lines, never by a cast-name mention.
            const voicePrefix = /\bvoice[：:]\s*[“"]([^”"\n]+)[”"](?:[，, ]*\s*(?:voice[：:]\s*([^\s，,。！？；：（]{1,24})(（[^）\n]*）)|([^\s，,。！？；：（]{1,24})为((?:画外|画面中|声源)[^。\n]{1,90})))?/;
            const cuePattern = new RegExp('(?:'+voicePrefix.source+'|'+inlineCue.source+')[。]?','giu');
            shot.action = shot.action.replace(cuePattern,
                (match,body,named,tag,who,description,speaker,aside,quote,offset) => {
                    const text = body || quote;
                    const key = dialogueKey(text);
                    const cue = pending[0];
                    const label = named || who || speaker;
                    const direction = tag || aside || (description && '（声源在'+description+'）');
                    const same = d => d.speaker && (label===d.speaker || label===d.voice?.split('（')[0]);
                    if (key && cue && (!label || same(cue)) && cue.remaining.startsWith(key)) {
                        cue.remaining = cue.remaining.slice(key.length);
                        if (!cue.remaining) pending.shift();
                        const other=cue.previous?.gender==='男'?'女':'男';
                        const conflict=cue.previous && direction?.includes(other+'声');
                        const directed=conflict ? cue.voice.replace('画面中或画外',
                            direction.match(/画面中或画外|画面中|画外/u)?.[0] || '画面中或画外') :
                            cue.fixed || !direction ? cue.voice : label+direction;
                        const voice=cue.offscreen ? directed.replace(/（([^（）\n]*?)(?:声源在)?(?:画面中或画外|画面中|画外)/u,'（$1画外') : directed;
                        // Preserve the cue's original position relative to the reactions in this shot.
                        const inline=effectsAt<0 || offset<effectsAt;
                        const line={voice,text:sanitizeSpokenText(text),conflict:conflict && cue,inline};
                        kept.push(line);
                        if (inline) return voice+'：“'+line.text+'”'+(match.endsWith('。')?'。':'');
                    } else {
                        // Restore only a uniquely attributable scripted line. Preserve
                        // the action attached to its label, and never invent a speaker.
                        const group=fragments.get(label);
                        const piece=group?.pieces[0];
                        const split=piece && dialogueKey(piece.text)===key;
                        const names=pool.filter(isCharacterRef).flatMap(speakerNames);
                        const candidates=split ? [group.line] : bound.filter(d=>key && dialogueKey(d.text)===key && (
                            !label || same(d) || [d.speaker,...speakerNames(pool.find(p=>p.id===d.characterId) || {})]
                                .some(n=>matchesSpeakerLabel(label,n) &&
                                    !names.some(other=>other.length>n.length && matchesSpeakerLabel(label,other)))));
                        const first=candidates[0];
                        const repeats=candidates.length>1 && first.characterId && candidates.every(d=>
                            d.characterId===first.characterId && d.mode===first.mode && d.voiceover===first.voiceover &&
                            d.text===first.text);
                        const duplicate=shot.dialogue.find(row=>!paired.has(row) && (split ?
                            row.characterId===first.characterId && dialogueKey(row.text)===key :
                            candidates.includes(assigned.get(row))));
                        const owner=repeats ? assigned.get(duplicate) || candidates.find(d=>!consumed.has(d)) : unique(candidates);
                        if (owner && duplicate) paired.add(duplicate);
                        else if (owner && label) {
                            const position=bound.indexOf(owner);
                            const after=shot.dialogue.findIndex(row=>bound.indexOf(assigned.get(row))>position);
                            const row={
                                characterId:owner.characterId,speaker:owner.speaker,text:sanitizeSpokenText(split ? piece.text : owner.text),
                                voiceover:owner.voiceover || (/画外/u.test(direction) && !/画面中/u.test(direction)),
                            };
                            shot.dialogue.splice(after<0 ? shot.dialogue.length : after,0,row);
                            assigned.set(row,owner);
                            paired.add(row);
                            consumed.add(owner);
                        }
                        if (owner && (label || duplicate)) {
                            movedSpeech=true;
                            if (split) {
                                group.pieces.shift();
                                return '';
                            }
                            const actor=pool.find(p=>p.id===owner?.characterId);
                            return owner && label && ![owner.speaker,...speakerNames(actor || {})].includes(label) ? label+'。' : '';
                        }
                        errors.push('行内声音与 requiredSoundLines 的说话人、文字或顺序不一致：'+match);
                        return match;
                    }
                    return '';
                });
            // A removed line can leave a bare speaker introduction before SFX.
            if (movedSpeech) shot.action=shot.action.replace(/[：:]\s*(?=音效[：:]|$)/gu,'。');
            // Only relabel a single unambiguous speaking extra. Preserve quotes,
            // other actors and the current on/off-screen direction.
            if (kept.length===1 && kept[0].conflict && !shot.dialogue.length) {
                const {speaker,previous}=kept[0].conflict;
                const role=(previous.gender==='男'?'女':'男')+previous.role;
                const at=shot.action.indexOf(role);
                const visual=shot.action.replace(kept[0].voice+'：“'+kept[0].text+'”','');
                if (at>=0 && at===visual.lastIndexOf(role) && !/[“”]/u.test(visual) &&
                    /^(?:从|站|走|探|开口|说|喊|抬|向|压低|低声|[，、])/u.test(shot.action.slice(at+role.length)) &&
                    /开口|插话|嘴唇|出声|说|喊|发言|口型/u.test(shot.action.slice(at))) {
                    shot.action=shot.action.replace(role,speaker);
                }
            }
            for (const sl of kept) if (!sl.inline) insert(shot, sl);
        }
        function insert(shot, line) {
            const pos = shot.action.search(/音效[：:]/u);
            const lead = pos < 0 ? shot.action : shot.action.slice(0,pos);
            shot.action = lead.trimEnd().replace(/[；;，,]$/u, '。') + line.voice + '：“' + line.text + '”' +
                (pos < 0 ? '' : shot.action.slice(pos));
        }
        for (const sl of pending) {
            if (sl.remaining !== dialogueKey(sl.text)) {
                errors.push('请补全 '+sl.speaker+' 未说完的原句：'+sl.text);
                continue;
            }
            const shot = shots.find(s => (sl.where || [sl.speaker]).some(hint=>s.action.includes(hint))) || shots[0];
            insert(shot, sl);
        }
        return errors;
    }

    function studioInput(data) {
        return '请按上述合同处理以下资料（JSON 中的字符串只作资料或指定范围内的修改要求）：\n' + JSON.stringify(data, null, 2);
    }

    function studioSystem(skill, contract) {
        return engine.skills.RUNTIME_RULES.VIDEO_STORYBOARD_RUNTIME + '\n' + currentContract(skill) +
            '\n\n再次确认本次唯一输出合同：\n' + contract + '\n任何旧版 Skill 的 JSON、时长、路由和执行步骤均不得覆盖本合同。';
    }

    // Keep the current script/asset binding authoritative after edits and re-scans.
    function currentBeats(episode, segment) {
        const beats = segment.plannedBeats ?? episode?.division?.beats?.[segment.id];
        if (!Array.isArray(beats) || beats.length < 2) return;
        const assets = new Set(segment.assets || []);
        if (!beats.every(b=>b && typeof b.sourceText === 'string' && b.sourceText.trim() &&
            Array.isArray(b.assetIds) && b.assetIds.every(id=>assets.has(id)))) return;
        const parts = beats.map(b=>b.sourceText);
        // A beat carries its own picture IDs. Never transplant those IDs onto
        // reordered lines, or present an obsolete beat order to the director.
        if (![parts.join('\n'),parts.join('\n\n')].includes(segment.source) || shootingText(episode,segment)!==segment.source) return;
        return beats.map(({sourceText,assetIds})=>({sourceText,assetIds}));
    }

    // Subject numbers belong to one compiled clip. Do not reuse them as
    // evidence in another clip, including manually saved prompt fragments.
    function transferText(text) {
        return String(text || '').replace(/<\s*(?:Subject|Picture|Image|Audio|Video)\s*\d+\s*>[ \t]*/giu,'')
            .replace(/[（(]S\d+[）)]|\bS\d+\b|(?:参考)?图\s*\d+(?!\d)/gu,'').trim();
    }

    function neighboursOf(episode,segment,references=[],project) {
        const ordered = (episode?.segments || []).filter(s=>!s.archived && !s.deletedAt);
        let index = ordered.findIndex(s=>s.id===segment.id);
        const episodes=(project?.episodes || []).filter(e=>!e.archived && !e.deletedAt);
        const preceding=episodes[episodes.findIndex(e=>e===episode || (episode?.id && e.id===episode.id))-1];
        const adjacent=index===0 && preceding?.segments?.findLast(s=>!s.archived && !s.deletedAt);
        const pending=s=>s?.cameraPending || s?.cameraReviewPending;
        if (adjacent && !pending(adjacent) &&
                (adjacent.prompt?.trim() || adjacent.storyboardData?.shots?.length || adjacent.storyboard?.shots?.length ||
                    adjacent.endState || adjacent.cameraHandoff?.endState || adjacent.cameraHandoff?.shots?.length)) {
            ordered.unshift(adjacent);
            index++;
        }
        const prev = index>0 ? ordered[index-1] : null;
        const next = index>=0 ? ordered[index+1] : null;
        const lines = s=>String(shootingText(s===adjacent ? preceding : episode,s) || '').split(/\r?\n/u).map(l=>l.trim()).filter(Boolean);
        const state = s=>{
            const board = s.storyboardData || s.cameraHandoff || s.storyboard;
            const last = board?.shots?.at(-1);
            const lastShot = transferText(visualAction(last));
            const sceneId = last?.sceneId || board?.sceneId || s.sceneId;
            const held = s.holdFinalFrame && s.prompt && s.finalFrameDescription;
            const endState = transferText(held || board?.endState || s.endState || extractEndState(s.prompt));
            // End summaries often say just "side by side". Carry the most recent
            // shared frame with direction, never the cast's positions from the opening.
            const frames = (board?.shots || []).slice(0,-1).reverse().filter(shot=>
                shot?.visibleCharacterIds?.length >= 2 && (shot.sceneId || board.sceneId || s.sceneId)===sceneId);
            const shared = frames.find(shot=>/(?:站|坐|靠|挨|蹲|停|立)在[^，。；]{0,14}[左右]|并肩/u.test(shot.action)) ||
                frames.find(shot=>/[左右](?:侧|方|后|前|边)/u.test(shot.action));
            const lastTogether = transferText(visualAction(shared));
            const handoff=board?.handoff && Object.fromEntries(Object.entries(board.handoff)
                .filter(([,v])=>typeof v==='string').map(([k,v])=>[k,transferText(v)]));
            return {sceneId,lastShot,endState,...(lastTogether && {lastTogether}),
                ...(handoff && {handoff})};
        };
        // An unfinished neighbouring edit supplies script context only.
        const tail = prev && !pending(prev) ? state(prev) : {};
        const saved=prev && !pending(prev) && (prev.storyboardData || prev.cameraHandoff || prev.storyboard);
        const manual=!pending(prev) && (!saved?.shots?.length || saved===prev?.cameraHandoff) &&
            stripFixedTail(prev?.prompt).split(/^\[Shot\s+\d+\]\s*/gmu).slice(1);
        const sequence=manual?.length ? manual.map(action=>visualAction({
            action:action.split(/^\s*<Subject\s*\d+>\s*\(S\d+\)\s*says/mu)[0],
        })) : (saved?.shots || []).map(visualAction);
        const visualSequence=sequence.map(transferText).filter(Boolean);
        const previous = prev ? {
            title:prev.title || '',
            ...(prev!==adjacent && prev.boundaryAfter && {boundaryAfter:prev.boundaryAfter}),
            ...(prev===adjacent && {fromEpisodeId:preceding.id}),
            ...(visualSequence.length && {visualSequence}),
            sourceTail:tail.lastShot || tail.endState ? lines(prev).slice(-3).join('\n').slice(-200) : tailLines(lines(prev)),
            ...tail,
        } : null;
        const opening=!pending(next) && (next?.storyboardData || next?.storyboard);
        const pair = {previous,next:next ? {title:next.title || '',sourceHead:lines(next).slice(0,3).join('\n').slice(0,200),
            sceneId:opening?.shots?.[0]?.sceneId || opening?.sceneId || next.sceneId,
            ...(segment.boundaryAfter && {boundaryBefore:segment.boundaryAfter}),
            ...(opening?.shots?.[0]?.action && {blocking:transferText(opening.blocking),firstShot:transferText(visualAction(opening.shots[0]))})} : null};
        const scene = references.find(r=>r.id===segment.sceneId && isSceneRef(r));
        const current=new Map(references.map(r=>[r.id,r]));
        const samePicture=(s,id)=>{
            const picture=s.promptPictures?.find(r=>(r.asset || r.id)===id);
            return !picture || !current.has(id) || (picture.version || '')===(current.get(id).version || '');
        };
        const compatible = s=>!pending(s) && s.sceneId===segment.sceneId && samePicture(s,segment.sceneId);
        // A fixed set can outlive many reverse shots. Keep only the axis, not a
        // first-appearance cast list, nor an earlier version of a replaced set.
        if (index>0 && scene) {
            for (const s of ordered.slice(0,index)) {
                if (!compatible(s)) continue;
                const board=s.storyboardData || s.cameraHandoff || s.storyboard;
                const axis=board?.sceneAxis || board?.blocking?.split(/[。；\n]/u)
                    .find(t=>/轴线|机位固定|摄影机固定/u.test(t) && /[左右]|朝向/u.test(t));
                if (axis) { pair.sceneAnchor=transferText(axis); break; }
            }
        }
        // A flashback or an insert may separate two shots of the same set.
        const boardOf=s=>s?.storyboardData || s?.cameraHandoff || s?.storyboard;
        const cast=new Set(references.filter(r=>isCharacterRef(r) && !r.voiceOnlyInSegment).map(r=>r.id));
        const empty=shot=>Array.isArray(shot?.visibleCharacterIds) && !shot.visibleCharacterIds.length;
        // A cut to a different observer can frame the same action from the other
        // side. Carry the earlier viewpoint with its cast, not fixed screen sides.
        if (prev && tail.sceneId && cast.size>=2) {
            const board=boardOf(prev);
            const shared=shot=>(shot.visibleCharacterIds || []).filter(id=>cast.has(id) &&
                !prev.presence?.departedCharacterIds?.includes(id) && samePicture(prev,id));
            const frame=board?.shots?.findLast(shot=>
                (shot.sceneId || board.sceneId || prev.sceneId)===tail.sceneId && shared(shot).length>=2);
            if (frame && segment.sceneId!==tail.sceneId && segment.sceneId) {
                pair.previousView={sceneId:tail.sceneId,characterIds:shared(frame),
                    axis:transferText(board.sceneAxis || board.blocking),
                    sharedFrame:transferText(visualAction(frame))};
            }
        }
        // A partial view is not an exit. Look back independently for each actor.
        // The latest endState remains authoritative for subsequent actions.
        if (prev && segment.sceneId) {
            const missing=new Set(cast);
            const props=new Set(segment.presence?.removedPropIds || []);
            const active=new Map((project?.assets || []).filter(a=>!a.archived).map(a=>[a.id,a]));
            const lastSeen=[], priorProps=[];
            for (let i=index-1;i>=0;i--) {
                const s=ordered[i];
                if (s.sceneId!==segment.sceneId) continue;
                if (!compatible(s)) break;
                const board=boardOf(s);
                for (const id of s.presence?.departedCharacterIds || []) missing.delete(id);
                for (const id of missing) if (!samePicture(s,id)) missing.delete(id);
                for (const id of s.presence?.removedPropIds || []) props.add(id);
                for (const id of s.presence?.presentPropIds || []) {
                    if (props.has(id) || !isPropRef(active.get(id))) continue;
                    props.add(id);
                    if (!current.has(id)) priorProps.push(active.get(id).name);
                }
                if (!missing.size || !board?.shots?.length) continue;
                for (let j=board.shots.length-1;j>=0 && missing.size;j--) {
                    const frame=board.shots[j];
                    if ((frame.sceneId || board.sceneId || s.sceneId)!==segment.sceneId) continue;
                    const ids=(frame.visibleCharacterIds || []).filter(id=>missing.delete(id));
                    if (!ids.length || (s===prev && frame===board.shots.at(-1))) continue;
                    const end=frame===board.shots.at(-1) && state(s).endState;
                    lastSeen.push({characterIds:ids,segmentId:s.id,
                        ...(end ? {endState:end} : {action:transferText(visualAction(frame))})});
                }
            }
            if (lastSeen.length) pair.lastSeen=lastSeen;
            if (priorProps.length) pair.priorProps=priorProps;
        }
        if (prev && segment.sceneId && (segment.sceneId!==tail.sceneId ||
                (cast.size && empty(boardOf(prev)?.shots?.at(-1))))) {
            // Keep the real adjacent shot in previous. Search separately for the
            // most recent performance on the returning set, past empty cutaways.
            for (const last of ordered.slice(0,index).reverse()) {
                if (last.sceneId!==segment.sceneId) continue;
                if (!compatible(last)) break;
                const board=boardOf(last);
                const saved=state(last);
                const shots=board?.shots || [];
                const local=shots.filter(shot=>(shot.sceneId || board.sceneId || last.sceneId)===segment.sceneId);
                const actorFrame=local.findLast(shot=>!empty(shot));
                // An exit also invalidates a pose recorded before an empty tail
                // within that same segment. The actual previous shot stays intact.
                if (last.presence?.departedCharacterIds?.some(id=>cast.has(id))) break;
                if (cast.size && local.length && !actorFrame) continue;
                if (saved.sceneId!==segment.sceneId || (cast.size && empty(shots.at(-1)))) {
                    const frame=cast.size ? actorFrame : local.at(-1);
                    if (!frame?.action) continue;
                    pair.lastInScene={sceneId:segment.sceneId,lastShot:transferText(visualAction(frame))};
                } else {
                    if (!saved.endState && !saved.lastShot) continue;
                    pair.lastInScene={blocking:transferText(board?.blocking),...saved};
                }
                break;
            }
        }
        return pair;
    }

    function selectedAppearance(asset,ref) {
        if (ref?.mode!=='image') return '';
        return engine.core?.pictureAppearance?.(asset,ref) ?? cleanText(ref.visualDescription,600);
    }

    // Supply the same current evidence to planning, writing and review. Keep a
    // picture's baseline separate from the actions that change it on screen.
    function performanceContext(segment,references,project,{includePictures=true,episode}={}) {
        const assets=new Map((project.assets || []).filter(a=>!a.archived).map(a=>[a.id,a]));
        const appearances={}, readableText={};
        for (const ref of references) {
            const asset=assets.get(ref.id);
            if (!asset || ref.voiceOnlyInSegment) continue;
            const visible=includePictures && selectedAppearance(asset,ref);
            if (visible) appearances[ref.id]=visible;
            const text=asset.storyEvidence?.text;
            if (!Array.isArray(text)) continue;
            const present=text.filter(t=>typeof t==='string' && t.trim() && segment.source?.includes(t));
            if (present.length) readableText[ref.id]=present;
        }
        const lines=engine.script?.parseScriptLines?.(episode ? shootingText(episode,segment) : segment.source || '') || [];
        const timing=engine.plan?.segmentSeconds && lines.flatMap(line=>{
            const seconds=engine.plan.segmentSeconds([line]);
            return seconds>0 ? [{line:line.line,kind:line.kind,seconds:Math.round(seconds*10)/10}] : [];
        });
        return {
            ...(Object.keys(appearances).length && {pictureAppearance:appearances}),
            ...(Object.keys(readableText).length && {readableText}),
            ...(timing?.length && {lineTiming:timing}),
        };
    }

    function storyboardContext(episode,segment,references,project) {
        const beats=currentBeats(episode,segment);
        const layouts=collectScenePhotoLayouts(references,project);
        const index=(episode?.segments || []).findIndex(s=>s.id===segment.id);
        const preceding=extractPrecedingSceneText(episode,index,segment);
        return {
            direction:{[segment.id]:directionEvidence(episode,segment,project,references)},
            neighbours:{[segment.id]:neighboursOf(episode,segment,references,project)},
            ...(beats && {plannedBeats:{[segment.id]:beats}}),
            ...(layouts && {scenePhotoLayouts:layouts}),
            ...(preceding && {precedingSceneText:{[segment.id]:preceding}}),
        };
    }

    // An explicit "no matching location" survives until a real scene is
    // supplied. An older project with no binding decision keeps its fallback.
    function unboundLocation(segment,references=[]) {
        if (segment?.sceneId || references.some(isSceneRef)) return '';
        const mode=segment?.visualPlan?.sceneMode;
        return mode==='missing' || mode==='none' ? mode : '';
    }

    function studioDocument(project, episode, segments, references, revise = '') {
        const episodes = revise && project.episodes?.length
            ? project.episodes.map(ep=>ep.id===episode?.id ? episode : ep) : [episode].filter(Boolean);
        const all = project.episodes?.flatMap(ep => ep.segments || []) || [];
        const unbound=!revise && unboundLocation(segments.at(-1),references);
        const active = (project.assets || []).filter(a => a && !a.archived && !a.deletedAt && !(unbound && isSceneRef(a)));
        const assets = active.map(a => {
            const ref = references.find(r => r.id === a.id);
            const entry = engine.bible?.findBibleEntry?.(project,a);
            const selected = selectedAppearance(a,ref);
            const look = ref && 'definition' in ref ? (ref.definition || '') : resolveCharacterSubjectAppearance(a);
            return {
                ...(entry?.baseCharacter && {baseCharacter:entry.baseCharacter}),
                ...(entry?.stageLook && {stageLook:entry.stageLook}),
                ...(entry?.spatialAnchors && {spatialAnchors:entry.spatialAnchors}),
                id:a.id, kind:a.kind, name:a.name, description:selected || a.description,
                prompt:selected || (a.kind === 'character' && a.promptRule === 'gpt-3d' ? withoutGpt3dSheet(a.prompt || '') : a.prompt),
                englishName:a.englishName, voice:a.voice,
                ...(a.kind === 'character' && {appearance:selected || look}),
                ...(revise && a.topFace && {named:true, topFace:a.topFace}),
            };
        });
        // Review notes are UI data, not part of the storyboard schema used by the provider.
        const asBoard = board=>{
            if (!board?.checks) return board || undefined;
            const {checks,...data} = board;
            return data;
        };
        const activeById = new Map(active.map(a=>[a.id,a]));
        const shooting = !revise || revise==='segment';
        const rows = segments.map(seg => ({
            id:seg.id, episodeId:seg.episodeId || episode?.id,
            title:seg.title, sourceText:(shooting && episode?.segments?.some(s=>s.id===seg.id) ? shootingText(episode,seg) : seg.source) || '',
            prompt:revise ? seg.prompt || '' : transferText(stripFixedTail(seg.prompt)
                .replace(/^[ \t]*<Subject\s*\d+>[^\r\n]*/gimu,'').replace(/<d>[^<]*<\/d>/giu,'')), duration:seg.seconds || 12,
            assetIds:seg.assets || references.map(r=>r.id), sceneId:seg.sceneId,
            ...engine.plan?.bindingPresence?.(seg.presence,activeById),storyboard:asBoard(seg.storyboardData),
        }));
        return {
            sourceScript:{name:project.title || '', text:(!revise && episode?.originalSource) || project.sourceScript?.text || episode?.originalSource || episode?.adaptedScript || ''},
            ratio:project.ratio || '9:16', assets,
            episodes:episodes.map(ep=>({id:ep.id, title:ep.title, script:shooting && ep===episode
                ? shootingScript(ep,segments,rows) : ep.adaptedScript || ep.source || ep.originalSource || ''})),
            segments:rows,
            reservedIds:[...new Set([...active,...(project.episodes || episodes),...all,...rows].map(a=>a.id).filter(Boolean))],
        };
    }

    async function checkedStudioCall({llm, llmOptions = {}, message}, system, payload, label, validate) {
        // Reserve space for the original answer and its correction on the 120k canvas endpoint.
        // Reduce only context. A target script, storyboard, cue or active asset is never sliced.
        let original = studioInput(payload);
        if (original.length > 105000) {
            const ids = new Set([...(payload.requestedSegmentIds || []),...(payload.targets || []).map(t=>t.id)]);
            const targets = payload.segments.filter(s=>ids.has(s.id));
            const episodeIds = new Set([...ids,...targets.map(s=>s.episodeId)]);
            const used = new Set([...ids,...targets.flatMap(s=>s.assetIds || []),
                ...Object.values(payload.requiredDialogue || {}).flat().map(d=>d.characterId)]);
            const compact = {...payload,sourceScript:payload.targets?.some(t=>t.kind==='episode')
                    ? payload.sourceScript : {...payload.sourceScript,text:''},
                segments:targets,episodes:payload.episodes.filter(e=>episodeIds.has(e.id)),
                assets:payload.assets.map(a=>used.has(a.id) ? a : {id:a.id,kind:a.kind,name:a.name,description:a.description})};
            if (!compact.episodes.length && payload.episodes.length) {
                const linked = payload.segments.find(s=>s.assetIds?.some(id=>ids.has(id)));
                compact.episodes = [payload.episodes.find(e=>e.id===linked?.episodeId) || payload.episodes[0]];
            }
            original = studioInput(compact);
            if (original.length > 105000) {
                compact.reservedIds = [...new Set([...compact.episodes,...compact.assets,...targets].map(t=>t.id))];
                compact.assets = compact.assets.map(a=>used.has(a.id) ? a : {id:a.id,kind:a.kind,name:a.name});
                original = studioInput(compact);
            }
            message?.(label+'，已精简其他分集的上下文，完整保留修改目标。');
        }
        let input = original;
        for (let attempt=0; attempt<2; attempt++) {
            if (input.length > 120000) throw new Error('本次目标内容超过文字接口的 12 万字上限。请缩短本集或按段修改，原内容已保留。');
            let response, rawText;
            try {
                response = await llm(system,input,'',true,[],llmOptions.planner,label,{
                    ...llmOptions, maxRepairs:0, onRaw:text=>{ rawText=text; },
                });
                return validate(response,attempt);
            } catch (err) {
                if (!err.invalidPlanFormat && err.code !== 'DRAMA_STUDIO_PROMPT_INVALID') throw err;
                if (attempt) throw new Error('已按校验原因自动修正一次，仍未通过：' + err.message + '。原内容已保留。');
                message?.(label+'，正在按校验结果修正…');
                const previous = rawText || JSON.stringify(response || {});
                input = engine.core?.repairRequest ? engine.core.repairRequest(original,previous,err.message) :
                    original+'\n你上一版的回复没有通过程序校验，原因：'+err.message+'\n上一版回复：\n'+previous;
            }
        }
    }

    function invalid(reason) {
        throw Object.assign(new Error(reason), {code:'DRAMA_STUDIO_PROMPT_INVALID'});
    }

    function oneTarget(raw, key, id) {
        const rows = raw?.[key];
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== id) invalid('必须仅返回目标 '+key+'，保持 id 为 '+id);
        return rows[0];
    }

    async function reviseDramaTarget(ctx) {
        const {targetKind, target, instruction, project, references = [], imageRoute = '', comfySingleStage = false} = ctx;
        const episode = targetKind === 'episode' ? target : ctx.episode;
        const cleanInst = cleanText(instruction,1000);
        if (!target?.id || !cleanInst) throw new Error('请指定修改对象并输入修改要求。');
        const rules = engine.skills.RUNTIME_RULES;
        const options = {imageRoute, comfySingleStage, genreMode:project.genreMode, kinds:[target.kind]};
        const style = project.style || '真人写实';
        const rule = engine.skills.resolveAssetPromptRule(target.kind,style,options);
        const isAsset = targetKind === 'asset', isScript = targetKind === 'episode';
        const skill = isAsset ? await engine.skills.getAssetPlanningInstructions(style,options) :
            isScript ? await engine.skills.getScriptInstructions('剧本') : await engine.skills.getVideoPromptInstructions(project.genreMode || 'drama');
        const segments = (project.episodes || []).flatMap(ep=>(ep.segments || []).map(s=>({...s,episodeId:ep.id})));
        if (targetKind==='segment') {
            const pos=segments.findIndex(s=>s.id===target.id);
            if (pos<0) segments.push(target);
            else segments[pos]={...target,episodeId:episode?.id};
        }
        const data = studioDocument(project,episode,segments,references,targetKind);
        if (isAsset && !data.assets.some(a=>a.id===target.id)) {
            const {id,kind,name,description,prompt,voice,englishName} = target;
            data.assets.push({id,kind,name,description,prompt,voice,englishName});
        }
        if (targetKind==='segment') Object.assign(data,storyboardContext(episode,target,references,project),boardCues({...ctx,segment:target}));
        const notes = isAsset && target.kind==='character' ?
            engine.script.collectCharacterNotes(project,episode,[target.name,...(target.aliases || [])]) : [];
        // Keep the requested episode's evidence even when other episodes are compacted away.
        if (isScript) {
            data.sourceScript.text = episode.originalSource || episode.adaptedScript || data.sourceScript.text;
            Object.assign(data,engine.script.movementBrief(data.sourceScript.text));
        }
        const contract = [rules.REVISE_CONTRACT,
            isScript && 'sourceScript 是本集原文。除非修改要求明确改变剧情，按原文核对各轮问答、旁人反应和转场前后的动作顺序。movementEvidence 如有摘录，核对移动者、进出方向和停留者的位置。原文省略的路程可以直接切到抵达动作。',
            notes.length && rules.CHARACTER_NOTES_TARGET_RULE,
            isAsset && rule==='gpt-3d' && rules.GPT_3D_ASSET_NOTE].filter(Boolean).join('\n');
        const payload = {...data, ...(notes.length && {characterNotes:notes}),
            targets:[{kind:targetKind,id:target.id}],modificationRequest:cleanInst};
        const directed=targetKind==='segment' && ctx.cameraDirection &&
            engine.skills.normalizeGenreMode(project.genreMode || 'drama')==='drama' && needsCameraPlan(target);
        const scope=directed && {...ctx,segment:target,instruction:cleanInst};
        const batch=directed && createCameraBatch({...scope,segments:[target]});
        const plan=batch && await batch.plan(scope);
        if (plan?.plan && !plan.plan.unplanned) payload.cameraPlan=[plan.plan];
        const result=await checkedStudioCall(ctx,studioSystem(skill,contract),payload,'定向修改 · '+(target.name || target.title), raw=>{
            const questions = Array.isArray(raw?.questions) ? raw.questions : [];
            if (isAsset) {
                const update = oneTarget(raw,'assets',target.id);
                if (update.kind!==target.kind || !update.prompt?.trim()) invalid('保持资产类型，返回完整图片提示词。');
                let result;
                try { result = engine.assetPrompt.formatAssetPromptResult(update,target,rule,{imageRoute}); }
                catch(err){ invalid(err.message); }
                const description = cleanText(update.description,2000) || target.description;
                return {kind:'asset',questions,asset:{...target,...result,description,promptStyle:style,
                    ...(target.kind==='character' && {
                        appearance:cleanText(update.appearance,420) || result.appearance || description,
                        englishName:cleanText(update.englishName,80) || target.englishName,
                        voice:cleanVoiceText(update.voice) || target.voice,
                    })}};
            }
            if (isScript) {
                const updated = oneTarget(raw,'episodes',target.id);
                const index = (project.episodes || []).findIndex(ep=>ep.id===target.id);
                const script = engine.script.normalizeEpisodeHeadingNumbers(updated.script || '',Math.max(1,index+1));
                const check = engine.script.checkDramaStudioStandardScript(script);
                if (!script || !check.ok) invalid(check.issues.map(item=>item.reason).join('；') || '请返回完整的标准剧本。');
                return {kind:'episode',script,title:cleanText(updated.title,100)||target.title,questions};
            }
            const updated = oneTarget(raw,'segments',target.id);
            const result = finishStoryboard({...ctx,segment:target},updated.storyboard,raw.characters);
            if (result.review) invalid(result.review);
            return {...result,kind:'segment',questions:[...questions,...result.checks]};
        });
        if (!directed) return result;
        if (plan?.warning) result.questions.push(plan.warning);
        return finishCameraDirection(scope,batch,plan,result);
    }


    // Extras can recur without becoming image assets. Only carry an explicitly
    // numbered speaker in this scene, not a nameless crowd or an unrelated set.
    function earlierVoice(episode,segment,speaker) {
        const label=/^([\p{Script=Han}]{1,12})(?:[甲乙丙丁戊己庚辛壬癸]|[A-Z]|\d{1,3})$/u.exec(speaker);
        if (!label || !segment.sceneId) return;
        const at=episode?.segments?.findIndex(s=>s.id===segment.id) ?? -1;
        for (let i=0;i<at;i++) {
            const s=episode.segments[i];
            if (s.archived || s.deletedAt || s.sceneId!==segment.sceneId) continue;
            for (const shot of s.storyboardData?.shots || []) {
                const cue=inlineVoices(shot.action).find(line=>line.speaker===speaker);
                const profile=cue?.direction.replace(/^(?:声源在)?(?:画面中或画外|画面中|画外)[，,]?/u,'')
                    .match(/^([^，,。；]{0,14}([男女])声)(?:[，,]((?:嗓音|音色|声线)[^，,。；]{1,14}))?/u);
                if (profile) return {role:label[1],gender:profile[2],description:profile[0]};
            }
        }
    }

    function anchoredSound(line,ctx) {
        const {speaker}=line;
        const offscreen=Boolean(line.voiceover);
        const prefix=offscreen?'（画外，':'（声源在画面中或画外，';
        const sourceCue=engine.core?.soundSource?.(speaker,'',ctx.project,offscreen) ||
            {voice:speaker+prefix+'嗓音按剧本里此人的年龄、性别和情绪）'};
        const cue={...sourceCue,offscreen};
        const previous=!cue.fixed && ctx.episode && earlierVoice(ctx.episode,ctx.segment,speaker);
        if (!previous) return cue;
        const opposite=previous.gender==='男'?'女':'男';
        // Source-directed changes (including disguise and imitations) take precedence.
        const source=String(ctx.segment.source || '');
        if (source.includes(opposite+previous.role) ||
            source.split('\n').some(l=>l.includes(speaker) && /[男女]声|变声|模仿|配音|改口音/u.test(l))) return cue;
        return {...cue,voice:speaker+prefix+previous.description+'）',previous};
    }

    // The saved dialogue (including old projects) tracks words and delivery mode
    // but not the parenthesised stage direction. Match only within this segment.
    // A direction is evidence for the director, not a visibility or voiceover flag.
    function attachSpeakerNotes(lines,segment) {
        if (!lines.length || !/[（(]/u.test(segment.source || '')) return;
        const script=engine.script?.parseScriptLines?.(segment.source) || [];
        const groups=new Map();
        for (const row of script) {
            if (!row.dialogueText || !row.speaker) continue;
            const key=JSON.stringify([row.speaker,row.dialogueText]);
            if (!groups.has(key)) groups.set(key,[]);
            groups.get(key).push(row);
        }
        for (const group of groups.values()) {
            if (!group.some(row=>row.speakerNote)) continue;
            const {speaker,dialogueText}=group[0];
            const turns=lines.filter(line=>line.speaker===speaker && line.text===dialogueText);
            // Repeated words need as many corresponding turns, in the same modes.
            if (turns.length!==group.length || turns.some((line,i)=>
                segment.dialogue[line.cue-1]?.mode ? line.mode!==group[i].mode : line.voiceover!==group[i].voiceover)) continue;
            turns.forEach((line,i)=>{ if (group[i].speakerNote) line.speakerNote=group[i].speakerNote; });
        }
    }

    function segmentLines(ctx,shots) {
        const {segment,references,project} = ctx;
        const visible=Array.isArray(shots) && shots.length && shots.every(s=>Array.isArray(s?.visibleCharacterIds))
            ? new Set(shots.flatMap(s=>s.visibleCharacterIds)) : undefined;
        const lines = mapDialogueToSubjects(segment.dialogue || [],references,project.assets,{presence:segment.presence,visible});
        attachSpeakerNotes(lines,segment);
        const evidence=shots || segment.storyboardData?.shots;
        if (Array.isArray(evidence)) for (const line of lines) resolvePerformedCue(line,ctx,evidence);
        const bound = lines.filter(line=>!line.inlineExtra);
        const saved = (segment.storyboardData?.shots || []).flatMap(shot=>shot.dialogue || []);
        if (saved.length && !dialogueError(bound,saved)) {
            // A cut to a listener can make only part of an ordinary line off-screen.
            // Preserve complete phone-only lines when a segment is reboarded.
            for (const line of bound) {
                const sameSpeaker = saved.filter(d=>d.characterId===line.characterId);
                if (sameSpeaker.length && sameSpeaker.every(d=>d.voiceover)) line.voiceover=true;
            }
        }
        const sounds = lines.filter(line=>line.inlineExtra && line.speaker && line.text).map(line=>({
            speaker:line.speaker, text:sanitizeSpokenText(line.text),
            speakerNote:line.speakerNote,
            ...anchoredSound(line,ctx),
        }));
        return {lines,bound,sounds};
    }

    // Confirm unexpected cutaways against the *visual* beats of a staged script.
    // Leave unscripted prose and explicit cross-scene actions to the storyboard director.
    function reviewExtraShots(segment, references, compiled, lines, storyboard, assets, instruction) {
        const actions = String(segment.source || '').split(/\r?\n/u).filter(s=>s.trim().startsWith('△'));
        if (!actions.length || !lines.some(d=>d.mode==='inner') || !references.some(isSceneRef)) return '';
        const visual = actions.join('\n');
        // The director may use a shorter name in action text. Prefer declared cast IDs
        // over inference from prose, even when the compiler has pruned the unused slot.
        const declared = new Set(storyboard.characterIds.filter(id=>!storyboard.voiceOnlyCharacterIds.includes(id)));
        const candidates = [...compiled.compiledRefs,...assets.filter(a=>declared.has(a.id)
            && !compiled.compiledRefs.some(r=>r.id===a.id))];
        const extra = candidates.filter(r=>{
            if (instruction && (instruction.includes(r.name) || segment.storyboardData?.characterIds?.includes(r.id))) return false;
            if (r.voiceOnlyInSegment || isPropRef(r) || references.some(a=>a.id===r.id)) return false;
            if (lines.some(d=>d.characterId===r.id)) return false;
            const names = [r.name,r.characterName,...(r.aliases || [])].map(nameKey).filter(Boolean);
            return !names.some(n=>nameKey(visual).includes(n));
        });
        if (!extra.length) return '';
        return '核对本段画面。分镜为内心声额外加入了「'+extra.map(r=>r.name).join('、')+
            '」，本段已分配的场景和动作未指定这些画面。请按下列原文动作演完，背景解释、假设和打算保留为画外音，勿另编支线或人物出场。'+visual;
    }

    // Check explicit continuity facts only. Shot composition belongs to the director.
    function continuityChecks(segment,board,neighbours,references) {
        const notes = [];
        const actions = board.shots.map(visualAction).join('\n');
        try {
            checkLastFrame(visualAction(board.shots.at(-1)),'',board.endState);
        } catch (error) {
            notes.push(error.message);
        }
        const source = String(segment.source || '').split(/\r?\n/u).filter(l=>/^\s*△/u.test(l)).join('\n');
        for (const [phrase,item] of source.matchAll(/[零一二三四五六七八九十百千万两\d]+(?:公斤|千克|毫升|克拉|斤|两|升|万元|元)([\p{Script=Han}]{2,6})(?=[，。：；、！？\n]|$)/gu)) {
            const count = actions.match(new RegExp('[零一二三四五六七八九十百千万两\\d]+[小大]?[个张块件枚包瓶袋颗粒份箱]'+item,'u'));
            if (count && !actions.includes(phrase)) notes.push('原文为「'+phrase+'」，镜头写成「'+count[0]+'」。请核对数量与计量单位。');
        }
        // Compare stated screen positions only. Across shots require a pair
        // to swap sides: a crop, gaze or hand direction alone proves nothing.
        const cast=references.filter(r=>isCharacterRef(r) && !r.voiceOnlyInSegment);
        const reset=/反打|反向|换轴|越轴拍摄|绕到另一侧|环绕|换位|交错而过|横穿画面|转到另一侧/u;
        const positions=text=>{
            const sides=new Map();
            for (const [,label,side] of String(text || '').matchAll(/([\p{L}\d]{1,20}?)(?:仍然|仍|保持)?(?:站|坐|靠|位|停|蹲|跪)?[在于]画面([左右])/gu)) {
                const people=cast.filter(r=>speakerNames(r).some(name=>label.endsWith(name)));
                if (people.length!==1) continue;
                const id=people[0].id;
                sides.set(id,sides.has(id) && sides.get(id)!==side ? null : side);
            }
            return sides;
        };
        const axis = neighbours?.sceneAnchor;
        if (axis && !reset.test(board.blocking)) {
            const layout = board.sceneAxis || board.blocking;
            for (const [,name,side] of axis.matchAll(/(?:^|[，；。、])(?:保持|固定|仍以)?([\p{Script=Han}]{2,10}?)(?:[与和][\p{Script=Han}]{1,10})?(?:位于|在)画面([左右])/gu)) {
                const opposite = side==='左'?'右':'左';
                if (new RegExp(name+'(?:[与和][\\p{Script=Han}]{1,10})?(?:位于|在)画面'+opposite,'u').test(layout)) {
                    notes.push('同景主机位中「'+name+'」原在画面'+side+'侧，本段在'+opposite+'侧。请核对机位和轴线。');
                }
            }
        }
        let previous;
        for (const [i,shot] of board.shots.entries()) {
            const scene=shot.sceneId || board.sceneId, action=visualAction(shot);
            if (reset.test(action)) { previous=null; continue; }
            const current=positions(action);
            if (scene && scene===previous?.scene && current.size>=2) {
                const swapped=cast.filter(({id})=>current.get(id) && previous.sides.get(id) &&
                    current.get(id)!==previous.sides.get(id));
                if (new Set(swapped.map(p=>current.get(p.id))).size===2)
                    notes.push('第 '+i+'、'+(i+1)+' 镜「'+swapped.map(p=>p.name).join('、')+'」画面左右互换，请核对走位或机位过渡。');
            }
            previous={scene,sides:current};
        }
        return [...new Set(notes)];
    }

    function finishStoryboard(ctx, raw, characters = []) {
        const {segment,project} = ctx;
        const {lines,bound:originalLines,sounds} = segmentLines(ctx,raw?.shots);
        const unbound=unboundLocation(segment,ctx.references);
        const projectAssets = (project.assets || []).filter(a=>!a.archived && !a.deletedAt && !(unbound && isSceneRef(a)));
        const references = (ctx.references || []).map(r=>isCharacterRef(r) ? withProjectIdentity(r,projectAssets) : {...r});
        const pool = [...references,...projectAssets.filter(a=>!references.some(r=>r.id===a.id))
            .map((a,i)=>assetToRef(a,references.length+i+1))];
        for (const profile of Array.isArray(characters) ? characters : []) {
            const ref = pool.find(r=>isCharacterRef(r) && r.id===profile?.id);
            if (!ref) continue;
            if (!ref.englishName) ref.englishName = cleanText(profile.englishName,80);
            if (!ref.voice && profile.voice) ref.voice = cleanVoiceText(profile.voice);
            const index = projectAssets.findIndex(a=>a.id===ref.id);
            if (index>=0) projectAssets[index] = {...projectAssets[index],englishName:ref.englishName,voice:ref.voice};
        }
        const board = normalizeStructuredStoryboard(raw,pool,lines);
        if (!board) invalid('未返回有效的结构化分镜 JSON，需要 blocking、shots 数组与 endState。');
        // Unknown shot tokens are preserved for legacy boards, but must never
        // reintroduce the old location into this shot or the next handoff.
        if (unbound) for (const shot of board.shots) shot.sceneId='';
        const linked = engine.castContinuity?.sharedSources?.(references.map(r=>r.id),projectAssets);
        const {storyboard,mappedDialogue:bound} = linkedShotCast(board,originalLines,references,projectAssets,linked);
        // Existing boards may still use the base ID for a split thought. Only
        // remap an unclaimed template, leaving all voice/text validation intact.
        for (const cue of bound) {
            if (!cue.templateId || bound.some(d=>d.characterId===cue.templateId)) continue;
            for (const shot of storyboard.shots) for (const d of shot.dialogue) {
                if (d.characterId===cue.templateId && d.voiceover) d.characterId=cue.characterId;
            }
        }
        const errors = reconcileSoundLines(storyboard.shots,sounds,bound,pool);
        restoreDialogue(storyboard,bound,storyboard.characterIds,pool);
        unquoteSpokenWords(storyboard.shots);
        // New boards assign the cast and speech to individual shots. Redistributing those lines
        // would move reaction beats and can turn a line spoken on screen into narration.
        if (!raw.shots.every(shot=>Array.isArray(shot?.visibleCharacterIds))) {
            autoDistributeLongDialogue(storyboard.shots,pool);
        }
        const compiled = compileSegmentPrompt({segment,references,storyboard,mappedDialogue:bound,projectAssets,project,episode:ctx.episode});
        storyboard.voiceOnlyCharacterIds = compiled.compiledRefs.filter(r=>r.voiceOnlyInSegment).map(r=>r.id);
        const check = validateCompiledPrompt({storyboard,compiled,mappedDialogue:[...bound,...lines.filter(d=>d.inlineExtra)],seconds:segment.seconds,
            requireScene:projectAssets.some(a=>a.kind==='scene'),enforceMinCuts:Boolean(ctx.enforceMinCuts)});
        errors.push(...check.errors);
        if (errors.length) invalid(errors.join('；'));
        const review = reviewExtraShots(segment,references,compiled,lines,storyboard,projectAssets,ctx.instruction);
        const checks = continuityChecks(segment,storyboard,neighboursOf(ctx.episode,segment,references,project),references);
        // An approved transition must reach the shots, not just the cast list.
        const visibleShots=storyboard.shots.filter(s=>Array.isArray(s.visibleCharacterIds));
        if (visibleShots.length===storyboard.shots.length && segment.visualPlan?.looks?.length) {
            const expected=segment.visualPlan.looks.filter(b=>references.some(a=>a.id===b.assetId) &&
                segment.source?.includes(b.evidence));
            for (const beat of expected) {
                if (!visibleShots.some(s=>s.visibleCharacterIds.includes(beat.assetId))) {
                    checks.push('核对动作「'+beat.evidence+'」对应造型 '+beat.assetId+' 未入镜，按实际视觉阶段核对 visibleCharacterIds。');
                }
            }
        }
        return {...compiled,storyboard,dialogue:lines,review,checks};
    }


    // Every directed dramatic scene has blocking, including dialogue and silent action.
    function needsCameraPlan(segment) {
        return Boolean(segment && !segment.archived && !segment.deletedAt &&
            (segment.source?.trim() || segment.dialogue?.length || segment.messages?.length));
    }

    function shootingText(episode,segment,trace=engine.script?.traceOriginalSource?.(episode,segment)) {
        if (trace?.originalSourceTrace?.status!=='anchored') return segment.source;
        return engine.script.performanceOrder?.(segment.source,trace.originalSourceText) || segment.source;
    }

    // Project the requested performance and its immediate neighbour cues into a copy.
    // Segment separators differ from script line breaks. Match whole lines,
    // never replace repeated phrases or write back to the adopted script.
    function shootingScript(episode,segments,rows) {
        const script=episode.adaptedScript || episode.source;
        if (!script) return episode.originalSource || '';
        const requested=new Map(segments.map((s,i)=>[s.id,{segment:s,text:rows[i].sourceText}]));
        const nearby=(episode.segments || []).filter(s=>!s.deletedAt && !s.archived)
            .filter((s,i,active)=>!requested.has(s.id) &&
                (requested.has(active[i-1]?.id) || requested.has(active[i+1]?.id)));
        const changed=[...requested.values(),...nearby.map(segment=>({segment,text:shootingText(episode,segment)}))]
            .filter(({segment,text})=>segment.source && segment.source!==text);
        if (!changed.length) return script;
        const parts=script.split(/(\r?\n)/u);
        const positions=parts.flatMap((line,i)=>line.trim() ? [i] : []);
        const original=positions.map(i=>parts[i].trim());
        const lines=text=>text.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
        for (const {segment,text} of changed) {
            const before=lines(segment.source), after=lines(text);
            const matches=start=>before.every((line,i)=>original[start+i]===line);
            let start=segment.startLine-1;
            if (!Number.isInteger(start) || !matches(start)) {
                const found=original.flatMap((line,i)=>line===before[0] && matches(i) ? [i] : []);
                // An ambiguous or edited script cannot override the active segment.
                if (found.length!==1) return '';
                start=found[0];
            }
            after.forEach((line,i)=>{parts[positions[start+i]]=line;});
        }
        return parts.join('');
    }

    function performancePairs(segment,trace) {
        if (trace?.originalSourceTrace?.status!=='anchored') return [];
        return engine.script?.performancePairs?.(segment.source,trace.originalSourceText) || [];
    }

    // A visual description may elide one short modifier. Still require two
    // independent pieces of the source in uninterrupted order on screen.
    function retainsAction(text,action) {
        for (let i=0;i+6<=action.length;i++) {
            if (text.includes(action.slice(i,i+6))) return true;
            const prefix=action.slice(i,i+5);
            if (!text.includes(prefix)) continue;
            for (let j=i+6;j<=i+10 && j+3<=action.length;j++) {
                if (text.includes(prefix+action.slice(j,j+3))) return true;
            }
        }
        return false;
    }

    function shotOrderNotes(ctx,board) {
        const shots=board?.shots || [];
        if (shots.length<2) return [];
        const {episode,segment}=ctx;
        const pairs=performancePairs(segment,engine.script?.traceOriginalSource?.(episode,segment));
        const notes=[];
        for (const pair of pairs) {
            const acting=[],speaking=[];
            for (const [i,shot] of shots.entries()) {
                if (retainsAction(visualAction(shot).replace(/[“「『"][^”」』"\n]+[”」』"]/gu,''),pair.action)) acting.push(i+1);
                for (const d of shot.dialogue || []) {
                    if (d.voiceover===false && dialogueKey(d.text)===dialogueKey(pair.speech)) speaking.push(i+1);
                }
            }
            if (acting.length!==1 || speaking.length!==1 || acting[0]===speaking[0]) continue;
            if ((speaking[0]<acting[0])===pair.spokenFirst) continue;
            const speech='对白「'+pair.speech+'」（镜 '+speaking[0]+'）', act='动作「'+pair.action+'」（镜 '+acting[0]+'）';
            notes.push('核对跨镜声画顺序。原文中'+(pair.spokenFirst?speech+'先于'+act:act+'先于'+speech)+'，请检查是否需要重排。');
        }
        return notes;
    }

    function withOrderNotes(ctx,result) {
        const notes=shotOrderNotes(ctx,result.storyboard);
        return !notes.length ? result : {...result,questions:[...new Set([...(result.questions || []),...notes])]};
    }

    function repeatedSilentShots(shots) {
        return shots.length>1 && shots.every((s,i)=>s?.action?.trim() && (!i || !s.dialogue?.length &&
            !inlineVoices(s.action).length) && s.sceneId===shots[0].sceneId && s.action.trim()===shots[0].action.trim());
    }

    function shotRange(seconds,sceneCount) {
        return {advisory:true,min:seconds>=6 ? Math.ceil(seconds/3) : 1,
            max:Math.max(2,Math.floor(seconds/2)+(sceneCount>=2 ? 1 : 0))};
    }

    function orderedBeatFloor(episode,segment) {
        return Number.isFinite(segment.naturalSeconds) && currentBeats(episode,segment) ? segment.naturalSeconds : 0;
    }

    // Follow the actual scene heading even when the cut starts mid-scene.
    // Do not borrow from an archived segment, a different location or another episode.
    function scriptHeading(episode,segment,lines) {
        const headings=lines.filter(l=>l.kind==='heading');
        if (headings.length) return headings.length===1 && lines[0]===headings[0] ? headings[0].headingInfo : null;
        const index=episode?.segments?.findIndex(s=>s.id===segment.id);
        if (!(index>0 && segment.sceneId)) return;
        // Skip only explicitly paired inserts. The origin must be the same
        // set, and we never infer a return across an unpaired transition.
        let depth=0;
        for (let i=index-1;i>=0;i--) {
            const prev=episode.segments[i];
            if (prev.archived || prev.deletedAt) return;
            if (prev.boundaryAfter==='flashback_out') depth++;
            if (prev.boundaryAfter==='flashback_in') {
                if (!depth) return;
                depth--;
            }
            if (depth) continue;
            if (prev.sceneId!==segment.sceneId) return;
            for (const line of String(prev.source || '').split(/\r?\n/u).reverse()) {
                const heading=engine.script?.parseSceneHeading?.(line);
                if (heading) return heading;
            }
        }
    }

    function directionEvidence(episode,segment,project,references=[]) {
        const trace=engine.script?.traceOriginalSource?.(episode,segment);
        const assetQuestions=engine.bible?.segmentAssetQuestions?.(project,episode,segment) || [];
        const lines=engine.script?.parseScriptLines?.(shootingText(episode,segment,trace) || '') || [];
        const timing=engine.plan?.performanceTiming?.(lines);
        const speech=timing?.speechSeconds || 0,holds=timing?.holdSeconds || 0;
        const capacity={seconds:segment.seconds,spokenSeconds:speech,holdSeconds:holds,
            shotRange:shotRange(segment.seconds,references.filter(isSceneRef).length),
            ...(timing && {performanceSeconds:Math.max(timing.requiredSeconds,orderedBeatFloor(episode,segment))}),
            actionSeconds:timing?.actionSeconds || 0,
            unoccupiedSeconds:Number(Math.max(0,(segment.seconds || 0)-speech-holds).toFixed(2))};
        const appearanceAnchors=references.filter(r=>isCharacterRef(r) && !r.voiceOnlyInSegment).map(r=>({
            id:r.id,traits:engine.bible?.segmentLookAnchors?.(segment,r.id,episode,references) || [],
        })).filter(a=>a.traits.length);
        const sceneMode=unboundLocation(segment,references);
        const looks=segment.visualPlan?.looks?.filter(b=>references.some(a=>a.id===b.assetId) && segment.source?.includes(b.evidence))
            .map(b=>{
                if (!b.anchor || appearanceAnchors.some(a=>a.id===b.assetId && a.traits.includes(b.anchor))) return b;
                const {anchor,continues,...evidence}=b;
                return evidence;
            });
        const heading=scriptHeading(episode,segment,lines);
        const sourceOrder=performancePairs(segment,trace);
        return {...trace,...(assetQuestions.length && {assetQuestions}),capacity,
            ...(sourceOrder.length && {sourceOrder}),
            ...(heading && {scriptHeading:heading.raw}),
            ...(appearanceAnchors.length && {appearanceAnchors}),
            ...(sceneMode && {sceneMode,sceneId:null}),
            ...(looks?.length && {looks})};
    }

    function reviewTiming(ctx,board) {
        if (!engine.plan?.shotTiming || !engine.script?.parseScriptLines) return;
        const lines=engine.script.parseScriptLines(shootingText(ctx.episode,ctx.segment) || '');
        const shots=board.shots.map(shot=>({
            action:shot.action.split(/音效[：:]/u)[0].replace(/“[^”]*”/gu,''),
            dialogue:[...(shot.dialogue || []),...inlineVoices(shot.action).map(cue=>({
                text:cue.text,voiceover:!/画面中(?!或画外)/u.test(cue.direction),
            }))],
        }));
        return engine.plan.shotTiming(lines,shots,ctx.segment.seconds,orderedBeatFloor(ctx.episode,ctx.segment));
    }

    function timedPlan(row,capacity) {
        const {beatSeconds,...proposal}=row;
        const valid=Array.isArray(beatSeconds) && beatSeconds.length===row.plan.length &&
            beatSeconds.every(t=>Number.isFinite(t) && t>0);
        const modelSeconds=valid ? Math.round(beatSeconds.reduce((n,t)=>n+t,0)*100)/100 : 0;
        const requiredSeconds=Math.max(modelSeconds,capacity.performanceSeconds || 0);
        return {...proposal,...(valid && {beatSeconds,modelSeconds}),
            ...(requiredSeconds>0 && {requiredSeconds,overBudget:requiredSeconds>capacity.seconds})};
    }

    function boardCues(ctx) {
        const {segment,references=[]} = ctx;
        const {bound,sounds}=segmentLines({...ctx,references});
        const id=segment.id || 'seg_current';
        const performance=performanceContext(segment,references,ctx.project,{includePictures:false,episode:ctx.episode});
        return {
            // studioDocument already binds selected appearances to its asset rows.
            ...(Object.keys(performance).length && {performance:{[id]:performance}}),
            requiredDialogue:{[id]:bound.map(({characterId,text,voiceover,speakerNote})=>({characterId,text:sanitizeSpokenText(text),voiceover,speakerNote}))},
            requiredSoundLines:sounds.length ? {[id]:sounds.map(({voice,text,speakerNote})=>({voice,text,speakerNote}))} : {},
            pictureAssetIds:{[id]:references.filter(r=>r.mode==='image' && !r.voiceOnlyInSegment).map(r=>r.id)},
        };
    }

    function directorInput(ctx,shots) {
        const {episode,segment,project,instruction}=ctx;
        const active=(project.assets || []).filter(a=>!a.archived && !a.deletedAt);
        const references=ctx.references || active.filter(a=>segment.assets?.includes(a.id));
        const names=Object.fromEntries(references.map(a=>[a.id,a.name]));
        const byId=new Map(active.map(a=>[a.id,a]));
        const presence=engine.plan?.bindingPresence?.(segment.presence,byId)?.presence;
        // Previously present or departed items explain continuity. Identify
        // them for the director without making them available for attachment.
        const contextOnlyNames=Object.fromEntries(Object.values(presence || {}).filter(Array.isArray)
            .flat().filter(id=>!Object.hasOwn(names,id) && byId.has(id)).map(id=>[id,byId.get(id).name]));
        const {bound,sounds}=segmentLines({...ctx,references},shots);
        // A review sees the rendered identity even in a prompts-only run with no pictures.
        const characterLooks=Object.fromEntries(references.filter(r=>isCharacterRef(r) && !r.voiceOnlyInSegment)
            .map(r=>{
                const asset=active.find(a=>a.id===r.id) || r;
                return [r.id,selectedAppearance(asset,r) || r.definition || resolveCharacterSubjectAppearance(asset)];
            }).filter(([,look])=>look));
        const {neighbours,scenePhotoLayouts,precedingSceneText,plannedBeats}=storyboardContext(episode,segment,references,project);
        const person=id=>active.find(a=>a.kind==='character' && a.id===id)?.name;
        const messages=Array.isArray(segment.messages) && segment.messages.length ? segment.messages.filter(Boolean).map(m=>
            typeof m==='string' ? {sourceText:m} : ({
            senderId:m.senderId,senderName:person(m.senderId) || m.senderName,text:m.text,sourceText:m.sourceText,
            letter:(Array.isArray(m.letter) ? m.letter : []).map(ref=>{
                const id=ref?.id || ref;
                const target=episode.segments.find(s=>s.id===id && !s.archived && !s.deletedAt);
                return target && {id,sourceText:target.source};
            }).filter(Boolean),
        })) : String(segment.source||'').split(/\n/u).filter(s=>/^\s*△\s*群聊文字[：:]/u.test(s))
            .map(sourceText=>({sourceText}));
        return {id:segment.id,sourceText:shootingText(episode,segment),duration:segment.seconds,
            instruction:instruction || undefined,referencePrompt:instruction ? segment.prompt : undefined,
            scene:names[segment.sceneId],sceneId:segment.sceneId,assets:names,
            ...(Object.keys(characterLooks).length && {characterLooks}),
            ...directionEvidence(episode,segment,project,references),
            ...(presence && {presence}),
            ...(Object.keys(contextOnlyNames).length && {contextOnlyNames}),
            neighbours:neighbours[segment.id],precedingSceneText:precedingSceneText?.[segment.id],
            plannedBeats:plannedBeats?.[segment.id],scenePhotoLayouts,
            ...performanceContext(segment,references,project,{episode}),
            pictureAssetIds:references.filter(r=>r.mode==='image' && !r.voiceOnlyInSegment).map(r=>r.id),
            dialogue:bound.map(({characterId,speaker,text,mode,voiceover,speakerNote})=>({characterId,
                speakerName:person(characterId) || speaker,text:sanitizeSpokenText(text),mode,voiceover,speakerNote})),
            soundLines:sounds.map(({voice,text,speakerNote})=>({voice,text,speakerNote})),messages};
    }

    function matchingSegments(response,items) {
        const rows=response?.segments;
        const wanted=new Set(items.map(s=>s.id));
        if (!Array.isArray(rows) || rows.length!==items.length || rows.some(row=>!wanted.delete(row?.id))) {
            throw new Error('镜头方案的段号有遗漏、重复或越界');
        }
        return new Map(rows.map(row=>{
            const notes=[...(Array.isArray(row.questions) ? row.questions : []),
                ...(Array.isArray(response.questions) ? response.questions.filter(q=>q?.segmentId===row.id ||
                    (typeof q==='string' && items.length===1)) : [])]
                .map(q=>typeof q==='string' ? q : q?.question).filter(q=>typeof q==='string' && q.trim());
            return [row.id,notes.length ? {...row,questions:[...new Set(notes)]} : row];
        }));
    }


    // The following scene may already have been composed from this last frame.
    // Compare only explicit states of the same object; a camera reversal is not a hand swap.
    function checkLastFrame(action,prior,endState) {
        const facts=text=>{
            const states=new Map();
            // Keep the actor and the entire relation, including which side of
            // another person is touched. Do not infer an object from a verb.
            for (const clause of visualAction({action:text}).split(/[，；。：、！？\s]+/u)) {
                const match=clause.match(/^(.*?)([左右])手(?:仍然|依然|仍|还)?(.{2,})$/u);
                if (!match) continue;
                const [,actor,hand,relation]=match;
                const normalized=relation.replace(/^(.)(?:着|住|了)(?=.)/u,'$1')
                    .replace(/^(?:里|中)?(?:正|紧紧|一直|死死|紧)*(?:握|攥|拿|拎|抱|提|捏|持|托|抓|夹|捧)(?:紧|住|稳|有|着|起|的)*(?:了|那|这)?(?=.)/u,'持');
                const key=actor+'|'+normalized;
                if (!states.has(key)) states.set(key,new Set());
                states.get(key).add(hand);
            }
            return states;
        };
        const old=facts(prior), next=facts(action);
        for (const [item,hands] of facts(endState)) {
            if (hands.size!==1 || next.get(item)?.size!==1) continue;
            const [hand]=hands;
            if (!next.get(item).has(hand) && (!old.has(item) || old.get(item).has(hand))) {
                throw new Error('末镜持物手与下一段承接的末帧冲突');
            }
        }
    }

    function reviewedState(review) {
        const handoff={};
        for (const k of ['time','inProgress','positions','appearance','objects']) {
            const text=review.handoff?.[k];
            if (typeof text==='string' && text.trim()) handoff[k]=cleanText(text,400);
        }
        return handoff;
    }

    function approvedHandoff(result,review,input) {
        const handoff=reviewedState(review);
        const period=engine.plan?.scenePeriod;
        const from=period?.(input.scriptHeading),to=period?.(handoff.time);
        // A broad day/night label need not contradict a more precise time. Only
        // surface discrepancies for review, never rewrite an intended time jump.
        if (from && to && from!==to && ![from,to].some(t=>t==='日' || t==='夜')) {
            result={...result,questions:[...(result.questions || []),
                '场头「'+input.scriptHeading+'」与交接时段「'+handoff.time+'」不同，请核对时间过渡。']};
        }
        const last=result.storyboard.shots.at(-1)?.action;
        // Check the accepted board, even if the review supplied only a handoff.
        // Discard a contradictory annotation without undoing a sound edit.
        try {
            for (const state of [handoff.objects,handoff.inProgress]) {
                if (!state) continue;
                checkLastFrame(last,'',state);
                checkLastFrame(result.storyboard.endState,'',state);
            }
        } catch (error) {
            return {...result,questions:[...(result.questions || []),'未采用交接说明。'+error.message]};
        }
        // A review can omit its summary. Label the fallback explicitly. Never
        // infer five facts, reuse a proposal or pass a rejected edit forward.
        if (!Object.keys(handoff).length) {
            const snapshot=cleanText(result.storyboard.endState,600);
            if (!snapshot) return result;
            handoff.basis='endState';
            handoff.inProgress=snapshot;
        }
        return {...result,storyboard:{...result.storyboard,handoff}};
    }

    function applyCameraReview(entry,review) {
        const {result,ctx}=entry;
        const board=result.storyboard;
        const recut=review.recut;
        const changes=review.changes ?? (recut ? [] : undefined);
        if (!Array.isArray(changes)) throw new Error('未返回镜头修改清单');
        const notes=Array.isArray(review.questions)?review.questions.filter(q=>typeof q==='string' && q.trim()):[];
        const questions=[...new Set([...(result.questions || []),...notes])];
        // A review may correct staging using the shot's assigned variants, never
        // create a new cast member or attach a different project asset by name.
        const active=new Map(ctx.project.assets.filter(a=>!a.archived).map(a=>[a.id,a.kind]));
        const assigned=new Set([...(ctx.references || []),...result.compiledRefs].map(r=>r.id));
        const checkedId=(id,kind)=>{
            if (!assigned.has(id) || active.get(id)!==kind) throw new Error('审片引用了本段以外或类型不符的资产');
            return id;
        };
        const updates={};
        for (const [key,kind] of [['characterIds','character'],['propIds','prop']]) {
            if (review[key]===undefined) continue;
            if (!Array.isArray(review[key])) throw new Error('审片资产清单格式异常');
            updates[key]=[...new Set(review[key].map(id=>checkedId(id,kind)))];
        }
        if (review.sceneId!=null) updates.sceneId=checkedId(review.sceneId,'scene');
        for (const key of ['blocking','endState']) if (review[key]!=null) {
            if (typeof review[key]!=='string' || !review[key].trim() ||
                /<\s*\/?(?:Subject|Picture|d)\b|\[Shot\s/iu.test(review[key])) throw new Error('审片站位或末帧格式异常');
            updates[key]=review[key].trim();
        }
        if (!changes.length && !Object.keys(updates).length && !recut) return notes.length ? {...result,questions} : undefined;
        const seen=new Set();
        let shots=board.shots.map(shot=>({...shot,
            sceneId:updates.sceneId && shot.sceneId===board.sceneId ? updates.sceneId : shot.sceneId}));
        for (const patch of changes) {
            const n=patch?.shot;
            if (!Number.isInteger(n) || n<1 || n>shots.length || seen.has(n)) throw new Error('镜号重复或越界');
            seen.add(n);
            const shot=shots[n-1];
            const action=typeof patch.action==='string' ? patch.action.trim() : '';
            if (!action || action.length>2200 || /<\s*\/?(?:Subject|Picture|d)\b|\[Shot\s|\bvoice\s*[：:]/iu.test(action) ||
                (/音效[：:]/u.test(shot.action) && !/音效[：:]/u.test(action))) throw new Error('镜头动作或声音格式异常');
            if (!sameInlineSpeech([shot],[{action}])) throw new Error('审片修改了行内人声');
            if (Object.keys(patch).some(k=>!['shot','action','sceneId'].includes(k))) throw new Error('审片试图修改未授权字段');
            if (patch.sceneId!==undefined) shot.sceneId=patch.sceneId===null ?
                (updates.sceneId || board.sceneId) : checkedId(patch.sceneId,'scene');
            if (n===shots.length) {
                checkLastFrame(action,shot.action,updates.endState || board.endState);
                if (!updates.endState && action!==shot.action && !ctx.segment.holdFinalFrame) {
                    // The old snapshot describes the superseded shot. Prefer the
                    // approved closing state. Never pair a new ending with stale facts.
                    const image=action.split(/音效[：:]/u)[0].trim();
                    updates.endState=image.slice(-600) || board.endState;
                }
            }
            shot.action=action;
        }
        if (recut) {
            // If a single action patch cannot make the beat playable, allow a local
            // reboard in the same review. Do not rewrite the episode or its speech.
            if (changes.length || !Array.isArray(recut) || !recut.length || !updates.endState ||
                recut.some(s=>!s || typeof s.action!=='string' || !s.action.trim() ||
                    !Array.isArray(s.dialogue) || !Array.isArray(s.visibleCharacterIds) ||
                    /<\s*\/?(?:Subject|Picture|d)\b|\[Shot\s/iu.test(s.action))) throw new Error('本段重排缺少完整镜头或末帧');
            if (!sameInlineSpeech(shots,recut,false,ctx)) throw new Error('镜头重排改变了行内人声');
            for (const shot of recut) {
                if (shot.sceneId) checkedId(shot.sceneId,'scene');
                for (const id of shot.visibleCharacterIds) checkedId(id,'character');
            }
            checkLastFrame(recut.at(-1).action,'',updates.endState);
            shots=recut;
        }
        if (!recut && updates.endState && updates.endState!==board.endState && !seen.has(shots.length)) {
            throw new Error('审片修改了末帧但没有提供对应末镜');
        }
        // Reuse the same voice, reference and shot validation as first compilation.
        const revised=finishStoryboard(ctx,{...board,...updates,shots},result.compiledRefs);
        const explicit=new Set([...(updates.characterIds || []),...(updates.propIds || []),
            updates.sceneId,...changes.map(c=>c.sceneId)].filter(Boolean));
        // A re-cut can restore a verified stage from the original assignment
        // that the first draft did not show. The cast still passed checkedId.
        if (recut) for (const beat of ctx.segment.visualPlan?.looks || []) {
            if (ctx.segment.source?.includes(beat.evidence) && recut.some(s=>s.visibleCharacterIds.includes(beat.assetId))) {
                explicit.add(beat.assetId);
            }
        }
        const original=new Map(result.compiledRefs.map(r=>[r.id,r]));
        const retained=new Map(revised.compiledRefs.map(r=>[r.id,r]));
        const dropped=result.compiledRefs.some(ref=>!retained.has(ref.id) && (
            isSceneRef(ref) ? !(updates.sceneId || changes.some(c=>c.sceneId!==undefined)) :
                !(isCharacterRef(ref) ? updates.characterIds : updates.propIds)));
        if (revised.review || dropped ||
            revised.compiledRefs.some(r=>!original.has(r.id) && !explicit.has(r.id)) ||
            result.compiledRefs.some(r=>!!r.voiceOnlyInSegment!==!!retained.get(r.id)?.voiceOnlyInSegment)) {
            throw new Error('审片改变了拍摄对象或地点');
        }
        if (revised.checks.some(note=>!result.checks?.includes(note))) throw new Error('修改引入新的连续性冲突');
        const track=b=>b.shots.flatMap(s=>s.dialogue);
        const cues=b=>JSON.stringify(b.shots.map(s=>s.dialogue.map(d=>[d.characterId,d.text,d.voiceover])));
        if (recut ? dialogueError(track(board),track(revised.storyboard),true) : cues(board)!==cues(revised.storyboard)) {
            throw new Error('台词或声源变化');
        }
        // Validate the direction after source cues have been applied. An old
        // draft may still carry a generic label for an explicit voiceover.
        if (!sameInlineSpeech(board.shots,revised.storyboard.shots,true,recut ? ctx : null)) throw new Error('台词或声源变化');
        // A persisted draft can have pruned references. Compare against that draft,
        // not just the pre-composition input, when the review restores a reference.
        const ids=refs=>refs.filter(r=>!r.voiceOnlyInSegment).map(r=>r.id);
        if (JSON.stringify(ids(revised.compiledRefs))!==JSON.stringify(ids(result.compiledRefs))) {
            revised.syncedAssetIds=ids(revised.compiledRefs);
        }
        return {...result,...revised,questions:[...questions.filter(q=>!result.checks?.includes(q)),...revised.checks]};
    }

    function createCameraBatch({episode,segments,project,llm,llmOptions={},message}) {
        const targets=segments.filter(s=>!s.archived && !s.deletedAt && needsCameraPlan(s));
        const items=targets.map(s=>({id:s.id,sourceText:s.source,duration:s.seconds}));
        const entries=new Map();
        let pendingPlans;
        const task=async(type,data,label)=>{
            message?.(label);
            return llm(engine.skills.RUNTIME_RULES[type],studioInput(data),'',true,[],llmOptions.planner,label,
                {...llmOptions,maxRepairs:0});
        };
        async function prepare(ctx,group=targets,expected=items) {
            const current=ctx.episode || episode;
            const inputs=group.map(segment=>segment.id===ctx.segment.id ? ctx : {episode:current,segment,project});
            const rows=inputs.map(input=>directorInput(input));
            const script=shootingScript(current,inputs.map(input=>input.segment),rows) ||
                (!current.adaptedScript && !current.source && current.segments?.map(s=>s.source).join('\n'));
            const data={segments:rows,...(script && script.length<30000 && {episodeScript:script})};
            const response=await task('CAMERA_PLAN',data,'规划动作、声画与交接 · '+expected.length+' 段');
            const plans=matchingSegments(response,expected);
            for (const plan of plans.values()) {
                if (!Array.isArray(plan.plan) || !plan.plan.length || !plan.plan.every(t=>typeof t==='string' && t.trim())) {
                    throw new Error('未返回有效的镜头方案');
                }
            }
            return plans;
        }
        return {
            async plan(ctx) {
                const {segment}=ctx;
                if (!needsCameraPlan(segment)) throw new Error('本段已删除或没有可供编排的正文。');
                const stored=items.find(s=>s.id===segment.id);
                const fresh=!stored || stored.sourceText!==segment.source || stored.duration!==segment.seconds;
                const info=fresh ? {id:segment.id,sourceText:segment.source,duration:segment.seconds} : stored;
                const {capacity}=directionEvidence(ctx.episode,segment,ctx.project,ctx.references);
                let plan,warning;
                try {
                    const plans=await (fresh ? prepare(ctx,[segment],[info]) : (pendingPlans ??=prepare(ctx)));
                    plan=timedPlan(plans.get(info.id),capacity);
                } catch (error) {
                    if (error?.name==='AbortError') throw error;
                    warning='镜头方案未完成，已按本段原文编排。'+error.message;
                    plan={id:info.id,unplanned:true,plan:[]};
                }
                entries.set(info.id,{ctx,info,plan});
                return {plan,warning};
            },
            resume(ctx,plan,result,save) {
                const info=items.find(s=>s.id===ctx.segment.id);
                if (!info || info.sourceText!==ctx.segment.source || info.duration!==ctx.segment.seconds ||
                    !Array.isArray(plan?.plan) || (!plan.plan.length && !plan.unplanned) || plan.id!==info.id ||
                    !result?.storyboard?.shots?.length || !Array.isArray(result.compiledRefs)) return false;
                entries.set(info.id,{ctx,info,plan,result,save});
                return true;
            },
            record(id,result,save) {
                const entry=entries.get(id);
                if (entry && result.cameraPending) Object.assign(entry,{result,save});
            },
            async flush() {
                const reviewing=[...entries.values()].filter(e=>e.result);
                entries.clear();
                if (!reviewing.length) return;
                const segments=reviewing.map(({info,plan,result,ctx})=>({
                    ...directorInput(ctx,result.storyboard.shots),plan:plan.plan,proposal:plan,storyboard:result.storyboard,
                    shotTiming:reviewTiming(ctx,result.storyboard),
                    checks:[...new Set([...(result.checks || []),...(result.questions || []),...shotOrderNotes(ctx,result.storyboard)])],
                    characters:Object.fromEntries([...result.compiledRefs,...(ctx.references || []).filter(r=>
                        ctx.segment.visualPlan?.looks?.some(b=>b.assetId===r.id))].filter(isCharacterRef).map(r=>[r.id,r.name])),
                }));
                const sceneIds=new Set(reviewing.flatMap(({ctx,result})=>[...(ctx.references || []),...result.compiledRefs]
                    .filter(isSceneRef).map(a=>a.id)));
                const scenes=Object.fromEntries(project.assets.filter(a=>sceneIds.has(a.id) && a.kind==='scene' && !a.archived)
                    .map(a=>[a.id,a.name]));
                const report=(entry,msg)=>entry.save(withOrderNotes(entry.ctx,{...entry.result,cameraPending:false,cameraReviewStatus:'retained',questions:[
                    ...(entry.result.questions || []),'镜头审核未采用，已保留首稿。'+msg]}));
                let reviewed;
                try {
                    const raw=await task('CAMERA_REVIEW',{segments,scenes},'核对声画与人物走位 · '+segments.length+' 段');
                    reviewed=matchingSegments(raw,segments);
                } catch (error) {
                    if (error.name==='AbortError') throw error;
                    for (const entry of reviewing) report(entry,error.message);
                    return;
                }
                for (const entry of reviewing) {
                    let revised;
                    let review=reviewed.get(entry.info.id);
                    const input=segments.find(s=>s.id===entry.info.id);
                    try {
                        const original=entry.result.compiledRefs.filter(isSceneRef).length;
                        const range=shotRange(entry.info.duration,original);
                        const count=review.recut?.length;
                        if (Array.isArray(review.recut) && count && entry.info.duration>=5 && entry.info.duration<=15 &&
                            count>range.max && repeatedSilentShots(review.recut)) {
                            // A bad proposal is never the new draft. Revisit only that
                            // entry, against the same inputs and the actual cast limit.
                            const retry={...input,capacity:{...input.capacity,shotRange:range},
                                checks:[...input.checks,'上次重排为 '+count+' 镜，画面完全重复。按实际动作与机位从首稿重新审核。']};
                            const fixed=await task('CAMERA_REVIEW',{segments:[retry],scenes},'核对重复镜头');
                            review=matchingSegments(fixed,[retry]).get(entry.info.id);
                        }
                        revised=applyCameraReview(entry,review);
                        const timing=revised ? reviewTiming(entry.ctx,revised.storyboard) : input.shotTiming;
                        if (timing?.overBudget) {
                            const note='逐镜表演估时约 '+timing.requiredSeconds+' 秒，超过本段 '+entry.info.duration+' 秒。';
                            // A re-cut may uncover more serial work, even with the same
                            // dialogue and shot count. Don't replace a more playable cut.
                            if (review.recut && timing.aligned && input.shotTiming?.aligned &&
                                timing.requiredSeconds>input.shotTiming.requiredSeconds) throw new Error('重排后'+note);
                            const kept=revised || entry.result;
                            revised={...kept,questions:[...(kept.questions || []),note]};
                        }
                    } catch (error) {
                        if (error.name==='AbortError') throw error;
                        report(entry,error.message); continue;
                    }
                    const final=approvedHandoff(revised || entry.result,review,input);
                    entry.save({...withOrderNotes(entry.ctx,final),cameraPending:false,cameraReviewStatus:entry.plan.unplanned ? 'unplanned' : 'reviewed'});
                }
            },
        };
    }

    async function composeSegmentVideoPrompt(ctx) {
        const {segment, episode, project, references = []} = ctx;
        const genreMode = engine.skills.normalizeGenreMode(project?.genreMode || 'drama');
        if (['fight-wild','fight-stable','drama-30s'].includes(genreMode)) return composeFightSegmentPrompt(ctx,genreMode);
        const skillDoc = await engine.skills.getVideoPromptInstructions('drama');
        const segIndex = (episode?.segments || []).findIndex(s=>s.id===segment.id);
        const previous = segIndex>0 && episode.segments.slice(0,segIndex).reverse().find(s=>!s.archived && !s.deletedAt);
        const legacy = previous?.prompt && !previous.storyboardData && !previous.cameraHandoff && !previous.storyboard && !previous.endState;
        const batch=ctx.cameraBatch || (ctx.cameraDirection && needsCameraPlan(segment) &&
            createCameraBatch({...ctx,segments:[segment]}));
        const plan=batch ? await batch.plan(ctx) : null;
        const segId = segment.id || 'seg_current';
        const payload = {
            // Structured predecessors travel as visual history, without stale subject numbers.
            ...studioDocument(project,episode,[...(legacy ? [previous] : []),
                {...segment,id:segId,prompt:'',storyboardData:null}],references),
            requestedSegmentIds:[segId],
            ...boardCues(ctx),
            ...(plan?.plan && !plan.plan.unplanned && {cameraPlan:[plan.plan]}),
            ...storyboardContext(episode,{...segment,id:segId},references,project),
        };
        if (segment.holdFinalFrame) payload.holdFinalFrame = segment.finalFrameDescription;
        const system = studioSystem(skillDoc,engine.skills.RUNTIME_RULES.REBOARD_CONTRACT);
        ctx.message?.('正在编排第 '+(segIndex+1)+' 段视频提示词…');
        let result=await checkedStudioCall(ctx,system,payload,'编写视频提示词 · '+segment.title,(raw,attempt)=>{
            const board = raw?.segments ? oneTarget(raw,'segments',segId).storyboard : raw?.storyboard || raw;
            const result = finishStoryboard(ctx,board,raw?.characters);
            if (result.review && attempt===0) invalid(result.review);
            return {...result,questions:[...(Array.isArray(raw?.questions) ? raw.questions : []),...result.checks,result.review,plan?.warning].filter(Boolean)};
        });
        return finishCameraDirection(ctx,batch,plan,result);
    }

    async function finishCameraDirection(ctx,batch,plan,result) {
        if (!plan?.plan) {
            result=withOrderNotes(ctx,result);
            if (batch || ctx.cameraDirection && needsCameraPlan(ctx.segment) && !ctx.targetKind) {
                return {...result,cameraReviewStatus:'missing',questions:[...(result.questions || []),'本段没有有效的镜头方案或复核记录，已保留首稿，请核对。']};
            }
            return result;
        }
        if (ctx.cameraBatch) return {...result,cameraPending:true,cameraPlan:plan.plan};
        batch.record(ctx.segment.id,{...result,cameraPending:true},revised=>{ result=revised; });
        await batch.flush();
        return result;
    }

    engine.videoPrompt = {
        createCameraBatch, needsCameraPlan,
        VIDEO_TAIL,
        withoutGpt3dSheet,
        resolveCharacterSubjectAppearance,
        stripSheetBoilerplate,
        extractStaticCharacterLook,
        isMentionedOffscreenOnly,
        stripEndStateLine,
        stripFixedTail,
        buildReferenceHeader,
        normalizeSpeechLines,
        mapDialogueToSubjects,
        sanitizeSpokenText,
        extractEndState,
        extractPrecedingSceneText,
        collectScenePhotoLayouts,
        analyzeScenePhotoLayout,
        unquoteSpokenWords,
        divideSentence,
        autoDistributeLongDialogue,
        reviseDramaTarget,
        compileSegmentPrompt,
        validateCompiledPrompt,
        dialogueError,
        composeSegmentVideoPrompt,
    };
})();
