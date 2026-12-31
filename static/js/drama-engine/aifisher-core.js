/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    const TRUNCATED_REASONS = new Set(['length', 'max_tokens']);

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `closeDroppedBrackets` (xmt / qIt):
     * Repairs missing intermediate closing `}` or `]` brackets in model JSON output.
     */
    function closeDroppedBrackets(text) {
        const stack = [];
        let out = '';
        let inString = false;
        let escaped = false;
        let repaired = false;
        for (const ch of String(text || '')) {
            if (inString) {
                out += ch;
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') {
                inString = true;
            } else if (ch === '{' || ch === '[') {
                stack.push(ch === '{' ? '}' : ']');
            } else if (ch === '}' || ch === ']') {
                const idx = stack.lastIndexOf(ch);
                if (idx < 0) return null;
                if (idx < stack.length - 1) {
                    out += stack.splice(idx + 1).reverse().join('');
                    repaired = true;
                }
                stack.pop();
            }
            out += ch;
        }
        return repaired && !inString && stack.length === 0 ? out : null;
    }

    /**
     * Safely escapes raw literal newlines/tabs/control chars inside JSON string literals
     * and removes trailing commas before `}` or `]`, without altering valid JSON.
     */
    function sanitizeJsonStringLiterals(text) {
        let out = '';
        let inString = false;
        let escaped = false;
        const s = String(text || '');
        for (let i = 0; i < s.length; i += 1) {
            const ch = s[i];
            if (inString) {
                if (escaped) {
                    out += ch;
                    escaped = false;
                } else if (ch === '\\') {
                    out += ch;
                    escaped = true;
                } else if (ch === '"') {
                    out += ch;
                    inString = false;
                } else if (ch === '\n') {
                    out += '\\n';
                } else if (ch === '\r') {
                    out += '\\r';
                } else if (ch === '\t') {
                    out += '\\t';
                } else if (ch.charCodeAt(0) < 0x20) {
                    out += ' ';
                } else {
                    out += ch;
                }
                continue;
            }
            if (ch === '"') inString = true;
            out += ch;
        }
        return out.replace(/,\s*([}\]])/gu, '$1');
    }

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `topLevelObjects` (Nmt / YIt):
     * Extracts every balanced top-level `{...}` JSON candidate from raw model text.
     */
    function topLevelObjects(text) {
        const objects = [];
        let depth = 0;
        let start = -1;
        let inString = false;
        let escaped = false;
        const s = String(text || '');
        for (let i = 0; i < s.length; i += 1) {
            const ch = s[i];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') {
                inString = depth > 0;
            } else if (ch === '{') {
                if (depth === 0) start = i;
                depth += 1;
            } else if (ch === '}' && depth > 0) {
                depth -= 1;
                if (depth === 0) objects.push(s.slice(start, i + 1));
            }
        }
        return objects;
    }

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `parseOrRepair` (X0e / DCe),
     * enhanced with literal-newline/trailing-comma sanitization for Chinese long-form JSON.
     */
    function parseOrRepair(text) {
        if (typeof text !== 'string' || !text.trim()) return undefined;
        try { return JSON.parse(text); } catch {}
        const sanitized = sanitizeJsonStringLiterals(text);
        try { return JSON.parse(sanitized); } catch {}
        const closed = closeDroppedBrackets(sanitized);
        if (closed) {
            try { return JSON.parse(closed); } catch {}
        }
        return undefined;
    }

    function isPlainObject(val) {
        return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
    }

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `parseModelObject` (bY / MC):
     * Strips markdown fences, slices `{...}`, parses/repairs, or picks the largest valid top-level object.
     */
    function parseModelObject(text) {
        if (typeof text !== 'string') return undefined;
        const trimmed = text.trim();
        if (!trimmed) return undefined;
        const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/iu.exec(trimmed);
        const firstBrace = trimmed.indexOf('{');
        const lastBrace = trimmed.lastIndexOf('}');
        const candidate = fenced
            ? fenced[1].trim()
            : (firstBrace >= 0 && lastBrace > firstBrace ? trimmed.slice(firstBrace, lastBrace + 1) : trimmed);
        const direct = parseOrRepair(candidate);
        if (direct !== undefined) return direct;
        const objs = topLevelObjects(candidate).map(parseOrRepair).filter(isPlainObject);
        if (objs.length) {
            return objs.reduce((best, cur) =>
                JSON.stringify(cur).length > JSON.stringify(best).length ? cur : best
            );
        }
        // Also try raw trimmed string in case outer text had stray braces outside the real JSON object
        if (candidate !== trimmed) {
            const outerObjs = topLevelObjects(trimmed).map(parseOrRepair).filter(isPlainObject);
            if (outerObjs.length) {
                return outerObjs.reduce((best, cur) =>
                    JSON.stringify(cur).length > JSON.stringify(best).length ? cur : best
                );
            }
        }
        return undefined;
    }

    /**
     * Strict model JSON parser (AIFISHER `parse` / gbe / BC) with optional plain-text prompt salvage
     * for long-form non-JSON prose asset prompts (e.g. realistic character/scene sheets).
     */
    function parseJsonStrict(text, options = {}) {
        const raw = typeof text === 'string' ? text : '';
        if (!raw.trim()) {
            throw Object.assign(new Error('模型未返回完整 JSON；原稿和此前确认的结果已保留。'), {
                invalidPlanFormat: true,
                code: 'DRAMA_STUDIO_PLAN_INVALID',
                rawOutput: raw,
            });
        }
        const parsed = parseModelObject(raw);
        if (parsed !== undefined) return parsed;

        // If caller explicitly allows salvaging long plain-text asset prompts (no `{}` wrapper),
        // accept clean multi-sentence prose (>= 180 chars) instead of discarding a valid 1,300-char prompt!
        if (options.allowPlainPromptFallback) {
            const cleaned = raw.trim().replace(/^```(?:text|markdown|md)?\s*\n?/iu, '').replace(/\n?```$/u, '').trim();
            const looksLikeBrokenJson = /^\s*\{\s*"(?:prompt|assets|shots|episodes)"/u.test(cleaned);
            if (!looksLikeBrokenJson && cleaned.length >= 180) {
                return { prompt: cleaned, questions: [] };
            }
        }

        const errMsg = options.finishReason && TRUNCATED_REASONS.has(String(options.finishReason).toLowerCase())
            ? '文本模型的回复达到了输出长度上限被截断，JSON 未写完。'
            : '模型没有返回完整 JSON（可能被截断或格式出错），原稿和此前确认的结果已保留。';
        throw Object.assign(new Error(errMsg), {
            invalidPlanFormat: true,
            truncated: Boolean(options.finishReason && TRUNCATED_REASONS.has(String(options.finishReason).toLowerCase())),
            code: 'DRAMA_STUDIO_PLAN_INVALID',
            rawOutput: raw,
        });
    }

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `repairRequest` (kht / awt) + `reasonForModel` (swt):
     * Feeds the exact parse/validation failure + previous raw output back to the model for one clean repair pass.
     */
    function cleanReasonForModel(reason) {
        return String(reason || '')
            .split(/(?<=[；。\n])/u)
            .map(part => part.replace(/[，,]\s*请重写(?:段落)?提示词[^；。\n]*/gu, ''))
            .filter(part => !/已保留|未覆盖|手动重试|请再试一次|请检查后/u.test(part))
            .join('')
            .trim()
            .replace(/[；，,]$/u, '。') || String(reason || '输出不是合法 JSON。');
    }

    function repairRequest(originalUserInput, previousRawOutput, reason) {
        const clippedRaw = String(previousRawOutput || '').slice(0, 12000);
        return `${originalUserInput}\n\n你上一版的回复没有通过程序校验，原因：${cleanReasonForModel(reason)}\n上一版回复附在下面。只改正这个问题，其余内容尽量保持不变，仍按上述合同重新输出完整的 JSON 对象，不要解释：\n${clippedRaw}`;
    }

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `checkedCall` (le):
     * Calls `ask(userInput)` -> `parse(res)`. If `invalidPlanFormat` / `DRAMA_STUDIO_PLAN_INVALID` / `DRAMA_STUDIO_PROMPT_INVALID`
     * occurs, automatically retries up to `maxRepairs` times using `repairRequest`.
     */
    async function checkedCall({ ask, parse, input, maxRepairs = 1 }) {
        let lastRaw = '';
        let currentInput = input;
        for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
            const response = await ask(currentInput, attempt);
            lastRaw = typeof response === 'string' ? response : String(response?.text || '');
            try {
                return parse(response);
            } catch (err) {
                const retryable = Boolean(
                    err?.invalidPlanFormat ||
                    err?.code === 'DRAMA_STUDIO_PLAN_INVALID' ||
                    err?.code === 'DRAMA_STUDIO_PROMPT_INVALID'
                );
                if (!retryable || attempt >= maxRepairs) throw err;
                currentInput = repairRequest(input, lastRaw, err.message || 'JSON 格式不合法');
            }
        }
        throw new Error('模型未返回有效结果。');
    }

    /**
     * Verbatim port of AIFISHER 2.0.39/3.0.9 `mergeShortEpisodes` (Tht / XEt):
     * Dynamic-programming short-episode merger calibrated to 1,050 chars/min,
     * short=1.0 min, target=1.5 min, cap=2.5 min, firstCap=3.0 min.
     */
    const EPISODE_PACE = Object.freeze({
        charsPerMinute: 1050,
        short: 1.0,
        target: 1.5,
        cap: 2.5,
        firstCap: 3.0,
    });

    function compactCharCount(text) {
        return String(text || '').replace(/\s+/gu, '').length;
    }

    function mergeShortEpisodesDP(episodes, isFirstBatch = true) {
        if (!Array.isArray(episodes) || episodes.length <= 1) return episodes || [];
        const sizes = [0], shorts = [0], skips = [0];
        for (const ep of episodes) {
            const chars = compactCharCount(ep.source);
            sizes.push(sizes.at(-1) + chars);
            shorts.push(shorts.at(-1) + Number(chars / EPISODE_PACE.charsPerMinute < EPISODE_PACE.short));
            skips.push(skips.at(-1) + Number(Boolean(ep.skippable)));
        }
        const rangeMinutes = (i, j) => (sizes[j + 1] - sizes[i]) / EPISODE_PACE.charsPerMinute;
        const capFor = (i) => (isFirstBatch && i === 0 ? EPISODE_PACE.firstCap : EPISODE_PACE.cap);
        const cost = (i, j) => {
            if (j > i && (skips[j + 1] !== skips[i] || shorts[j + 1] === shorts[i])) return Infinity;
            if (episodes[i].skippable) return 0;
            const m = rangeMinutes(i, j);
            if (j > i && m > capFor(i)) return Infinity;
            return 10 * Math.max(0, EPISODE_PACE.short - m) + (m - EPISODE_PACE.target) ** 2;
        };

        const n = episodes.length;
        const dp = new Array(n + 1).fill(Infinity);
        const prev = new Array(n + 1).fill(0);
        dp[0] = 0;
        for (let i = 1; i <= n; i += 1) {
            for (let j = i - 1; j >= 0; j -= 1) {
                const cand = dp[j] + cost(j, i - 1);
                if (cand < dp[i]) {
                    dp[i] = cand;
                    prev[i] = j;
                }
            }
        }
        const groups = [];
        for (let i = n; i > 0; i = prev[i]) groups.unshift([prev[i], i - 1]);

        const nextLeadRe = /^(?:下一集|下集)/u;
        const splitSentences = (s) => String(s || '').trim().split(/(?<=[。！？!?])/u).map(x => x.trim()).filter(Boolean);
        return groups.map(([start, end]) => {
            const slice = episodes.slice(start, end + 1);
            if (slice.length === 1) return { ...slice[0] };
            const last = slice[slice.length - 1];
            const summary = slice.map((item, idx) =>
                idx < slice.length - 1
                    ? splitSentences(item.summary).filter(s => !nextLeadRe.test(s)).join('')
                    : String(item.summary || '').trim()
            ).filter(Boolean).join('');
            const payoff = slice
                .map(item => String(item.payoff || '').trim().replace(/[。；;，,、\s]+$/u, ''))
                .filter(Boolean)
                .join('；');
            return {
                ...last,
                title: slice[0].title,
                startLine: slice[0].startLine,
                source: slice.map(item => item.source).filter(Boolean).join('\n\n'),
                summary,
                payoff: payoff ? `${payoff}。` : (last.payoff || ''),
            };
        });
    }

    const SYSTEM_SOURCE = /^(?:系统|系统音|系统提示|系统提示音|系统播报|电子音|机械音|提示音|AI|人工智能)$/iu;
    const SYSTEM_VOICES = {female:'冰冷平稳的电子合成女声', male:'低沉平稳的电子合成男声'};
    const systemVoiceText = project => SYSTEM_VOICES[(project?.settings?.systemVoice ?? project?.systemVoice) === 'male' ? 'male' : 'female'];
    const SOUND_SOURCES = [
        [SYSTEM_SOURCE, (_, project) => '系统音（画外，' + systemVoiceText(project) + '）', '界面|屏幕|面板|弹出|弹窗|系统'],
        [/广告/u, name => name + '声（画外，从手机或屏幕扬声器里传出的激昂夸张的广告配音，语速飞快）', '广告|手机|屏幕|视频'],
        [/广播|喇叭|播报/u, name => name + '声（画外，带回声的广播腔）', '广播|喇叭|音箱'],
        [/电视|新闻|主持|主播|直播/u, name => name + '声（画外，从屏幕里传出的播音腔）', '电视|屏幕|直播|新闻'],
        [/电话|对讲|听筒|语音/u, name => name + '声（画外，电话里略带电流失真的声音）', '电话|手机|对讲|听筒'],
    ];

    function soundSource(label, direction = '', project = null, offscreen = false) {
        const name = String(label || '').trim();
        const match = SOUND_SOURCES.find(([pattern]) => pattern.test(name));
        return {
            voice: match ? match[1](name, project) : name + (offscreen ? '（画外，' : '（声源在画面中或画外，') +
                (direction ? direction + '，' : '') + '嗓音按剧本里此人的年龄、性别和情绪）',
            where: [name, ...(match ? match[2].split('|') : [])],
            fixed: Boolean(match),
        };
    }

    const STYLE_3D = '【画风】\n\n全片为半写实动漫风高精度三维 CG 动画（semi-realistic anime-style 3D animation），人物和场景保持参考图的三维渲染质感、美型与配色，电影级光影；不要真人实拍质感。';

    // The work package's prompt-contract is shared by editing, composing and submission.
    const videoProhibitions = '画外字幕、叠加文字、非剧情界面、水印、Logo、角标';
    const videoDeclaration = '无背景音乐，仅保留环境音、人声和音效。画面中的文字仅限剧情需要的实物或屏幕原文。';
    const legacyVideoProhibitions = '文字/UI/水印/Logo/角标/可读文字/真实UI';
    const legacyVideoDeclaration = '无背景音乐,仅保留环境音与人声和音效;画面禁字幕/文字/水印/Logo;禁止可读文字(指画面字幕文字,不含人声台词)';
    const tail = (prohibitions,declaration)=>['【禁止项】',prohibitions,'【强制声明】',declaration].join('\n\n');
    const videoPromptTail = tail(videoProhibitions,videoDeclaration);
    const legacyTail = tail(legacyVideoProhibitions,legacyVideoDeclaration);

    // Only undo the standard submission block when restoring a saved request.
    // An actor may say “【画风】” or read a document with that heading.
    function stripSubmissionStyle(prompt) {
        const text = prompt.replace(/\r\n/g,'\n');
        const marker = '\n\n' + STYLE_3D;
        const start = text.lastIndexOf(marker);
        if (start < 0) return text;
        const rest = text.slice(start + marker.length);
        return !rest.trim() || /^\s*【禁止项】/u.test(rest) ? text.slice(0,start) + rest : text;
    }

    // AIFISHER 3.0.9/3.0.10 ensureSegments: only character images and user-uploaded/non-generated
    // scene photos carry auto appearance. AI-generated scenes and props never inject auto-scanned prose.
    function ignoresAutoAppearance(asset,version) {
        if (!asset || !version || version.visualDescriptionManual) return false;
        if (asset.kind === 'prop') return true;
        if (asset.kind === 'scene' && (version.sourceKind === 'generated' || version.source === 'generation')) return true;
        return false;
    }

    // Resolve exactly the uploaded version, including a pin that differs from
    // the project default. Old asset definitions and sheet prompts cannot prove
    // what is visible on a replacement picture.
    function pictureAppearance(asset,ref) {
        if (!ref || ref.mode==='text' || ref.voiceOnlyInSegment) return '';
        const id = ref.version ?? ref.versionId;
        const versions = asset?.versions ?? asset?.mediaVersions;
        const version = id && versions?.find(v=>v.id===id);
        if (id && versions?.length && !version) return '';
        if (version && ignoresAutoAppearance(asset,version)) return '';
        if (version && ((ref.url && version.url && ref.url!==version.url) ||
            (version.visualDescriptionUrl && version.visualDescriptionUrl!==version.url))) return '';
        const value = version?.appearance?.description || version?.visualDescription || ref.visualDescription;
        // A visual note is plain prose, never another picture, audio or dialogue binding.
        if (typeof value!=='string' || /<\s*\/?(?:Subject|Picture|Audio|Video|d)\s*\d*\s*>|\[Shot\s|【(?:禁止项|强制声明)】/iu.test(value)) return '';
        return value.replace(/\s+/gu,' ').trim().slice(0,600);
    }

    const subjectLine = /^<Subject\s*(\d+)>([^\n]*)/gmu;
    function subjectHeader(text) {
        const boundary = text.search(/^(?:人物站位[：:]|\[Shot\s+\d+\]|【禁止项】)/mu);
        return boundary < 0 ? '' : text.slice(0,boundary);
    }
    function subjectBinding(description,assets) {
        if (/^，S\d+ (?:永远是说话人|为画外声)。/u.test(description)) return null;
        const offscreen = description.endsWith('是画外声音来源。本段仅闻其声，该人物始终不出镜。');
        const suppliedName = /^([A-Za-z][A-Za-z .'-]*)是/u.exec(description)?.[1] || '';
        const candidates = assets.filter(asset => {
            if (asset.kind !== 'character') {
                return description === '是' + asset.name + (asset.kind === 'scene' ? '场景。' : '道具。');
            }
            if (offscreen) return description === asset.name + '是画外声音来源。本段仅闻其声，该人物始终不出镜。';
            // Reboarding can fill a missing English name on this prompt before the asset is amended.
            const name = asset.englishName || suppliedName;
            const prefix = (name ? name + '是' : '') + asset.name;
            return description.startsWith(prefix) && /^[，。]/u.test(description.slice(prefix.length));
        });
        return {offscreen,suppliedName,candidates};
    }
    function findInlineSubject(editorPrompt,assets,isInline) {
        const head = subjectHeader(editorPrompt.replace(/\r\n/g,'\n'));
        for (const [, ,description] of head.matchAll(subjectLine)) {
            const matches = subjectBinding(description,assets)?.candidates;
            if (matches?.length && matches.every(isInline)) return matches[0];
        }
    }

    // Subject order comes from the editor's cast (including off-screen speakers).
    // The picture list can be reordered or shortened independently.
    function editorSubjectNumbers(editorPrompt,assets) {
        const numbers = new Map();
        for (const [,number,description] of subjectHeader(editorPrompt.replace(/\r\n/g,'\n')).matchAll(subjectLine)) {
            const matches = subjectBinding(description,assets)?.candidates;
            if (matches?.length === 1) numbers.set(matches[0].id, Number(number));
        }
        return numbers;
    }

    function readableEvidence(asset,segment) {
        const labels = asset.storyEvidence?.text ?? asset.visibleText;
        if (asset.kind !== 'prop' || !Array.isArray(labels) || !segment?.source) return '';
        const present = labels.filter(label => typeof label === 'string' && label.trim() && segment.source.includes(label)
            && !/[\r\n]|<\s*\/?(?:Subject|Picture|Audio|Video|d)(?:\s|\d|>)|\[Shot\s|【(?:禁止项|强制声明|画风)】/iu.test(label));
        return present.length ? '，按原文清晰显示「' + [...new Set(present)].join('」「') + '」' : '';
    }

    // 3.0.9 ZQ and ZV share the same ordered cast, independent of upload order.
    // A pin precedes the voice-only check. Global adoption alone does not pin an image.
    function studioVersion(asset,segment,voiceOnly) {
        const pinned=segment?.versions?.[asset.id] || segment?.pinnedImages?.[asset.id];
        const versions=asset.mediaVersions ?? asset.versions ?? [];
        const version=id=>id && !asset.removedVersionIds?.includes(id) && versions.find(v=>v.id===id);
        let selected=version(pinned);
        if (!selected && !voiceOnly) {
            const adopted=version(asset.adoptedVersionId ?? asset.adopted);
            if (adopted && (asset.mediaVersions ? adopted.assetRevision===asset.revision : true)) selected=adopted;
        }
        return asset.archived ? null : selected;
    }

    // SV / s3. An edit identifies the unedited line, not its position in a
    // previously rendered prompt. Only the model-supplied fragments are prose.
    function validStudioAppearance(value) {
        const safeText=(text,limit)=>typeof text==='string' && text.trim() && text.length<=limit &&
            !/[<>\r\n\u0000-\u001f]/u.test(text) && !/\[Shot |【禁止项】|says:/iu.test(text);
        return Boolean(value && safeText(value.description,1200) && Array.isArray(value.edits) &&
            value.edits.every(edit=>edit && typeof edit.segmentId==='string' &&
                typeof edit.line==='string' && !/[\r\n]/u.test(edit.line) &&
                safeText(edit.from,100) && safeText(edit.to,100) && edit.line.includes(edit.from)));
    }

    function studioAppearanceRecord(asset,segment,voiceOnly) {
        const selected=studioVersion(asset,segment,voiceOnly);
        if (!selected || ignoresAutoAppearance(asset,selected) ||
            (selected.visualDescriptionUrl && selected.visualDescriptionUrl!==selected.url)) return;
        const description=selected.appearance?.description || selected.visualDescription ||
            (asset.kind==='scene' && (!selected.photoLayoutUrl || selected.photoLayoutUrl===selected.url) && selected.photoLayout) || '';
        if (!description) return;
        const edits=selected.appearance?.edits ?? selected.appearanceEdits ?? [];
        return {description,edits:Array.isArray(edits)?edits:[]};
    }

    function studioAppearance(asset,segment,voiceOnly) {
        return studioAppearanceRecord(asset,segment,voiceOnly)?.description || '';
    }

    function studioEnglishName(value) {
        if (typeof value!=='string') return '';
        const name=value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu,'')
            .replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2')
            .replace(/['"\x60´‘’‚‛“”„‟′″ʹʺʻʼʽˈ]/gu,'').split(/[^A-Za-z]+/u)
            .filter(Boolean).map(w=>w[0].toUpperCase()+w.slice(1).toLowerCase()).join(' ');
        if (name.length<=100) return name;
        const end=name.slice(0,101).lastIndexOf(' ');
        return name.slice(0,end<0?100:end);
    }

    // Lte checks explicit shot IDs before its original action fallback.
    function studioVisible(shot,asset) {
        if (shot.messageVisual?.characterId===asset.id) return true;
        if (Array.isArray(shot.visibleCharacterIds)) return shot.visibleCharacterIds.includes(asset.id);
        const name=asset.name?.trim();
        if (!name || name.length<2 || typeof shot.action!=='string') return false;
        const action=shot.action.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu,'');
        const at=action.indexOf(name);
        return at>=0 && /^(?:抬手|抬头|推开|推门|站在|走进|走出|转身|伸手|点头|摇头|蹲下|睁开|捂住)/u.test(action.slice(at+name.length).trimStart());
    }

    // mc includes actors introduced by the board, even without a segment pin.
    function studioAppearanceAssetIds(project,segment) {
        const ids=new Set(segment.assets ?? segment.assetIds ?? []);
        const board=segment.storyboardData ?? segment.storyboard;
        if (Array.isArray(board?.shots)) {
            for (const a of project?.assets || []) {
                if (a.kind==='character' && !a.archived && !ids.has(a.id) &&
                    (board.characterIds?.includes(a.id) || board.shots.some(shot=>studioVisible(shot,a)))) ids.add(a.id);
            }
        }
        return [...ids];
    }

    function segmentAppearance(asset,segment) {
        if (asset.referenceMode==='text' && !segment.versions?.[asset.id] && !segment.pinnedImages?.[asset.id]) return;
        const board=segment.storyboardData ?? segment.storyboard;
        const offscreen=asset.kind==='character' && board?.voiceOnlyCharacterIds?.includes(asset.id) &&
            !board.shots?.some(shot=>studioVisible(shot,asset));
        return studioAppearanceRecord(asset,segment,offscreen);
    }

    // VQ / dB. Earlier assets win overlapping ranges. Apply from right to
    // left so edits with different lengths all address the original line.
    function studioAppearanceLines(project,segment) {
        const ranges=new Map();
        for (const id of studioAppearanceAssetIds(project,segment)) {
            const asset=project.assets.find(a=>a.id===id && ['scene','character'].includes(a.kind));
            if (!asset) continue;
            const appearance=segmentAppearance(asset,segment);
            if (!validStudioAppearance(appearance)) continue;
            for (const {segmentId,line,from,to} of appearance.edits) {
                if (segmentId!==segment.id) continue;
                const edits=ranges.get(line) ?? [];
                const start=line.indexOf(from), end=start+from.length;
                if (start<0 || edits.some(edit=>start<edit.end && edit.start<end)) continue;
                edits.push({start,end,text:to});
                ranges.set(line,edits);
            }
        }
        const result=new Map();
        for (const [line,edits] of ranges) {
            let text=line;
            for (const edit of edits.sort((a,b)=>b.start-a.start))
                text=text.slice(0,edit.start)+edit.text+text.slice(edit.end);
            result.set(line,text);
        }
        return result;
    }

    // fI / NI. Only touch the new segment, including when it still shares
    // the board with the previous project snapshot.
    function syncStudioAppearancePrompt(beforeProject,beforeSeg,afterProject,afterSeg) {
        const board=afterSeg.storyboardData;
        if (afterSeg.promptFormat!=='high-drama-v1' || !board || !afterSeg.prompt) return false;
        const changed=studioAppearanceAssetIds(afterProject,afterSeg).some(id=>{
            const asset=afterProject.assets.find(a=>a.id===id);
            const prior=beforeProject.assets.find(a=>a.id===id);
            if (!asset || !prior || !['scene','character'].includes(asset.kind)) return false;
            return JSON.stringify(segmentAppearance(prior,beforeSeg))!==JSON.stringify(segmentAppearance(asset,afterSeg));
        });
        if (!changed) return false;
        const prefix='人物站位：', start=afterSeg.prompt.indexOf('\n\n'+prefix);
        if (start<0) return false;
        const before=studioAppearanceLines(beforeProject,beforeSeg);
        const after=studioAppearanceLines(afterProject,afterSeg);
        const changedLines=new Map();
        for (const line of new Set([...before.keys(),...after.keys()]))
            changedLines.set(before.get(line) ?? line,after.get(line) ?? line);
        const replace=line=>changedLines.get(line) ?? line;
        const body=afterSeg.prompt.slice(start).split('\n').map(line=>
            line.startsWith(prefix)?prefix+replace(line.slice(prefix.length)):replace(line));
        const next={...board,blocking:replace(board.blocking),shots:board.shots.map(shot=>{
            const action=replace(shot.action);
            return action===shot.action ? shot : {...shot,action};
        })};
        const entries=studioReferences(afterSeg,next,afterProject.assets);
        const header=studioHeader(entries,{segment:afterSeg,project:afterProject});
        afterSeg.storyboardData=next;
        afterSeg.prompt=header+body.join('\n');
        return true;
    }

    function studioReferences(segment,board,assets) {
        const byId=new Map(assets.map(a=>[a.id,a]));
        const assetIds=segment.assets ?? segment.assetIds ?? [];
        const scenes=new Set([board.sceneId,...board.shots.map(s=>s.sceneId)].filter(Boolean));
        const ids=[...board.characterIds,...scenes,...assetIds.filter(id=>byId.get(id)?.kind==='prop')];
        let index=0;
        return ids.map(id=>{
            const asset=byId.get(id);
            if (!asset || asset.archived) throw new Error('本段资产不存在或已归档：'+id);
            const inlineText=asset.referenceMode==='text' && !segment.versions?.[id] && !segment.pinnedImages?.[id];
            const voiceOnlyInSegment=asset.kind==='character' && Boolean(board.voiceOnlyCharacterIds?.includes(id)) &&
                !board.shots.some(shot=>studioVisible(shot,asset));
            return {id,kind:asset.kind,subject:inlineText?null:++index,name:asset.name,inlineText,voiceOnlyInSegment,
                englishName:asset.englishName,voice:asset.voice,asset};
        });
    }

    function studioHeader(entries,{segment,project,pictures=new Map(),voices=new Map(),describe=false,
        messageSenders=new Set(),withSheet=false,legacyCast=false,originalVoiceOnly=false,compactStage=0}={}) {
        const visual=[], remote=[];
        const byId=new Map((project?.assets || []).map(a=>[a.id,a]));
        for (const item of entries) {
            if (item.inlineText) continue;
            const {asset:a,subject:k,id}=item, pic=pictures.get(id), audio=voices.get(id);
            const offscreen=!legacyCast && (originalVoiceOnly ? segment.storyboardData?.voiceOnlyCharacterIds?.includes(id) : item.voiceOnlyInSegment);
            // F-10 reuses the standard no-description rendering for uploaded
            // pictures only. The caller never changes the version or the board.
            const omit=pic && (a.kind==='scene' && compactStage>=1 || a.kind==='character' && compactStage>=2);
            const look=omit?'':studioAppearance(a,segment,item.voiceOnlyInSegment);
            const image=pic?'<Picture '+pic+'>中的':'';
            if (a.kind!=='character') {
                const desc=describe && a.description?.trim()?'，'+a.description.trim().replace(/\s+/gu,' '):'';
                const evidence=describe && readableEvidence(a,segment);
                const suffix=a.kind==='scene' && look?'。以参考图所示布局为准：'+look:evidence || (pic?'':desc);
                visual.push('<Subject '+k+'>是'+image+a.name+(a.kind==='scene'?'场景':'道具')+suffix+'。');
                continue;
            }
            const tag='<Subject'+k+'>', speaker='S'+k;
            const voice=SYSTEM_SOURCE.test(a.name.trim())?systemVoiceText(project):String(a.voice || '').trim().replace(/\s*[\r\n]+\s*/gu,'');
            let sound=speaker+'始终使用一种固定的声音：'+voice+'。';
            if (audio) {
                const ref='<Audio '+audio+'>';
                sound=ref+'是'+tag+'的声音音色参考（一段人声）：'+speaker+'说话时只参考'+ref+'的音色，不复用'+ref+'里的内容；情绪与语速服从本段表演。';
            } else if (!describe && a.voiceSample) {
                sound='上传的参考音频「'+(a.voiceSample.name || '角色声音')+'」是'+tag+'的声音音色参考（一段人声）：'+speaker+'说话时只参考它的音色，不复用它里面的内容；情绪与语速服从本段表演。';
            }
            if (messageSenders.has(id)) sound+='标记为画外音的消息由'+speaker+'朗读，画面中的人物不对口型。';
            if (offscreen) {
                remote.push(tag+a.name+'是画外声音来源。本段仅闻其声，该人物始终不出镜。'+(pic?'<Picture '+pic+'>为本段手选的该角色参考。':'')+
                    '\n'+tag+'，'+speaker+' 为画外声。'+sound);
                continue;
            }
            const prompt=String(a.prompt || a.description || '').trim();
            const unwrapped=withSheet?prompt:(engine.assetPrompt?.withoutGpt3dSheet?.(prompt) ?? prompt);
            const definition=look ? (pic?image+'人物，':a.name+'，')+look :
                pic ? image+'人物，保留其面部、发型、服装和关键配饰' : a.name+'，'+unwrapped.replace(/\s+/gu,' ');
            visual.push(tag+studioEnglishName(a.englishName)+'是'+definition+'。\n'+tag+'，'+speaker+' 永远是说话人。'+sound);
        }
        for (const [id,index] of pictures) {
            const a=byId.get(id);
            if (a?.kind==='character' && !entries.some(r=>r.id===id)) {
                visual.push('镜头中'+a.name+'的外观使用<Picture '+index+'>。'+studioAppearance(a,segment,false));
            }
        }
        return [...visual,...remote].join('\n\n');
    }

    function studioTail(segment,entries) {
        return entries.some(r=>readableEvidence(r.asset,segment)) ? videoPromptTail : legacyTail;
    }

    // 3.0.9 Jye normalizes the editable body, never the asset map.
    function cleanStudioText(prompt,endState) {
        let text=stripSubmissionStyle(prompt).replace(/\r\n?/gu,'\n');
        const mark='\n末帧状态：', at=text.indexOf(mark);
        if (at>=0 && /^\[Shot [1-9]\d*\]$/mu.test(text.slice(0,at))) {
            const suffix=text.slice(at+mark.length);
            const state=String(endState || '').trim().replace(/\r\n?/gu,'\n');
            const length=state && (suffix===state || suffix.startsWith(state+'\n')) ? state.length : suffix.split('\n',1)[0].length;
            text=text.slice(0,at)+suffix.slice(length);
        }
        let n=0;
        text=text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu,'')
            .replace(/^\[Shot [1-9]\d*\]$/gmu,()=>'[Shot '+(++n)+']').trimEnd();
        const end=text.lastIndexOf('【禁止项】');
        return (end<0?text:text.slice(0,end)).trimEnd();
    }

    // 3.0.9 P0 / qye. The input is editable text, including legacy multi-line voiceover cues.
    function checkStudioText(value,field) {
        if (!value?.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
            throw new Error(field+'不能为空或包含控制字符');
        if (/<\/?(?:Subject|Picture|Audio|Video|d)(?:\s|\d|>)|\b(?:Picture|Audio|Video)\s*\d+\b|\[Shot\s|【禁止项】|【强制声明】|人物站位[：:]|末帧状态[：:]/iu.test(value))
            throw new Error(field+'不能嵌入提示词格式标记');
    }

    function checkStudioBody(body,entries,board) {
        const shots=body.split(/^\[Shot [1-9]\d*\]$/gmu);
        const mark='\n\n人物站位：';
        if (!body.startsWith(mark)) throw new Error('提示词缺少人物站位，请重写提示词');
        if (shots.length<2 || shots.length>31) throw new Error('提示词需要 1–30 个 Shot 镜头');
        checkStudioText(shots[0].slice(mark.length),'人物站位');
        const numbered=new Map(entries.filter(r=>r.subject).map(r=>[r.subject,r]));
        for (let i=1;i<shots.length;i++) {
            const action=[],lines=shots[i].trim().split('\n');
            for (let j=0;j<lines.length;j++) {
                const line=lines[j], off=line==='画外音';
                const cue=off ? lines[++j] || '' : line;
                if (off && !cue.startsWith('<Subject')) throw new Error('画外音后必须紧接人物说话标记');
                const scene=/^画面切[到回]<Subject ([1-9]\d*)>([^<>\n]+)场景。$/u.exec(line);
                if (scene) {
                    const ref=numbered.get(+scene[1]);
                    if (ref?.kind!=='scene' || ref.name.trim()!==scene[2])
                        throw new Error('镜头切换的场景编号或名称与本段场景引用不一致，请核对提示词');
                    continue;
                }
                const speaker=/^<Subject ([1-9]\d*)> \(S([1-9]\d*)\) says:$/u.exec(cue);
                if (off && !speaker) throw new Error('画外音说话人标记格式无效');
                if (!speaker) {
                    action.push(line);
                    continue;
                }
                const ref=numbered.get(+speaker[1]);
                if (board.voiceOnlyCharacterIds?.includes(ref?.id) && !off)
                    throw new Error('纯画外声人物的台词必须保留画外音标记。');
                if (ref?.kind!=='character' || speaker[1]!==speaker[2])
                    throw new Error('对白 Subject 与固定说话人不对应，场景和道具不能说话');
                const text=/^<d>\[Chinese\](.+)<\/d>$/u.exec(lines[++j] || '');
                if (!text) throw new Error('每句对白必须紧接一行 <d>[Chinese]台词</d>');
                checkStudioText(text[1],'对白');
            }
            checkStudioText(action.join('\n'),'镜头 '+i+'画面动作');
        }
    }

    // F-10. The editor and unlimited routes never enter the byte budget.
    // Only rebuild asset headers. Shot text, dialogue and tail are immutable.
    function fitSubmission(header,body,tail,compactHeader) {
        // A UTF-16 code unit contributes at most three UTF-8 bytes.
        if ((header.length+body.length+tail.length)*3<=10000) return header+body+tail;
        const encode=new TextEncoder(), size=text=>encode.encode(text).length;
        const rest=body+tail, restSize=size(rest);
        for (let stage=0;stage<=2;stage++) {
            if (stage) header=compactHeader(stage,header);
            if (size(header)+restSize<=10000) return header+rest;
        }
        const start=body.search(/^\[Shot [1-9]\d*\]$/mu);
        const position=start<0?body:body.slice(0,start);
        const shots=body.slice(position.length);
        const bytes=size(header)+restSize;
        throw new Error('视频提示词过长，合计 '+bytes+' 个 UTF-8 字节，上限为 10,000 字节（约 3,300 个常用汉字）。请精简分镜描述或引用的资产设定后重新生成'+
            '。资产头 '+size(header)+' B / 人物站位 '+size(position)+' B / 分镜正文 '+size(shots)+' B / 尾与画风 '+size(tail)+' B');
    }

    function submitStudioPrompt({editorPrompt,assets,refs,audioRefs,segment,project,style,submission,referenceLimit,enforceByteLimit}) {
        const board=segment.storyboardData;
        const ids=new Set(studioAppearanceAssetIds(project,segment));
        const selected=new Map([...assets,...(project?.assets || [])].filter(a=>ids.has(a.id)).map(a=>[a.id,a]));
        if (refs.length>referenceLimit) throw new Error(referenceLimit===6?'出镜人物和已选参考图合计超过6张，请调整本段参考图。':
            '本段最多可提交 '+referenceLimit+' 张参考图。');
        const entries=studioReferences({...segment,assets:[...ids]},board,[...selected.values()]);
        if ((submission || refs.length) && referenceLimit===6) {
            for (const id of ids) {
                const a=selected.get(id);
                if (a?.kind!=='character' || a.archived || entries.some(r=>r.id===id && r.inlineText)) continue;
                const voice=entries.find(r=>r.id===id)?.voiceOnlyInSegment;
                const adopted=studioVersion(a,segment,voice)?.id;
                if (adopted && !refs.some(r=>(r.asset ?? r.assetId)===id &&
                    (!(r.version || r.versionId) || (r.version || r.versionId)===adopted)))
                    throw new Error('出镜人物「'+a.name+'」所选图片未随本段提交，请核对本段引用。');
            }
        }
        if (typeof editorPrompt!=='string' || !editorPrompt.trim()) throw new Error('视频提示词为空');
        const submitted=cleanStudioText(editorPrompt,board.endState);
        if (/<\/?(?:Picture|Audio|Video)(?:\s|\d|>)|\b(?:Picture|Audio|Video)\s*\d+\b/iu.test(submitted))
            throw new Error('图片编号由实际上传资产自动绑定，请移除手写的 Picture、Audio 或 Video 标记');
        const boundary=submitted.indexOf('\n\n人物站位：');
        const start=boundary<0 && submitted.startsWith('人物站位：') && entries.every(r=>r.inlineText)?0:boundary;
        const withoutVoice=text=>text.split('\n').filter(line=>!/^<Subject\d+>，S\d+ (?:永远是说话人|为画外声)。/u.test(line)).join('\n');
        const match=extra=>withoutVoice(studioHeader(entries,{segment,project,...extra}))===withoutVoice(submitted.slice(0,start));
        if (start<0 || ![{}, {originalVoiceOnly:true}, {legacyCast:true}, {legacyCast:true,withSheet:true}].some(match)) {
            throw new Error('人物、固定声线或资产映射已变更，请重写提示词；不要直接修改提示词的资产映射区');
        }
        const index=(list,audio)=>{
            const map=new Map();
            const type=audio?'参考音频':'参考图片';
            if (!Array.isArray(list)) throw new Error(type+'列表无效');
            for (const item of list) {
                const id=item?.asset ?? item?.assetId ?? item?.mediaId;
                if (!selected.has(id) || map.has(id) || entries.some(r=>r.id===id && r.inlineText) ||
                    (audio && !board.characterIds.includes(id))) throw new Error(type+'资产重复或不属于本段');
                map.set(id,map.size+1);
            }
            return map;
        };
        const pictures=index(refs,false), voices=index(audioRefs,true);
        const messageSenders=new Set();
        const source=segment.source || segment.sourceText || '';
        const cast=entries.filter(r=>r.kind==='character');
        const names=cast.map(r=>r.name);
        const {performanceLines,studioLine}=engine.script;
        for (const line of performanceLines(source,names).map(studioLine)) {
            if (!line.label?.includes('消息画外音')) continue;
            const senders=cast.filter(r=>r.name.trim()===line.speaker);
            if (senders.length===1) messageSenders.add(senders[0].id);
        }
        let body=(start===0?'\n\n':'')+submitted.slice(start);
        body=body.replace(/^(<Subject [1-9]\d*> \(S[1-9]\d*\))[ \t]*says in an off-screen voiceover:[ \t]*(<d>\[Chinese\].+<\/d>)$/gmu,'画外音\n$1 says:\n$2');
        checkStudioBody(body,entries,board);
        for (const voice of Object.values(SYSTEM_VOICES))
            body=body.replaceAll('系统音（画外，'+voice+'）','系统音（画外，'+systemVoiceText(project)+'）');
        body=body.replace(/^(?:画外音\n)?<Subject (\d+)> \(S\1\) says:/gmu,(line,n)=>{
            const audio=voices.get(entries.find(r=>r.subject===+n)?.id);
            return audio?'<Subject '+n+'>这句话的声音音色参考<Audio '+audio+'>。\n'+line:line;
        });
        body=body.replace(/^画外音\n(<Subject [1-9]\d*> \(S[1-9]\d*\)) says:\n(<d>\[Chinese\].+<\/d>)$/gmu,'$1 says in an off-screen voiceover: $2');
        const render=compactStage=>studioHeader(entries,{segment,project,describe:true,pictures,voices,messageSenders,compactStage});
        const header=render(0);
        const styleBlock=/^(?:3d|3D\s*漫剧)$/iu.test(style)?STYLE_3D+'\n\n':'';
        const tail='\n\n'+styleBlock+studioTail(segment,entries);
        return submission && enforceByteLimit ? fitSubmission(header,body,tail,render) : header+body+tail;
    }

    // The editor lists subjects in dramatic order (including voices without pictures).
    // A provider receives independently ordered uploads. Never infer one index from the other.
    function compileSubmissionPrompt({editorPrompt, assets = [], refs = [], audioRefs = [], segment, project, style = project?.style ?? project?.settings?.artStyle, submission=false, referenceLimit=6, enforceByteLimit=true}) {
        if (segment?.promptFormat==='high-drama-v1' && segment.storyboardData) {
            return submitStudioPrompt({editorPrompt,assets,refs,audioRefs,segment,project,style,submission,referenceLimit,enforceByteLimit});
        }
        if (refs.length > 8) throw new Error('本段最多可提交 8 张参考图。');
        const text = stripSubmissionStyle(editorPrompt);
        const isInline = asset => asset.referenceMode === 'text' && !segment?.versions?.[asset.id];
        const conflict = assets.some(isInline) && findInlineSubject(text,assets,isInline);
        if (conflict) throw new Error('「' + conflict.name + '」已选不用图，只能写进 Shot，不能占用 Subject。');
        const selected = new Map(assets.map(asset => [asset.id, asset]));
        const slots = (entries, audio) => {
            const map = new Map();
            entries.forEach((entry, index) => {
                const id = entry.asset ?? entry.assetId ?? entry.mediaId;
                if (!selected.has(id) || map.has(id) || isInline(selected.get(id)) || (audio && selected.get(id).kind !== 'character')) {
                    throw new Error((audio ? '音频' : '图片') + '引用重复或与本段资产不匹配。');
                }
                map.set(id, index + 1);
            });
            return map;
        };
        const pictures = slots(refs, false), voices = slots(audioRefs, true);
        const head = subjectHeader(text);
        let body = text.slice(head.length);
        if (body.trimEnd().endsWith(legacyTail)) body = body.slice(0,body.lastIndexOf(legacyTail)) + videoPromptTail;
        const bound = new Set(), numbers = new Set(), audioSubjects = new Map();
        const shortScenes = new Map(), shortCast = new Map();
        const header = head.replace(subjectLine, (line, number, description) => {
            const binding = subjectBinding(description,assets);
            if (!binding) return line;
            const {offscreen,suppliedName,candidates} = binding;
            if (candidates.length > 1) {
                // Some historical text-only projects contain duplicate names, but no media slots to resolve.
                if (!candidates.some(a => pictures.has(a.id) || voices.has(a.id))) return line;
                throw new Error('本段存在同名资产，无法确认 Subject ' + number + ' 的引用。');
            }
            const asset = candidates[0];
            if (!asset) return line;
            if (numbers.has(number)) throw new Error('Subject ' + number + ' 重复声明，请核对本段引用。');
            numbers.add(number);
            const picture = pictures.get(asset.id), audio = voices.get(asset.id);
            if (offscreen && picture && !segment?.versions?.[asset.id]) throw new Error('「' + asset.name + '」仅为画外声音，不能绑定人物图片。');
            if (bound.has(asset.id) && (picture || audio)) throw new Error('「' + asset.name + '」在提示词中重复绑定。');
            const image = picture ? '<Picture ' + picture + '>中的' : '';
            bound.add(asset.id);
            if (asset.kind !== 'character') {
                const layout = picture && asset.kind === 'scene' && pictureAppearance(asset,refs[picture-1]);
                const detail = layout ? '。以参考图所示布局为准：' + layout.replace(/。$/u,'') :
                    readableEvidence(asset,segment) || (!picture && asset.description?.trim() ? '，' + asset.description.trim().replace(/\s+/gu,' ').replace(/。$/u,'') : '');
                const label = '<Subject ' + number + '>是' + image + asset.name + (asset.kind === 'scene' ? '场景' : '道具');
                const full = label + detail + '。';
                if (layout) shortScenes.set(full,label+'。');
                return full;
            }
            const tag = '<Subject' + number + '>';
            const visible = picture && pictureAppearance(asset,refs[picture-1]).replace(/[。，；,;\s]+$/u,'');
            const label = tag + (asset.englishName || suppliedName || asset.name) + '是' + image + '人物，';
            const short = label + '保留其面部、发型、服装和关键配饰。';
            const appearance = visible ? label+visible+'。' : picture ? short : line;
            if (visible) shortCast.set(appearance,short);
            if (audio) audioSubjects.set(number, audio);
            if (!audio && !SYSTEM_SOURCE.test(asset.name)) return appearance;
            const ref = '<Audio ' + audio + '>';
            const voice = audio ? ref + '是' + tag + '的声音音色参考（一段人声）：S' + number + '说话时只参考' + ref + '的音色，不复用' + ref + '里的内容；情绪与语速服从本段表演。'
                : 'S' + number + '始终使用一种固定的声音：' + systemVoiceText(project) + '。';
            return appearance + '\n' + tag + '，S' + number + (offscreen ? ' 为画外声。' : ' 永远是说话人。') + voice;
        });
        // Voice lines are only replaced for submitted samples or fixed system voices.
        const seenVoices = new Set();
        const rendered = header.split('\n').filter(line => {
            const match = /^<Subject(\d+)>，S\1 (?:永远是说话人|为画外声)。/u.exec(line);
            if (!match) return true;
            if (seenVoices.has(match[1])) return false;
            seenVoices.add(match[1]);
            return true;
        }).join('\n');
        for (const id of [...pictures.keys(), ...voices.keys()]) {
            if (!bound.has(id)) throw new Error('「' + selected.get(id).name + '」未能匹配当前提示词的 Subject，请核对资产名称和本段引用。');
        }
        body = body.replace(/^<Subject\s+(\d+)>\s+\(S\1\) says(?: in an off-screen voiceover)?:/gmu, (line, number) =>
            audioSubjects.has(number) ? '<Subject ' + number + '>这句话的声音音色参考<Audio ' + audioSubjects.get(number) + '>。\n' + line : line);
        body = body.replace(/<d>[\s\S]*?<\/d>|系统音（画外，(?:冰冷平稳的电子合成女声|低沉平稳的电子合成男声)）(?=[：:])/gu,
            source => source.startsWith('<d>') ? source : soundSource('系统', '', project).voice);
        if (/^(?:3d|3D\s*漫剧)$/iu.test(style)) {
            const beforeTail = body.search(/^【禁止项】/mu);
            body = beforeTail < 0 ? body + '\n\n' + STYLE_3D : body.slice(0, beforeTail) + STYLE_3D + '\n\n' + body.slice(beforeTail);
        }
        if (!submission || !enforceByteLimit) return rendered + body;
        // Legacy prompts use a different speaker layout. Substitute only the
        // exact lines we rendered from a matching upload above.
        const suffix = body.search(/^【(?:画风|禁止项)】/mu);
        const split = suffix < 0 ? body.length : suffix;
        return fitSubmission(rendered,body.slice(0,split),body.slice(split),(stage,current)=>{
            const replacements = stage===1 ? shortScenes : shortCast;
            return current.split('\n').map(line=>replacements.get(line) ?? line).join('\n');
        });
    }

    engine.core = {
        videoProhibitions,videoDeclaration,legacyVideoProhibitions,legacyVideoDeclaration,videoPromptTail,
        stripSubmissionStyle,editorSubjectNumbers,studioEnglishName,studioReferences,studioHeader,studioVisible,studioTail,
        pictureAppearance,validStudioAppearance,studioAppearanceAssetIds,studioAppearanceLines,syncStudioAppearancePrompt,
        soundSource,
        findInlineSubject,
        compileSubmissionPrompt,
        TRUNCATED_REASONS,
        EPISODE_PACE,
        closeDroppedBrackets,
        sanitizeJsonStringLiterals,
        topLevelObjects,
        parseOrRepair,
        parseModelObject,
        parseJsonStrict,
        cleanReasonForModel,
        repairRequest,
        checkedCall,
        mergeShortEpisodesDP,
    };
})();
