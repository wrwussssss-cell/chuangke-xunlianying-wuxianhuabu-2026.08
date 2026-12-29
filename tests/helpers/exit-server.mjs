// Read only the pinned server's pure projection functions. Never load the app or its network entry point.
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

export function loadServer(s) {
    assert.equal(createHash('sha256').update(s).digest('hex'),
        'e848fdd1127a2d62692c2aa24b9e6f7fb636b13c97539d692c6e98ee5d4abf13', '3.0.9 服务端基线发生变化');
    const ctx=vm.createContext({s:x=>x,Buffer,console}),run=x=>vm.runInContext(x,ctx,{timeout:3000});
    function func(k){let sx=s.indexOf("function "+k+"(");if (sx<0) throw k;const ex=s.indexOf("}s("+k+",",sx);if(ex<0)throw k;return s.slice(sx,ex+1)}
    for(let [nm,fn,a] of [["br","yd","zH"],["ge","Hl","hj"],["nt","_l","oH"],["Ms","Ed","sj"],["Nn","Id","$H"]])run(func(a)+func(fn)+";var "+nm+"="+fn+";")

    function range(st,en,from=0) {const i=s.indexOf(st,from),j=s.indexOf(en,i); if (i<0||j<0) throw st; return s.slice(i,j)}
    function fns(...names) {for(let n of names)run((n[0]==='+'?'async '+func(n.slice(1)):func(n)))}
    function plain(n) {return range('function '+n+'(','}function ' )+'}'}
    run('var Dr=15,Qw=5.5,Bw=4,IL=Object.freeze(["relay","gpt-image-2.6","rh-cn","rh-ai","chenyu"]),EL="legacy-chenyu";')
    for(let n of ['Lo','Wa','vte','Fte','vr','hu','ZU'])run(plain(n))
    run('var '+range('$U=s((e,t)=>!!e?.settings',';s(',1842790))
    run(range('var ge=Hl','function is('))
    run(range('var qbe=br','function $be('))
    run(range('var cj=Ms',',qU='))
    run(range('var JU=Object.freeze',',uIt='))
    run(range('var Nn=Id','function Id(e,t)'))
    run(range('var tWe=','function fWe('))
    run(range('var CEt=','function UEt('))
    run(range('var IEt=ge','function zCe(')); run(range('var Zbe=s(','function Xbe(')); fns('eCe','VU','rM','lE','yEt','jCe','pWe','fWe','Aj','xj','SCe');

    run(plain('qV')+plain('ed')+';var _t=ed;');run(plain('TV')+plain('Tc'));run(plain('BV')+plain('$u')+';var gn=$u;');
    function add(...names){for(const n of names)run(plain(n).split('}var ')[0]+(plain(n).includes('}var ')?'}':''))}
    add('iL','s7e','gte','Nw','yte','a7e','c7e','Io','vw','l7e','Ete','d7e','hr','mu','pk','Ek','Tte','gL','Rx','Qi','Qye','fb','XV','tB','kl','nB','Dye','lAt');
    run('var '+range('Nr="[ ',';s(iL',497600)+';var '+range('sL="(?:',';s(dk',498550)+';var '+range('u7e=/',';s(Ete',499550));
    run('var '+range('Ept=/',';s(Tc',1681519)+';var '+range('Pye=[',';s(Dye',1696500)+';var '+range('jV=Object',';s(U0',1695980)+';var '+range('Yye=/',';s(lAt',1779200)+';var '+range('gi=s(',';s(JV',1778000)+';var '+range('XQ=_t',',Vpt=',1777500));
    run('var '+range('gWe=800',';function xWe',3055500));fns('xWe','_Et','FEt','ICe','XCe');

    const y=func('yWe');
    run('var projectCamera=(fe,ft,C,h)=>{let A=ge;return '+y.slice(y.indexOf('gt=fe[')+3,y.indexOf(',wt=await Te'))+'}');
    add('AAt','zA','fAt','eIe','DV','tG','uAt','Xye','Zye','eG');
    run('var '+range('Ipt=/',';s(zA',1671900)+';var '+range('M0=s(e=>Os',';s(Zye',1779600)+';var '+range('dAt=/',';s(fAt',1779600)+';var Os=zA,pAt=XCe;');
    run('var '+range('GIt=s(',';function UCe',2889500)+';var '+range('zr=s(',';function is',2882700));
    fns('UCe','PCe','MCe');
    ctx.xn=(message,code='DRAMA_STUDIO_PROMPT_INVALID')=>{throw Object.assign(new Error(message),{code})}
    ctx.An=ctx.Gl=message=>ctx.xn(message,'DRAMA_STUDIO_PLAN_INVALID');

    add('kx','JV','P0','KV','mb','Ypt','gb','YV','Kye','$pt','ZQ','ZV','oh','Lte','HV','FV','Xu','$i');
    run('var '+range('Vpt=/',';s(KV',1777500)+';var '+range('Zpt=s(',';s(ZQ',1778500)+';var '+range('Xi=Xu,',';s(FV',1692700)+';var '+range('SV="DRAMA_STUDIO_',';s($i',1587500)+';var '+range('_f=gn',',Ne=',1671300));
    ctx.ce=class extends Error{constructor(m,code){super(m);this.code=code}};ctx.structuredClone=structuredClone;
    fns('TCe','BCe');

    fns('pj','BC','MC','YIt','QCe','ZCe','vCe','is','vC','_It');
    run('var '+range('qU=s(',',cp=s(',2873900)+';var '+range('$Ce=s(',';function ZCe',2887350)+';var '+range('zye=s(',',Kpt=',1778200)+';var '+range('cb=s(',';s(HQ',1671900)+';');
    add('tIe');
    run('var '+range('DCe=s(',';function MC',3030500));fns('qIt');add('mt');
    fns('$be','Xbe','tCe')
    add('_te','dk','pc','Jye','w7e','xk','qye','xb');
    run('var '+range('mL=Object.freeze',';s(w7e',516900)+';var '+range('$V=s(e=>_t',',Yye=',1779000)+';var '+range('Kpt=_f',';s(Jye',1778000)+';var '+range('Jpt=_t',',gi=',1778000));
    return {ctx,run,range,func,fns,plain,add};
}
