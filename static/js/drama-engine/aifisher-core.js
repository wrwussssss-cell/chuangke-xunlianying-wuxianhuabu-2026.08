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

    // Resolve exactly the uploaded version, including a pin that differs from
    // the project default. Old asset definitions and sheet prompts cannot prove
    // what is visible on a replacement picture.
    function pictureAppearance(asset,ref) {
        if (!ref || ref.mode==='text' || ref.voiceOnlyInSegment) return '';
        const id = ref.version ?? ref.versionId;
        const versions = asset?.versions ?? asset?.mediaVersions;
        const version = id && versions?.find(v=>v.id===id);
        if (id && versions?.length && !version) return '';
        if (version && ((ref.url && version.url && ref.url!==version.url) ||
            (version.visualDescriptionUrl && version.visualDescriptionUrl!==version.url))) return '';
        const value = version?.visualDescription || version?.appearance?.description || ref.visualDescription;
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

    // The editor lists subjects in dramatic order (including voices without pictures).
    // A provider receives independently ordered uploads. Never infer one index from the other.
    function compileSubmissionPrompt({editorPrompt, assets = [], refs = [], audioRefs = [], segment, project, style = project?.style}) {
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
            if (offscreen && picture) throw new Error('「' + asset.name + '」仅为画外声音，不能绑定人物图片。');
            if (bound.has(asset.id) && (picture || audio)) throw new Error('「' + asset.name + '」在提示词中重复绑定。');
            const image = picture ? '<Picture ' + picture + '>中的' : '';
            bound.add(asset.id);
            if (asset.kind !== 'character') {
                const layout = picture && asset.kind === 'scene' && pictureAppearance(asset,refs[picture-1]);
                const detail = layout ? '。以参考图所示布局为准：' + layout.replace(/。$/u,'') :
                    readableEvidence(asset,segment) || (!picture && asset.description?.trim() ? '，' + asset.description.trim().replace(/\s+/gu,' ').replace(/。$/u,'') : '');
                return '<Subject ' + number + '>是' + image + asset.name + (asset.kind === 'scene' ? '场景' : '道具') + detail + '。';
            }
            const tag = '<Subject' + number + '>';
            const visible = picture && pictureAppearance(asset,refs[picture-1]).replace(/[。，；,;\s]+$/u,'');
            const appearance = picture ? tag + (asset.englishName || suppliedName || asset.name) + '是' + image + '人物，' +
                (visible || '保留其面部、发型、服装和关键配饰') + '。' : line;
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
        return rendered + body;
    }

    engine.core = {
        videoProhibitions,videoDeclaration,legacyVideoProhibitions,legacyVideoDeclaration,videoPromptTail,
        stripSubmissionStyle,editorSubjectNumbers,
        pictureAppearance,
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
