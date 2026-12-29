// Local syntax fixtures only. Real responses go straight into exit-plan.mjs.
export function sceneReply(text, offset=0) {
    const scenes=[];
    const rows=text.trim().split(/\n+/u).map(s=>s.trim()).filter(Boolean);
    for (const [i,row] of rows.entries()) {
        const match=/^\d+-\d+、(\S+)(?: (\S+))?(?: ([内外]))?$/u.exec(row);
        if (match) {
            scenes.push({place:match[1],time:match[2]||'',side:match[3]||'',cast:[],lines:[]});
            continue;
        }
        const scene=scenes.at(-1);
        if (!scene) throw new Error('Fixture lacks scene heading: '+row);
        if (row.startsWith('人物：')) {
            scene.cast=row.slice(3).split('、').filter(Boolean);
            continue;
        }
        const colon=row.indexOf('：');
        if (row.startsWith('△')||colon<0) {
            scene.lines.push({type:'action',text:row.replace(/^△/u,'')});
            continue;
        }
        let speaker=row.slice(0,colon),type='dialogue';
        if (/内心声$|（内心）$/u.test(speaker)) type='inner';
        if (/旁白$/u.test(speaker)) type='narration';
        if (/（消息画外音）$/u.test(speaker)) type='message';
        speaker=speaker.replace(/内心声$|旁白$|（内心）$|（消息画外音）$/u,'');
        scene.lines.push({type,speaker,text:row.slice(colon+1),source:i+1+offset});
    }
    return {scenes};
}
export function printed(text,episode=1) {
    let i=0;
    return text.trim().split(/\n+/u).map(row=>row.replace(/^\d+-\d+、/u,()=>episode+'-'+(++i)+'、'))
        .join('\n\n').replace(/（内心）：/gu,'内心声：').replace(/（电话中）：/gu,'：');
}
