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
        return (line.length <= 50 && NOISE_CHAPTER_HEADING_RE.test(line)) || studioLine(line).headingType==='scene';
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
    // 3.0.10 ij / tT. This only decides which speakers need a card in
    // requiredCast. It never filters the model's asset list.
    const collectiveSource = /(?:们|众人|群众|人群|围观者|全体|众声|齐声|旁白|环境音)$/u;
    function recurringStudioCast(source, existingCharNames = []) {
        const names = new Set();
        const cast = new Set(), spoken = new Map(), actions = [];
        const finish = () => {
            for (const name of new Set([...cast,...spoken.keys()])) {
                if (!name || soundSource.test(name) || collectiveSource.test(name)) continue;
                const lines = spoken.get(name) || 0;
                const moves = actions.filter(text=>text.startsWith(name)).length;
                if (lines>=3 || (lines>=2 && (cast.has(name) || moves>0)) ||
                    (cast.has(name) && moves>=2 && (lines>0 || moves>=3))) names.add(name);
            }
            cast.clear();
            spoken.clear();
            actions.length = 0;
        };
        for (const text of performanceLines(source,existingCharNames,true)) {
            const row = studioLine(text);
            if (row.kind==='heading') finish();
            else if (row.kind==='cast') {
                for (const name of row.content.split(/[、，,；;]/u)) cast.add(name.trim());
            } else if (row.speaker && row.spoken>0) {
                if (row.kind==='voiceover' && row.label.includes('消息画外音') &&
                    !collectiveSource.test(row.speaker) && !soundSource.test(row.speaker)) names.add(row.speaker);
                spoken.set(row.speaker,(spoken.get(row.speaker) || 0)+1);
            } else if (row.kind==='action') actions.push(row.text.replace(/^△/u,'').trim());
        }
        finish();
        return [...names];
    }

    // 3.0.9 Io / hr. The conversion and division paths share exactly the
    // same line labels. A character's name comes from the label, not a later line.
    const speechVerb = /(?:大喊|喊道|喊|吼道|吼|叫道|叫|说道|说|道|问道|问|答道|答|骂道|骂|笑道|嘀咕|喃喃|嘟囔|自语|念道|念|开口|嚷道|嚷|叹道|吐槽|低语|哭喊|尖叫)$/u;
    const nonSpeaker = /^(?:角色|场景|时间|地点|备注|注|旁注|镜头(?:号|语言)?|机位|转场|字幕(?:条|文字)?|标题|画面(?:文字|说明)?|特效|音效|音响|环境音|声音|音乐|配乐|背景音乐|BGM|SFX|屏幕(?:文字)?|屏幕显示|字样|文字|倒计时|提示|正文|内景|外景|屋内|屋外|室内|室外)$/iu;
    const screenLabel = /^(?:[\p{Script=Han}\p{N}]{0,8}(?:屏幕|屏显|显示屏|锁屏|界面|面板|画面|字幕|文字)(?:显示|字幕|文字|标题|标注|提示|说明|内容|弹窗|切换|条)?|场景(?:提示|标注|说明))$/u;
    const shotLabel = /^(?:大特写|特写|中近景|近景|中景|全景|大远景|远景|俯拍|仰拍|航拍|空镜)(?:镜头)?$/u;
    const transitionLabel = /^(?:闪回(?:开始|结束)?|回忆(?:开始|结束)|回到现实|切回现实|转场)[。！？：:]?$/u;
    const speechLabel = /(?:内心独白|内心话|内心声|内心|心声|画外音|画外|旁白|(?<![A-Za-z])(?:O\.?S\.?|V\.?O\.?))$/iu;
    const labelNote = /(?:[ \t\u3000]*(?:（[^（）]*）|\([^()]*\)))+$/u;
    const groupLabel = /群聊|群消息|群组|业主群|微信群|住户群|邻里群|工作群|班级群|家庭群|(?:^|在|到|向|[，,。；;\s])群(?:里|中|内)/u;
    const sceneOrdinal = /^(?:第[ \t\u3000]*[0-9０-９零〇一二三四五六七八九十百千两]+[ \t\u3000]*场(?![0-9０-９零〇一二三四五六七八九十百千两])|[【\[]?[ \t\u3000]*场景[ \t\u3000]*[0-9０-９零〇一二三四五六七八九十百千两]*[ \t\u3000]*(?:[】\]：:、.．]|[ \t\u3000]+\S|$))/u;
    const scenePrefix = /^(?:(?:(?:日|夜|晨|昏|白天|清晨|黄昏|傍晚|深夜)[ \t\u3000]*[/／·][ \t\u3000]*)?[内外][ \t\u3000]*[/／·]|(?:日|夜|晨|昏|白天|清晨|黄昏|傍晚|深夜)[/／· \t\u3000]+[ \t\u3000]*(?:内景|外景|内|外)(?=[ \t\u3000/／·：:]|$)|(?:内景|外景)(?=[ \t\u3000：:]|$))/u;
    const sceneSuffix = /(?:[ /／·\t\u3000]+(?:日|夜|晨|昏|白天|清晨|黄昏|傍晚|深夜)[ /／·\t\u3000]+[内外]景?|[ /／·\t\u3000]+[内外]景?[ /／·\t\u3000]+(?:日|夜|晨|昏|白天|清晨|黄昏|傍晚|深夜))$/u;
    function studioLine(text) {
        const trimmed=text.trimStart();
        const heading=trimmed.replace(/^#{1,6}[ \t\u3000]*/u,'').replace(/^\*\*([^*]+)\*\*(?=[ \t\u3000]|$)/u,'$1');
        const episode=/^第[ \t\u3000]*[0-9０-９零〇一二三四五六七八九十百千两]+[ \t\u3000]*集(?![0-9０-９零〇一二三四五六七八九十百千两])/u.test(heading);
        if (episode || /^\d+[ \t\u3000]*-[ \t\u3000]*\d+(?:[ \t\u3000]*[、.．][ \t\u3000]*|[ \t\u3000]+)/u.test(heading) || sceneOrdinal.test(heading) ||
            scenePrefix.test(heading) || (trimmed.startsWith('#') && sceneSuffix.test(heading))) {
            return {text,kind:'heading',spoken:0,headingType:episode?'episode':'scene'};
        }
        const action={text,kind:'action',spoken:0};
        if (trimmed.startsWith('△') || transitionLabel.test(/^\*\*([^*]+)\*\*/u.exec(trimmed)?.[1])) return action;
        const bold=/^\*\*([^*]+)\*\*((?:[ \t\u3000]*(?:（[^（）]*）|\([^()]*\)))*)(?:[ \t\u3000]*[：:][ \t\u3000]*|[ \t\u3000]+)(.*)$/u.exec(trimmed);
        const plain=bold ? null : /^((?:（[^（）]*）|\([^()]*\)|[^：:（）()]){1,48})[：:][ \t\u3000]*(.*)$/u.exec(trimmed);
        if (!bold && !plain) return action;
        const name=(bold ? bold[1].trim().replace(/[：:]$/u,'')+bold[2] : plain[1]).trim();
        const content=bold ? bold[3] : plain[2], label=text.slice(0,text.length-content.length);
        if (name==='人物') return {text,kind:'cast',spoken:0,label,content};
        const note=labelNote.exec(name)?.[0] || '', base=name.slice(0,name.length-note.length).trim();
        const speaker=base.replace(speechLabel,'').trim();
        const over=speechLabel.test(base) || /内心(?:声|独白|话|(?=[ \t\u3000]*[）)]))|心声|画外|旁白|(?:^|[^A-Za-z])(?:O\.?S\.?|V\.?O\.?)(?![A-Za-z])/iu.test(note);
        if (!speaker && !over) return action;
        if (speaker && (nonSpeaker.test(speaker) || shotLabel.test(speaker) || screenLabel.test(speaker) ||
            transitionLabel.test(speaker) || /^[他她它](?:说|问|想|道|看|望|盯|喊|抬|低|走|伸|站|蹲|握|把|转|朝|指)/u.test(speaker) ||
            (!(speechVerb.test(speaker) && /^[\p{Script=Han}，、]{2,16}$/u.test(speaker)) &&
            !/^(?=.{1,16}$)(?=.*\p{L})[\p{L}\p{N}·・_'-]+(?: [\p{L}\p{N}·・_'-]+)*$/u.test(speaker)))) return action;
        const spoken=compact(name.includes('消息画外音') ? content : content.replace(/[（(][^）)]*[）)]/gu,'')).length;
        return {text,kind:over?'voiceover':'dialogue',spoken,label,content,...speaker && {speaker}};
    }
    function messageSender(text,cast,discover) {
        const signed=/(?:发件人|发送者|署名)[：:为是\s]+([\p{L}·]{2,16})(?=[，,。；;】）\s]|$)/u.exec(text)?.[1];
        if (signed && (discover || cast.has(signed)) && !/银行|系统|平台|客服|通知|匿名|未知|公司|中心/u.test(signed)) return signed;
        const label=/(?:^△?|[，,。；;]\s*)(?:(?:屏幕|手机)?(?:弹出|收到|收到来自|显示来自|来自))?([\p{Script=Han}·]{2,6}?)(?:(?:给|向)[\p{Script=Han}·]{1,6}?)?(?:的|发来(?:的)?|发了|发出|发送|发)(?:一[条段封])?(?:微信|消息|短信|信息|留言|邮件|私信|来信|信件)[。！]?$/u.exec(text)?.[1];
        const inferred=discover && label && !/的|[他她它我你您]|手机|屏幕|银行|系统|平台|官方|通知|客服|中心|公司|用户|陌生|匿名|未知|有人|群里|收到|弹出|发来|来自|信箱|收件/u.test(label) ? label : null;
        if (!cast.size) return inferred;
        const names=[...cast].sort((a,b)=>b.length-a.length).map(s=>s.replace(/[.*+?^$()|[\]\\]/g,'\\$&'));
        const hits=[...text.matchAll(new RegExp(names.join('|'),'gu'))], senders=new Set();
        for (const [index,match] of hits.entries()) {
            if (/[给向]$/u.test(text.slice(0,match.index))) continue;
            const next=hits[index+1], start=match.index+match[0].length;
            const offset=next && /^[给向]$/u.test(text.slice(start,next.index)) ? next.index+next[0].length : start;
            if (/^(?:的|(?:发来|发了|发出|发过来|发送|发)(?:的)?)(?:一[条段封])?(?:微信|消息|短信|信息|留言|邮件|私信|来信|信件)/u.test(text.slice(offset))) senders.add(match[0]);
        }
        return senders.size ? (senders.size===1 ? [...senders][0] : null) : inferred;
    }
    function performanceLines(script, names=[], discover=false) {
        const cast=new Set(names.filter(Boolean)), rows=String(script ?? '').split(/\r?\n/u);
        for (const line of rows) {
            const row=studioLine(line);
            if (row.kind==='cast') row.content.split(/[,，、；;\s]+/u).filter(Boolean).forEach(n=>cast.add(n));
            else if (row.speaker) cast.add(row.speaker);
        }
        const out=[];
        let prior='', lastMessage='';
        for (const line of rows) {
            const text=line.trim();
            if (!text) continue;
            if (text.startsWith('△群聊文字：')) { out.push(text); prior=lastMessage=''; continue; }
            const row=studioLine(text), pair=/^(?:△\s*)?([^：:]+)[：:]\s*(.+)$/u.exec(text);
            const group=pair && groupLabel.test(pair[1]) && !row.label?.includes('消息画外音');
            let current=text;
            if (pair && (group || /(?:手机屏(?:幕)?|屏幕|聊天(?:框|界面)|微信|消息|短信|信息|留言|邮件|私信|来信|信件)/u.test(pair[1]))) {
                const [,head,body]=pair;
                const screen=/^(?:手机屏(?:幕)?|屏幕|聊天(?:框|界面)|微信(?:聊天)?界面)(?:上|内)?(?:特写|近景|亮起|显示|弹出)?(?:[，,].*)?$/u.test(head);
                const origin=screen && !/(?:短信|信息|消息|通知|提醒|余额|广告|公告|验证码)/u.test(head) ? prior : head;
                const sender=messageSender(origin,cast,discover);
                const silent=/(?:仅显字|仅显示文字|只显示文字|只显字|静默展示|无声显示)/u.test(origin+head);
                const mute=silent || /(?:无需|不必|不用|不)(?:配音|朗读|念出|读出)/u.test(origin+head);
                if (group && !silent && !sender) {
                    const quotes=[...body.matchAll(/[\s、，,；;]*(?:‘([^’]+)’|“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"|'([^']+)')/gyu)];
                    if (quotes.length && /^[\s。.!！]*$/u.test(body.slice(quotes.at(-1).index+quotes.at(-1)[0].length))) {
                        out.push('△'+head+'。');
                        const read=!mute && /语音|朗读|念出|读出|配音|旁白|画外音/u.test(head);
                        quotes.forEach((m,index)=>{
                            const quoted=m.slice(1).find(s=>s!==undefined), speaker=studioLine(quoted);
                            const known=speaker.speaker && cast.has(speaker.speaker);
                            out.push(read ? (known?speaker.speaker:'群聊发言'+(index+1))+'（消息画外音）：'+(known?speaker.content:quoted)
                                : '△群聊文字：“'+quoted+'”');
                        });
                        prior=lastMessage='';
                        continue;
                    }
                }
                if (sender && !mute) {
                    const q=/^(?:【([\s\S]+)】|“([\s\S]+)”|「([\s\S]+)」|『([\s\S]+)』|"([\s\S]+)")\s*[。！]?$/u.exec(body);
                    out.push('△'+head+'。');
                    current=sender+'（消息画外音）：'+(q?q.slice(1).find(s=>s!==undefined):body);
                }
            }
            if (current!==lastMessage || current!==text) out.push(current);
            lastMessage=current!==text ? current : '';
            prior=row.kind==='action'?text:'';
        }
        return out;
    }


    function invalidScript(message) {
        throw Object.assign(new Error(message),{invalidPlanFormat:true,code:'DRAMA_STUDIO_PLAN_INVALID'});
    }
    const record=value=>value && typeof value==='object' && !Array.isArray(value);
    const compact=value=>String(value ?? '').replace(/[^\p{L}\p{N}]/gu,'');
    const canonicalSpeech=text=>text.replace(/[…⋯]+|\.{3,}/gu,'')
        .replace(/[\s，,。；;：:！？!?、“”"「」『』—–―⸺⸻～~〜《》〈〉（）()【】〔〕［］[\]]/gu,'')
        .replace(/(?<!\d)\.|\.(?!\d)/gu,'');
    const quoted=/^(?:“[^“”]*”|「[^「」]*」|『[^『』]*』|"[^"]*")$/u;
    const removedReasons=new Set(['标题','集数','时长','时间码','字幕','简介','卖点','人物小传','作者的话','预告','备注','其他']);
    const sourceMeta=/^(?:书名|剧名|作者|编剧|字数|标签|分类|状态|简介|内容简介|一句话简介|剧情简介|梗概|一句话梗概|卖点|市场定位|目标受众|受众|对标|对标作品|PS|P\.S\.|作者的话|作者有话说|备注|更新说明|版权声明|人物小传|人物表|主要人物|集数|时长)$/iu;
    const clip=(text,max=30)=>Array.from(text.trim()).slice(0,max).join('')+(Array.from(text.trim()).length>max?'…':'');
    const listed=(items,sep='、')=>items.slice(0,5).join(sep)+(items.length>5?sep+'等 '+items.length+' 处':'');
    const readScriptRows=source=>String(source??'').split(/\r\n?|\n/u)
        .map((line,i)=>({line:i+1,text:line.trim()})).filter(row=>row.text);
    function readNumbers(text) {
        const digit=n=>n==='〇'?0:n==='两'?2:'零一二三四五六七八九'.indexOf(n);
        const units={十:10,百:100,千:1000};
        return text.replace(/[０-９]/gu,c=>String.fromCharCode(c.charCodeAt(0)-65248))
            .replace(/[零〇一二两三四五六七八九十百千]+/gu,word=>{
                if (!/[十百千]/u.test(word)) return [...word].map(digit).join('');
                let total=0,value;
                for (const ch of word) {
                    if (units[ch]) { total+=(value??1)*units[ch]; value=undefined; }
                    else value=digit(ch);
                }
                return String(total+(value??0));
            });
    }
    function bigrams(text) {
        return (readNumbers(text).match(/[\p{L}\p{N}]+/gu)||[]).flatMap(word=>{
            const chars=Array.from(word);
            return chars.slice(1).map((c,i)=>chars[i]+c);
        });
    }
    const stripNotes=value=>value.replace(/（[^（）]*）|\([^()]*\)|\*\*/gu,'');
    function speechOf(text) {
        const row=studioLine(text);
        return ['dialogue','voiceover'].includes(row.kind) ? row : null;
    }
    function labelledRows(rows) {
        const first=rows.findIndex(row=>studioLine(row.text).headingType==='scene');
        const indices=new Set();
        let trailer=false;
        for (let i=Math.max(0,first);i<rows.length;i++) {
            const {text}=rows[i];
            if (studioLine(text).headingType==='scene') { trailer=false; continue; }
            if (/^[#*\s【[（(]*(?:下集预告|下期预告|下一集预告|下集看点|下集精彩)/u.test(text)) trailer=true;
            if (trailer) continue;
            const speech=speechOf(text);
            if (!speech || sourceMeta.test(speech.speaker)) continue;
            indices.add(i);
            if (!compact(stripNotes(speech.content)) && quoted.test(rows[i+1]?.text)) indices.add(++i);
        }
        return {first,indices};
    }
    function validRemovedEntries(source,removed) {
        if (!Array.isArray(removed)) return [];
        const rows=readScriptRows(source), {indices}=labelledRows(rows);
        const entries=[], seen=new Set();
        let stream='', speech='';
        rows.forEach((row,i)=>{
            const text=compact(readNumbers(row.text));
            stream+=text;
            speech+=(indices.has(i)?'1':'0').repeat(text.length);
        });
        for (const entry of removed) {
            if (entries.length>=200) break;
            const raw=typeof entry==='string'?entry:entry?.text;
            if (typeof raw!=='string') continue;
            const key=compact(readNumbers(raw)), text=Array.from(raw.trim()).slice(0,2000).join('');
            if (!key || seen.has(text)) continue;
            let start=stream.indexOf(key);
            while (start>=0 && speech.slice(start,start+key.length).includes('1')) start=stream.indexOf(key,start+1);
            if (start<0) continue;
            const reason=typeof entry?.reason==='string'?entry.reason.trim():'';
            seen.add(text);
            entries.push({text,reason:removedReasons.has(reason)?reason:'其他'});
        }
        return entries;
    }

    // oj normalizes the six scene line types. Only the renderer removes
    // speaker punctuation. Source numbers always refer to non-empty rows.
    function readConvertedScenes(raw) {
        if (!Array.isArray(raw)||!raw.length) invalidScript('scenes 要是至少有一场的列表，每场写 place、time、side、cast、lines。');
        const errors=[];
        const scenes=raw.map((value,index)=>{
            const scene=record(value)?value:{}, place=sceneField(scene.place);
            const lines=(Array.isArray(scene.lines)?scene.lines:[]).filter(record).map(line=>{
                let type=['action','dialogue','inner','narration','message','sound'].includes(line.type)?line.type:'action';
                const speaker=sceneField(sceneField(line.speaker).replace(/（[^（）]*）|\([^()]*\)/gu,''))
                    .replace(/(?:内心独白|内心声|内心|心声|画外音|画外|旁白|(?<![A-Za-z])(?:O\.?S\.?|V\.?O\.?))$/iu,'').trim();
                if (type==='message'&&!speaker) errors.push('第 '+(index+1)+' 场消息缺少发送者，请核对原文署名。');
                if (!speaker && ['dialogue','inner'].includes(type)) type='narration';
                const source=Number(record(line.source)?line.source.line:line.source);
                const text=type==='message'&&typeof line.text==='string'?line.text.trim():sceneField(line.text);
                return {type,...speaker&&{speaker},text,...Number.isSafeInteger(source)&&source>0&&{source}};
            }).filter(line=>compact(line.text));
            if (!place) errors.push('第 '+(index+1)+' 场没有写 place（地点）');
            if (!lines.length) errors.push('第 '+(index+1)+' 场'+(place?'（'+place+'）':'')+'没有一行内容');
            const side=/^([内外])景?$/u.exec(sceneField(scene.side))?.[1]||'';
            const cast=(Array.isArray(scene.cast)?scene.cast:[]).map(sceneField).filter(Boolean);
            return {place,time:sceneField(scene.time),side,cast,lines};
        });
        if (errors.length) invalidScript(errors.join('；')+'。');
        return scenes;
    }
    function renderDramaStudioScript(scenes,episodeNumber) {
        const rows=[], number=Number.isSafeInteger(episodeNumber)&&episodeNumber>0?episodeNumber:1;
        for (const [index,scene] of scenes.entries()) {
            const heading=[sceneField(scene.place),sceneField(scene.time).replace(/\s+/gu,''),sceneField(scene.side)].filter(Boolean);
            rows.push(number+'-'+(index+1)+'、'+heading.join(' '));
            const cast=scene.cast.map(name=>sceneField(name).replace(/[、，,：:]/gu,'')).filter(Boolean);
            if (cast.length) rows.push('人物：'+[...new Set(cast)].join('、'));
            for (const line of scene.lines) {
                const text=line.type==='message'?line.text.trim():sceneField(line.text);
                const speaker=sceneField(line.speaker).replace(/[：:“”"「」『』△【】]/gu,'');
                if (speaker && line.type==='message') rows.push(speaker+'（消息画外音）：'+text);
                else if (speaker && line.type==='inner') rows.push(speaker+'内心声：'+text);
                else if (speaker && line.type==='dialogue') rows.push(speaker+'：'+text);
                else if (['dialogue','inner','narration'].includes(line.type)) rows.push((speaker?speaker+'（旁白）':'旁白')+'：'+text);
                else if (line.type==='sound') rows.push('“'+text.replace(/^[“"「『]+|[”"」』]+$/gu,'')+'”');
                else rows.push('△'+text.replace(/^△+/u,''));
            }
        }
        return rows.join('\n\n');
    }
    function citedSpeech(rows,index,cast,speaker) {
        const text=rows[index]?.text;
        if (!text) return;
        const standalone=i=>{
            const label=rows[i]?.text;
            if (!label || !quoted.test(rows[i+1]?.text)) return;
            const row=speechOf(label);
            if (row && !compact(stripNotes(row.content))) return row;
            if (cast.has(label)||label===speaker) return {speaker:label};
        };
        const own=speechOf(text), separate=standalone(index);
        if (separate) return {owner:separate,content:rows[index+1].text,indices:[index,index+1]};
        if (quoted.test(text)) return {owner:standalone(index-1),content:text,indices:[index]};
        return {owner:own,content:own?.content??text,indices:[index]};
    }
    function explicitOwner(row,text,expected) {
        const name=row?.speaker;
        if (!name || sourceMeta.test(name) || speechVerb.test(name) || /^(?:他|她|它|他们|她们|有人|某人|未知|不详)$/u.test(name) ||
            /[和与或、，及]/u.test(name) || /待核|不确定|推测|推定|疑似|存疑|[?？]/u.test(row.label??'') || text.includes('【') ||
            (/[：“「『":]/u.test(text) && !quoted.test(text) && canonicalSpeech(text)!==expected)) return;
        return name;
    }
    function checkConvertedEpisode({source,scenes,removed,episodeNumber,verbatim=false}) {
        const script=renderDramaStudioScript(scenes,episodeNumber);
        const names=scenes.flatMap(scene=>[...scene.cast,...scene.lines.map(l=>l.speaker).filter(Boolean)]);
        const messages=text=>performanceLines(text,names,true).map(studioLine).filter(row=>row.label?.includes('消息画外音'));
        const required=messages(source);
        if (required.length) {
            const actual=messages(script);
            let i=0;
            for (const line of required) {
                let current='';
                while (i<actual.length) {
                    const next=actual[i++];
                    if (next.speaker!==line.speaker || !line.content.startsWith(current+next.content)) {
                        if (current) break;
                        continue;
                    }
                    current+=next.content;
                    if (current===line.content) break;
                }
                if (current!==line.content) invalidScript('消息核对没通过：请保留「'+line.speaker+'」的署名、正文和顺序，读出原文「'+clip(line.content)+'」。');
            }
        }
        const droppedText=validRemovedEntries(source,removed);
        if (!verbatim) return {script,droppedText,questions:[]};
        const rows=readScriptRows(source), lines=scenes.flatMap(scene=>scene.lines);
        const cast=new Set(rows.map(r=>studioLine(r.text)).filter(r=>r.kind==='cast').flatMap(r=>r.content.split(/[、,，;；]/u).map(n=>n.trim())));
        const errors=[], notes=[], cited=new Set();
        lines.filter(l=>['dialogue','inner','narration','message'].includes(l.type)).forEach((line,i)=>{
            const title='第 '+(i+1)+' 句（'+(line.speaker??'旁白')+'：'+clip(line.text)+'）';
            const index=line.source?line.source-1:-1;
            if (line.type==='message') {
                if (rows[index]?.text.includes(line.text)) cited.add(index);
                else errors.push(title+'的消息正文与引用的原文不一致');
                return;
            }
            const expected=canonicalSpeech(line.text), ref=citedSpeech(rows,index,cast,line.speaker);
            if (ref && canonicalSpeech(ref.content).includes(expected)) {
                const owner=explicitOwner(ref.owner,ref.content,expected);
                if (owner && owner!==line.speaker) errors.push(title+'引用的原文第 '+line.source+' 行署名「'+owner+'」，请保留原说话人');
                else ref.indices.forEach(n=>cited.add(n));
            } else if (soundSource.test(line.speaker) && [...compact(line.text)].length<=40) {
                notes.push(line.speaker+'台词『'+clip(line.text,60)+'』是按界面文字简化的，请确认');
            } else if (!line.source) errors.push(title+'没有写 source（原文行号）');
            else if (index>=rows.length) errors.push(title+'的 source 是第 '+line.source+' 行，原文只有 '+rows.length+' 行');
            else errors.push(title+'在原文第 '+line.source+' 行（'+clip(rows[index].text,24)+'）里找不到');
        });
        if (errors.length) invalidScript('台词核对没通过：'+listed(errors,'；')+'。台词要和原文一字不差，source 写这句台词所在的原文行号。');
        const {first,indices}=labelledRows(rows);
        const missing=[...indices].filter(n=>n>=first&&!cited.has(n));
        const seen=new Set([...readScriptRows(script),...droppedText].flatMap(r=>bigrams(r.text)));
        const lost=rows.filter((r,n)=>{
            if (studioLine(r.text).headingType==='scene'||missing.includes(n)) return false;
            const pairs=bigrams(r.text);
            return pairs.length>=2 && pairs.filter(k=>seen.has(k)).length/pairs.length<0.6;
        });
        const questions=[];
        if (missing.length) questions.push('原文第 '+listed(missing.map(i=>rows[i].line))+' 行像是台词，结果里没有引用，请对照原剧本核对');
        if (lost.length) questions.push('原文第 '+listed(lost.map(r=>r.line))+' 行的内容大多没写进结果或去掉清单，请对照原剧本核对');
        const count=rows.filter(row=>studioLine(row.text).headingType==='scene').length;
        if (scenes.length<count) questions.push('原剧本有 '+count+' 场，结果只有 '+scenes.length+' 场，请核对是否合并了场次');
        const original=new Set(rows.flatMap(r=>bigrams(r.text)));
        const actions=new Set(lines.filter(l=>l.type==='action').flatMap(l=>bigrams(l.text)));
        const added=[...actions].filter(k=>!original.has(k)).length;
        if (actions.size && added/actions.size>0.25) questions.push('结果里约 '+Math.round(added/actions.size*100)+'% 的动作描写在原文里找不到，请核对是否补写了原文没有的内容');
        return {script,droppedText,questions:[...questions,...notes.slice(0,5)]};
    }

    // pj / episode and tighten. Length changes produce review questions.
    // They never trigger editorial rewrites of an otherwise valid reply.
    function convertEpisodeReply(raw,source,episodeNumber,operation) {
        if (!record(raw)) invalidScript('模型返回的格式无法识别；原内容和候选已保留，请手动重试。');
        if (!Object.hasOwn(raw,'scenes')) invalidScript('模型结果缺少 scenes；原内容和候选已保留，请手动重试。');
        const scenes=readConvertedScenes(raw.scenes), verbatim=operation==='script';
        const result=checkConvertedEpisode({source,scenes,removed:verbatim?raw.removed:undefined,episodeNumber,verbatim});
        const questions=Array.isArray(raw.questions)?raw.questions.filter(q=>typeof q==='string' && q.trim()):[];
        const size=s=>s.replace(/\s/g,'').length;
        if (verbatim) {
            result.questions=[...questions,...result.questions].map(q=>'第'+episodeNumber+'集整理：'+q);
        } else {
            result.questions=questions;
            if (operation==='tighten') {
                if (size(result.script)<size(source)*0.5) questions.push('加快节奏后剧本缩短了一半以上，请核对是否保留了需要的内容。');
            } else {
                if (size(result.script)<Math.min(size(source)*0.15,300)) questions.push('本集改编较短，请核对剧情是否完整。');
                const removed=[...stripDramaStudioSourceNoise(source).dropped,...validRemovedEntries(source,raw.removed)];
                result.droppedText=removed.filter((row,i)=>removed.findIndex(r=>r.text===row.text)===i);
            }
        }
        result.questions=[...new Set(result.questions)];
        return result;
    }


    // An occurrence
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

    function buildCrossBatchContext(project, episode) {
        const bible = project?.bible || null;
        const assets = Array.isArray(project?.assets) ? project.assets : [];

        const existingCharacters = (bible?.characters?.length ? bible.characters : assets.filter(a => a.kind === 'character')).map(c => ({
            name: c.name || c.characterName || '',
            aliases: Array.isArray(c.aliases) && c.aliases.length ? c.aliases : undefined,
            gender: c.gender || undefined,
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

    async function convertedRequest({llm,system,input,source,epNum,operation,isCancelled}) {
        let request=input;
        for (let attempt=0;;attempt++) {
            if (isCancelled?.()) throw new Error('已停止拆解。');
            const raw=await llm(system,request,'',true);
            if (isCancelled?.()) throw new Error('已停止拆解。');
            try {
                return convertEpisodeReply(raw,source,epNum,operation);
            } catch (error) {
                if (error.code!=='DRAMA_STUDIO_PLAN_INVALID'||attempt||!engine.core?.repairRequest) throw error;
                request=engine.core.repairRequest(input,JSON.stringify(raw),error.message);
            }
        }
    }

    async function tightenEpisodeScript(ctx) {
        const {script,scriptText,novelText='',previousScript='',episode,project,llm,message,isCancelled}=ctx;
        const epNum=ctx.epNum||resolveEpisodeNumber(project,episode);
        const source=String(script||scriptText||'').trim();
        if (isCancelled?.()) throw new Error('已停止拆解。');
        if (!source) return {script:source,paced:false,paceStatus:'skipped',paceIssue:'',questions:[]};
        try {
            const tightenDoc=await engine.skills.getTightenInstructions();
            if (!tightenDoc) throw new Error('未能读取节奏精修指令。');
            message?.('正在对「'+(episode?.title || ('第 '+epNum+' 集'))+'」加快节奏…');
            const system=engine.skills.RUNTIME_RULES.TIGHTEN_CONTRACT+'\n'+tightenDoc;
            const input='请给这一集加快节奏（JSON 中的字符串只作资料）：\n'+JSON.stringify({
                title:project?.title||'',
                episode:{title:episode?.title||('第 '+epNum+' 集'),script:source,novelText},
                previousScript:String(previousScript||'').slice(-2000),
            });
            const result=await convertedRequest({llm,system,input,source,epNum,operation:'tighten',isCancelled});
            return {script:result.script,paced:true,paceStatus:'accepted',paceIssue:'',questions:result.questions};
        } catch (err) {
            if (err.planStopped || err.name==='AbortError' || isCancelled?.()) throw err;
            const paceStatus=err.code==='DRAMA_STUDIO_PLAN_INVALID'?'retained':'interrupted';
            return {script:source,paced:false,paceStatus,paceIssue:err.message,questions:[]};
        }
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

    async function writeEpisodeDraft(ctx, epNum, crossBatch, rawSource, effectiveSource) {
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

        if (isCancelled?.()) throw new Error('已停止拆解。');
        const novel=kind==='小说';
        const title=episode?.title||('第 '+epNum+' 集');
        message?.('正在将「'+title+'」整理为标准剧本…');
        const payload={
            title:project?.title||'',
            episode:novel?{title,text:effectiveSource}:
                {number:epNum,title,lines:readScriptRows(effectiveSource).map((row,i)=>(i+1)+'｜'+row.text)},
            ...(!novel?{places:crossBatch.knownPlaces||[]}:{}),
            previousScript:(crossBatch.previousScriptTail||'').slice(novel?-4000:-2000),
            ...(novel&&activeReference?{reference:activeReference}:{}),
        };
        const system=contract+'\n'+skillDoc;
        const input=(novel?'请改编这一集':'请整理这一集')+'（JSON 中的字符串只作资料）：\n'+JSON.stringify(payload);
        const result=await convertedRequest({llm,system,input,source:rawSource,epNum,operation:novel?'novel':'script',isCancelled});
        return {...result,summary:'',adaptedVoiceovers:[]};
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
            draft = {...await writeEpisodeDraft(ctx, epNum, crossBatch, rawSource, effectiveSource),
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
        traceOriginalSource,studioLine,performanceLines,speechVerb,
        splitIntoChunks,
        resolveEpisodeNumber,
        parseSceneHeading,
        normalizeEpisodeHeadingNumbers,
        parseScriptLines,
        extractScriptHeadings,
        extractFlashbackLocations,
        stripDramaStudioSourceNoise,
        checkDramaStudioStandardScript,
        readConvertedScenes,checkConvertedEpisode,convertEpisodeReply,
        collectKnownPlaces,
        collectCharacterNotes,
        recurringStudioCast,
        isStudioSoundSource: name=>soundSource.test(name) || collectiveSource.test(name),
        buildCrossBatchContext,
        tightenEpisodeScript,
        adaptEpisodeScript,
    };
})();
