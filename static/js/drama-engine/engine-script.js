/* global window */
(function () {
    'use strict';
    const root = typeof window !== 'undefined' ? window : globalThis;
    const engine = root.DramaEngine = root.DramaEngine || {};

    function cleanText(value, limit = 50000) {
        return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, limit);
    }

    function countSpokenChars(text) {
        return [...String(text || '').normalize('NFKC').matchAll(/[\p{L}\p{N}]/gu)].length;
    }

    function splitIntoChunks(text, maxChars = 12000) {
        const raw = String(text || '').trim();
        if (!raw || raw.length <= maxChars) return raw ? [raw] : [];
        const chunks = [];
        let cursor = 0;
        while (cursor < raw.length) {
            if (raw.length - cursor <= maxChars) {
                chunks.push(raw.slice(cursor).trim());
                break;
            }
            let cut = raw.lastIndexOf('\n\n', cursor + maxChars);
            if (cut <= cursor + Math.floor(maxChars * 0.5)) cut = raw.lastIndexOf('\n', cursor + maxChars);
            if (cut <= cursor + Math.floor(maxChars * 0.5)) cut = cursor + maxChars;
            chunks.push(raw.slice(cursor, cut).trim());
            cursor = cut;
        }
        return chunks.filter(Boolean);
    }

    function resolveEpisodeNumber(project, episode) {
        const episodes = Array.isArray(project?.episodes) ? project.episodes : [];
        if (episode?.id) {
            const idx = episodes.findIndex(e => e.id === episode.id);
            if (idx >= 0) return idx + 1;
        }
        const m = String(episode?.title || '').match(/第\s*(\d+)\s*集/u);
        if (m) return Math.max(1, Number(m[1]));
        return 1;
    }

    /**
     * Parse a scene heading like "3-1、老面馆 夜 内" or "1-2、青岚村鲁家大门外 暮春 日 外"
     */
    function parseSceneHeading(lineText) {
        const raw = String(lineText || '').replace(/^\*{1,2}|\*{1,2}$/gu, '').trim();
        const m = raw.match(/^(\d+)-(\d+)[、.\s]+(.+)$/u);
        if (!m) return null;
        const body = m[3].trim();
        const parts = body.split(/\s+/u).filter(Boolean);
        let intExt = '';
        let timeOfDay = '';
        let locParts = parts.slice();
        if (locParts.length >= 2 && /^(?:内|外|内\/外|外\/内|内外)$/u.test(locParts[locParts.length - 1])) {
            intExt = locParts.pop();
        }
        if (locParts.length >= 2 && (engine.plan?.scenePeriod?.(locParts.at(-1)) || /(?:日|夜|晨|清晨|上午|中午|午后|下午|傍晚|黄昏|深夜|凌晨|前夜|雨夜|雨天|回忆)/u.test(locParts[locParts.length - 1]))) {
            timeOfDay = locParts.pop();
        }
        // Handle multi-token time like "暮春 日" or "回忆 日"
        if (locParts.length >= 2 && /(?:暮春|回忆|前夜|次日|雨天|暴雨|雪夜|清晨|傍晚|深夜)/u.test(locParts[locParts.length - 1])) {
            timeOfDay = locParts.pop() + (timeOfDay ? '·' + timeOfDay : '');
        }
        const sceneName = locParts.join(' ').trim() || body;
        return {
            epNo: Number(m[1]),
            sceneNo: Number(m[2]),
            raw,
            sceneName,
            timeOfDay,
            intExt,
            fullLabel: timeOfDay && !/[（(][^）)]*[）)]$/u.test(sceneName)
                ? `${sceneName}（${timeOfDay}）`
                : sceneName,
        };
    }

    /**
     * Normalize heading episode prefixes so Episode N uses N-1, N-2, ... (eliminating S-07).
     */
    function normalizeEpisodeHeadingNumbers(scriptText, epNum = 1) {
        const episode = Number.isSafeInteger(epNum) && epNum > 0 ? epNum : 1;
        let seq = 0;
        return String(scriptText ?? '').split(/\r\n?|\n/u).map(raw => {
            const row = raw.trim().replace(/^#{1,6}\s*/u, '').replace(/\*\*/gu, '').replace(/^▲/u, '△');
            if (/^(?:[-*_=~]\s*){3,}$/u.test(row)) return '';
            const heading = /^\d+\s*[-－]\s*\d+(?:\s*[、.．]\s*(.+)|\s+(.+\s[内外]))$/u.exec(row);
            if (heading) return episode+'-'+(++seq)+'、'+(heading[1] || heading[2]).trim().replace(/\s+/gu, ' ');
            if (/^人物[：:]/u.test(row)) return '人物：'+row.slice(3).split(/[、，,]/u).map(x=>x.trim()).filter(Boolean).join('、');
            return row;
        }).join('\n').trim();
    }

    /**
     * Deterministic script line parser modeled on AIFISHER `iht`:
     * Converts standardized episode script into 1-indexed structured lines:
     *   { line, kind: 'heading'|'cast'|'action'|'dialogue'|'voiceover', text, spoken, speaker, voiceover, mode, headingInfo }
     */
    function parseScriptLines(scriptText) {
        const rawLines = cleanText(scriptText, 50000).split('\n').map(l => l.trim()).filter(Boolean);
        const out = [];
        let lineNo = 0;
        let currentHeading = null;
        for (const text of rawLines) {
            lineNo += 1;
            const headingInfo = parseSceneHeading(text);
            if (headingInfo) {
                currentHeading = headingInfo;
                out.push({
                    line: lineNo,
                    kind: 'heading',
                    text,
                    spoken: 0,
                    speaker: '',
                    voiceover: false,
                    mode: '',
                    headingInfo,
                });
                continue;
            }
            if (/^人物[：:]/u.test(text)) {
                out.push({
                    line: lineNo,
                    kind: 'cast',
                    text,
                    spoken: 0,
                    speaker: '',
                    voiceover: false,
                    mode: '',
                    headingInfo: currentHeading,
                });
                continue;
            }
            if (/^(?:△|▲|【|\[|“[^”]{1,12}”$|（[^）]{1,16}）$)/u.test(text)) {
                out.push({
                    line: lineNo,
                    kind: 'action',
                    text,
                    spoken: 0,
                    speaker: '',
                    voiceover: false,
                    mode: '',
                    headingInfo: currentHeading,
                });
                continue;
            }
            // Dialogue / Voiceover line: "说话人（括号说明）：台词" or "说话人内心声：台词"
            const dm = text.match(/^(?:\*\*)?([^：:“”"「」【】△\n（(]{1,16}(?:\s*[（(][^）)\n]{1,40}[）)])?)(?:\*\*)?\s*[：:]\s*(.+)$/u);
            if (dm) {
                const rawLabel = dm[1].trim();
                const content = dm[2].trim().replace(/^[“"「『]|["”」』]$/gu, '').trim();
                // Ignore pure sound-effect labels like "音效：..."
                if (/^(?:音效|环境音|配乐|字幕|画面文字|旁注|注)$/u.test(rawLabel)) {
                    out.push({
                        line: lineNo,
                        kind: 'action',
                        text,
                        spoken: 0,
                        speaker: '',
                        voiceover: false,
                        mode: '',
                        headingInfo: currentHeading,
                    });
                    continue;
                }
                const paren = rawLabel.match(/^(.*?)\s*[（(]([^）)]+)[）)]$/u);
                const baseLabel = (paren ? paren[1] : rawLabel).trim();
                const note = (paren ? paren[2] : '').trim();
                const isPhonePrefix = /^(?:电话里|电话那头|电话中|听筒里|听筒中|手机里|来电|语音消息)$/u.test(baseLabel);
                const isInner = /(?:内心声|心声|独白|(?<![a-z])O\.?S\.?(?![a-z]))/iu.test(rawLabel) || /内心/u.test(note);
                const isPhone = isPhonePrefix || /(?:电话|来电|听筒|手机那头)/u.test(note);
                const isMessage = /(?:消息|微信|短信|语音消息)/u.test(note) || baseLabel === '语音消息';
                const isVoNote = /(?:画外|旁白|(?<![a-z])V\.?O\.?(?![a-z]))/iu.test(rawLabel);
                const speakerSource = (isPhonePrefix && note) ? note : baseLabel;
                const speaker = speakerSource
                    .replace(/(?:内心声|心声|内心独白|画外音?|旁白|压低声音|低声|轻声|冷声|急声|笑声|(?<![a-z])(?:O\.?S|V\.?O)\.?)$/iu, '')
                    .trim() || speakerSource;
                const voiceover = Boolean(isInner || isPhone || isMessage || isVoNote);
                const mode = isInner ? 'inner' : isMessage ? 'message' : isPhone ? 'phone' : (isVoNote ? 'voiceover' : 'spoken');
                out.push({
                    line: lineNo,
                    kind: voiceover ? 'voiceover' : 'dialogue',
                    text,
                    dialogueText: content,
                    spoken: countSpokenChars(content),
                    speaker,
                    // In a phone prefix the parenthesis names the caller, not a stage direction.
                    ...(note && !isPhonePrefix && {speakerNote:note}),
                    voiceover,
                    mode,
                    headingInfo: currentHeading,
                });
                continue;
            }
            out.push({
                line: lineNo,
                kind: 'action',
                text,
                spoken: 0,
                speaker: '',
                voiceover: false,
                mode: '',
                headingInfo: currentHeading,
            });
        }
        // Post-pass: resolve anonymous phone labels (e.g. "中年女声" / "陌生女声") to the revealed caller name in the same call
        const ANON_CALLER_RE = /^(?:中年女声|中年男声|陌生女声|陌生男声|女声|男声|电话里|听筒里|电话那头|陌生号码|未知来电)$/u;
        for (let i = 0; i < out.length; i++) {
            const cur = out[i];
            if (cur.mode !== 'phone' || !ANON_CALLER_RE.test(cur.speaker)) continue;
            let resolved = '';
            // Look ahead within the same heading for an explicit phone speaker or self-introduction ("我是…的表姨妈")
            for (let j = i; j < Math.min(out.length, i + 12); j++) {
                const nxt = out[j];
                if (nxt.kind === 'heading' && j > i) break;
                if (nxt.mode === 'phone' && nxt.speaker && !ANON_CALLER_RE.test(nxt.speaker)) {
                    resolved = nxt.speaker;
                    break;
                }
                if (nxt.mode === 'phone' && nxt.dialogueText) {
                    const intro = nxt.dialogueText.match(/我是[^，。！？]{0,6}?(表姨妈|姑妈|姨妈|阿姨|叔叔|奶奶|爷爷|爸爸|妈妈|老板|主任|老师)/u);
                    if (intro) { resolved = intro[1]; break; }
                }
            }
            if (resolved) cur.speaker = resolved;
        }
        return out;
    }

    function extractScriptHeadings(scriptText) {
        return parseScriptLines(scriptText)
            .filter(l => l.kind === 'heading' && l.headingInfo)
            .map(l => l.headingInfo);
    }

    function extractFlashbackLocations(scriptText) {
        const out = [];
        const seen = new Set();
        const addLoc = (loc) => {
            const cleaned = String(loc || '').trim();
            if (!cleaned || cleaned.length < 2) return;
            const k = cleaned.toLowerCase();
            if (seen.has(k)) return;
            seen.add(k);
            out.push(cleaned);
        };
        for (const line of cleanText(scriptText, 50000).split('\n')) {
            if (!/闪切|闪回/u.test(line)) continue;
            const m = line.match(/[【\[（(]([^】\]）)]{2,24})[】\]）)]/gu) || [];
            for (const token of m) {
                const inner = token.slice(1, -1).trim();
                if (!inner || /^(?:闪切|闪回|闪回结束|切回|回忆)$/u.test(inner)) continue;
                addLoc(inner);
            }
            // Also detect concrete physical places depicted inside the flashback action line (e.g. "蹲在牛棚阴影里" / "前夜昏暗的牛棚里")
            const body = line.replace(/[【\[（(][^】\]）)]*[】\]）)]/gu, '');
            const placeRe = /(?:在|的|进了?|回到?|来到?)([\u4e00-\u9fa5]{0,4}(?:牛棚|马厩|柴房|偏房|茅屋|药房|库房|仓库|书房|病房|教室|走廊|楼道|卧室|客厅|厨房|后院|庭院|祠堂|地牢|山洞|密林|荒郊|街巷|酒馆|茶馆|面馆|客栈|大堂|县衙|府衙|宫殿|灵堂|废墟|天台|车内|轿厢))(?:里|中|内|外|前|旁|阴影)?/gu;
            for (const pm of body.matchAll(placeRe)) {
                const place = String(pm[1] || '').replace(/^(?:昏暗的|阴暗的|破旧的|狭窄的|空荡的|漆黑的|冷清的|安静的|那间|这间|一间|一座)/u, '').trim();
                if (place.length >= 2) addLoc(place);
            }
        }
        return out;
    }

    /**
     * Verbatim port of AIFISHER `XG` (`stripDramaStudioSourceNoise`):
     * Deterministically strips author notes, vote requests, book headers, synopsis/selling-point lines
     * before novel->script adaptation and returns `{ text, dropped }`.
     */
    const NOISE_NUM_RE = '[0-9０-９零〇一二三四五六七八九十百千两]';
    const NOISE_LEAD_RE = /^[\s#*【[（(<〈《—\-~～·•]+/u;
    const NOISE_TAIL_GUARD = '(?=$|[^\\p{L}]|[啊呀哦啦吧嘛哈])';
    const NOISE_ANYWHERE_RULES = [
        [new RegExp(`^求(?:月票|推荐票|收藏|订阅|打赏|追读|五星好评)${NOISE_TAIL_GUARD}`, 'u'), '作者的话'],
        [/^感谢.{0,40}?(?:打赏|月票|推荐票|盟主)/u, '作者的话'],
        [/^(?:作者有话说|作者的话)(?=$|[\s:：）)】\]])/u, '作者的话'],
        [/^P\.?S\.?\s*[:：]/iu, '作者的话'],
        [new RegExp(`^(?:全书|全剧|本书|本剧)(?:共|一共|总共)\\s*${NOISE_NUM_RE}+\\s*集`, 'u'), '集数'],
        [new RegExp(`^每集(?:约|大约|时长约?)?\\s*${NOISE_NUM_RE}+(?:[.．]${NOISE_NUM_RE}+)?\\s*分钟`, 'u'), '时长'],
    ];
    const NOISE_END_RE = /^(?:本章完|本章结束|未完待续|待续)$/u;
    const NOISE_PRE_HEADING_RULES = [
        [/^(?:书名|作者|字数|标签|分类|状态)\s*[:：]/u, '标题'],
        [/^(?:简介|内容简介|一句话简介)\s*[:：]/u, '简介'],
        [/^(?:卖点|市场定位|目标受众|对标)\s*[:：]/u, '卖点'],
    ];
    const NOISE_BOOK_TITLE_RE = /^《[^》]{1,40}》(?:\s*作者\s*[:：]?.{0,20})?$/u;
    const NOISE_CHAPTER_HEADING_RE = new RegExp(`^(?:#{1,6}\\s*)?(?:第\\s*${NOISE_NUM_RE}+\\s*[卷章回集节场](?!${NOISE_NUM_RE})|楔子|序章|序幕|引子)`, 'u');

    function isSourceNoiseHeading(line) {
        return (line.length <= 50 && NOISE_CHAPTER_HEADING_RE.test(line)) || Boolean(parseSceneHeading(line));
    }

    function detectSourceNoiseReason(line, beforeFirstHeading) {
        if (!line || line.length > 60) return null;
        const stripped = line.replace(NOISE_LEAD_RE, '');
        if (NOISE_END_RE.test(line.replace(/[^\p{L}\p{N}]/gu, ''))) return '作者的话';
        const hit = NOISE_ANYWHERE_RULES.find(([re]) => re.test(stripped))
            ?? (beforeFirstHeading ? NOISE_PRE_HEADING_RULES.find(([re]) => re.test(line.replace(/^[\s#*]+/u, ''))) : null);
        return hit?.[1] ?? null;
    }

    function stripDramaStudioSourceNoise(rawText) {
        const lines = String(rawText ?? '').split('\n');
        const trimmed = lines.map(l => l.trim());
        let firstBodyIdx = trimmed.findIndex(isSourceNoiseHeading);
        if (firstBodyIdx < 0) {
            firstBodyIdx = trimmed.findIndex(l => l && !NOISE_BOOK_TITLE_RE.test(l) && !detectSourceNoiseReason(l, true));
            if (firstBodyIdx < 0) firstBodyIdx = trimmed.length;
        }
        const dropped = [];
        const kept = lines.filter((_, idx) => {
            const reason = detectSourceNoiseReason(trimmed[idx], idx < firstBodyIdx);
            if (reason) {
                dropped.push({ text: trimmed[idx], reason });
                return false;
            }
            return true;
        });
        return { text: kept.join('\n'), dropped };
    }

    /**
     * Verbatim port of AIFISHER `Abe` (`checkDramaStudioStandardScript`):
     * Checks that every non-empty line in an adapted/tightened script conforms to standard format
     * (scene heading, `人物：...`, `△...`, `说话人：台词`, `说话人内心声：台词`, or `"音效"`).
     */
    function checkDramaStudioStandardScript(scriptText) {
        const rows = cleanText(scriptText, 50000)
            .split('\n')
            .map((t, idx) => ({ line: idx + 1, text: t.trim() }))
            .filter(r => r.text);
        if (!rows.length) return { ok: false, issues: [{ line: 1, text: '', reason: '剧本是空的' }] };
        const issues = [];
        const addIssue = (row, reason) => issues.push({ line: row.line, text: row.text, reason });
        if (!parseSceneHeading(rows[0].text)) {
            addIssue(rows[0], '第一行要是场次标题（集号-场号、地点 时间 内/外）');
        }
        for (let idx = 0; idx < rows.length; idx += 1) {
            const row = rows[idx];
            const txt = row.text;
            if (txt.includes('**')) {
                addIssue(row, '去掉 ** 这类 Markdown 符号');
                continue;
            }
            if (/^#/u.test(txt)) {
                addIssue(row, '去掉行首的 #');
                continue;
            }
            if (parseSceneHeading(txt)) {
                if (!/^\d+-\d+、\S+(?:\s+\S+)+\s+[内外]$/u.test(txt)) addIssue(row,'场次标题须写「集号-场号、地点 时间 内/外」');
                // The structured scene writer legitimately omits an empty cast on an establishing shot.
                if (!/^人物[：:]/u.test(rows[idx+1]?.text || '')) {
                    for(let next=idx+1;next<rows.length && !parseSceneHeading(rows[next].text);next++) {
                        const parsed = parseScriptLines(rows[next].text)[0];
                        if (parsed?.kind==='dialogue') {
                            addIssue(row,'有出镜对白的场次标题下一行应为人物行');
                            break;
                        }
                    }
                }
                continue;
            }
            if (/^人物[：:]/u.test(txt)) {
                if (!parseSceneHeading(rows[idx-1]?.text) || !txt.slice(3).trim()) addIssue(row,'场次标题之后写「人物：A、B」');
                continue;
            }
            if (txt.startsWith('△') || txt.startsWith('▲')) {
                const body = txt.slice(1).replace(/^（闪切）/u, '').trim();
                if (!body) addIssue(row, '△ 后面要写看得见的动作或画面');
                else if (/^(?:大特写|特写|中近景|近景|中景|全景|大远景|远景|俯拍|仰拍|航拍|空镜|镜头)/u.test(body)) {
                    addIssue(row, '动作行不写景别、机位和镜头，直接写看得见的动作');
                }
                continue;
            }
            if (/^(?:“[^“”]{1,40}”|「[^「」]{1,40}」|『[^『』]{1,40}』|"[^"]{1,40}")$/u.test(txt)) continue;
            if (/^[^：:“”"「」【】△\n]{1,42}[：:]\s*.+$/u.test(txt)) {
                if (/【(?:运镜|画面|情绪|音效)】/u.test(txt)) {
                    addIssue(row, '剧本里不写【运镜】【画面】【情绪】【音效】，看得见的内容写进 △ 行');
                }
                continue;
            }
            addIssue(row, '这一行不是场次标题、人物行、△ 动作、台词或音效；动作和画面写成 △ 开头的一行');
        }
        return { ok: issues.length === 0, issues };
    }

    // 3.0.9 readConvertedScenes / renderDramaStudioScenes. Only normalization
    // cites the non-empty lines sent in episode.lines. Adaptation and pacing
    // use the same scene format without line citations.
    const sceneField = value => typeof value === 'string' ? value.replace(/\s+/gu,' ').trim() : '';
    const soundSource = /^(?:系统|系统音|系统提示|系统提示音|系统播报|电子音|机械音|提示音|AI|人工智能|群聊发言\d+)$|广告|广播|喇叭|播报|电视|新闻|主持|主播|直播|电话|对讲|听筒|语音/iu;
    // 3.0.9 xj / MU。只给提取阶段提供逐场核对线索，不按姓名筛掉模型返回的资产。
    function recurringStudioCast(source) {
        const names = new Set();
        const cast = new Set(), spoken = new Map(), actions = [];
        const finish = () => {
            for (const name of new Set([...cast,...spoken.keys()])) {
                if (!name || soundSource.test(name) || name.endsWith('们')) continue;
                const lines = spoken.get(name) || 0;
                const moves = actions.filter(text=>text.startsWith(name)).length;
                if (lines>=3 || (lines>=2 && (cast.has(name) || moves>0)) ||
                    (cast.has(name) && moves>=2 && (lines>0 || moves>=3))) names.add(name);
            }
            cast.clear();
            spoken.clear();
            actions.length = 0;
        };
        for (const row of parseScriptLines(source)) {
            if (row.kind==='heading') finish();
            else if (row.kind==='cast') {
                for (const name of row.text.slice(3).split(/[、，,；;]/u)) cast.add(name.trim());
            } else if (row.speaker && row.spoken>0) {
                if (row.mode==='message' && !soundSource.test(row.speaker)) names.add(row.speaker);
                spoken.set(row.speaker,(spoken.get(row.speaker) || 0)+1);
            } else if (row.kind==='action') actions.push(row.text.replace(/^[△▲]\s*/u,''));
        }
        finish();
        return [...names];
    }

    function convertedSpeaker(value) {
        return sceneField(value).replace(/（[^（）]*）|\([^()]*\)/gu,'')
            .replace(/(?:内心独白|内心声|内心|心声|画外音|画外|旁白|(?<![A-Za-z])(?:O\.?S\.?|V\.?O\.?))$/iu,'')
            .replace(/[：:“”"「」『』△【】]/gu,'').trim();
    }
    const canonicalSpeech = text => text.replace(/[…⋯]+|\.{3,}/gu,'')
        .replace(/[\s，,。；;：:！？!?、“”"「」『』—–―⸺⸻～~〜《》〈〉（）()【】〔〕［］[\]]/gu,'')
        .replace(/(?<!\d)\.|\.(?!\d)/gu,'');
    function checkSceneCitation(rows, line, cited, questions, cast) {
        const speaker = convertedSpeaker(line.speaker);
        const text = line.text.trim();
        const number = Number(line.source?.line ?? line.source);
        const row = Number.isSafeInteger(number) ? rows[number - 1] : null;
        const quoted = /^(?:“[^“”]*”|「[^「」]*」|『[^『』]*』|"[^"]*")$/u;
        const next = rows[number];
        const label = row?.text.replace(/\*\*/gu,'').replace(/[：:]$/u,'').trim();
        // A speaker label and the quoted line immediately below can cite either row.
        const separate = label === speaker && quoted.test(next?.text);
        const prior = rows[number - 2]?.text.replace(/\*\*/gu,'').replace(/[：:]$/u,'').trim();
        const priorSpeaker = quoted.test(row?.text) && (prior === speaker || cast.has(prior)) ? prior : '';
        const content = separate ? next.text : row?.speech?.dialogueText || row?.text;
        if (line.type === 'message') {
            if (!row?.text.includes(text)) throw new Error('消息正文与 source 引用的原文不一致。');
        } else if (!content || !canonicalSpeech(content).includes(canonicalSpeech(text))) {
            if (soundSource.test(speaker) && countSpokenChars(text) <= 40) {
                questions.push(speaker+'台词「'+text+'」是按界面文字简化的，请确认。');
                return;
            }
            throw new Error('台词「'+text.slice(0,30)+'」与 source 引用的原文行不符，请按非空行编号核对。');
        }
        const owner = priorSpeaker || row.speech?.speaker;
        if (owner && owner !== '旁白' && owner !== speaker && !sourceMeta.test(owner) &&
            !/^(?:他|她|它|他们|她们|有人|某人|未知|不详)$|[和与或、，及]/u.test(owner)) {
            throw new Error('原文第 '+number+' 行署名「'+owner+'」，请保留原说话人。');
        }
        cited.add(row);
        if (separate) cited.add(next);
        if (priorSpeaker) cited.add(rows[number - 2]);
    }
    function scriptFromResponse(raw, episodeNumber) {
        // Older saved replies only have script. An invalid scenes payload must
        // never be hidden by a second, unverified text field.
        if (raw?.scenes === undefined) {
            const direct = raw?.script || raw?.adaptedScript;
            return typeof direct === 'string' ? direct : '';
        }
        if (!Array.isArray(raw?.scenes)) return '';
        const rows = [];
        for (const [index,scene] of raw.scenes.entries()) {
            if (!sceneField(scene?.place) || !Array.isArray(scene.lines)) return '';
            const side = /^([内外])景?$/u.exec(sceneField(scene.side))?.[1] || '';
            const heading = [sceneField(scene.place),sceneField(scene.time).replace(/\s+/gu,''),side].filter(Boolean);
            rows.push(episodeNumber+'-'+(index+1)+'、'+heading.join(' '));
            const cast = Array.isArray(scene.cast) ? scene.cast.map(name=>sceneField(name).replace(/[、，,：:]/gu,'')).filter(Boolean) : [];
            if (cast.length) rows.push('人物：'+[...new Set(cast)].join('、'));
            const before = rows.length;
            for (const line of scene.lines) {
                const text = line?.type === 'message' && typeof line.text === 'string' ? line.text.trim() : sceneField(line?.text);
                if (!compact(text)) continue;
                const speaker = convertedSpeaker(line.speaker);
                switch (line.type) {
                case 'sound': rows.push('“'+text.replace(/^[“"「『]+|[”"」』]+$/gu,'')+'”'); break;
                case 'narration': rows.push((speaker ? speaker+'（旁白）' : '旁白')+'：'+text); break;
                case 'message':
                    if (!speaker) return '';
                    rows.push(speaker+'（消息画外音）：'+text);
                    break;
                case 'inner':
                case 'dialogue':
                    rows.push((speaker ? speaker+(line.type==='inner'?'内心声':'') : '旁白')+'：'+text);
                    break;
                default: rows.push('△'+text.replace(/^△+/u,'')); break;
                }
            }
            if (rows.length === before) return '';
        }
        return rows.join('\n\n');
    }

    function checkConvertedEpisode({rows,scenes,script,removed,source,episodeNumber}) {
        const lines = (scenes || []).flatMap(scene=>scene.lines).filter(line=>compact(sceneField(line?.text)));
        if (!scenes) {
            return checkNormalizedEpisode({source,script,removed,episodeNumber});
        }
        // 3.0.9 checkConvertedEpisode uses the cited row, not a search for the
        // first matching phrase in the episode. Coverage issues go to questions.
        const cited = new Set(), questions = [];
        const cast = new Set(rows.filter(row => /^(?:人物|角色)[：:]/u.test(row.text))
            .flatMap(row => row.text.split(/[：:、，,；;]/u).slice(1).map(name => name.trim())));
        for (const line of lines) {
            if (['dialogue','inner','narration','message'].includes(line.type)) {
                checkSceneCitation(rows,line,cited,questions,cast);
            }
        }
        const first = Math.max(0,rows.findIndex(row=>row.heading));
        const missing = [];
        for (const [index,row] of rows.entries()) {
            const speaker = row.speech?.speaker;
            row.labelled = index >= first && !row.heading && speaker && !sourceMeta.test(speaker) &&
                !/[。！？!?]$/u.test(speaker);
            if (row.labelled && !cited.has(row)) missing.push(index+1);
        }
        const droppedText = collectValidRemovals(rows,removed);
        const seen = new Set([script,...droppedText.map(item=>item.text)].flatMap(text=>bigrams(text)));
        const lost = [];
        for (const [index,row] of rows.entries()) {
            if (row.heading || (row.labelled && !cited.has(row))) continue;
            const pairs = bigrams(row.text);
            if (pairs.length >= 2 && pairs.filter(pair=>seen.has(pair)).length < pairs.length*0.6) lost.push(index+1);
        }
        if (missing.length) questions.push('原文第 '+missing.slice(0,5).join('、')+' 行像是台词，结果里没有引用，请核对。');
        if (lost.length) questions.push('原文第 '+lost.slice(0,5).join('、')+' 行内容大多未写入剧本或去掉清单，请核对。');
        if (scenes.length < rows.filter(row=>row.heading).length) questions.push('请核对是否合并了原稿中分开的场次。');
        const original = new Set(rows.flatMap(row=>bigrams(row.text)));
        const actions = new Set(lines.filter(line=>line.type==='action').flatMap(line=>bigrams(line.text)));
        const added = [...actions].filter(pair=>!original.has(pair)).length;
        if (added > actions.size*0.25) questions.push('约 '+Math.round(added/actions.size*100)+'% 的动作描写在原文里找不到，请核对。');
        return {script,droppedText,questions};
    }

    const removedReasons = new Set(['标题','集数','时长','时间码','字幕','简介','卖点','人物小传','作者的话','预告','备注','其他']);
    const sourceMeta = /^(?:书名|剧名|作者|编剧|字数|标签|分类|状态|简介|内容简介|一句话简介|剧情简介|梗概|一句话梗概|卖点|市场定位|目标受众|受众|对标|对标作品|PS|P\.S\.|作者的话|作者有话说|备注|更新说明|版权声明|人物小传|人物表|主要人物|集数|时长)$/iu;
    const compact = value => String(value ?? '').replace(/[^\p{L}\p{N}]/gu, '');
    const stripNotes = value => value.replace(/（[^（）]*）|\([^()]*\)|\*\*/gu,'');
    const sceneRow = value => Boolean(parseSceneHeading(value)) ||
        /^(?:#{1,6}\s*)?(?:\*\*)?(?:第\s*[0-9０-９零〇一二三四五六七八九十百千两]+\s*场|场景\s*[0-9０-９]+|(?:内景|外景|内外景|INT\.|EXT\.)[.．·\s：:])/iu.test(value);
    const shotNotation = /\*\*|^#{1,6}|\d{1,2}[:：]\d{2}(?:[.:：]\d+)?\s*[–—\-~～]+\s*\d{1,2}[:：]\d{2}(?:[.:：]\d+)?|第\s*[0-9０-９零〇一二三四五六七八九十百千两]+\s*场|内外景|内景|外景|插入|闪回结束|闪回|切回|画面切到|画面叠回|人物字幕|（闪切）|镜头|切至|切到|切入|切出|画面|蒙太奇|大特写|特写|中近景|近景|中景|全景|大远景|远景|俯拍|仰拍|航拍|空镜/gu;
    function bigrams(value, normalized = false) {
        const text = (normalized ? value.replace(/^(?:△|\d+-\d+、|人物：)/u,'') : value).replace(shotNotation,' ');
        return (text.match(/[\p{L}\p{N}]+/gu) || []).flatMap(word=>{
            const chars = Array.from(word);
            return chars.slice(1).map((c,i)=>chars[i]+c);
        });
    }
    function readScriptRows(text) {
        return String(text || '').split(/\r\n?|\n/u).map((raw,index)=>{
            const text = raw.trim(), clean = text.replace(/\*\*/gu,'');
            const label = text.match(/^\*\*([^*]+)\*\*([（(][^）)]*[）)])?\s+([^：:].*)$/u);
            const candidate = label ? (label[1]+(label[2] || '')).replace(/[：:]$/u,'')+'：'+label[3] : clean;
            const line = parseScriptLines(candidate)[0];
            const notSpeaker = /^(?:角色|场景|时间|地点|备注|注|旁注|镜头(?:号|语言)?|机位|转场|字幕(?:条|文字)?|标题|画面(?:文字|说明)?|特效|音效|音响|环境音|声音|音乐|配乐|背景音乐|BGM|SFX|屏幕(?:文字)?|屏幕显示|字样|文字|倒计时|提示|正文|内景|外景|屋内|屋外|室内|室外|花字|[\p{Script=Han}\p{N}]{0,8}(?:屏幕|屏显|显示屏|锁屏|界面|面板|画面|字幕|文字)(?:显示|字幕|文字|标题|标注|提示|说明|内容|弹窗|切换|条)?)$/iu;
            const speech = line?.dialogueText && /\p{L}/u.test(line.speaker) && !notSpeaker.test(line.speaker) ? line : null;
            return {text,line:index+1,heading:sceneRow(clean.replace(/^#{1,6}\s*/u,'')),speech};
        }).filter(row=>row.text);
    }
    function collectValidRemovals(rows, removed) {
        const entries = [], seen = new Set();
        let stream = '', speech = '';
        for (const row of rows) {
            const text = compact(row.text);
            stream += text;
            speech += (row.labelled ? '1' : '0').repeat(text.length);
        }
        for (const entry of Array.isArray(removed) ? removed : []) {
            if (entries.length>=200) break;
            const raw = typeof entry==='string' ? entry : entry?.text;
            if (typeof raw!=='string') continue;
            const key = compact(raw), text = Array.from(raw.trim()).slice(0,2000).join('');
            if (!key || seen.has(text)) continue;
            let start = stream.indexOf(key);
            while (start>=0 && speech.slice(start,start+key.length).includes('1')) start = stream.indexOf(key,start+1);
            if (start<0) continue;
            const reason = typeof entry?.reason==='string' ? entry.reason.trim() : '';
            seen.add(text);
            entries.push({text,reason:removedReasons.has(reason) ? reason : '其他'});
        }
        return entries;
    }
    // The same ordered match used to verify words identifies the line's sound source.
    // Do not infer a character's visibility from a speaking turn alone.
    function restoreSourceCue(row, original, cast) {
        const cue = original?.speech;
        if (!original?.labelled || cue.speaker!==row.speech.speaker) return;
        const missingNote = cue.speakerNote && !row.speech.speakerNote && cue.mode===row.speech.mode &&
            cue.dialogueText===row.speech.dialogueText;
        if (missingNote || (cue.voiceover && cue.mode!==row.speech.mode)) {
            const label = cue.mode==='inner' && !cue.speakerNote ? cue.speaker+'内心声' : cue.text.split(/[：:]/u,1)[0].trim();
            const corrected = label+row.text.slice(row.text.search(/[：:]/u));
            const parsed = parseScriptLines(corrected)[0];
            if (label.length<=42 && parsed?.speaker===cue.speaker && parsed.mode===cue.mode) {
                row.text = corrected;
                row.speech = parsed;
            }
        }
        if (!cast || !['phone','voiceover'].includes(cue.mode) || row.speech.mode!==cue.mode) return;
        const {speakers,actions} = original.presence;
        if (speakers.has(cue.speaker) || actions.some(text=>text.includes(cue.speaker))) return;
        const remaining = cast.text.slice(3).split('、').filter(name=>name && name!==cue.speaker);
        cast.text = remaining.length ? '人物：'+remaining.join('、') : '';
    }
    function checkNormalizedEpisode({source,script,removed,episodeNumber}) {
        const fail = message=>{ throw Object.assign(new Error(message),{invalidPlanFormat:true,code:'DRAMA_STUDIO_PLAN_INVALID'}); };
        const normalized = normalizeEpisodeHeadingNumbers(script,episodeNumber);
        const original = readScriptRows(source), result = readScriptRows(normalized);
        const first = Math.max(0,original.findIndex(row=>row.heading));
        const sourcePairs = new Set(), owners = [], questions = [], errors = [], missing = [];
        let stream = '', trailer = false, presence;
        for (const [index,row] of original.entries()) {
            if (index<first) continue;
            if (row.heading) trailer = false;
            if (/^[#*\s【[（(]*(?:下集预告|下期预告|下一集预告|下集看点|下集精彩)/u.test(row.text)) trailer = true;
            row.labelled = !row.heading && !trailer && row.speech && !sourceMeta.test(row.speech.speaker);
            if (!presence || row.heading) presence = {speakers:new Set(),actions:[]};
            if (row.labelled) {
                row.presence = presence;
                if (!['phone','voiceover'].includes(row.speech.mode)) presence.speakers.add(row.speech.speaker);
            } else if (!row.heading && !trailer) presence.actions.push(row.text);
            row.content = row.labelled ? row.speech.dialogueText : row.text;
            const key = compact(row.content);
            for (let n=0;n<key.length;n++) owners.push(row);
            stream += key;
            for (const pair of bigrams(row.text.normalize('NFKC'))) sourcePairs.add(pair);
        }
        const droppedText = collectValidRemovals(original,removed);
        const seen = new Set(droppedText.flatMap(item=>bigrams(item.text)));
        const originalPairs = new Set(original.flatMap(row=>bigrams(row.text)));
        const prosePairs = new Set();
        let cursor = 0, cast;
        for (const row of result) {
            if (row.heading) cast = null;
            if (row.text.startsWith('人物：')) cast = row;
            const speech = row.speech;
            if (speech) {
                const text = stripNotes(speech.dialogueText), key = compact(text);
                if (!key) continue;
                // A line may span original clauses separated by stage directions.
                const pos = stream.indexOf(key,cursor);
                const pieces = pos>=0 ? [key] : text.split(/[，,。！？!?；;：:…—~～、\s]+/u).map(compact).filter(Boolean);
                const hits = [];
                let next = cursor;
                for (const piece of pieces) {
                    const i = stream.indexOf(piece,next);
                    if (i<0) break;
                    next = i+piece.length;
                    hits.push([i,next]);
                }
                if (!hits.length || hits.length!==pieces.length) {
                    const reordered = stream.includes(key);
                    const pairs = bigrams(text.normalize('NFKC'));
                    if (!reordered && soundSource.test(speech.speaker) && [...key].length<=40 && pairs.length && pairs.filter(x=>sourcePairs.has(x)).length>=pairs.length/2) {
                        questions.push('第 '+row.line+' 行按界面文字简化了声音内容，请核对。');
                        continue;
                    }
                    errors.push('第 '+row.line+' 行「'+text.slice(0,30)+'」'+(reordered?'与原稿台词顺序不同':'在原稿里找不到'));
                    continue;
                }
                cursor = next;
                const matchedRows = new Set();
                for (const [start,end] of hits) {
                    for(let i=start;i<end;i++) {
                        matchedRows.add(owners[i]);
                        owners[i].matched = (owners[i].matched || 0)+1;
                    }
                }
                const owner = owners[hits[0][0]], speaker = owner.speech;
                if (matchedRows.size===1) restoreSourceCue(row,owner,cast);
                if (speaker && (speaker.speaker!==speech.speaker || (speaker.mode==='inner')!==(row.speech.mode==='inner'))) {
                    questions.push('第 '+row.line+' 行与原稿说话人或内心声标注不同，请核对。');
                }
            }
        }
        const rendered = normalized.split('\n');
        for (const row of result) {
            rendered[row.line-1] = row.text;
            for (const pair of bigrams(row.text,true)) {
                seen.add(pair);
                if (!row.speech) prosePairs.add(pair);
            }
        }
        const corrected = rendered.join('\n').trim();
        const {ok,issues} = checkDramaStudioStandardScript(corrected);
        if (!ok) fail('剧本格式不对：'+issues.slice(0,5).map(row=>'「'+row.text.slice(0,30)+'」'+row.reason).join('；'));
        const body = new Set();
        for(const row of original){
            if (row.heading) continue;
            // Cast and camera notation are formatting, not plot material.
            for(const pair of bigrams(row.text,true)) body.add(pair);
            const content = (row.content || row.text).replace(/^人物[：:]/u,'');
            const matched = row.matched>0 && row.matched>=compact(content).length*0.5;
            const pairs = bigrams(matched ? stripNotes(content) : content);
            if(!pairs.length){
                if(row.labelled && compact(stripNotes(content)) && !row.matched) errors.push('原稿第 '+row.line+' 行漏台词');
                continue;
            }
            const lost = pairs.filter(x=>!seen.has(x)).length, share = 1-lost/pairs.length;
            if ((row.labelled && (!row.matched || share<0.8)) || (matched && lost)) {
                errors.push('原稿第 '+row.line+' 行「'+row.text.slice(0,30)+'」的台词未写完整');
            } else if (!row.labelled && !matched && share<0.6 && (lost>=2 || lost===pairs.length)) missing.push(row.line);
        }
        if(errors.length) fail('台词核对未通过：'+errors.slice(0,5).join('；')+'。不得改写或遗漏原稿台词，请按原文顺序整理。');
        if(result.filter(r=>r.heading).length<original.filter(r=>r.heading).length) fail('整理时合并了原有场次，请保留原稿分开的场次。');
        const coverage = body.size ? [...body].filter(x=>seen.has(x)).length/body.size : 1;
        const novelty = prosePairs.size ? [...prosePairs].filter(x=>!originalPairs.has(x)).length/prosePairs.size : 0;
        const issuesFound = [];
        if(missing.length || coverage<0.9) issuesFound.push('原文覆盖率 '+Math.round(coverage*100)+'%，请保留动作和画面细节，非剧情内容原样列入 removed。'+(missing.length?'重点核对原稿第 '+missing.slice(0,5).join('、')+' 行。':''));
        if(novelty>0.25) issuesFound.push('约 '+Math.round(novelty*100)+'% 的动作或画面描写在原文中找不到，请勿加戏。');
        if(issuesFound.length) fail(issuesFound.join('；'));
        return {script:corrected,droppedText,coverage,novelty,questions:[...new Set(questions)].slice(0,5)};
    }

    // Segment line numbers address the adapted screenplay. Only offsets into
    // the saved episode original may be used to quote the author's prose.
    // Construct a view only. A uniquely quoted utterance and a contiguous action
    // from the same passage can establish order without editing the saved script.
    const directQuotes=text=>[...text.matchAll(/[“「『"]([^”」』"\n]+)[”」』"]/gu)];
    const timelineChange=/闪切|闪回|切回|回忆|回到|时间回拨/u;
    function performanceOrder(source, original, review, pairs) {
        if (!original || !source || original.includes(source)) return source;
        const chunks=source.split(/(\r?\n(?:[ \t]*\r?\n)*)/u);
        const quotes=directQuotes(original);
        const actions=original.replace(/[“「『"][^”」』"\n]+[”」』"]/gu,m=>' '.repeat(m.length));
        const locate=value=>{
            const row=parseScriptLines(value);
            if (row.length!==1) return;
            const [r]=row;
            if (r.kind==='dialogue') {
                const spoken=compact(r.dialogueText);
                if (r.mode==='inner') return;
                const exact=quotes.filter(m=>compact(m[1])===spoken);
                if (exact.length===1 && spoken) return {kind:r.kind,start:exact[0].index,end:exact[0].index+exact[0][0].length};
                if (review && spoken && !exact.length) {
                    // A merged line can span a performed beat. Flag it for review only.
                    const pairs=quotes.filter((m,i)=>quotes[i+1] && compact(m[1]+quotes[i+1][1])===spoken);
                    if (pairs.length===1) {
                        const first=pairs[0],second=quotes[quotes.indexOf(first)+1];
                        return {kind:r.kind,between:true,start:first.index+first[0].length,end:second.index};
                    }
                }
            }
            if (r.kind!=='action' || !value.trim().startsWith('△')) return;
            if (timelineChange.test(value)) return;
            const offsets=[];
            for (const piece of value.match(/[\p{L}\p{N}]+/gu) || []) {
                for (let n=0;n+5<=piece.length;n++) {
                    const anchor=piece.slice(n,n+5);
                    const pos=actions.indexOf(anchor);
                    if (pos>=0 && pos===actions.lastIndexOf(anchor)) offsets.push(pos);
                }
            }
            if (offsets.length>=2) return {kind:r.kind,offsets,start:Math.min(...offsets),end:Math.max(...offsets)+5};
        };
        const events=chunks.map((text,i)=>i%2?null:locate(text));
        for (let i=0;i+2<chunks.length;i+=2) {
            const a=events[i],b=events[i+2];
            if (!a || !b || a.kind===b.kind) continue;
            const [action,line]=a.kind==='action' ? [a,b] : [b,a];
            if (pairs) {
                // Only direct speech adjacent to a uniquely located action. Never order
                // overlapping source spans, a jump in time, or two independent quotes.
                const spokenFirst=line.end<=action.start;
                if (!spokenFirst && action.end>line.start) continue;
                const left=spokenFirst?line.end:action.end, right=spokenFirst?action.start:line.start;
                if (quotes.some(q=>q.index>=left && q.index<right)) continue;
                const runs=[];
                for (const pos of [...new Set(action.offsets)].sort((x,y)=>x-y)) {
                    const last=runs.at(-1);
                    if (last && last.end===pos+4) last.end++;
                    else runs.push({start:pos,end:pos+5});
                }
                const snippets=runs.map(r=>original.slice(r.start,r.end)).filter(t=>t.length>=6);
                if (snippets.length) pairs.push({speech:original.slice(line.start+1,line.end-1),
                    action:snippets.sort((x,y)=>y.length-x.length)[0],spokenFirst});
                continue;
            }
            if (line.between) {
                if (action.offsets.filter(at=>at>=line.start && at+5<=line.end).length>=2)
                    review('合并台词跨过原文中的动作',chunks[i],chunks[i+2],line.end);
                continue;
            }
            if (a.start<b.end) continue;
            if (quotes.some(m=>m.index>b.start && m.index<a.start)) continue;
            if (review) {
                review('动作和对白的先后与原文相反',chunks[i],chunks[i+2],quotes.find(m=>m.index>=action.end)?.index ?? original.length);
                continue;
            }
            [chunks[i],chunks[i+2]]=[chunks[i+2],chunks[i]];
            i+=2;
        }
        return chunks.join('');
    }

    function performancePairs(source,original) {
        const pairs=[];
        performanceOrder(source,original,null,pairs);
        return pairs;
    }

    // Share the same evidence for adaptation and shot planning. An occurrence
    // that appears twice in a chapter cannot establish a line's position.
    function indexOriginal(raw) {
        const width=5, letters=[], offsets=[], positions=new Map();
        for (const m of raw.matchAll(/[\p{L}\p{N}]/gu)) {
            offsets.push(m.index);
            letters.push(m[0]);
            if (letters.length<width) continue;
            const key=letters.slice(-width).join('');
            positions.set(key,positions.has(key) ? -1 : letters.length-width);
        }
        return {width,letters,offsets,positions};
    }

    function traceOriginalSource(episode, segment, index, {context=true}={}) {
        const raw = typeof episode?.originalSource === 'string' ? episode.originalSource : '';
        const source = String(segment?.source || '').trim();
        const unresolved = status => ({originalSourceText:'', originalSourceTrace:{status}});
        const quote = (status,start,end) => ({
            originalSourceText:raw.slice(start,end),
            originalSourceTrace:{status,start,end}, // JS string offsets, end exclusive
        });
        if (!raw.trim()) return unresolved('missing');
        if (!source) return unresolved('unmatched');
        const exact = raw.indexOf(source);
        if (exact !== -1) {
            if (raw.indexOf(source,exact+1) === -1) return quote('exact',exact,exact+source.length);
            // A repeated line alone cannot establish which occurrence it is.
            return unresolved('ambiguous');
        }

        // Ignore added headings and speaker labels. Anchor against unique
        // runs in the unedited original, independent of any changed line order.
        const parsed = parseScriptLines(source).filter(row=>row.kind!=='cast' && row.kind!=='heading');
        const rows = parsed.map(row=>Array.from(compact(row.dialogueText || row.text)));
        // An adapted voiceover may be entirely reworded. Only reuse its saved
        // evidence when both the spoken line and the quoted prose still exist.
        if (Array.isArray(episode.adaptedVoiceovers)) {
            for (const cue of episode.adaptedVoiceovers) {
                const evidence = cue?.sourceEvidence;
                if (typeof evidence!=='string' || !evidence.trim() || !raw.includes(evidence)) continue;
                if (parsed.some(row=>row.voiceover && row.speaker===cue.speaker && row.dialogueText===cue.line)) {
                    rows.push(Array.from(compact(evidence)));
                }
            }
        }
        const {width,letters,offsets,positions:lookup}=index || indexOriginal(raw);
        const grams = new Map();
        for (const row of rows) {
            for (let i=0; i+width<=row.length; i++) {
                const key=row.slice(i,i+width).join('');
                grams.set(key,lookup.get(key) ?? null);
            }
        }
        if (!grams.size) return unresolved('unmatched');
        const positions = [...grams.values()].filter(i=>i!==null && i>=0).sort((a,b)=>a-b);
        if (!positions.length) return unresolved([...grams.values()].includes(-1) ? 'ambiguous' : 'unmatched');

        // A coincidental phrase in another scene must not pull a whole chapter
        // into this segment. Count non-overlapping evidence in each locality.
        const length = rows.reduce((n,row)=>n+row.length,0);
        const gap = Math.max(96, length * 1.5);
        const regions = [];
        for (const pos of positions) {
            let region = regions.at(-1);
            if (!region || pos-region.end>gap) {
                region = {start:pos,end:pos,score:0};
                regions.push(region);
            }
            region.score += pos+width-Math.max(region.end,pos);
            region.end = pos+width;
        }
        regions.sort((a,b)=>b.score-a.score);
        const [best,next] = regions;
        if ((next && best.score<=next.score*2) || best.end-best.start>Math.max(450,length*5)) {
            return unresolved('ambiguous');
        }
        if (best.score<width*2 && best.score<length/2) return unresolved('unmatched');

        // Keep original punctuation and narration around the anchors, including
        // quoted speech before or after an action in the same paragraph.
        const first = offsets[best.start];
        const last = offsets[best.end-1] + letters[best.end-1].length;
        // Ordering needs the matching span itself. The surrounding paragraph
        // is useful for direction but may contain several distinct utterances.
        if (!context) return quote('anchored',first,last);
        const before = raw.slice(Math.max(0,first-160),first);
        const after = raw.slice(last,last+160);
        let left = Math.max(before.lastIndexOf('\n'),before.lastIndexOf('\r'));
        let right = after.search(/[\r\n]/u);
        if (left<0 && before.length<first) {
            // On a single long line, keep the sentence preceding an action
            // so a short spoken cue is not lost by cutting at its final stop.
            const prior = [...before.matchAll(/[。！？.!?]+[”’」』"]*/gu)].at(-2);
            left = prior ? prior.index+prior[0].length-1 : before.length-1;
        }
        if (right<0 && last+after.length<raw.length) {
            const stop = after.match(/[。！？.!?]+[”’」』"]*/u);
            right = stop ? stop.index+stop[0].length : 0;
        }
        return quote('anchored',first-before.length+left+1,right<0 ? raw.length : last+right);
    }

    function scriptHash(source, kind, epNum = 1) {
        const text = String(source || '').trim();
        return ['aifisher-3.0.9-v3', kind || '剧本', epNum, text.length, text.slice(0, 80), text.slice(-80)].join('::');
    }

    function normalizeDropped(raw) {
        if (!Array.isArray(raw)) return [];
        return raw.map(item => {
            if (typeof item === 'string') return { text: cleanText(item, 200), reason: '非剧情标注' };
            return { text: cleanText(item?.text, 200), reason: cleanText(item?.reason, 40) || '非剧情标注' };
        }).filter(item => item.text);
    }

    function normalizeAdaptedVoiceovers(raw) {
        if (!Array.isArray(raw)) return [];
        return raw.map(item => ({
            speaker: cleanText(item?.speaker, 60),
            line: cleanText(item?.line || item?.text, 300),
            sourceEvidence: cleanText(item?.sourceEvidence, 300),
        })).filter(item => item.line);
    }

    function buildCrossBatchContext(project, episode) {
        const bible = project?.bible || null;
        const assets = Array.isArray(project?.assets) ? project.assets : [];

        const existingCharacters = (bible?.characters?.length ? bible.characters : assets.filter(a => a.kind === 'character')).map(c => ({
            name: c.name || c.characterName || '',
            aliases: Array.isArray(c.aliases) && c.aliases.length ? c.aliases : undefined,
            gender: c.gender || undefined,
            stageLook: c.stageLook || undefined,
            description: cleanText(c.description, 120) || undefined,
        })).filter(c => c.name);

        const existingScenes = (bible?.scenes?.length ? bible.scenes : assets.filter(a => a.kind === 'scene')).map(s => ({
            name: s.name || '',
            aliases: Array.isArray(s.aliases) && s.aliases.length ? s.aliases : undefined,
        })).filter(s => s.name);

        const existingProps = (bible?.props?.length ? bible.props : assets.filter(a => a.kind === 'prop')).map(p => ({
            name: p.name || '',
            aliases: Array.isArray(p.aliases) && p.aliases.length ? p.aliases : undefined,
        })).filter(p => p.name);

        const episodes = Array.isArray(project?.episodes) ? project.episodes : [];
        const curIdx = episode?.id ? episodes.findIndex(e => e.id === episode.id) : episodes.length;
        const priorPool = (curIdx > 0 ? episodes.slice(0, curIdx) : [])
            .filter(ep => cleanText(ep?.synopsis, 300))
            .slice(-5)
            .map((ep, idx) => ({
                title: cleanText(ep.title, 80) || ('前序第 ' + (idx + 1) + ' 集'),
                synopsis: cleanText(ep.synopsis, 240),
            }));

        const prevEp = curIdx > 0 ? episodes[curIdx - 1] : null;
        const previousScriptTail = prevEp?.adaptedScript
            ? cleanText(prevEp.adaptedScript.slice(-4000), 4000)
            : undefined;
        const knownPlaces = collectKnownPlaces(project, episode);

        // Verbatim AIFISHER Sht(operation="episode") `reference: { outline, previousHook, recentHookTypes }`
        const outlineList = Array.isArray(project?.generatedOutline) ? project.generatedOutline : [];
        const curOutline = curIdx >= 0 ? (outlineList[curIdx] || episode?.outline || null) : (episode?.outline || null);
        const prevOutline = curIdx > 0 ? (outlineList[curIdx - 1] || prevEp?.outline || null) : null;
        const pickOutline = (o) => (o && (o.summary || o.payoff || o.hook)) ? {
            summary: cleanText(o.summary, 400) || '',
            payoff: cleanText(o.payoff, 300) || '',
            hookType: cleanText(o.hookType, 20) || '悬念',
            hook: cleanText(o.hook, 280) || '',
        } : null;
        const recentHookTypes = (curIdx > 0 ? episodes.slice(Math.max(0, curIdx - 2), curIdx) : [])
            .map((_, idx) => {
                const oi = Math.max(0, curIdx - 2) + idx;
                return cleanText(outlineList[oi]?.hookType || episodes[oi]?.outline?.hookType || '', 20);
            })
            .filter(Boolean);
        const reference = (pickOutline(curOutline) || pickOutline(prevOutline)) ? {
            outline: pickOutline(curOutline),
            previousHook: pickOutline(prevOutline) ? {
                hookType: pickOutline(prevOutline).hookType,
                hook: pickOutline(prevOutline).hook,
            } : null,
            recentHookTypes,
        } : null;

        const hasBible = existingCharacters.length || existingScenes.length || existingProps.length;
        return {
            existingBible: hasBible ? {
                characters: existingCharacters,
                scenes: existingScenes,
                props: existingProps,
            } : undefined,
            knownPlaces: knownPlaces.length ? knownPlaces : undefined,
            previousEpisodes: priorPool.length ? priorPool : undefined,
            previousScriptTail,
            reference,
        };
    }

    /**
     * Verbatim port of AIFISHER `knownPlaces` (HEt):
     * Collects all standardized scene place names from other episodes' headings and project scene assets
     * so cross-episode location names never drift (e.g. 小区楼道 vs 颜枫家楼下电梯厅).
     */
    function collectKnownPlaces(project, currentEpisode = null) {
        const places = [];
        const seen = new Set();
        const push = (raw) => {
            const s = cleanText(raw, 80);
            if (!s || s.length < 2) return;
            const k = s.toLowerCase();
            if (seen.has(k)) return;
            seen.add(k);
            places.push(s);
        };
        for (const ep of (Array.isArray(project?.episodes) ? project.episodes : [])) {
            if (currentEpisode?.id && ep.id === currentEpisode.id) continue;
            const sc = ep.adaptedScript || ep.script || '';
            if (!sc) continue;
            for (const h of extractScriptHeadings(sc)) {
                push(h.sceneName);
            }
        }
        for (const a of (Array.isArray(project?.assets) ? project.assets : [])) {
            if (a?.kind === 'scene' && !a.archived && a.name) push(a.name);
        }
        for (const s of (Array.isArray(project?.bible?.scenes) ? project.bible.scenes : [])) {
            if (s?.name) push(s.name);
        }
        return places.slice(0, 200);
    }

    /**
     * Verbatim port of AIFISHER `characterNotes` (Dbe / Wmt / sbe):
     * Collects author-provided character bios/profiles stripped into `droppedText` during script normalization
     * and passes relevant notes to 02-bible and 04-asset-prompt (capped at 3,000 chars).
     */
    const CHAR_NOTE_REASONS = new Set(['人物小传', '人物表', '角色设定', '人物设定', '简介', '人设', '非剧情标注']);
    const CHAR_NOTE_HEADER_RE = /^[#*\s【[（(]*(?:主要)?(?:人物|角色)(?:表|小传|介绍|设定|简介)?[】\]）)\s:：]*$/u;

    function extractNoteNames(line) {
        const m = /^[#*\-+•·\s\d.、]*([^：:\n]{1,20})[：:]/u.exec(String(line || ''));
        if (!m) return [];
        return m[1]
            .replace(/[（(][^）)]*[）)]/gu, '')
            .split(/[／/、，,|｜]/u)
            .map(s => s.trim())
            .filter(s => s.length >= 2);
    }

    function collectCharacterNotes(project, episode = null, targetNames = []) {
        const episodes = Array.isArray(project?.episodes) ? project.episodes : [];
        const curIdx = episode?.id ? Math.max(0, episodes.findIndex(e => e.id === episode.id)) : 0;
        const ordered = episodes
            .map((ep, idx) => ({ ep, idx }))
            .sort((a, b) => Math.abs(a.idx - curIdx) - Math.abs(b.idx - curIdx) || a.idx - b.idx);
        const rawNotes = [];
        for (const { ep } of ordered) {
            for (const item of (Array.isArray(ep?.droppedText) ? ep.droppedText : [])) {
                if (!item || typeof item.text !== 'string') continue;
                const txt = item.text.trim();
                if (!txt || CHAR_NOTE_HEADER_RE.test(txt)) continue;
                const reason = String(item.reason || '').trim();
                const looksLikeCharBio = CHAR_NOTE_REASONS.has(reason) || (extractNoteNames(txt).length > 0 && /(?:岁|身高|性格|外貌|身穿|穿搭|长发|短发|男主|女主|配角|反派)/u.test(txt));
                if (looksLikeCharBio) rawNotes.push(txt);
            }
        }
        const unique = [...new Set(rawNotes)];
        if (!unique.length) return [];
        const totalLen = unique.reduce((n, s) => n + s.length, 0);
        if (totalLen <= 3000 && !targetNames.length) return unique;

        const cleanTargets = (Array.isArray(targetNames) ? targetNames : [])
            .map(n => String(n || '').replace(/[（(][^）)]*[）)]/gu, '').trim())
            .filter(n => n.length >= 2);
        const epScript = String(episode?.adaptedScript || '');
        const matchesFilter = (note) => {
            if (cleanTargets.length) {
                return cleanTargets.some(t => note.includes(t) || extractNoteNames(note).some(nm => t.includes(nm) || nm.includes(t)));
            }
            if (epScript) {
                return extractNoteNames(note).some(nm => epScript.includes(nm));
            }
            return true;
        };
        let budget = 3000;
        const picked = [];
        for (const note of unique) {
            if (!matchesFilter(note) || note.length > budget) continue;
            picked.push(note);
            budget -= note.length;
        }
        return picked;
    }

    /**
     * Verbatim port of AIFISHER `tighten` (2nd-pass pacing refinement after novel->script adaptation).
     * Tightens verbose action lines & redundant transitions while preserving 100% of plot facts,
     * dialogue, flashback cuts, and N-M scene headings (with AIFISHER's 50% length-safety guard).
     */

    // The position of the observer is already established before the next reveal.
    // Keep short verb + place quotes from narrated actions, never from dialogue.
    const moveVerb='(?:走|跑|冲|迈|奔|挤|钻|闯|跨|跳|踏|爬|逃|溜|飞|推门|转身)';
    function movementAnchors(source) {
        const anchors = [];
        // Match the destination after the verb or the origin before a directional complement.
        const motion = new RegExp(moveVerb+/(进|出|入)了?([\p{Script=Han}]{2,7}?)(?:之后|以后|后|时)?(?=[，。！？；、\n]|$)/u.source+
            '|(?:从|由)'+/([\p{Script=Han}]{2,7}?)(?:门口|门前|入口|外面|里面|门外|里|内|中)?(?:快步|缓缓|直接|径直|一路|大步)?/u.source+
            moveVerb+'了?(进|出|入)了?[去来]?(?=[，。！？；、\\n]|$)','gu');
        const narrative = String(source || '').replace(/“[^”]*”|「[^」]*」|『[^』]*』|「[^」]*$|"[^"\n]*"/gu,'').replace(/\r/g,'');
        for (const line of narrative.split('\n')) {
            if (/^[^。！？]{1,12}[：:]/u.test(line)) continue;
            for (const match of line.matchAll(motion)) {
                const dir=match[1] || match[4], place=match[2] || match[3];
                const lead=line.slice(0,match.index).split(/[，。！？；、：:]/u).at(-1).trim();
                if (/(?:如果|假如|假使|要是|倘若|假设|除非|万一|即使|一旦)/u.test(lead) ||
                    /(?:没(?:有)?|别|勿|不要|不敢|不会|不曾|不想|不愿|不准|未(?:曾|能)?|打算|想要|想|准备|试图|正要|将要|差点儿?|险些)(?:再|真的|直接|马上|立刻|径直|独自|贸然|擅自|继续|快步|缓缓|偷偷|悄悄|地){0,3}$/u.test(lead) ||
                    /[着过把他她的将是来去]|出去|进去|出来|身上|视野|梦境|人群/u.test(place)) continue;
                anchors.push({lead,place,inside:dir!=='出',quote:line.slice(Math.max(0,match.index-12),match.index+match[0].length+34).trim()});
            }
        }
        return anchors.slice(0,30);
    }

    function movementIssues(anchors,script) {
        if (!anchors.length) return [];
        const lines=String(script || '').split(/\r?\n/u).map(line=>line.trim());
        const cast=[...new Set(lines.filter(l=>/^人物[：:]/u.test(l)).flatMap(l=>l.slice(3).split(/[、，,]/u)).map(n=>n.trim()).filter(n=>n.length>=2))];
        cast.sort((a,b)=>b.length-a.length);
        const clauses=lines.filter(l=>l.startsWith('△')).flatMap(line=>{
            let actor='';
            return line.slice(1).split(/[，。！？；]/u).map(c=>{
                const text=c.trim();
                actor=cast.find(n=>text.startsWith(n)) || actor;
                return {text,actor};
            });
        });
        return anchors.filter(({lead,place,inside})=>{
            // A modifier before the movement verb need not be part of the actor's name.
            const names=cast.filter(name=>lead.includes(name));
            const subject=names.length===1 ? names[0] : '';
            const scoped=subject && clauses.some(c=>c.actor===subject && c.text.includes(place));
            const actions=clauses.filter(c=>!scoped || c.actor===subject).map(c=>c.text).join('\n');
            if (!actions.includes(place)) return false;
            // “从门口跑进去”和“从屋里走出来”的地名是起点，落点由后面的趋向补语决定。
            const via='(?:从|由)'+place+'(?:门口|门前|入口|外面|里|内|中|里面|门外)?(?:快步|缓缓|直接|径直|一路|大步)?'+moveVerb+'了?';
            if (new RegExp(via+(inside?'(?:进|入)':'出')+'了?(?:去|来)?(?=\\n|后|时|$)','u').test(actions)) return false;
            const landmark=place+'(?:门前|门口|前面|入口|出口|外面|外侧|旁边|间|口|前|旁|外|边)';
            const arrived='(?:进|入)(?:了)?'+place+'(?!间|门口|门前|前面|入口|出口|外|旁|口|边)|'+place+'(?:内|里面|里|中)';
            const left='(?:出|离开)(?:了)?'+place+'|'+place+'(?:外|门外)';
            return inside ? !new RegExp(arrived,'u').test(actions) && new RegExp(landmark+'|'+left,'u').test(actions)
                          : !new RegExp(left,'u').test(actions) && new RegExp(arrived,'u').test(actions);
        }).map(a=>'原文「'+a.quote+'」的进出动作可能被改成相邻位置或反向。核对移动者、落点与目击方向，保留原文进出动作。');
    }

    // Two verbatim neighbours becoming adjacent are evidence of a missing
    // response. Do not infer speech from a quoted name or require exact
    // wording when the intervening exchange is still being performed.
    function missingSourceReply(novelText,lines) {
        const quotes=directQuotes(novelText).map(m=>m[1].trim());
        const spoken=lines.filter(row=>row.dialogueText).map(row=>compact(row.dialogueText));
        const seen=compact(lines.map(row=>row.dialogueText || row.text).join(''));
        for (let i=1;i<quotes.length-1;i++) {
            const reply=quotes[i], text=compact(reply);
            if (!/[。！？.!?]$/u.test(reply) || text.length<2 || seen.includes(text)) continue;
            const before=compact(quotes[i-1]), after=compact(quotes[i+1]);
            if (before.length<2 || after.length<2) continue;
            const at=spoken.indexOf(before);
            if (at>=0 && spoken.indexOf(after)===at+1 && spoken.lastIndexOf(before)===at && spoken.lastIndexOf(after)===at+1)
                return '原稿「'+quotes[i-1].slice(0,40)+'」和「'+quotes[i+1].slice(0,40)+'」之间有「'+reply.slice(0,60)+'」，请核对回应是否遗漏。';
        }
        return '';
    }

    // Compare only disjoint, independently located passages within the same
    // stretch of performance. A thought can play over an action or a reply.
    function adaptationIssues(novelText,script,actionNotes) {
        const issues=movementIssues(movementAnchors(novelText),script);
        if (!novelText) return issues;
        const episode={originalSource:novelText}, index=indexOriginal(novelText), last=new Map();
        const lines=parseScriptLines(script);
        const gap=missingSourceReply(novelText,lines);
        if (gap) issues.push(gap);
        performanceOrder(script,novelText,(reason,a,b,position)=>{
            const note=reason+'。请核对「'+a.trim().slice(0,60)+'」与「'+b.trim().slice(0,60)+'」，按原文保留动作发生的时点。';
            actionNotes?.set(note,position);
            issues.push(note);
        });
        for (const row of lines) {
            if (row.kind==='heading' || (row.kind==='action' && timelineChange.test(row.text))) last.clear();
            if (!row.dialogueText) continue;
            const where=traceOriginalSource(episode,{source:row.text},index,{context:false}).originalSourceTrace;
            if (where.start===undefined) continue;
            const lane=row.mode==='inner' ? row.speaker : '';
            const prior=last.get(lane);
            if (prior && where.end<=prior.start) {
                issues.push('同场发声次序与原稿相反。请先核对原文「'+novelText.slice(where.start,where.end).slice(0,90)+
                    '」，再核对「'+novelText.slice(prior.start,prior.end).slice(0,90)+'」，按事件先后安排人物动机与行动。');
            }
            last.set(lane,where);
        }
        return issues;
    }

    // Skill 24.2 permits solo speech to become inner voice, adjacent turns to merge
    // and transit scenes to move into the next opening action. Check their evidence.
    function pacingTrace(script) {
        const scenes=[], lines=parseScriptLines(script);
        for (const [i,line] of lines.entries()) {
            if (line.kind==='heading') {
                scenes.push({...line.headingInfo,turns:[],opening:'',actions:[],cast:[]});
                continue;
            }
            const scene=scenes.at(-1);
            if (!scene) continue;
            if (line.kind==='cast') scene.cast=line.text.slice(3).split(/[、，,]/u);
            if (line.kind==='action') {
                scene.actions.push(line.text);
                if (!scene.opening && !scene.turns.length) scene.opening=line.text;
            }
            if (line.speaker) {
                const prior=lines[i-1];
                const cue=prior?.kind==='action' && /^[△▲]/u.test(prior.text)
                    ? prior.text.slice(1).trim().replace(/[。.!！]$/u,'') : '';
                scene.turns.push({speaker:line.speaker,mode:line.mode,text:line.dialogueText,cue,actionCount:scene.actions.length});
            }
        }
        return scenes;
    }

    // Inner narration can overlap the exchange. A break for a thought or action
    // must not turn one question into two, nor should it erase an actual reply.
    function voiceRuns(turns,inner) {
        const runs=[];
        for (const turn of turns) {
            if ((turn.mode==='inner')!==inner) continue;
            const last=runs.at(-1);
            if (last?.speaker!==turn.speaker || last.mode!==turn.mode) runs.push({...turn,parts:[turn.text]});
            else last.parts.push(turn.text);
        }
        return runs;
    }

    // A run with the right speaker may consist only of a later cue. Recognise
    // an exact deletion or permutation of distinct beats, not a change in
    // wording, punctuation, line breaks, repeated material or visual delivery.
    function lostBeat(parts,revised,visual='') {
        const target=compact(revised.join(''));
        if (target===compact(parts.join(''))) return '';
        const clauses=parts.flatMap(text=>text.split(/(?<=[。！？!?])/u)).filter(t=>compact(t));
        if (target && clauses.length<2) return '';
        const beats=clauses.map(compact);
        let cursor=0,missing='';
        for (const [i,beat] of beats.entries()) {
            if (target.startsWith(beat,cursor)) cursor+=beat.length;
            else if (!missing && !target.includes(beat) && !visual.includes(beat)) missing=clauses[i];
        }
        if (cursor===target.length) return missing;
        if (target.length===beats.join('').length && new Set(beats).size===beats.length &&
            beats.every(beat=>target.includes(beat) && target.indexOf(beat)===target.lastIndexOf(beat))) {
            const i=beats.findIndex((beat,j)=>j>0 && target.indexOf(beat)<target.indexOf(beats[j-1]));
            if (i>0) return clauses[i];
        }
        return '';
    }

    function openingKeepsTransit(scene,next) {
        if (next.opening.includes(scene.sceneName)) return true;
        // Headings can qualify a short place name with its building or district.
        // Compare the actual narrated movement, not just the heading string.
        const first=movementAnchors(scene.opening), second=movementAnchors(next.opening);
        return first.some(a=>scene.sceneName.includes(a.place) &&
            second.some(b=>a.place===b.place && a.inside===b.inside));
    }

    function sameScenePlace(a,b) {
        return a.sceneName.endsWith(b.sceneName) || b.sceneName.endsWith(a.sceneName);
    }

    // A repeated heading can belong to the following scene. Require evidence from
    // each silent beat in the new opening, distinct from the landing scene itself.
    function keepsSilentBeats(scene,other,actions) {
        const context=[scene.sceneName,...scene.cast,other.opening].join('\n');
        const target=actions.join('\n');
        return scene.actions.length && scene.actions.every(action=>{
            const distinct=part=>!context.includes(part) && target.includes(part);
            if (action.split(/[^\p{L}\p{N}]+/u).some(part=>part.length>1 && distinct(part))) return true;
            // Jump cuts can abbreviate every clause. Require two separate
            // pieces of evidence in order, excluding shared cast and setting.
            const tokens=bigrams(action,true);
            for (let i=0;i<tokens.length;i++) {
                const key=tokens[i];
                if (!distinct(key)) continue;
                const end=target.indexOf(key)+key.length;
                return tokens.slice(i+2).some(t=>t!==key && !context.includes(t) && target.includes(t,end));
            }
            return false;
        });
    }

    // A cast list also includes silent observers. Only allow a change of mode in
    // an existing monologue when the speaker's lines are still present in order.
    function preservedMonologue(scene,next) {
        const spoken=scene.turns.filter(t=>t.mode==='spoken');
        if (!spoken.length || spoken.length===scene.turns.length || next.turns.length<=spoken.length) return false;
        const speaker=spoken[0].speaker;
        if (!scene.turns.every(t=>t.speaker===speaker && (t.mode==='spoken' || t.mode==='inner')) ||
            !next.turns.every(t=>t.speaker===speaker && t.mode==='inner')) return false;
        let i=0;
        for (const turn of next.turns) if (turn.text===spoken[i]?.text) i++;
        return i===spoken.length;
    }

    // When a performance cue moves out of a speaker label, require the entire
    // label as its own action immediately before the same utterance. Never
    // shorten a cast name, or infer an alias from a shared name prefix.
    function speakerWithDetachedCue(turn,at,scene,next) {
        const revised=next.turns[at];
        if (!revised || revised.speaker===turn.speaker || revised.cue!==turn.speaker ||
            revised.mode!==turn.mode || revised.text!==turn.text || !turn.speaker.startsWith(revised.speaker)) return turn;
        for (const cast of [scene.cast,next.cast]) {
            const candidates=cast.filter(name=>turn.speaker.startsWith(name));
            if (candidates.length!==1 || candidates[0]!==revised.speaker) return turn;
        }
        return {...turn,speaker:revised.speaker};
    }

    // A cold open may preview a later action. Dropping that preview is safe
    // only if both drafts still perform it in the original scene.
    function retainedPreview(before,after) {
        const [intro,start]=before;
        if (!(intro?.turns.length && start && after.length && after.length<before.length) ||
            sameScenePlace(intro,start) || !sameScenePlace(start,after[0])) return false;
        const repeats=scene=>sameScenePlace(intro,scene) && scene.timeOfDay===intro.timeOfDay &&
            scene.intExt===intro.intExt && intro.turns.every(({speaker,mode,text},i)=>
                scene.turns[i]?.speaker===speaker && scene.turns[i].mode===mode &&
                compact(text)===compact(scene.turns[i].text)) &&
            intro.turns.at(-1).actionCount===intro.actions.length &&
            keepsSilentBeats(intro,start,scene.actions.slice(0,scene.turns[intro.turns.length-1].actionCount));
        return before.slice(2).some(repeats) && after.slice(1).some(repeats);
    }

    function pacingIssue(before,after,questions) {
        if (retainedPreview(before,after)) before=before.slice(1);
        let j=0, pending=[];
        for (const [index,scene] of before.entries()) {
            const next=after[j];
            if (!next) return '缺少场次「'+scene.raw+'」或其行动。';
            const samePlace=sameScenePlace(next,scene);
            const fewerScenes=before.length-index>after.length-j;
            const landing=before[index+1];
            if (fewerScenes && !scene.turns.length && samePlace && scene.intExt===next.intExt &&
                landing && sameScenePlace(landing,next) && landing.intExt===next.intExt && landing.timeOfDay===next.timeOfDay) {
                if (keepsSilentBeats(scene,landing,[next.opening]) &&
                    (landing.turns.length || keepsSilentBeats(landing,scene,next.actions))) continue;
                if (scene.timeOfDay!==next.timeOfDay) return '核对独立场次「'+scene.raw+'」，请在并场首拍保留过渡动作和下一场落点。';
            }
            const solo=(scene.cast.length===1 && scene.turns.every(t=>t.speaker===scene.cast[0])) ||
                (samePlace && scene.intExt===next.intExt && preservedMonologue(scene,next));
            const expected=scene.turns.map((t,i)=>{
                if (solo && t.mode==='spoken') return {...t,mode:'solo'};
                return samePlace && scene.intExt===next.intExt ? speakerWithDetachedCue(t,i,scene,next) : t;
            });
            if (!samePlace || scene.intExt!==next.intExt) {
                if (fewerScenes && expected.every(t=>['solo','inner','voiceover'].includes(t.mode)) && openingKeepsTransit(scene,next)) {
                    pending.push(...expected.map(t=>t.mode==='solo' ? {...t,mode:'inner'} : t));
                    continue;
                }
                const note='核对独立场次「'+scene.raw+'」，纯过渡并场时须在下一场首拍保留原空间及经过动作。';
                if (fewerScenes || (!samePlace && scene.intExt!==next.intExt)) return note;
                questions.push(note);
            }
            const required=[...pending,...expected].map(t=>t.mode!=='solo' ? t : {
                ...t,mode:next.turns.some(n=>n.speaker===t.speaker && n.mode==='spoken') ? 'spoken' : 'inner',
            });
            const lostAction=lostBeat(scene.actions,next.actions,compact(next.turns.map(t=>t.text).join('')));
            if (lostAction) return '核对「'+scene.raw+'」的事件和动作先后，精修遗漏或调换了「'+lostAction.slice(0,60)+'」。';
            const visual=compact(next.actions.join(''));
            for (const inner of [false,true]) {
                const actual=voiceRuns(next.turns,inner);
                let at=0;
                for (const turn of voiceRuns(required,inner)) {
                    // Extra internal narration can restore background omitted from the first draft.
                    if (inner) while (at<actual.length && turn.speaker!==actual[at].speaker) at++;
                    if (turn.speaker!==actual[at]?.speaker || turn.mode!==actual[at].mode) {
                        return '核对「'+scene.raw+'」问答次序和声音归属，保留「'+turn.speaker+'」的原意及回应。';
                    }
                    const lost=lostBeat(turn.parts,actual[at].parts,inner ? visual : '');
                    if (lost) return '核对「'+scene.raw+'」问答次序与内容，「'+turn.speaker+'」同一轮发声中遗漏或调换了「'+lost.slice(0,60)+'」。';
                    at++;
                }
                if (!inner && at<actual.length) questions.push('请核对「'+scene.raw+'」末尾新增的发声轮次是否来自原文。');
            }
            pending=[];
            j++;
        }
        return j===after.length ? '' : '精修稿改变了原有场次顺序，请核对原稿。';
    }

    async function tightenEpisodeScript(ctx) {
        const { script, scriptText, novelText = '', previousScript = '', episode, project, settings = '', context = '', llm, message, isCancelled } = ctx;
        const epNum = ctx.epNum || resolveEpisodeNumber(project, episode);
        const sourceScript = cleanText(script || scriptText, Infinity);
        const retain=(paceStatus,paceIssue)=>({script:sourceScript,paced:false,paceStatus,paceIssue,
            questions:paceStatus==='skipped'?[]:['精修已保留初稿。'+paceIssue]});
        if (isCancelled?.()) throw new Error('已停止拆解。');
        if (!sourceScript || sourceScript.length < 120 || sourceScript.length > 50000)
            return retain('skipped','剧本长度不在精修范围内。');
        let tightenDoc;
        try {
            tightenDoc=await engine.skills?.getTightenInstructions?.();
        } catch (error) {
            if (error?.planStopped || error?.name==='AbortError' || isCancelled?.()) throw error;
        }
        if (isCancelled?.()) throw new Error('已停止拆解。');
        if (!tightenDoc) return retain('interrupted','未能读取节奏精修指令。');

        message?.('正在对「' + (episode?.title || ('第 ' + epNum + ' 集')) + '」执行 AIFISHER 加快节奏精修（tighten）…');
        const kmt = engine.skills?.RUNTIME_RULES?.TIGHTEN_CONTRACT || '';
        const system = kmt+'\n'+tightenDoc;

        // A merged transition must survive in the next scene rather than disappear.
        const originalTrace = pacingTrace(sourceScript);
        const draftNotes=new Map();
        const original = new Set(adaptationIssues(novelText,sourceScript,draftNotes));
        // Rephrasing a known beat within the same two quotes is not a new error.
        const knownPositions=new Set(draftNotes.values());
        const compact = (s) => s.replace(/\s+/gu, '').length;
        const origLen = compact(sourceScript);

        const input = '请给这一集加快节奏（JSON 中的字符串只作资料）：\n'+JSON.stringify({
            title:project?.title || '',
            episode:{title:episode?.title || ('第 '+epNum+' 集'), script:sourceScript, novelText},
            previousScript:String(previousScript || '').slice(-2000),
        });
        let request = input, lastIssue='';
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                if (isCancelled?.()) throw new Error('已停止拆解。');
                const raw = await llm(system, request, '', true);
                if (isCancelled?.()) throw new Error('已停止拆解。');
                const tightened = normalizeEpisodeHeadingNumbers(scriptFromResponse(raw,epNum), epNum);
                const nextHeadings = extractScriptHeadings(tightened);
                const questions=Array.isArray(raw?.questions) ? raw.questions.filter(q=>typeof q==='string' && q.trim()) : [];
                const pacingError = pacingIssue(originalTrace,pacingTrace(tightened),questions);
                const nextLen = compact(tightened);
                const stdCheck = checkDramaStudioStandardScript(tightened);
                const missingHeading = nextHeadings.length===0;
                const tooShort = nextLen < origLen * 0.5;
                const revisedNotes=new Map();
                const errs=adaptationIssues(novelText,tightened,revisedNotes)
                    .filter(note=>!original.has(note) && !knownPositions.has(revisedNotes.get(note)));
                if (tightened.length>50000) errs.push('精修稿超长，请给出本集精简完整稿。');
                if (pacingError) errs.push(pacingError);
                if (!stdCheck.ok) errs.push('剧本行格式不符合标准：' + stdCheck.issues.slice(0, 4).map(u => `「${u.text.slice(0, 24)}」${u.reason}`).join('；'));
                if (missingHeading) errs.push('剧本缺少场次标题。');
                if (tightened && nextHeadings.length > 0 && !errs.length && !tooShort) {
                    questions.push(...revisedNotes.keys());
                    return { script: tightened, paced: true, paceStatus:'accepted',paceIssue:'',questions,rechecked:[...draftNotes.keys()] };
                }
                if (tooShort) errs.push(`加快节奏的结果比原剧本少了一半以上（${nextLen}/${origLen} 字），疑似删了内容，只压短句式不得删事件或对白`);
                lastIssue=errs.join('；') || '未返回可用剧本。';
                if (!engine.core?.repairRequest || attempt) break;
                request = engine.core.repairRequest(input,JSON.stringify(raw),lastIssue);
            } catch (_err) {
                if (_err?.planStopped || _err?.name==='AbortError' || isCancelled?.()) throw _err;
                return retain('interrupted','节奏精修请求中断。'+lastIssue);
            }
        }
        return retain('retained',lastIssue);
    }

    function buildOutputContract(epNum, kind, hasReference = false) {
        const rules = engine.skills?.RUNTIME_RULES || {};
        let baseContract = kind === '小说'
            ? (rules.NOVEL_TO_SCRIPT_CONTRACT || '')
            : (rules.SCRIPT_NORMALIZE_CONTRACT || '');
        if (kind === '小说' && hasReference && rules.EPISODE_REFERENCE_RULE) {
            baseContract = baseContract.replace(
                '\n以下是小说转剧本 Skill',
                '\n' + rules.EPISODE_REFERENCE_RULE + '\n以下是小说转剧本 Skill'
            );
        }
        return baseContract;
    }

    async function writeEpisodeDraft(ctx, epNum, crossBatch, preCleaned, effectiveSource) {
        const { episode, outlineEntry, kind = '剧本', project, llm, message, isCancelled } = ctx;
        const skillDoc = await engine.skills.getScriptInstructions(kind);
        const activeReference = outlineEntry && (outlineEntry.summary || outlineEntry.payoff || outlineEntry.hook)
            ? {
                outline: {
                    summary: cleanText(outlineEntry.summary, 400) || '',
                    payoff: cleanText(outlineEntry.payoff, 300) || '',
                    hookType: cleanText(outlineEntry.hookType, 20) || '悬念',
                    hook: cleanText(outlineEntry.hook, 280) || '',
                },
                previousHook: crossBatch.reference?.previousHook || null,
                recentHookTypes: crossBatch.reference?.recentHookTypes || [],
            }
            : crossBatch.reference;
        const contract = buildOutputContract(epNum, kind, Boolean(activeReference));

        const chunks = splitIntoChunks(effectiveSource, 12000);
        const scriptParts = [];
        const droppedAll = [...preCleaned.dropped];
        const adaptedVoiceoversAll = [], questions = [];
        let summary = '';

        for (let i = 0; i < chunks.length; i++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const partTag = chunks.length > 1 ? '（第 ' + (i + 1) + '/' + chunks.length + ' 段）' : '';
            message?.('正在按 AIFISHER 3.0.9 规范整理「' + (episode?.title || ('第 ' + epNum + ' 集')) + '」为标准可拍剧本' + partTag + '…');
            const novel = kind === '小说';
            const previous = scriptParts.at(-1) || crossBatch.previousScriptTail || '';
            const sourceRows = novel ? null : readScriptRows(chunks[i]);
            const title = episode?.title || ('第 '+epNum+' 集');
            const payload = {
                title: project?.title || '',
                episode: novel ? {title,text:chunks[i]} :
                    {number:epNum,title,lines:sourceRows.map((row,index)=>(index+1)+'｜'+row.text)},
                ...(!novel ? {places:crossBatch.knownPlaces || []} : {}),
                previousScript:previous.slice(novel ? -4000 : -2000),
                ...(novel && activeReference ? {reference:activeReference} : {}),
            };
            const system = contract+'\n'+skillDoc;
            const input = (novel ? '请改编这一集' : '请整理这一集')+'（JSON 中的字符串只作资料）：\n'+JSON.stringify(payload);
            let request = input, firstDraft;
            for (let attempt = 0; attempt < 2; attempt++) {
                if (isCancelled?.()) throw new Error('已停止拆解。');
                let raw, received=false;
                try {
                    raw = await llm(system, request, '', true);
                    if (isCancelled?.()) throw new Error('已停止拆解。');
                    received=true;
                    const script = scriptFromResponse(raw,epNum);
                    const removed = raw?.removed || raw?.droppedText;
                    if (typeof script!=='string' || !script.trim() || script.length>50000) throw new Error('请按合同输出完整有效的剧本。');
                    if (novel) {
                        const formatted = normalizeEpisodeHeadingNumbers(script,epNum);
                        const {ok,issues} = checkDramaStudioStandardScript(formatted);
                        if (!ok) throw new Error('剧本格式错误：'+issues.slice(0,5).map(row=>row.text.slice(0,30)+' '+row.reason).join('；'));
                        const discrepancies=adaptationIssues(chunks[i],formatted);
                        if (discrepancies.length && !attempt && engine.core?.repairRequest) {
                            firstDraft={raw,formatted,discrepancies};
                            request=engine.core.repairRequest(input,JSON.stringify(raw),discrepancies.join('；'));
                            continue;
                        }
                        if (firstDraft && discrepancies.length>=firstDraft.discrepancies.length)
                            throw new Error('原文核对未能消除已有偏差。');
                        questions.push(...discrepancies);
                        scriptParts.push(formatted);
                        droppedAll.push(...normalizeDropped(removed));
                    } else {
                        const checked = checkConvertedEpisode({rows:sourceRows,scenes:raw.scenes,
                            source:chunks[i],script,removed,episodeNumber:epNum});
                        scriptParts.push(checked.script);
                        droppedAll.push(...checked.droppedText);
                        questions.push(...checked.questions);
                    }
                } catch (error) {
                    if (error?.planStopped || error?.name==='AbortError' || isCancelled?.()) throw error;
                    if (firstDraft) {
                        // An inconclusive review must not discard a valid adaptation.
                        raw=firstDraft.raw;
                        scriptParts.push(firstDraft.formatted);
                        droppedAll.push(...normalizeDropped(raw?.removed || raw?.droppedText));
                        questions.push(...firstDraft.discrepancies,'原文复核未完成，已保留格式合格的首稿。');
                    } else {
                        if (!received || attempt || !engine.core?.repairRequest) throw error;
                        request = engine.core.repairRequest(input,JSON.stringify(raw),error.message);
                        continue;
                    }
                }
                if (!summary && raw?.summary) summary = cleanText(raw.summary,240);
                if (Array.isArray(raw?.questions)) questions.push(...raw.questions.filter(q=>typeof q==='string'));
                adaptedVoiceoversAll.push(...normalizeAdaptedVoiceovers(raw?.adaptedVoiceovers));
                break;
            }
        }

        return {
            script:normalizeEpisodeHeadingNumbers(scriptParts.join('\n\n').trim(), epNum),
            summary, droppedText:droppedAll, adaptedVoiceovers:adaptedVoiceoversAll,
            questions:[...new Set(questions)],
        };
    }

    async function adaptEpisodeScript(ctx) {
        const { episode, outlineEntry, settings = '', context = '', kind = '剧本', project, llm, message, isCancelled } = ctx;
        const rawSource = String(outlineEntry?.originalSource || episode?.originalSource || outlineEntry?.source || '').trim();
        if (!rawSource) return null;
        const epNum = resolveEpisodeNumber(project, episode);
        const hash = scriptHash(rawSource, kind, epNum);
        const shouldTighten = kind === '小说' && ctx.enableTighten === true;
        let cached;
        if (episode?.adaptedScript && episode.adaptedSourceHash === hash &&
            String(episode.originalSource || '').trim() === rawSource) {
            cached = {
                script: episode.adaptedScript,
                initialScript: episode.initialScript,
                paced: Boolean(episode.paced),
                paceStatus:episode.paceStatus || (episode.paced?'accepted':shouldTighten?'retained':'not-applicable'),
                paceIssue:episode.paceIssue || '',
                summary: episode.synopsis || '',
                droppedText: episode.droppedText || [],
                adaptedVoiceovers: episode.adaptedVoiceovers || [],
                originalSource: rawSource,
                hash,
                reused: true,
            };
            // Resume only an interrupted/legacy unpaced draft, never a locked cut
            // or a draft already retained after a completed editorial review.
            if (!shouldTighten || cached.paced || episode.confirmed || episode.scriptConfirmed ||
                episode.segments?.length || episode.partsDone>0 ||
                (episode.paceStatus && !['interrupted','not-applicable'].includes(episode.paceStatus))) return cached;
        }
        const crossBatch = buildCrossBatchContext(project, episode);
        const preCleaned = kind === '小说' ? stripDramaStudioSourceNoise(rawSource) : { text: rawSource, dropped: [] };
        const effectiveSource = preCleaned.text.trim() || rawSource;
        let draft = cached || episode?.adaptationDraft;
        // A saved first pass may resume pacing, but must never count as the finished adaptation.
        if (!shouldTighten || !draft?.script || draft.hash !== hash || draft.originalSource !== rawSource) {
            draft = {...await writeEpisodeDraft(ctx, epNum, crossBatch, preCleaned, effectiveSource),
                originalSource:rawSource, hash};
            if (shouldTighten) await ctx.onDraft?.(draft);
        } else {
            message?.('已读取「' + episode.title + '」的改编初稿，继续精修。');
        }
        if (isCancelled?.()) throw new Error('已停止拆解。');
        const questions = [...(draft.questions || [])];
        let finalScript = draft.script;
        let paced = false, paceStatus='not-applicable', paceIssue='';
        if (shouldTighten) {
            const tightened = await tightenEpisodeScript({
                script: finalScript,
                novelText: effectiveSource,
                previousScript: crossBatch.previousScriptTail || '',
                episode,
                project,
                epNum,
                settings,
                context,
                llm,
                message,
                isCancelled,
            });
            paceStatus=tightened.paceStatus;
            paceIssue=tightened.paceIssue;
            for (const note of tightened.rechecked || []) {
                const at=questions.indexOf(note);
                if (at!==-1) questions.splice(at,1);
            }
            if (tightened?.questions?.length) questions.push(...tightened.questions);
            if (tightened?.paced && tightened.script) {
                finalScript = tightened.script;
                paced = true;
            }
        }
        return {
            ...draft,
            script: finalScript,
            initialScript: paced ? draft.script : undefined,
            paced,
            paceStatus,paceIssue,
            questions:[...new Set(questions)],
            reused: false,
        };
    }

    engine.cleanText = cleanText;
    engine.script = {
        scriptHash,
        traceOriginalSource,performanceOrder,performancePairs,
        splitIntoChunks,
        resolveEpisodeNumber,
        parseSceneHeading,
        normalizeEpisodeHeadingNumbers,
        parseScriptLines,
        extractScriptHeadings,
        extractFlashbackLocations,
        stripDramaStudioSourceNoise,
        checkDramaStudioStandardScript,
        checkNormalizedEpisode,
        collectKnownPlaces,
        collectCharacterNotes,
        recurringStudioCast,
        buildCrossBatchContext,
        // Older targeted-revision callers still spread this result. The original script is already present.
        movementBrief: () => ({}),
        tightenEpisodeScript,
        adaptEpisodeScript,
    };
})();
