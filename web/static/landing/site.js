/* #wh-data JSON (server: plans, bundles, trial, signupOpen, lang, sent, err) or window.WH_PLANS (optional, overrides the built-in fallback), shape:
   {plans:[{id:'solo'|'team'|'office'|'agency',name:[ar,en],seats:n,units:n|'unlimited',credits:n,prices:{1?:EGP,6?:EGP,12?:EGP}}],
    bundles:[{credits:n,price:EGP}], trial:{days,units,credits}}
   A period missing from prices is not offered for that plan. An array of plans alone is also accepted. */
(()=>{
'use strict';
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const RM=matchMedia('(prefers-reduced-motion:reduce)').matches;
const ls={get(k){try{return localStorage.getItem(k)}catch(e){return null}},set(k,v){try{localStorage.setItem(k,v)}catch(e){}}};
const DATA=(()=>{try{return JSON.parse(document.getElementById('wh-data').textContent)||{}}catch(e){return{}}})();
let lang=DATA.lang==='en'||DATA.lang==='ar'?DATA.lang:ls.get('wh_lang')==='en'?'en':'ar';
const L=(a,e)=>lang==='ar'?a.replace(/(?<=[٠-٩]) · | · (?=[٠-٩])/g,'، '):e;
const N=n=>Number(n).toLocaleString(lang==='ar'?'ar-EG':'en-US');
const EGP=()=>L('ج.م','EGP');
const CANCEL={};
const ICON={bolt:'<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',pin:'<path d="M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',phone:'<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',user:'<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',mic:'<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',share:'<path d="M12 15V3M7 8l5-5 5 5M5 14v6h14v-6"/>',file:'<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',replay:'<path d="M4 12a8 8 0 1 0 3-6.2M4 4v5h5"/>',copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V4h12"/>',undo:'<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 0 8"/>',wa:'<path d="M4 20l1.5-4A8 8 0 1 1 8 18.5z"/>',check:'<path d="M5 12.5l4.5 4.5L19 7.5"/>',users:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.5a6.5 6.5 0 0 1 3 5.5"/>',home:'<path d="M3 11l9-7 9 7v9H3z"/><path d="M9 20v-6h6v6"/>',spark:'<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',funnel:'<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',building:'<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18zM6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2M10 6h4M10 10h4M10 14h4M10 18h4"/>',calendar:'<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',chart:'<path d="M4 21V10M10 21V4M16 21v-8M3 21h18"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',x:'<path d="M6 6l12 12M18 6 6 18"/>',bed:'<path d="M3 18V7M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="1.5"/>',bath:'<path d="M4 12h16v3a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM6 12V6a2 2 0 0 1 4 0"/>',area:'<path d="M4 4h6M4 4v6M20 20h-6M20 20v-6M4 20 20 4"/>',bell:'<path d="M6 16h12l-1.5-2V10a4.5 4.5 0 0 0-9 0v4z"/><path d="M10 19a2 2 0 0 0 4 0"/>'};
const ic=n=>`<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const setT=(el,s)=>{if('value' in el)el.value=s;else el.textContent=s};
function typeNow(el,s,ms=14){clearInterval(el._t);if(RM){setT(el,s);return}let i=0;el._t=setInterval(()=>{setT(el,s.slice(0,++i));if(i>=s.length)clearInterval(el._t)},ms)}
function cu(el,to,dur=1200,suf=''){if(RM){el.textContent=N(to)+suf;return}const t0=performance.now();(function f(t){const p=Math.min(1,(t-t0)/dur);el.textContent=N(Math.round(to*(1-Math.pow(1-p,3))))+suf;if(p<1)requestAnimationFrame(f)})(t0)}
const cuAll=r=>$$('[data-cu]',r).forEach(e=>cu(e,+e.dataset.cu,1200,e.dataset.suf||''));

/* ---------- language / view ---------- */
function applyLang(){
 const h=document.documentElement;h.lang=lang;h.dir=lang==='ar'?'rtl':'ltr';
 $$('[data-en]').forEach(e=>{if(e.dataset.ar==null)e.dataset.ar=e.textContent;e.textContent=lang==='en'?e.dataset.en:e.dataset.ar});
 $$('[data-lhref]').forEach(a=>{a.href=a.dataset.lhref+'?lang='+lang});
 $$('[data-screen-ar]').forEach(img=>{img.src=lang==='en'?img.dataset.screenEn:img.dataset.screenAr});
 const form=$('#bkForm');
 if(form)form.action='/try?lang='+lang;
 $('#tour').setAttribute('aria-label',L('جولة في التطبيق','Product tour'));
 $('#stPk').setAttribute('aria-label',L('اختار موقف','Pick a story'));
 $('#features-marquee').setAttribute('aria-label',L('المميزات','Features'));
 const mp=$('#mqP');mp.setAttribute('aria-label',mp.getAttribute('aria-pressed')==='true'?L('شغّل الحركة','Play motion'):L('إيقاف الحركة','Pause motion'));
 buildMarquee();
 numberStories();
 $('#lang span').textContent=lang==='en'?'عربي':'EN';
 document.title=L('وحدات هب | برنامج العقارات للبروكر والشركات في مصر','WehdatHub | Real estate CRM for brokers and agencies in Egypt');
 $('.voice-query').setAttribute('aria-label',L('شوف مثال للبحث بالصوت','See voice search in action'));
 $('#menuB').setAttribute('aria-label',L('القائمة','Menu'));
 $$('[data-n]').forEach(e=>e.textContent=N(+e.dataset.n));
 renderHero();widgets();showCapture();buildTabs();renderPlans();applyTheme(document.documentElement.dataset.theme==='light'?'light':'dark');
}
const TOUR=['st','g1','gp','g2','g3'];
function numberStories(){
 const solo=document.documentElement.dataset.view==='solo';
 $$('#stPk button').filter(b=>!solo||!b.dataset.only).forEach((b,i)=>$('b',b).textContent=N(i+1));
}
function pickStory(id){
 if((id==='s1'||id==='s4')&&document.documentElement.dataset.view!=='agency')id='s2';
 STO.forEach(s=>{$('#'+s).hidden=s!==id;$('#stPk [data-s="'+s+'"]').setAttribute('aria-selected',String(s===id))});
}
function showTour(id){
 if(STO.includes(id)){pickStory(id);id='st'}
 if(!TOUR.includes(id))return;
 if(id==='g3'&&document.documentElement.dataset.view!=='agency')return;
 TOUR.forEach(t=>{$('#'+t).hidden=t!==id;const a=$('#tour a[href="#'+t+'"]');if(a)a.setAttribute('aria-current',String(t===id))});
}
function syncForm(v){const a=v==='agency';['f-agency','f-team'].forEach(i=>{const e=$('#'+i);if(e){e.disabled=!a;e.classList.remove('bad')}});const t=$('#f-team1');if(t)t.disabled=a;$$('#bkForm .err').forEach(e=>e.textContent='')}
function setView(v){
 document.documentElement.dataset.view=v;
 cmpSel=-1;ls.set('wh_view',v);syncForm(v);
 $$('#viewSeg button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.view===v));
 $$('#viewSeg2 button').forEach(b=>b.setAttribute('aria-selected',b.dataset.view===v));
 resetRole(v==='agency'?'manager':'broker');
 report='web';gallery=v==='agency'?'web':'units';showCapture();
 period=v==='agency'?12:1;
 numberStories();
 showTour(v==='agency'?'s4':'s2');
 renderPlans();
}
function applyTheme(t){const h=document.documentElement;h.dataset.theme=t;$$('.amock iframe').forEach(f=>f.contentDocument&&f.contentDocument.documentElement.setAttribute('data-theme',t));const m=document.querySelector('meta[name=theme-color]');if(m)m.content=t==='light'?'#EEF3F1':'#060908';const b=$('#thm');b.setAttribute('aria-pressed',t==='light');b.setAttribute('aria-label',t==='light'?L('الوضع الغامق','Dark mode'):L('الوضع الفاتح','Light mode'));b.innerHTML=t==='light'?'<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>':'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'}

/* ---------- demo engine (one timeline helper) ---------- */
function demo(el,o){
 const d={el,tok:0,vis:false,manual:false,mode:o.mode};el._d=d;
 el.insertAdjacentHTML('beforeend',`<div class="stage"></div><button class="replay" type="button">${ic('replay')}</button>`);
 d.st=el.firstElementChild;d.rp=$('.replay',el);d.rp.firstElementChild.style.cssText='fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round';
 d.build=()=>{d.st.innerHTML='';o.build(d);d.rp.setAttribute('aria-label',L('إعادة','Replay'))};
 d.stop=()=>{d.tok++;d.manual=true};
 d.on=(sel,fn,evt='click')=>el.addEventListener(evt,e=>{const t=e.target.closest(sel);if(t&&el.contains(t))fn(t,e)});
 d.play=async()=>{
  const my=++d.tok;
  const c={ok:()=>my===d.tok,wait:ms=>new Promise((res,rej)=>setTimeout(()=>my===d.tok?res():rej(CANCEL),RM?0:ms)),
   async type(e,s,ms=30){if(RM){setT(e,s);return}for(let i=1;i<=s.length;i++){setT(e,s.slice(0,i));await c.wait(ms)}}};
  try{do{d.build();await o.run(d,c);if(RM||o.once)break;await c.wait(3000)}while(true)}catch(e){if(e!==CANCEL)console.error(e)}
 };
 d.rp.addEventListener('click',()=>{d.manual=false;d.play()});
 if(o.init)o.init(d);
}
function refreshTour(){
 for(const g of GRP)if(g.vis)gAct(g,g.i);
}

/* ---------- shared UI builders ---------- */
const LM=`<span class="lm" aria-hidden="true"><svg class="lmk" viewBox="0 0 154 160"><polygon points="10,20 32,55 32,150 10,150"/><polygon points="38,95 60,70 60,150 38,150"/><polygon class="gd" points="66,62 88,35 88,150 66,150"/><polygon points="94,70 116,95 116,150 94,150"/><polygon points="122,55 144,20 144,150 122,150"/></svg></span>`;
const mockLogo=()=>`<span class="mock-logo">${LM}<span>${L('وحدات ','Wehdat')}<b class="hubp">${L('هب','Hub')}</b></span></span>`;
const hd=(s,t)=>`${s?`<small>${s}</small>`:''}<b>${t}</b>`;
const kpi=(tone,l,v,h,tag='div',attr='')=>`<${tag} ${tag==='button'?'type="button"':''} class="kpi ${tone}" ${attr}><span class="l">${l}</span><span class="v" data-cu="${v}">${N(0)}</span><span class="h">${h}</span></${tag}>`;
const hrow=(r,cls='')=>`<div class="hr ${r[4]?'urg':''} ${cls}"><span class="ic">${ic(r[0])}</span><span><b>${r[1]}</b><small>${r[2]}</small></span><span class="vl">${r[3]}</span></div>`;
const scr=(head,body,extra='')=>`<div class="screen"><div class="sh">${head}<span class="sh-lg">${LM}</span></div><div class="sb">${body}</div>${extra}</div>`;
const web=body=>`<div class="webp">${body}</div>`;

const DEFS={};

/* ---------- units: voice commands / whatsapp / excel ---------- */
// Keep the same cover as each listing moves from search to sharing or an ad.
const demoPhoto=i=>DATA.demos[[0,1,3,1,0,3,2][i%7]];
const photo=(i,cls='')=>`<img class="${cls}" src="${demoPhoto(i)}" alt="">`;
const UL=()=>[
 {price:3800000,c:'A1031',a:155,place:L('اللوتس','El Lotus')},
 {price:4400000,c:'A1044',a:170,place:L('النرجس','El Narges')},
 {price:4900000,c:'A1052',a:160,place:L('بيت الوطن','Beit Al Watan')}];
// Follow mobile UnitCard: leading photo, price and code, location, facts and price per m².
const ucard=(u,i)=>`<div class="uc" style="--k:${i}">
 <div class="uc-p">${photo(i,'unit-photo')}<span class="pill">${L('بيع','Sale')}</span><span class="pill">${L('شقة','Apartment')}</span></div>
 <div class="uc-c">
  <div class="uc-t"><b class="uc-pr">${N(u.price)} <small>${EGP()}</small></b><span class="uc-tag">${u.c}</span></div>
  <b class="uc-n">${u.place}</b><small>${L('التجمع الخامس · القاهرة الجديدة','5th Settlement · New Cairo')}</small>
  <div class="uc-f"><span>${ic('bed')}${N(3)}</span><span>${ic('bath')}${N(2)}</span><span>${ic('area')}${N(u.a)} ${L('م²','m²')}</span></div>
  <small>${N(Math.round(u.price/u.a))} ${EGP()}/${L('م²','m²')}</small>
 </div></div>`;
function voiceB(d){
 const F=[[L('المنطقة','Area'),L('مدينتي','Madinaty')],[L('النوع','Type'),L('شقة','Apartment')],[L('الغرف','Rooms'),N(3)],[L('المساحة','Size'),`${N(140)} ${L('م²','m²')}`],[L('السعر','Price'),`${N(4200000)} ${EGP()}`]];
 d.F=F;
 d.st.innerHTML=scr(hd('',L('أوامر صوتية','Voice commands')),`<div class="cmps" data-testid="search-composer"><span class="md" aria-hidden="true">✨</span><span class="ph-t">${L('ابحث أو اسأل','Search or ask')}</span><button class="mc2" type="button" aria-label="${L('قول طلبك','Speak your request')}">${ic('mic')}</button></div><div class="mlab">${L('قول طلبك','Speak your request')}</div><div class="wave" style="height:22px">${Array.from({length:26},(_,i)=>`<i style="--i:${i}"></i>`).join('')}</div>
 <div class="ph on" data-p="0"><div class="t rcnt"></div><div class="rows ures"></div></div>
 <div class="ph" data-p="1"><div class="fg">${F.map((f,i)=>`<div class="fld${i===4?' w2':''}" data-i="${i}"><small>${f[0]}</small><b></b></div>`).join('')}</div><div class="rd">${L('أربعة مليون ومتين ألف جنيه','Four million two hundred thousand pounds')}</div><div class="ufm"><div class="ph-s"><span class="bt ap">${L('ضيف صور','Add photos')}</span><span class="bt" style="color:var(--ink)">${L('صوّر','Take photo')}</span></div><div class="ph-s">${[3,4,6,2].map(i=>photo(i,'th2')).join('')}<span class="ph-n" style="flex:1"><span class="pn">${N(0)}</span> / ${N(15)}</span></div></div><button class="btn-m" type="button" style="margin-block-start:auto">${L('حفظ','Save')}</button></div>`,`<div class="toast">${L('اتحفظت الوحدة','Unit saved')}</div>`);
}
async function voiceR(d,c){
 const s=d.st,mic=$('.mc2',s),pt=$('.ph-t',s),wv=$('.wave',s),show=i=>$$('.ph',s).forEach(p=>p.classList.toggle('on',+p.dataset.p===i));
 const say=async t=>{mic.classList.add('rec');wv.classList.add('on');pt.classList.add('has','caret');await c.type(pt,t,24);pt.classList.remove('caret');mic.classList.remove('rec');wv.classList.remove('on')};
 show(0);await c.wait(500);
 // In the owner story only the "add" half fits: skip the search and go straight to adding the unit.
 const addOnly=!!d.el.closest('#s3');
 if(!addOnly){
 await say(L('عايز شقة ٣ أوض في التجمع تحت ٥ مليون','I want a 3-room flat in New Cairo under 5 million'));
 await c.wait(500);
 $('.rcnt',s).textContent=L(`${N(3)} وحدات مطابقة`,`${N(3)} matching units`);$('.ures',s).innerHTML=UL().map(ucard).join('');
 if(RM)return;
 await c.wait(5200);
 pt.classList.remove('has');pt.textContent=L('ابحث أو اسأل','Search or ask');await c.wait(600);
 }
 await say(L('ضيف شقة ١٤٠ متر في مدينتي، ٣ أوض، ٤٫٢ مليون','Add a 140 m flat in Madinaty, 3 rooms, 4.2 million'));
 await c.wait(400);show(1);
 for(const [i,f] of d.F.entries()){const e=$(`.fld[data-i="${i}"]`,s);e.classList.add('hl');$('b',e).textContent=f[1];if(i===4)$('.rd',s).classList.add('on');await c.wait(380)}
 $('.ap',s).style.background='color-mix(in srgb,var(--mint) 14%,var(--card))';
 for(const [i,t] of $$('.th2',s).entries()){await c.wait(340);t.classList.add('on');$('.pn',s).textContent=N(i+1)}
 await c.wait(600);
 const b=$('.btn-m',s);b.classList.add('press');await c.wait(260);b.classList.remove('press');$('.toast',s).classList.add('on');await c.wait(2400);
}
DEFS.voice={
 init(d){d.on('.mc2',()=>{d.manual=false;d.play()});d.on('.btn-m',()=>{d.stop();$('.toast',d.st).classList.add('on')})},
 build:voiceB,run:voiceR};

function waB(d){
 const S=[L('افتح الجروب ← المزيد ← تصدير الشات','Open the group ← More ← Export chat'),L('اختار «إرفاق الوسائط»','Choose "Attach media"'),L('شارك الملف مع التطبيق','Share the file with the app')];
 const ST=[L('فتح الملف','Open file'),L('قراية الشات','Reading chat'),L('ترتيب الصور','Arranging photos'),L('ربط الصور بالإعلانات','Matching photos to posts'),L('مراجعة الأكواد','Checking codes')];
 const PS=[[L('شقة ٣ غرف · مدينتي','3-room flat · Madinaty'),1],[L('فيلا · الشيخ زايد','Villa · Sheikh Zayed'),1],[L('دوبلكس · التجمع','Duplex · New Cairo'),0],[L('استوديو · ٦ أكتوبر','Studio · 6th October'),1],[L('شقة ٢ غرفة · الرحاب','2-room flat · Rehab'),0]];
 d.base=10;
 d.st.innerHTML=scr(hd('',L('استيراد من واتساب','Import from WhatsApp')),`<div class="ph on" data-p="0">${S.map((s,i)=>`<div class="wa-s"><b>${N(i+1)}</b><span>${s}</span></div>`).join('')}<div class="wmsg" style="margin-block-start:6px"><small>${L('واتساب','WhatsApp')}</small>${L('وحدات_الشيخ_زايد.zip','units_chat.zip')}</div></div><div class="ph" data-p="1">${ST.slice(0,4).map(s=>`<div class="stg"><i></i>${s}</div>`).join('')}</div><div class="ph" data-p="2"><div style="display:flex;justify-content:space-between;align-items:center"><span class="t">${L('وحدات جاهزة للحفظ','Found')}</span><b class="mt" id="wcnt">${N(12)}</b></div>${PS.slice(0,3).map((p,i)=>`<button type="button" class="post pop ${p[1]?'on':''}" style="--k:${i}">${photo([3,5,4][i],'th')}<span><b>${p[0]}</b></span><span class="pill ${p[1]?'ok':'blue'}">${p[1]?L('وحدة جديدة','New unit'):L('موجودة عندك','Already yours')}</span><i class="tk"></i></button>`).join('')}<button class="btn-m wsave" type="button" style="margin-block-start:auto"><span id="wbtn"></span></button></div>`,`<div class="toast">${L('اتحفظت الوحدات','Units saved')}</div>`);
 waCount(d);
}
function waCount(d){const n=d.base+$$('.post.on',d.st).length;$('#wcnt',d.st).textContent=N(n);$('#wbtn',d.st).textContent=L(`احفظ ${N(n)} وحدة`,`Save ${n} units`)}
async function waR(d,c){
 const s=d.st,show=i=>$$('.ph',s).forEach(p=>p.classList.toggle('on',+p.dataset.p===i));
 show(0);for(const e of $$('.wa-s',s)){await c.wait(900);e.classList.add('on')}
 await c.wait(1000);show(1);
 for(const e of $$('.stg',s)){e.classList.add('run');await c.wait(750);e.classList.remove('run');e.classList.add('done')}
 await c.wait(500);show(2);await c.wait(1800);
 const b=$('.wsave',s);b.classList.add('press');await c.wait(260);b.classList.remove('press');$('.toast',s).classList.add('on');await c.wait(2400);
}
function xlB(d){
 const M=[[L('منطقة','Location'),L('المنطقة','Area')],[L('نوع','Kind'),L('النوع','Type')],[L('سعر','Cost'),L('السعر','Price')],[L('متر','Meters'),L('المساحة','Size')],[L('تليفون المالك','Owner tel'),L('رقم المالك','Owner phone')]];
 d.st.innerHTML=web(`<div class="xl" style="width:100%;max-width:440px;margin-inline:auto"><div class="drop"><span class="dz">${L('اسحب الملف هنا','Drop the file here')}</span></div><div class="maps">${M.map(m=>`<div class="map"><span>${m[0]}</span><em></em><span>${m[1]}</span></div>`).join('')}</div><div class="pv hid" style="display:flex;gap:6px;flex-wrap:wrap"><span class="pill ok">${L('جديدة','New')} <b data-cu="38">0</b></span><span class="pill blue">${L('هتتحدث','Updated')} <b data-cu="4">0</b></span><span class="pill warn">${L('مكررة','Duplicates')} <b data-cu="2">0</b></span></div><div class="act"><button class="btn-m xi" type="button">${L('استيراد','Import')}</button></div></div>`);
}
function xlImp(d){
 const a=$('.act',d.st);if(!a)return;
 a.innerHTML=`<div class="prog"><i></i></div><div class="t" style="margin-block-start:8px">${L('بيستورد...','Importing...')}</div>`;
 if(!RM)setTimeout(()=>$('.prog i',a)?.style.setProperty('--w','100%'),30);
 setTimeout(()=>{if(!d.st.contains(a))return;a.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="pill ok">${L('تم استيراد ٤٢ وحدة','42 units imported')}</span><button class="btn-l xu" type="button" style="width:auto;padding-inline:16px">${ic('undo').replace('<svg','<svg style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;margin-inline-end:6px"')}${L('تراجع','Undo')}</button></div>`},RM?0:1500);
}
async function xlR(d,c){
 const s=d.st;await c.wait(600);const dr=$('.drop',s);dr.classList.add('has');dr.innerHTML=`<span class="file">${ic('file')}units.xlsx</span>`;$('.file svg',dr).style.cssText='width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2';
 await c.wait(1100);for(const m of $$('.map',s)){m.classList.add('on');await c.wait(600)}
 await c.wait(300);$('.pv',s).classList.add('on');cuAll($('.pv',s));await c.wait(1200);
 const b=$('.xi',s);b.classList.add('press');await c.wait(300);xlImp(d);await c.wait(3300);
}
DEFS.wa={
 init(d){d.on('.wsave',()=>{d.stop();$('.toast',d.st).classList.add('on')});d.on('.post',t=>{d.stop();t.classList.toggle('on');waCount(d)})},
 build:waB,run:waR};
DEFS.xl={
 init(d){d.on('.xi',()=>{d.stop();xlImp(d)});d.on('.xu',()=>{d.stop();$('.act',d.st).innerHTML=`<span class="pill warn">${L('اتلغى الاستيراد','Import undone')}</span>`})},
 build:xlB,run:xlR};

const TD=()=>({
 w:[L('ليدز مستنية رد','Waiting for a reply'),[['user',L('ليد L-0042','Lead L-0042'),L('فيسبوك · مدينتي','Facebook · Madinaty'),L('٢ س','2h'),1],['user',L('ليد L-0045','Lead L-0045'),L('Bayut · التجمع','Bayut · New Cairo'),L('١ س','1h')],['user',L('ليد L-0047','Lead L-0047'),L('دوبيزل · الشيخ زايد','Dubizzle · Sheikh Zayed'),L('١ س','1h')]]],
 s:[L('معاينات النهارده','Today\'s showings'),[['pin',L('شقة ٣ غرف','3-room flat'),L('مدينتي','Madinaty'),L('١١:٠٠ ص','11:00 am')],['pin',L('فيلا','Villa'),L('التجمع','New Cairo'),L('٢:٠٠ م','2:00 pm')],['pin',L('شقة','Flat'),L('الشيخ زايد','Sheikh Zayed'),L('٤:٣٠ م','4:30 pm')]]],
 o:[L('مكالمات متأخرة','Overdue calls'),[['phone',L('ليد L-0031','Lead L-0031'),L('عرض سعر من ٣ أيام','Offer sent 3 days ago'),L('٣ أيام','3 days'),1]]],
 n:[L('مفيش تواصل (٢٤ س)','Not contacted in 24h'),[['clock',L('ليد L-0050','Lead L-0050'),L('ريفيرال · ٦ أكتوبر','Referral · 6th October'),L('١ يوم','1 day')],['clock',L('ليد L-0051','Lead L-0051'),L('فيسبوك · الرحاب','Facebook · Rehab'),L('١ يوم','1 day')],['clock',L('ليد L-0052','Lead L-0052'),L('Bayut · مدينتي','Bayut · Madinaty'),L('١ يوم','1 day')],['clock',L('ليد L-0053','Lead L-0053'),L('دوبيزل · التجمع','Dubizzle · New Cairo'),L('١ يوم','1 day')]]]});
const BRK=()=>[{n:L('أحمد','Ahmed'),s:14,d:5,r:4},{n:L('سلمى','Salma'),s:11,d:4,r:7},{n:L('عمر','Omar'),s:9,d:3,r:11},{n:L('نور','Nour'),s:6,d:1,r:18}];
function setRank(d,m){
 const B=BRK(),ord=[...B].sort((a,b)=>m==='r'?a.r-b.r:b[m]-a[m]);
 $$('.rk',d.st).forEach((e,i)=>{const b=B[i];e.style.setProperty('--r',ord.indexOf(b));const v=b[m];e.style.setProperty('--w',(m==='r'?Math.max(8,100-v*4.5):v/15*100)+'%');$('b',e).textContent=m==='r'?`${N(v)} ${L('د','min')}`:N(v)});
 $$('.rkp .chip',d.st).forEach(x=>x.setAttribute('aria-pressed',x.dataset.m===m));
}
function openSheet(d,k){const T=TD()[k];$('.sheet',d.st).innerHTML=`<h4>${T[0]}</h4><div class="rows">${T[1].map(r=>hrow(r)).join('')}</div><button class="btn-l sx" type="button">${L('إغلاق','Close')}</button>`;$('.sheet',d.st).classList.add('open');$('.scrim',d.st).classList.add('open');$$('.kpi',d.st).forEach(x=>x.classList.toggle('sel',x.dataset.k===k))}
function closeSheet(d){$('.sheet',d.st).classList.remove('open');$('.scrim',d.st).classList.remove('open');$$('.kpi',d.st).forEach(x=>x.classList.remove('sel'))}

/* ---------- clients: priorities, showings, team ---------- */
DEFS.home={
 init(d){d.on('.kpi[data-k]',t=>{d.stop();openSheet(d,t.dataset.k)});d.on('.sx,.scrim',()=>{d.stop();closeSheet(d)})},
 build(d){
  const st=[[L('جديد','New'),18,'var(--brand)'],[L('اتكلمنا','Contacted'),12,'var(--ok)'],[L('مهتم','Interested'),9,'var(--brand-light)'],[L('معاينة','Showing'),7,'var(--warn)'],[L('تفاوض','Negotiation'),4,'var(--blue)'],[L('حجز','Reservation'),3,'var(--bad)'],[L('اتقفلت','Won'),2,'var(--brand)'],[L('ما تمّتش','Lost'),5,'var(--ok)']];
  d.st.innerHTML=scr(hd(L('صباح الخير','Good morning'),L('الأولويات','Priorities')),`<div class="kg">${kpi('warn',L('ليدز مستنية رد','Waiting for a reply'),3,L('دوس للتفاصيل','Tap for details'),'button','data-k="w"')}${kpi('ok',L('معاينات النهارده','Today\'s showings'),TD().s[1].length,L('دوس للتفاصيل','Tap for details'),'button','data-k="s"')}${kpi('crit',L('مكالمات متأخرة','Overdue calls'),1,L('دوس للتفاصيل','Tap for details'),'button','data-k="o"')}${kpi('',L('مفيش تواصل (٢٤ س)','Not contacted in 24h'),4,L('دوس للتفاصيل','Tap for details'),'button','data-k="n"')}</div>
  <div class="card cpt"><div class="t">${L('الليدز حسب المرحلة','Leads by stage')}</div><div class="sbar">${st.map(s=>`<i style="flex:${s[1]};background:${s[2]}"></i>`).join('')}</div><div class="sleg c">${st.slice(0,3).map(s=>`<div style="--c:${s[2]}"><span>${s[0]}</span><b>${N(s[1])}</b></div>`).join('')}</div></div>
  <div class="card cpt tgt"><div class="ring" style="width:64px;height:64px" role="img" aria-label="${L('هدف الشهر ٦٨٪','Monthly target 68%')}"><svg viewBox="0 0 100 100"><circle class="tr" cx="50" cy="50" r="42"/><circle class="pr" cx="50" cy="50" r="42"/></svg><b style="font-size:15px" data-cu="68" data-suf="${L('٪','%')}">${N(0)}</b></div><div class="mn"><div class="t">${L('هدف الشهر','Monthly target')}</div><div class="sl ok"><span>${L('اتحصل','Collected')}</span><b><span data-cu="1120000">0</span> ${EGP()}</b></div></div></div>`,`<div class="scrim"></div><div class="sheet"></div>`);
 },
 async run(d,c){
  const s=d.st;cuAll(s);await c.wait(100);$$('[data-w]',s).forEach(e=>e.style.setProperty('--w',e.dataset.w+'%'));$('.ring .pr',s).style.setProperty('--o',264*.32);$('.sbar',s).classList.add('in');
  if(RM)return;
  await c.wait(1400);openSheet(d,'w');await c.wait(2200);closeSheet(d);await c.wait(700);openSheet(d,'n');await c.wait(2200);closeSheet(d);await c.wait(800);
 }};
DEFS.showing={
 build(d){
  d.st.innerHTML=scr(hd(L('النهارده','Today'),L('مين عنده معاينة؟','Who has a showing?')),`<div class="kg" style="grid-template-columns:1fr">${kpi('ok',L('معاينات النهارده','Today\'s showings'),3,L('على الفريق','Across the team'))}</div><div class="t">${L('معاينات الفريق','Team showings')}</div><div class="rows"></div>`);
 },
 async run(d,c){
  const s=d.st,B=BRK(),R=[['pin',B[0].n,L('مدينتي','Madinaty'),L('١١:٠٠ ص','11:00 am')],['pin',B[1].n,L('التجمع','New Cairo'),L('٢:٠٠ م','2:00 pm')],['pin',B[3].n,L('الشيخ زايد','Sheikh Zayed'),L('٤:٣٠ م','4:30 pm')],['user',B[2].n,L('مفيش معاينة النهارده','No showing today'),'']];
  cuAll(s);const list=$('.rows',s);
  for(const r of R){list.insertAdjacentHTML('beforeend',hrow(r,'in'));await c.wait(600)}
  await c.wait(600);
 }};
DEFS.team={
 init(d){d.on('.rkp .chip',t=>{d.stop();setRank(d,t.dataset.m)})},
 build(d){
  const B=BRK();
  d.st.innerHTML=scr(hd('',L('أداء الفريق','Team performance')),`<div class="rkp"><div class="chips" style="margin-block-end:12px">${[['s',L('معاينات','Showings')],['d',L('صفقات','Deals')],['r',L('وقت الرد','Response time')]].map(m=>`<button type="button" class="chip" data-m="${m[0]}" aria-pressed="false">${m[1]}</button>`).join('')}</div><div class="rank">${B.map((b,i)=>`<div class="rk" style="--r:${i};--w:0%"><span>${b.n}</span><i></i><b></b></div>`).join('')}</div></div>`);
  setRank(d,'s');$$('.rk',d.st).forEach(e=>e.style.setProperty('--w','0%'));
 },
 async run(d,c){
  await c.wait(300);setRank(d,'s');if(RM)return;
  for(const m of ['d','r','s']){await c.wait(1800);setRank(d,m)}
  await c.wait(800);
 }};

/* ---------- clients: facebook + portal leads in one screen ---------- */
const PORT=['Bayut','Dubizzle','Nawy'];
function fbAdd(d){
 const C=[L('حملة مدينتي · ٣ غرف','Madinaty campaign · 3 rooms'),L('حملة التجمع · فيلا','New Cairo campaign · villa'),L('حملة الشيخ زايد · دوبلكس','Sheikh Zayed campaign · duplex'),L('حملة ٦ أكتوبر · شقة','6th October campaign · flat')];
 const f=$('.feed',d.st),n=d.n++;
 f.insertAdjacentHTML('afterbegin',`<div class="lead-r"><b>L-${String(n).padStart(4,'0')}</b><span class="pill blue">Facebook</span><small>${C[n%4]}</small><small class="rt" data-only="agency">${L('اتوزع حسب قواعد التوزيع ← بروكر ٢','Assigned by your routing rules → Broker 2')}</small></div>`);
 while(f.children.length>3)f.lastElementChild.remove();
}
const portalHtml=d=>{const p=PORT[d.p];return `<div class="chips" style="margin-block-end:2px">${PORT.map((x,i)=>`<button type="button" class="chip" data-p="${i}" aria-pressed="${i===d.p}">${x}</button>`).join('')}</div>
 <div class="wmsg pm"><small>${p} · ${L('رسالة واتساب','WhatsApp message')}</small><span class="mm">${p}: ${L('استفسار جديد عن شقة ٣ غرف في مدينتي. الاسم: محمد. رقم الإعلان: ٤٥٨٢١٩٣','New enquiry about a 3-room flat in Madinaty. Name: Mohamed. Listing: 4582193')}</span></div>
 <div class="shr">${ic('copy')}<span>${L('انسخ الرسالة والصقها في التطبيق','Copy the message and paste it in the app')}</span></div>
 <div class="sm-f" style="opacity:.35"><div class="fld"><small>${L('الصق رسالة من واتساب','Paste a WhatsApp message')}</small><b class="f0" style="font-weight:400;font-size:11.5px;min-height:20px;color:var(--muted)">${L('الصق رسالة الليد هنا','Paste the client\'s message here')}</b></div><button class="btn-l fb2" type="button" style="min-height:36px">${L('املأ من الرسالة','Fill from the message')}</button><div class="fg"><div class="fld"><small>${L('المنصة','Portal')}</small><b class="f1"></b></div><div class="fld"><small>${L('الاسم','Name')}</small><b class="f2"></b></div><div class="fld"><small>${L('رقم الإعلان','Listing number')}</small><b class="f4"></b></div><div class="fld"><small>${L('موبايل الليد','Lead mobile')}</small><b class="f3" style="color:var(--warn-ink)"></b></div></div><button class="btn-m sv2" type="button" style="min-height:40px">${L('احفظ الاستفسار','Save enquiry')}</button><div class="res"></div></div>
 <p class="note" style="font-size:12px;line-height:1.5;min-height:0">${L('المنصات مش بتبعت رقم العميل، اكتبه مرة واحدة بس.','Portals don\'t send the client\'s number, so you type it once.')}</p>`};
DEFS.leads={
 init(d){
  d.on('.tog',t=>{d.stop();t.classList.toggle('on');t.setAttribute('aria-checked',t.classList.contains('on'));if(t.classList.contains('on'))fbAdd(d)});
  d.on('.chip[data-p]',t=>{d.p=+t.dataset.p;d.skip=true;d.manual=false;d.play()});
 },
 build(d){
  d.n=43;d.p=d.p||0;
  d.st.innerHTML=scr(hd('',L('ليدز جديدة','New leads')),`<div class="ph on" data-p="0"><div style="display:flex;align-items:center;gap:10px"><span class="fb-i" style="width:32px;height:32px;font-size:17px" aria-hidden="true">f</span><div style="flex:1"><b style="font-size:12.5px">${L('صفحة فيسبوك متوصلة','Facebook page connected')}</b><small style="display:block;color:var(--muted);font-size:11px">${L('عقارات تجريبية','Demo Realty')}</small></div><button class="tog" type="button" role="switch" aria-checked="false" aria-label="${L('تشغيل','On')}"></button></div><div class="feed" aria-live="off"></div></div><div class="ph" data-p="1">${portalHtml(d)}</div>`);
 },
 async run(d,c){
  const s=d.st,show=i=>$$('.ph',s).forEach(p=>p.classList.toggle('on',+p.dataset.p===i));
  if(!d.skip){
   show(0);const t=$('.tog',s);await c.wait(600);t.classList.add('on');t.setAttribute('aria-checked','true');
   for(let k=0;k<3;k++){fbAdd(d);await c.wait(1200)}
   await c.wait(700);
  }
  d.skip=false;show(1);
  const F=$('.sm-f',s);await c.wait(700);$('.shr',s).classList.add('on');$('.wmsg',s).style.outline='2px solid var(--mint)';await c.wait(700);F.style.opacity=1;
  await c.type($('.f0',s),$('.mm',s).textContent,6);$('.f0',s).style.color='var(--ink)';await c.wait(400);
  const fb=$('.fb2',s);fb.classList.add('press');await c.wait(260);
  $('.f1',s).textContent=PORT[d.p];$$('.fld',s)[1].classList.add('hl');await c.wait(250);$('.f2',s).textContent=L('محمد','Mohamed');await c.wait(250);$('.f4',s).textContent='4582193';await c.wait(400);
  const ph=$$('.fld',s)[4];ph.classList.add('glow');$('.f3',s).textContent=L('اكتب الرقم','Type the number');await c.wait(900);
  $('.f3',s).style.color='';await c.type($('.f3',s),'010 0000 0000',60);ph.classList.remove('glow');ph.classList.add('hl');await c.wait(400);
  const b=$('.sv2',s);b.classList.add('press');await c.wait(260);b.classList.remove('press');
  $('.res',s).innerHTML=`<div class="lead-r"><b>${L('محمد · شقة ٣ غرف','Mohamed · 3-room flat')}</b><span class="pill blue">${PORT[d.p]}</span><small>${L('اتحفظ كليد جديد','Saved as a new lead')}</small></div>`;
  await c.wait(2200);d.p=(d.p+1)%PORT.length;
 }};

/* round robin */
DEFS.rr={
 build(d){
  d.C=[4,2,3];d.last=-1;const B=[L('أحمد','Ahmed'),L('سلمى','Salma'),L('عمر','Omar')];d.B=B;
  d.st.innerHTML=scr(hd('',L('توزيع حسب ضغط الشغل','Workload distribution')),`<div class="rrs"><div class="rrc"><div class="t" style="font-size:15px;color:var(--ink)">${L('توزيع حسب ضغط الشغل','Workload distribution')}</div><div class="row"><span style="font-weight:500;font-size:13.5px">${L('وزّع الليدز الجديدة بالدور على البروكرز','Share new leads between brokers in turn')}</span><button class="tog on" type="button" role="switch" aria-checked="true" aria-label="${L('توزيع حسب ضغط الشغل','Workload distribution')}"></button></div><small>${L('اللي عنده أقل عدد ليدز مفتوحة بياخد الأول. لو العدد متساوي، التوزيع بيمشي بالدور.','The eligible broker with the fewest open leads goes first. Equal loads follow the rotation.')}</small></div>
  <div class="nlead"><span class="pill blue">Facebook</span><b class="nl">L-0061</b><span style="color:var(--muted)">${L('ليد جديد','New lead')}</span></div>
  ${B.map((b,i)=>`<div class="brk" data-i="${i}"><span class="av">${N(i+1)}</span><span><b>${b}</b><small>${L('ليدز مفتوحة','Open leads')}</small></span><span class="ct">${N(d.C[i])}</span></div>`).join('')}</div>`);
 },
 init(d){d.on('.tog',t=>{d.stop();t.classList.toggle('on');t.setAttribute('aria-checked',t.classList.contains('on'))})},
 async run(d,c){
  const s=d.st;if(RM)return;let n=61;
  while(true){
   await c.wait(1200);$('.nl',s).textContent='L-00'+(n++);$('.nlead',s).classList.add('on');await c.wait(900);
   const m=Math.min(...d.C);let w=-1;for(let k=1;k<=3;k++){const i=(d.last+k)%3;if(d.C[i]===m){w=i;break}}
   d.last=w;const e=$(`.brk[data-i="${w}"]`,s);e.classList.add('win');d.C[w]++;$('.ct',e).textContent=N(d.C[w]);
   await c.wait(1100);$('.nlead',s).classList.remove('on');e.classList.remove('win');
  }
 }};
/* privacy */
const privHtml=()=>{
  const B=[[L('أحمد','Ahmed'),[]],[L('سلمى','Salma'),['L-0031','L-0034','L-0040']],[L('عمر','Omar'),[]]];
  return `<div class="tm"><div class="t" style="font-size:14px;color:var(--ink)">${L('الفريق','Team')}</div>${B.map((b,i)=>`<div class="tmr" data-i="${i}"><span class="av">${N(i+1)}</span><span><b>${b[0]}</b><small>${i===1?L('٣ ليدز','3 leads'):L('نشط','Active')}</small></span>${i===1?`<button class="btn-l dx" type="button" style="width:auto;min-height:44px;padding-inline:14px;color:var(--bad-ink)">${L('إيقاف','Deactivate')}</button>`:`<span class="pill ok">${L('نشط','Active')}</span>`}</div>`).join('')}
  <div class="pool"><h6><span>${L('ليدز الشركة من غير بروكر','Company leads, no broker')}</span><b class="pc2">${N(0)}</b></h6><div class="lc"></div></div><div class="pill ok hid pf" style="align-self:flex-start">${L('الحساب اتقفل · خرج من التطبيق والموقع · مفيش حاجة اتمسحت','Account closed · signed out of the app and website · nothing deleted')}</div></div>`;
};
DEFS.priv={
 build(d){d.st.innerHTML=scr(hd('',L('الفريق','Team')),privHtml())},
 init(d){d.on('.dx',()=>{d.stop();privGo(d)})},
 async run(d,c){if(RM){privGo(d);return}await c.wait(1500);const b=$('.dx',d.st);b.classList.add('press');await c.wait(300);privGo(d);await c.wait(3500)}};
function privGo(d){
 const s=d.st,row=$('.tmr[data-i="1"]',s);if(row.classList.contains('off'))return;
 row.classList.add('off');$('.dx',s).outerHTML=`<span class="pill bad">${L('اتقفل','Closed')}</span>`;
 const ids=['L-0031','L-0034','L-0040'],pool=$('.lc',s),src=$('small',row.children[1]||row);
 ids.forEach((id,k)=>{const sp=document.createElement('span');sp.textContent=id;sp.style.opacity=0;pool.appendChild(sp);
  setTimeout(()=>{const a=row.getBoundingClientRect(),b=sp.getBoundingClientRect();sp.style.opacity=1;if(!RM)sp.animate([{transform:`translate(${a.left-b.left}px,${a.top-b.top}px) scale(.8)`,opacity:.2},{transform:'none',opacity:1}],{duration:800,easing:'cubic-bezier(.2,.8,.2,1)'});$('.pc2',s).textContent=N(k+1);$('.pool',s).classList.add('has')},RM?0:k*350)});
 $('small',row).textContent=L('٠ ليدز','0 leads');setTimeout(()=>$('.pf',s).classList.add('on'),RM?0:1200);
}
/* ---------- primary projects: the web app's own pages (templates in index.html) in the web app's own stylesheet ---------- */
const appMock=k=>({once:true,
 build(d){
  d.st.innerHTML=`<div class="screen amock"><iframe sandbox="allow-same-origin" tabindex="-1" scrolling="no" title="${L('شاشة من التطبيق','A screen of the app')}"></iframe></div>`;
  $('iframe',d.st).srcdoc=`<!doctype html><html lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}" data-theme="${document.documentElement.dataset.theme==='light'?'light':'dark'}"><head><meta charset="utf-8"><link rel="stylesheet" href="${$('#gp').dataset.appCss}"></head><body><main style="zoom:.8">${$(`template[data-am="${k}"][data-l="${lang}"]`).innerHTML}</main></body></html>`;
 },
 async run(d,c){if(RM)return;await c.wait(2600);const w=$('iframe',d.st).contentWindow;w.scrollTo({top:w.document.documentElement.scrollHeight,behavior:'smooth'})}});
['pask','pinfo','pplan','pfiles'].forEach(k=>DEFS[k]=appMock(k));
/* ---------- 6 board ---------- */
const STG=()=>[L('جديد','New'),L('اتكلمنا','Contacted'),L('مهتم','Interested'),L('معاينة','Showing'),L('تفاوض','Negotiation'),L('حجز','Reservation'),L('اتقفلت','Won'),L('ما تمّتش','Lost')];
const SRC=()=>[['Facebook',124,6,18000],['Bayut',86,5,12000],['Dubizzle',54,2,6000],['Nawy',31,3,4000],[L('ترشيح','Referral'),22,4,0]];
function recount(d){$$('.col',d.st).forEach(c=>$('h5 b',c).textContent=N($('.cl',c).children.length))}
function moveCard(d,card,col){
 if(card.parentNode===$('.cl',col))return;
 const a=card.getBoundingClientRect();$('.cl',col).appendChild(card);const b=card.getBoundingClientRect();
 if(!RM)card.animate([{transform:`translate(${a.left-b.left}px,${a.top-b.top}px)`,boxShadow:'0 14px 30px #000'},{transform:'none'}],{duration:700,easing:'cubic-bezier(.2,.8,.2,1)'});
 card.classList.remove('open');recount(d);
}
function calcRow(tr){const l=+tr.dataset.l,dl=+tr.dataset.d,sp=+$('input',tr).value||0;$('.cpl',tr).textContent=sp&&l?`${N(Math.round(sp/l))} ${EGP()}`:'—';$('.cpd',tr).textContent=sp&&dl?`${N(Math.round(sp/dl))} ${EGP()}`:'—'}
DEFS.board={once:true,
 build(d){
  const S=STG(),cards=[[0,'L-0043',L('مدينتي · ٣ غرف','Madinaty · 3 rooms'),'Facebook'],[0,'L-0044',L('التجمع · فيلا','New Cairo · villa'),'Bayut'],[0,'L-0045',L('الرحاب · شقة','Rehab · flat'),'Dubizzle'],[1,'L-0038',L('الشيخ زايد','Sheikh Zayed'),'Facebook'],[1,'L-0039',L('مدينتي','Madinaty'),'Nawy'],[2,'L-0033',L('٦ أكتوبر · دوبلكس','6th October · duplex'),'Bayut'],[2,'L-0046',L('الرحاب · شقة','Rehab · flat'),'Facebook'],[3,'L-0034',L('التجمع','New Cairo'),'Facebook'],[4,'L-0029',L('مدينتي · ٣ غرف','Madinaty · 3 rooms'),L('ترشيح','Referral')],[5,'L-0024',L('الرحاب','Rehab'),'Nawy'],[6,'L-0021',L('الشيخ زايد','Sheikh Zayed'),'Facebook'],[7,'L-0018',L('مدينتي','Madinaty'),'Dubizzle']];
  const fn=[317,241,170,118,70,52,20,15];
  d.st.innerHTML=web(`<div class="kan">${S.map((s,i)=>`<div class="col" data-s="${i}"><h5><span>${s}</span><b></b></h5><div class="cl">${cards.filter(c=>c[0]===i).map(c=>`<div class="kc" draggable="true" tabindex="0" role="button" data-id="${c[1]}"><b>${c[1]} – ${c[2]}</b><small>${c[3]}</small><div class="mv"><small style="width:100%">${L('انقل','Move')}</small>${S.map((x,j)=>`<span data-to="${j}">${x}</span>`).join('')}</div></div>`).join('')}</div></div>`).join('')}</div>
`);
  recount(d);
 },
 init(d){
  d.el.addEventListener('dragstart',e=>{const k=e.target.closest&&e.target.closest('.kc');if(!k)return;d.stop();d.drag=k;k.classList.add('drag');e.dataTransfer.setData('text/plain',k.dataset.id);e.dataTransfer.effectAllowed='move'});
  d.el.addEventListener('dragend',()=>{if(d.drag)d.drag.classList.remove('drag');d.drag=null;$$('.col',d.el).forEach(c=>c.classList.remove('over'))});
  d.el.addEventListener('dragover',e=>{const c=e.target.closest&&e.target.closest('.col');if(c&&d.drag){e.preventDefault();$$('.col',d.el).forEach(x=>x.classList.toggle('over',x===c))}});
  d.el.addEventListener('drop',e=>{const c=e.target.closest&&e.target.closest('.col');if(c&&d.drag){e.preventDefault();moveCard(d,d.drag,c)}});
  d.on('.kc',(k,e)=>{d.stop();const to=e.target.closest('[data-to]');if(to){moveCard(d,k,$(`.col[data-s="${to.dataset.to}"]`,d.st));return}$$('.kc.open',d.st).forEach(x=>{if(x!==k)x.classList.remove('open')});k.classList.toggle('open')});
  d.el.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.classList&&e.target.classList.contains('kc')){e.preventDefault();e.target.classList.toggle('open')}});
 },
 async run(d,c){
  const s=d.st;if(RM)return;
  await c.wait(1200);moveCard(d,$('.col[data-s="0"] .kc',s),$('.col[data-s="1"]',s));
  await c.wait(1800);moveCard(d,$('.col[data-s="2"] .kc',s),$('.col[data-s="3"]',s));
 }};
DEFS.src={once:true,
 build(d){
  d.st.innerHTML=web(`<div class="tw"><table class="tbl"><thead><tr><th>${L('المصدر','Source')}</th><th>${L('ليدز','Leads')}</th><th>${L('صفقات','Deals')}</th><th>${L('مصروف الشهر','Monthly spend')} (${EGP()})</th><th>${L('تكلفة الليد','Cost per lead')}</th><th>${L('تكلفة الصفقة','Cost per deal')}</th></tr></thead><tbody>${SRC().slice(0,4).map(r=>`<tr data-l="${r[1]}" data-d="${r[2]}"><td>${r[0]}</td><td>${N(r[1])}</td><td>${N(r[2])}</td><td><input type="number" inputmode="numeric" min="0" step="500" value="${r[3]}" aria-label="${L('الصرف','Spend')} ${r[0]}"></td><td class="cpl"></td><td class="cpd"></td></tr>`).join('')}</tbody></table></div>`);
  $$('tbody tr',d.st).forEach(calcRow);
 },
 init(d){d.el.addEventListener('input',e=>{if(e.target.matches('.tbl input')){d.stop();calcRow(e.target.closest('tr'))}})},
 async run(d,c){if(RM)return;const s=d.st;await c.wait(1500);const i=$('tbody input',s);for(const v of [20000,22000,24000]){i.value=v;calcRow(i.closest('tr'));await c.wait(600)}}};
/* ---------- 7 ads ---------- */
const PLAT=()=>[[L('فيسبوك','Facebook'),L('شقة للبيع في مدينتي ٣ غرف • ١٤٠ متر • تشطيب كامل • دور تالت بإطلالة جاردن • السعر ٤٫٢ مليون جنيه. للمعاينة كلمني النهارده.','Flat for sale in Madinaty • 3 rooms • 140 m² • full finishing • 3rd floor, garden view • 4.2 million EGP. Call me today for a viewing.'),'1200×630',96],
 [L('إنستجرام','Instagram'),L('بيتك الجديد في مدينتي ✨ ٣ غرف · ١٤٠ م² · تشطيب كامل. ٤٫٢ مليون بس. ابعتلي رسالة وحدد معاينتك. #مدينتي #شقق_للبيع','Your new home in Madinaty ✨ 3 rooms · 140 m² · full finishing. Just 4.2M. Message me to book a viewing. #madinaty #flatsforsale'),'1080×1350',132],
 [L('واتساب','WhatsApp'),L('أهلاً! عندي شقة ٣ غرف في مدينتي، ١٤٠ متر، تشطيب كامل بـ ٤٫٢ مليون جنيه. تحب أبعتلك الصور والتفاصيل؟','Hi! I have a 3-room flat in Madinaty, 140 m², full finishing, for 4.2 million EGP. Want me to send the photos and details?'),'1080×1080',112],
 [L('دوبيزل','Dubizzle'),L('شقة للبيع – مدينتي | ٣ غرف نوم | ١٤٠ م² | تشطيب كامل | ٤٬٢٠٠٬٠٠٠ ج.م | متاحة للمعاينة فورًا. اتصل بنا لحجز ميعاد.','Flat for sale – Madinaty | 3 bedrooms | 140 m² | full finishing | EGP 4,200,000 | Available to view now. Call to book a time.'),'1280×960',104]];
const unitCard=()=>`<div class="unit">${photo(5,'unit-thumb')}<span><b>${L('شقة ٣ غرف في الشيخ زايد','3-room flat in Sheikh Zayed')}</b><small>A1061${L('، ','  ')}${L('١٦٥ م² · ٤٫٦ مليون','165 m² · 4.6M')}</small></span></div>`;
function selPlat(d,i,now){
 const P=PLAT();d.pi=i;$$('.pc',d.st).forEach((x,j)=>x.setAttribute('aria-pressed',j===i));
 const pv=$('.pv2',d.st);pv.style.height=P[i][3]+'px';$('.sz',pv).innerHTML=P[i][0]+' – <bdi dir="ltr">'+P[i][2]+'</bdi>';
 const box=$('.adb',d.st);if(now)typeNow(box,P[i][1],10);return P[i][1];
}
function setLogo(d,on){$('.pv2',d.st).classList.toggle('nologo',!on);const t=$('.lgt .tog',d.st);t.classList.toggle('on',on);t.setAttribute('aria-checked',on)}
function mkLink(d){const s=$('.lres',d.st);s.innerHTML=`<div class="lnk"><code>${location.host}/s/k7Q2</code><a class="btn-l wab" style="border-color:var(--mint);color:var(--ok-ink)" target="_blank" rel="noopener" href="https://wa.me/?text=${location.host}%2Fs%2Fk7Q2">${ic('wa').replace('<svg','<svg style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;margin-inline-end:6px"')}${L('ابعت على واتساب','Send on WhatsApp')}</a></div>`}
DEFS.ads={
 build(d){
  const P=PLAT();d.pi=0;
  d.st.innerHTML=scr(hd('',L('جهّز إعلان','Prepare ad')),`<div class="pv2">${photo(3,'unit-photo')}<span class="lg">${mockLogo()}</span><span class="sz"></span></div><div class="lgt"><span>${L('لوجو الشركة على الصور','Agency logo on photos')}</span><button class="tog on" type="button" role="switch" aria-checked="true" aria-label="${L('لوجو الشركة على الصور','Agency logo on photos')}"></button></div><div class="chips">${P.map((p,i)=>`<button type="button" class="chip pc" aria-pressed="${i===0}">${p[0]}</button>`).join('')}</div><div class="adb" style="min-height:96px;font-size:12px;line-height:1.6" aria-live="polite"></div><button class="btn-m cp" type="button">${ic('copy').replace('<svg','<svg style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2"')}<span>${L('انسخ النص','Copy text')}</span></button>`);
  setLogo(d,true);selPlat(d,0,false);
 },
 init(d){
  d.on('.pc',t=>{d.stop();selPlat(d,$$('.pc',d.st).indexOf(t),true)});
  d.on('.lgt .tog',t=>{d.stop();setLogo(d,!t.classList.contains('on'))});
  d.on('.cp',async t=>{d.stop();try{await navigator.clipboard.writeText($('.adb',d.st).textContent)}catch(e){}const sp=$('span',t);sp.textContent=L('اتنسخ','Copied');setTimeout(()=>{sp.textContent=L('انسخ النص','Copy text')},1600)});
 },
 async run(d,c){
  for(let i=0;i<4;i++){const t=selPlat(d,i,false);await c.type($('.adb',d.st),t,8);if(i===1){await c.wait(400);setLogo(d,false);await c.wait(900);setLogo(d,true)}await c.wait(800)}
  const b=$('.cp span',d.st);b.textContent=L('اتنسخ','Copied');await c.wait(1500);b.textContent=L('انسخ النص','Copy text');
 }};
DEFS.link={
 build(d){
  d.st.innerHTML=scr(hd('',L('وحدة','Unit')),`${unitCard()}<div class="rows"><div class="hr"><span class="ic">${ic('share')}</span><span><b>${L('شارك الوحدة','Share the unit')}</b><small>${L('لينك للعميل','A link for the client')}</small></span><span></span></div></div>`,`<div class="scrim open"></div><div class="sheet open"><h4>${L('اللينك لمين؟','Who is the link for?')}</h4><div class="fld"><small>${L('كود الليد (L-0042) أو رقم موبايل','Lead code (L-0042) or mobile number')}</small><input class="inp li" style="border:0;padding:0;min-height:26px;background:none" aria-label="${L('كود الليد','Lead code')}"></div><button class="btn-m mk" type="button">${L('اعمل اللينك','Make the link')}</button><div class="lres"></div></div>
  <div class="cl-ov"><div class="sh">${hd('',L('موبايل العميل','Client\'s phone'))}</div><div class="cb"><div class="cl-wa"><span>${L('شقة ٣ غرف في الشيخ زايد','3-room flat in Sheikh Zayed')}</span><code>${location.host}/s/k7Q2</code></div></div><div class="cl-pg">${photo(5,'pic')}<div class="bd"><b>${L('شقة ٣ غرف في الشيخ زايد','3-room flat in Sheikh Zayed')}</b><span class="pr2">${L('٤٫٦ مليون ج.م','4.6M EGP')}</span><small style="color:var(--muted)">${L('١٦٥ م² · تشطيب كامل','165 m² · full finishing')}</small><span class="btn-m" style="margin-block-start:6px">${L('اتصل بالبروكر','Call the broker')}</span></div></div></div>
  <div class="ntf"><b>${L('👀 الليد فتح #A1061','👀 Client opened #A1061')}</b><small>${L('👀 الليد فتح رابط الوحدة #A1061. وقت مناسب تتابع معاه.','👀 Your client opened the link for #A1061. A good moment to follow up.')}</small></div>`);
 },
 init(d){d.on('.mk',()=>{d.stop();mkLink(d)})},
 async run(d,c){
  const s=d.st;await c.wait(800);await c.type($('.li',s),'L-0042',90);await c.wait(400);
  const b=$('.mk',s);b.classList.add('press');await c.wait(260);b.classList.remove('press');mkLink(d);await c.wait(1000);
  const w=$('.wab',s);w.style.background='color-mix(in srgb,var(--mint) 18%,transparent)';await c.wait(500);
  $('.cl-ov',s).classList.add('on');await c.wait(700);$('.cl-wa',s).classList.add('on');await c.wait(1200);$('.cl-wa',s).style.outline='2px solid var(--mint)';await c.wait(500);
  $('.cl-pg',s).classList.add('on');await c.wait(1500);
  $('.cl-ov',s).classList.remove('on');await c.wait(700);$('.ntf',s).classList.add('on');await c.wait(3400);
 }};

/* ---------- 8 requests ---------- */
DEFS.req={
 build(d){
  d.st.innerHTML=scr(hd('',L('طلبات العملاء','Lead requests')),`<div class="seg sm" role="tablist" style="width:100%"><button type="button" role="tab" data-t="o" aria-selected="true" style="flex:1">${L('مفتوحة','Open')}</button><button type="button" role="tab" data-t="f" aria-selected="false" style="flex:1">${L('اتنفذت','Fulfilled')}</button></div>
  <div class="ph on" data-t="o"><div class="t">${L('اوصف اللي الليد عايزه','Describe what the lead wants')}</div><div class="tx"><span class="tt"></span></div><div class="chips" style="min-height:34px" id="rq-ch"></div><div style="display:flex;align-items:center;gap:10px"><b class="mt" data-cu="4">${N(0)}</b><span class="t">${L('مطابقة','matches')}</span></div><div class="tgl"><span>${L('نبهني لما يظهر حاجة جديدة','Tell me when something new shows up')}</span><button class="tog" type="button" role="switch" aria-checked="false" aria-label="${L('تنبيه','Alert')}"></button></div></div>
  <div class="ph" data-t="f"><div class="rows">${[['user',L('طلب L-0031','Request L-0031'),L('شقة في الشيخ زايد','Flat in Sheikh Zayed'),L('اتنفذ','Done')],['user',L('طلب L-0027','Request L-0027'),L('فيلا في التجمع','Villa in New Cairo'),L('اتنفذ','Done')]].map(r=>hrow(r)).join('')}</div></div>`,`<div class="ntf"><b>${L('وحدة جديدة مطابقة لطلب L-0042','New unit matching request L-0042')}</b><small>${L('الشيخ زايد · ٣ غرف · ٤٫٦ مليون','Sheikh Zayed · 3 rooms · 4.6M')}</small></div>`);
 },
 init(d){
  d.on('[role=tab]',t=>{const f=t.dataset.t==='f';if(!f){d.manual=false;d.play();return}d.stop();$$('[role=tab]',d.st).forEach(x=>x.setAttribute('aria-selected',x===t));$$('.ph',d.st).forEach(p=>p.classList.toggle('on',p.dataset.t==='f'))});
  d.on('.tog',t=>{d.stop();t.classList.toggle('on');t.setAttribute('aria-checked',t.classList.contains('on'))});
 },
 async run(d,c){
  const s=d.st;await c.wait(700);
  await c.type($('.tt',s),L('شقة ٣ غرف في زايد تحت ٥ مليون','A 3-room flat in Zayed under 5 million'),45);
  for(const x of [L('الشيخ زايد','Sheikh Zayed'),L('٣ غرف','3 rooms'),L('تحت ٥ مليون','Under 5M')]){await c.wait(450);$('#rq-ch',s).insertAdjacentHTML('beforeend',`<span class="chip on">${x}</span>`)}
  await c.wait(500);cuAll(s);await c.wait(1200);const t=$('.tog',s);t.classList.add('on');t.setAttribute('aria-checked','true');
  await c.wait(1600);$('.ntf',s).classList.add('on');await c.wait(3200);
 }};

/* ---------- 9 calls ---------- */
const OUT=()=>[L('مكالمة جديدة','New call'),L('مردش','No answer'),L('معاودة اتصال','Call back'),L('مش مهتم','Not interested'),L('رقم غلط','Wrong number'),L('اتحوّل ليد','Converted to lead'),L('محتاج إضافة وحدة','Need unit'),L('ممنوع الاتصال','Do not contact')];
const ROWS=()=>[['010 •••• 4521',L('التجمع','New Cairo')],['011 •••• 7308',L('مدينتي','Madinaty')],['012 •••• 1964',L('الشيخ زايد','Sheikh Zayed')],['015 •••• 2840',L('٦ أكتوبر','6th October')],['010 •••• 9173',L('الرحاب','Rehab')]];
function callRender(d){
 const S=d.S,R=ROWS()[S.i%5],O=OUT();
 d.st.innerHTML=scr(hd('',L('قوايم مكالمات','Call lists')),`<div class="cn"><div class="kpi" style="flex:1"><span class="l">${L('فاضل','Remaining')}</span><span class="v">${N(S.rem)}</span></div><div class="kpi ok" style="flex:1"><span class="l">${L('اتحولوا','Converted')}</span><span class="v">${N(S.conv)}</span></div><div class="kpi warn" style="flex:1"><span class="l">${L('محتاج وحدة','Need unit')}</span><span class="v">${N(S.need)}</span></div></div>
 <div class="cr" ${S.anim?'':'style="animation:none"'}><span class="t">${L('الرقم الحالي','Current number')}</span><b>${R[0]}</b><small style="color:var(--muted)">${R[1]}</small></div>
 <div class="chips">${O.map((o,i)=>[1,2,3,5,6].includes(i)?`<button type="button" class="chip" data-o="${i}" aria-pressed="${S.sel===i}">${o}</button>`:'').join('')}</div>
 <div style="display:flex;gap:8px;margin-block-start:auto"><button class="btn-m sv" type="button" style="flex:2">${L('احفظ واللي بعده','Save and next')}</button><button class="btn-l un" type="button" style="flex:1" ${S.h.length?'':'disabled style="opacity:.5"'}>${L('تراجع','Undo')}</button></div>`,
 `<div class="scrim ${S.sheet?'open':''}"></div><div class="sheet ${S.sheet?'open':''}"><h4>${L('المالك عنده وحدة؟','Does the owner have a unit?')}</h4><button class="btn-m sy" type="button">${L('أيوه، ضيف وحدة','Yes, add a unit')}</button><button class="btn-l sn" type="button">${L('لأ','No')}</button></div>`);
 S.anim=false;
}
const cSel=(d,i)=>{d.S.sel=i;d.S.sheet=i===6;callRender(d)};
function cSave(d){const S=d.S;if(S.sel==null)return;S.h.push({i:S.i,rem:S.rem,conv:S.conv,need:S.need});if(S.sel===5)S.conv++;if(S.sel===6)S.need++;S.i++;S.rem--;S.sel=null;S.sheet=false;S.anim=true;callRender(d)}
DEFS.calls={
 build(d){d.S={i:0,sel:null,h:[],rem:24,conv:3,need:2,sheet:false,anim:false};callRender(d)},
 init(d){
  d.on('.chip[data-o]',t=>{d.stop();cSel(d,+t.dataset.o)});d.on('.sv',()=>{d.stop();cSave(d)});
  d.on('.un',()=>{d.stop();const h=d.S.h.pop();if(h){Object.assign(d.S,h,{sel:null,sheet:false,anim:true});callRender(d)}});
  d.on('.sy,.sn,.scrim',()=>{d.stop();d.S.sheet=false;callRender(d)});
 },
 async run(d,c){
  await c.wait(1200);cSel(d,1);await c.wait(900);cSave(d);await c.wait(1300);cSel(d,5);await c.wait(900);cSave(d);
  await c.wait(1300);cSel(d,6);await c.wait(1500);d.S.sheet=false;callRender(d);await c.wait(700);cSave(d);await c.wait(1800);
 }};
/* ---------- map ---------- */
const MPC=()=>{const ap=[L('شقة','Apartment')],vi=L('فيلا','Villa'),di=L('التجمع الخامس','5th Settlement');return[
 {id:'a',n:L('ميفيدا','Mivida'),x:30,y:23,u:[['a','s',3,150,3200000],['a','s',2,110,2400000],['v','s',4,320,9500000],['a','r',2,105,28000],['a','r',3,140,35000],['a','s',3,165,3600000]]},
 {id:'b',n:L('هايد بارك','Hyde Park'),x:68,y:37,u:[['v','s',5,400,14500000],['a','s',3,170,5200000],['a','r',3,160,42000],['v','r',4,350,90000]]},
 {id:'c',n:L('تاج سيتي','Taj City'),x:26,y:50,u:[['a','s',2,95,2100000],['a','s',3,135,2900000],['a','s',3,145,3100000],['a','r',2,100,22000],['a','r',3,130,30000],['a','s',4,190,4300000]]},
 {id:'d',n:L('كايرو فيستيفال سيتي','Cairo Festival City'),x:62,y:60,u:[['a','s',3,155,4100000],['a','r',2,110,32000],['a','s',2,120,3300000]]},
 {id:'e',n:L('لافيستا','La Vista'),x:40,y:74,u:[['a','s',3,140,2700000],['v','s',4,280,8100000],['a','r',3,150,27000],['a','s',2,100,2200000],['a','r',2,95,21000]]},
 {id:'f',n:L('الأندلس','Al Andalus'),x:77,y:80,u:[['a','s',3,130,2300000],['a','r',3,135,24000]]}
].map((c,k)=>{c.d=di;c.u=c.u.map((u,i)=>({ty:u[0]==='v'?vi:ap[0],v:u[0],deal:u[1],r:u[2],a:u[3],p:u[4],code:'A'+(1101+k*10+i),g:k+i}));return c})};
const mpPrice=u=>u.deal==='s'?(u.p/1e6).toLocaleString(lang==='ar'?'ar-EG':'en-US',{maximumFractionDigits:1})+L(' مليون ج.م','M EGP'):N(u.p/1000)+L(' ألف ج.م / شهر','K EGP / month');
function mpSvg(){
 const cols=[0,44,96,150,206,262,320],rows=[0,50,96,158,212,262,316,366,420],pk=['3,4','1,6','5,3','2,1'];let r=11;const rnd=()=>(r=r*16807%2147483647)/2147483647;let b='';
 for(let j=0;j<rows.length-1;j++)for(let i=0;i<cols.length-1;i++){
  const x=cols[i]+5,y=rows[j]+5,w=cols[i+1]-cols[i]-10,h=rows[j+1]-rows[j]-10;if(cols[i]>=206&&rows[j]<96)continue;
  const v=rnd(),k=pk.includes(i+','+j)?'mp-pk':'mp-bl';
  if(k==='mp-bl'&&v<.1)continue;
  b+=k==='mp-bl'&&w>40&&v>.55?`<rect class="${k}" x="${x}" y="${y}" width="${w/2-2}" height="${h}" rx="4"/><rect class="${k}" x="${x+w/2+2}" y="${y}" width="${w/2-2}" height="${h}" rx="4"/>`:`<rect class="${k}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${k==='mp-pk'?12:4}"/>`}
 const mj=['M-10 158H330','M150 -10V430','M-10 384L330 124'];
 return `<svg class="mp-svg" viewBox="0 0 320 420" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect class="mp-rd" width="320" height="420"/><path class="mp-wt" d="M206 0H320V106C292 98 272 114 250 94 232 78 216 54 206 0Z"/>${b}${mj.map(d=>`<path class="mp-mc" d="${d}"/>`).join('')}${mj.map(d=>`<path class="mp-mf" d="${d}"/>`).join('')}<circle class="mp-mc" cx="150" cy="158" r="12"/><circle class="mp-mf" cx="150" cy="158" r="8"/><text class="mp-tx" text-anchor="middle" x="86" y="146">${L('التجمع الخامس','5th Settlement')}</text><text class="mp-tx" text-anchor="middle" x="214" y="304">${L('طريق التسعين','90th Street')}</text></svg>`;
}
function mpMatch(S){return u=>(!S.deal||u.deal===S.deal)&&(!S.rooms||(S.rooms===5?u.r>=5:u.r===S.rooms))&&(!S.pt||u.v===S.pt)}
function mpUpd(d){
 const S=d.S,s=d.st,C=MPC(),mt=mpMatch(S);
 $$('.mp-dl .chip',s).forEach(x=>x.setAttribute('aria-pressed',(x.dataset.d||'')===S.deal));
 const rb=$('.mp-rb',s);rb.classList.toggle('on',!!S.rooms);rb.textContent=S.rooms?`${S.rooms}${S.rooms>=5?'+':''} ${L('غرف','rooms')}`:L('الغرف','Bedrooms');
 const ft=$('.mp-ft',s);ft.classList.toggle('on',!!S.pt);$('span',ft).textContent=L('فلاتر','Filters')+(S.pt?' (1)':'');
 C.forEach(c=>{const n=c.u.filter(mt).length,p=$(`.mp-pin[data-id="${c.id}"]`,s);c.f=n;$('.pc',p).textContent=`(${N(n)})`;p.classList.toggle('off',!n);}) ;
 if(S.sel&&!C.find(c=>c.id===S.sel).f){S.sel=null;S.exp=false}
 $$('.mp-pin',s).forEach(p=>p.classList.toggle('sel',p.dataset.id===S.sel));
 const sh=$('.mp-sheet',s),c=C.find(c=>c.id===S.sel);sh.classList.toggle('open',!!c&&!S.panel);sh.classList.toggle('exp',S.exp);
 if(c){const us=c.u.filter(mt),ex=us[0];
  sh.innerHTML=`<div class="mp-sh">${photo(ex.g,"mp-th")}<div class="mp-tx2"><b>${c.n}</b><small>${N(us.length)} ${L('وحدة متاحة','available')} · ${c.d}</small><span class="mp-ex">${L('مثال','Example')}${L('، ',' · ')}${mpPrice(ex)}</span></div><button class="mp-x" type="button" aria-label="${L('إغلاق','Close')}">${ic('x')}</button></div><div class="mp-ul">${us.map(u=>`<div class="mp-u">${photo(u.g,"mp-th")}<div><b>${u.ty} · ${c.n}</b><div class="chips"><span class="pill ok">${u.ty}</span><span class="pill ok">${u.code}</span><span class="pill ${u.deal==='r'?'gold':'ok'}">${u.deal==='r'?L('إيجار','Rent'):L('بيع','Sale')}</span></div><small>${N(u.r)} ${L('غرف','rooms')}${L('، ',' · ')}${N(u.a)} ${L('م²','m²')}</small><strong>${mpPrice(u)}</strong></div></div>`).join('')}</div>`}
 const pn=$('.mp-pn',s);pn.classList.toggle('open',S.panel);
 $$('.mp-pn [data-r]',s).forEach(x=>x.setAttribute('aria-pressed',+x.dataset.r===(S.rooms||0)));
 $$('.mp-pn [data-t]',s).forEach(x=>x.setAttribute('aria-pressed',x.dataset.t===S.pt));
 $('.mp-reset',s).hidden=!S.pt;
}
DEFS.map={
 init(d){
  const st=f=>(t)=>{d.stop();f(t);mpUpd(d)};
  d.on('.mp-pin',st(t=>{d.S.sel=t.dataset.id;d.S.exp=true;d.S.panel=false}));
    d.on('.mp-x',st(()=>{d.S.sel=null;d.S.exp=false}));
  d.on('.mp-dl .chip',st(t=>{d.S.deal=t.dataset.d===d.S.deal?'':t.dataset.d||''}));
  d.on('.mp-rb',st(()=>{d.S.panel=true}));
  d.on('.mp-ft',st(()=>{d.S.panel=!d.S.panel}));
  d.on('.mp-pn-x',st(()=>{d.S.panel=false}));
  d.on('.mp-pn [data-r]',st(t=>{d.S.rooms=+t.dataset.r||0}));
  d.on('.mp-pn [data-t]',st(t=>{d.S.pt=t.dataset.t===d.S.pt?'':t.dataset.t}));
  d.on('.mp-reset',st(()=>{d.S.pt=''}));
 },
 build(d){
  d.S={sel:null,exp:false,deal:'',rooms:0,pt:'',panel:false};
  const C=MPC();
  d.st.innerHTML=scr(hd('',L('خريطة العقارات','Map Explorer')),`<div class="mp-cap">${L('اختار مشروع على الخريطة عشان تشوف الوحدات المتاحة','Tap a compound pin to see available units')}</div>
  <div class="mp-fl"><span class="mp-dl chips"><button type="button" class="chip" data-d="" aria-pressed="true">${L('كل الوحدات','All deals')}</button><button type="button" class="chip" data-d="s" aria-pressed="false">${L('بيع','Sale')}</button><button type="button" class="chip" data-d="r" aria-pressed="false">${L('إيجار','Rent')}</button></span><button type="button" class="chip mp-rb"></button><button type="button" class="chip mp-ft">${ic('funnel')}<span></span></button></div>
  <div class="mp-f">${mpSvg()}<div class="mp-s"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON.pin}</svg><span>${L('ابحث عن كمبوند أو منطقة','Search a compound or area')}</span><em>${L('روح','Go')}</em></div>
   ${C.map(c=>`<button type="button" class="mp-pin" data-id="${c.id}" style="left:${c.x}%;top:${c.y}%"><span class="pn">${c.n}</span><span class="pc"></span></button>`).join('')}
   <div class="mp-pn"><div class="mp-ph"><b>${L('فلاتر','Filters')}</b><button type="button" class="mp-pn-x" aria-label="${L('إغلاق','Close')}">${ic('x')}</button></div><h6>${L('الغرف','Bedrooms')}</h6><div class="chips">${[[0,L('كل الغرف','Any rooms')],[2,''],[3,''],[4,''],[5,'']].map(r=>`<button type="button" class="chip" data-r="${r[0]}" aria-pressed="false">${r[1]||`${r[0]}${r[0]>=5?'+':''} ${L('غرف','rooms')}`}</button>`).join('')}</div><h6>${L('نوع الوحدة','Property type')}</h6><div class="chips"><button type="button" class="chip" data-t="a" aria-pressed="false">${L('شقة','Apartment')}</button><button type="button" class="chip" data-t="v" aria-pressed="false">${L('فيلا','Villa')}</button></div><h6>${L('الميزانية','Budget')}</h6><div class="fg"><div class="fld"><small>${L('من (مثلا 3m)','From (e.g. 3m)')}</small></div><div class="fld"><small>${L('إلى (مثلا 6m)','To (e.g. 6m)')}</small></div></div><button type="button" class="btn-l mp-reset" hidden>${L('مسح الفلاتر','Clear filters')}</button></div>
   <div class="mp-sheet"></div></div>`);
  mpUpd(d);
 },
 async run(d,c){
  const S=d.S,u=()=>mpUpd(d);
  if(RM){S.sel='a';S.exp=true;u();return}
  await c.wait(1300);S.sel='a';S.exp=true;u();await c.wait(2600);S.sel=null;S.exp=false;u();
  await c.wait(700);S.deal='r';u();await c.wait(1500);S.sel='b';S.exp=true;u();await c.wait(1800);S.sel=null;u();await c.wait(500);S.deal='';u();
  await c.wait(900);S.panel=true;u();await c.wait(800);S.rooms=3;u();await c.wait(900);S.pt='a';u();await c.wait(900);S.panel=false;u();await c.wait(1300);S.sel='c';S.exp=true;u();await c.wait(1900);
  S.sel=null;S.rooms=0;S.pt='';u();await c.wait(1000);
 }};
/* ---------- feature marquee ---------- */
const FEAT=[['أوامر صوتية','Voice commands'],['استيراد من واتساب','WhatsApp import'],['استيراد Excel','Excel import'],['ليدز فيسبوك','Facebook leads'],['عداد الليد الجديد','New-lead timer'],['الخطوة الجاية','Next actions'],['متابعة تلقائية','Auto follow-up'],['تنبيهات على الموبايل والموقع','Alerts on phone and web'],['طلبات العملاء والمطابقة','Client requests that match units'],['سعر السوق للمنطقة','Market prices by area'],['إعلانات جاهزة','Ready ads'],['لينك للعميل','Client link'],['قوايم مكالمات','Call lists'],['لوحة الليدز','Lead board'],['الخريطة','Map'],['مقارنة الوحدات','Compare units'],['ترشيحات العميل','Client shortlist'],['تأكيد المالك','Owner confirmation'],['المطلوب أول سنة','First-year cash'],['مراجعة رسايل واتساب','WhatsApp review list'],['مشاريع المطورين','New projects'],['جداول السداد','Payment schedules'],['الصفقات والعمولات','Deals and commissions'],['أهداف الشهر','Monthly targets'],['عقود الإيجار','Leases'],['توزيع الليدز بالدور','Round robin','agency'],['تكلفة الليد','Cost per lead','agency'],['صلاحيات الفريق','Team roles','agency'],['سجل النشاط','Activity log'],['تطبيق تليجرام المصغّر','Telegram mini app']];
function buildMarquee(){
 $$('.mq').forEach(r=>{const set=FEAT.filter((_,i)=>i%2===+r.dataset.row).map(f=>`<span class="mc"${f[2]?' data-only="agency"':''}>${lang==='ar'?f[0]:f[1]}</span>`).join('');
  r.innerHTML=`<div class="track">${set+set}<span class="mq-dup" aria-hidden="true">${set+set}</span></div>`});
}
/* ---------- plans ---------- */
let period=1;
/* Plan data: window.WH_PLANS if present, else the fallback below (mirrors WehdatHub-Server/domain/plans.js). */
const FALLBACK={
 plans:[{id:'solo',name:['سولو','Solo'],seats:1,units:1000,credits:400,prices:{1:199}},
  {id:'team',name:['فريق','Team'],seats:5,units:5000,credits:2000,prices:{1:599}},
  {id:'office',name:['مكتب','Office'],seats:15,units:'unlimited',credits:6000,prices:{1:1790,6:9666,12:17900}},
  {id:'agency',name:['شركة','Agency'],seats:25,units:'unlimited',credits:10000,prices:{6:16146,12:29900}}],
 bundles:[{credits:200,price:99},{credits:500,price:229},{credits:1000,price:399},{credits:2500,price:899}],
 trial:{days:14,units:50,credits:80}};
// Solo and Team are sold monthly only on this page, whatever longer periods the server still lists.
const MONTHLY=['solo','team'],mo=ps=>ps.map(p=>MONTHLY.includes(p.id)&&p.prices[1]!=null?{...p,prices:{1:p.prices[1]}}:p);
const WH=()=>{const w=DATA.plans?DATA:window.WH_PLANS;return w&&Array.isArray(w.plans||w)?{plans:mo(w.plans||w),bundles:w.bundles||FALLBACK.bundles,trial:w.trial||FALLBACK.trial}:FALLBACK};
const PX=()=>[L('صفحة الفريق والوحدات الخاصة','Team page + private units'),L('تسليم الليدز ورؤية الكل','Assign leads, see all'),L('التوزيع بالدور وقواعد الليدز','Round robin + lead rules'),L('المصادر وتكلفة الإعلان','Sources & ad cost'),L('تحليل الصفقات اللي اتقفلت وما تمتش','Win / loss')];
const PXI={team:[0,1],office:[2,3,4],agency:[2,3,4]};
const PNM=p=>L(p.name[0],p.name[1]);
const MLAB=m=>m===1?L('شهري','Monthly'):m===6?L('٦ شهور','6 months'):L('سنة','Yearly');
const PER=m=>m===1?L('في الشهر','per month'):m===6?L('لـ ٦ شهور','for 6 months'):L('في السنة','per year');
const strike=(p,m)=>{const q=p.prices;if(m===1)return null;if(q[1])return q[1]*m;return m===12&&q[6]?q[6]*2:null};
const visPlans=()=>{const ag=document.documentElement.dataset.view==='agency',ids=ag?['team','office','agency']:['solo'];return ids.map(id=>WH().plans.find(p=>p.id===id)).filter(Boolean)};
const offered=ps=>[1,6,12].filter(m=>ps.some(p=>p.prices[m]!=null));
const USR=n=>n===1?L('مستخدم واحد','1 user'):`${N(n)} ${L(n<=10?'مستخدمين':'مستخدم','users')}`;
function renderBill(){
 const ps=visPlans(),ms=offered(ps);if(!ms.includes(period))period=ms.includes(12)&&document.documentElement.dataset.view==='agency'?12:ms[0];
 $('#bill').hidden=ms.length<2;$('#bill').innerHTML=ms.map(m=>{const d=Math.max(0,...ps.map(p=>{const v=p.prices[m],f=strike(p,m);return v&&f?Math.round((1-v/f)*100):0}));return `<button type="button" role="tab" data-p="${m}" aria-selected="${m===period}"><span>${MLAB(m)}</span>${d?`<em class="dsc">${L('وفّر','Save')} ${N(d)}${lang==='ar'?'٪':'%'}</em>`:''}</button>`}).join('');
}
function swapPlans(){
 if(RM){renderPlans();return}
 $$('.pp').forEach(e=>e.classList.add('out'));clearTimeout(swapPlans.t);swapPlans.t=setTimeout(renderPlans,170);
}
function renderPlans(){
 const ag=document.documentElement.dataset.view==='agency',D=WH(),ps=visPlans();renderBill();
 const t=D.trial,tc=(n,t2)=>`<span class="tc"><b>${N(n)}</b> <span>${t2}</span></span>`;
 const tier=(ag?t.team:t.solo)||t;
 const trialOpen=DATA.signupOpen&&tier.enabled!==false;
 $('#trialFaq').hidden=!trialOpen;
 $('.trial').innerHTML=trialOpen
  ?`<span class="tl">${L('فترة التجربة:','Free trial:')}</span>${tc(tier.days,L('يوم ببلاش','days free'))}${ag&&tier.seats?tc(tier.seats,L('مستخدمين','users')):''}${tc(tier.units,L('وحدة','units'))}${tc(tier.credits,ag?L('رصيد للفريق','shared AI credits'):L('رصيد للذكاء الاصطناعي','AI credits'))}<span class="tc"><span>${L('من غير كارت بنكي','No credit card needed')}</span></span>`
  :'';
 $('#planCards').className='plans n'+ps.length;$('#planCards').innerHTML=ps.map(p=>{const v=p.prices[period],f=strike(p,period),X=PX();
  const have=[1,6,12].filter(m=>p.prices[m]!=null).map(MLAB).join(L('، ',', '));
  // A monthly-only plan keeps its card at 6 or 12 months: show its monthly price and say it's monthly only.
  const mOnly=v==null&&p.prices[1]!=null&&!p.prices[6]&&!p.prices[12];
  const price=mOnly?`<s class="was gh">&nbsp;</s><div class="pr"><b>${N(p.prices[1])}</b><small>${EGP()}</small></div><div class="pu">${PER(1)}</div><div class="eq">${L('شهري بس','Monthly only')}</div><span class="save gh">&nbsp;</span>`:v==null?`<div class="na">${L('مش متاحة بالمدة دي','Not offered for this period')}<small>${L('متاحة: ','Available: ')}${have}</small></div>`:`${f?`<s class="was">${N(f)} ${EGP()}</s>`:'<s class="was gh">&nbsp;</s>'}<div class="pr"><b>${N(v)}</b><small>${EGP()}</small></div><div class="pu">${PER(period)}</div>${period>1?`<div class="eq">${L(`يعني ${N(Math.round(v/period))} ج.م في الشهر`,`That is ${N(Math.round(v/period))} EGP a month`)}</div>`:'<div class="eq"></div>'}${f?`<span class="save">${L('وفّر','Save')} ${N(f-v)} ${EGP()}</span>`:'<span class="save gh">&nbsp;</span>'}`;
  const tierOpen=p.id==='solo'?(!t.solo||t.solo.enabled!==false):p.id==='team'?(!t.team||t.team.enabled!==false):false;
  const cta=!DATA.signupOpen||ag||!tierOpen?`<a class="btn btn-o" href="#book">${L('احجز عرض','Book a demo')}</a>`:`<a class="btn btn-p" href="/app/signup?lang=${lang}">${L('جرّب ببلاش','Start free trial')}</a>`;
  const li=(i,x)=>`<li><span class="ci">${ic(i)}</span>${x}</li>`;
  return `<div class="pl"><h3>${PNM(p)}</h3><div class="pp">${price}</div><ul>${li('users',USR(p.seats))}${li('home',p.units==='unlimited'?L('وحدات بلا حدود','Unlimited units'):N(p.units)+' '+L('وحدة','units'))}${li('spark',N(p.credits)+' '+L('رصيد الذكاء الاصطناعي في الشهر','AI credits a month'))}${(PXI[p.id]||[]).map(k=>li('check',X[k])).join('')}</ul>${cta}</div>`}).join('');
 $('#aiUse').innerHTML=[[L('أوامر صوتية','Voice commands'),3],[L('طلب مكتوب','A typed request'),1]].map(u=>`<li><span>${u[0]}</span><b>${N(u[1])} ${L('رصيد',u[1]===1?'credit':'credits')}</b></li>`).join('');
 $('#bundles').innerHTML=D.bundles.map(b=>`<div class="bn"><span class="bn-c">${N(b.credits)} ${L('رصيد','credits')}</span><b class="bn-p">${N(b.price)} ${EGP()}</b></div>`).join('');
 renderCmp();
}
let cmpSel=-1;
function renderCmp(){
 const ps=visPlans(),U=L('بلا حدود','Unlimited'),Y=true,X=false;
 const fl=ids=>ps.map(p=>ids.includes(p.id));
 const G=[[L('الأساسي','Essentials'),[[L('الوحدات','Units'),ps.map(p=>p.units==='unlimited'?U:N(p.units))],[L('المستخدمين','Users'),ps.map(p=>N(p.seats))],[L('رصيد الذكاء الاصطناعي في الشهر','AI credits a month'),ps.map(p=>N(p.credits))]]],
  [L('الفريق','Team'),[[L('صفحة الفريق والوحدات الخاصة','Team page + private units'),fl(['team','office','agency'])],[L('تسليم الليدز ورؤية الكل','Assign leads, see all'),fl(['team','office','agency'])]]],
  [L('الإدارة','Management'),[[L('التوزيع بالدور وقواعد الليدز','Round robin + lead rules'),fl(['office','agency'])],[L('المصادر وتكلفة الإعلان','Sources & ad cost'),fl(['office','agency'])],[L('دور قائد الفريق','Team lead role'),fl(['office','agency'])],[L('دور مدخل البيانات','Data entry role'),fl(['office','agency'])],[L('تحليل الصفقات اللي اتقفلت وما تمتش','Win / loss'),fl(['office','agency'])]]]];
 if(cmpSel<0||cmpSel>=ps.length)cmpSel=0;
 const price=p=>{const v=p.prices[period];return v!=null?N(v)+' '+EGP():p.prices[1]!=null?N(p.prices[1])+' '+EGP()+' '+L('شهري','monthly'):L('مش متاحة','Not offered')};
 const mk=v=>v===true?'<span class="mk y" role="img" aria-label="'+L('أيوه','Yes')+'">'+ic('check')+'</span>':v===false?'<span class="mk n" role="img" aria-label="'+L('لأ','No')+'">—</span>':'<b class="nv">'+v+'</b>';
 $('#cmp').innerHTML='<thead><tr><th></th>'+ps.map(p=>'<th><b>'+PNM(p)+'</b><small>'+price(p)+'</small><em>'+PER(period)+'</em></th>').join('')+'</tr></thead>'+G.map(g=>'<tbody><tr class="cg"><th colspan="'+(ps.length+1)+'">'+g[0]+'</th></tr>'+g[1].map(r=>'<tr><th scope="row">'+r[0]+'</th>'+r[1].map(v=>'<td>'+mk(v)+'</td>').join('')+'</tr>').join('')+'</tbody>').join('');
 const c=cmpSel;
 $('#cmpL').innerHTML='<div class="seg cmp-seg" role="tablist">'+ps.map((p,k)=>'<button type="button" role="tab" data-c="'+k+'" aria-selected="'+(k===cmpSel)+'">'+PNM(p)+'</button>').join('')+'</div><div class="cl-p"><div class="cl-hd"><b>'+PNM(ps[c])+'</b><span>'+price(ps[c])+' <em>'+PER(period)+'</em></span></div>'+G.map(g=>'<h5>'+g[0]+'</h5><ul>'+g[1].map(r=>'<li><span>'+r[0]+'</span>'+mk(r[1][c])+'</li>').join('')+'</ul>').join('')+'</div>';
}
/* ---------- forms ---------- */
function initForm(){
 const f=$('#bkForm');
 if(!DATA.signupOpen){
  document.documentElement.classList.add('no-signup');
  $$('a[href="#book"]').forEach(el=>el.removeAttribute('data-only'));
 }
 // The install page links to #try when a store link is unavailable.
 if(!DATA.signupOpen||location.hash==='#try'||DATA.sent||DATA.err){
  $('.bk-h[data-only="solo"]').remove();
  $('#try').removeAttribute('data-only');
  $('.bk').removeAttribute('data-only');
 }
 if(DATA.sent){f.outerHTML=`<div class="card bk-ok" id="bkOk" role="status" tabindex="-1"><h3 data-ar="وصلنا طلبك" data-en="We got your request"></h3><p data-ar="فريق المبيعات هيكلمك خلال يوم عمل." data-en="Our sales team will call you within one working day."></p></div>`;applyLang();$('#bkOk').scrollIntoView();return}
 if(DATA.err){const n=DATA.err==='rate'?'phone':DATA.err;if(n==='agency'||n==='team')setView('agency');const m={name:['اكتب اسمك','Please enter your name'],phone:['اكتب رقم موبايل صحيح','Please enter a valid mobile number'],agency:['اكتب اسم الشركة','Please enter the agency name'],team:['اكتب عدد البروكرز','Please enter the number of brokers']}[n],e=$('#e-'+n),i=$('#f-'+n);
  if(DATA.err==='rate')e.textContent=L('طلبات كتير؛ جرب بعد شوية.','Too many requests; try again later.');else if(m)e.textContent=L(m[0],m[1]);
  if(i){i.classList.add('bad');i.setAttribute('aria-invalid',true)}}
 f.addEventListener('submit',e=>{
  const ag=document.documentElement.dataset.view==='agency',el=n=>$('#f-'+n),v=n=>el(n).value.trim(),en=n=>$('#e-'+n),bad=[];
  const ph=v('phone').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[\s\-]/g,'');
  const chk=(n,ok,m)=>{en(n).textContent=ok?'':m;el(n).classList.toggle('bad',!ok);el(n).setAttribute('aria-invalid',!ok);if(!ok)bad.push(n)};
  chk('name',v('name').length>1,L('اكتب اسمك','Please enter your name'));
  if(ag)chk('agency',v('agency').length>1,L('اكتب اسم الشركة','Please enter the agency name'));
  chk('phone',/^(\+?20|0)?1[0125]\d{8}$/.test(ph),L('اكتب رقم موبايل صحيح','Please enter a valid mobile number'));
  if(ag)chk('team',/^\d{1,4}$/.test(v('team'))&&+v('team')>=1&&+v('team')<=1000,L('اكتب عدد البروكرز من ١ لـ ١٠٠٠','Enter 1 to 1,000 brokers'));
  if(bad.length){e.preventDefault();el(bad[0]).focus()}
 });
}

/* ---------- stories: new screens ---------- */
const clk=s=>{const m=Math.floor(s/60),x=s%60;return `${N(m)}:${x<10?N(0):''}${N(x)}`};
const press=async(c,b)=>{b.classList.add('press');await c.wait(260);b.classList.remove('press')};
// 1a: a Facebook lead lands and the home card starts its reply timer
DEFS.nlead={
 once:true,
 init(d){d.on('.tmr-a button',()=>{d.stop();$('.tmr',d.st).innerHTML='<b>'+L('سجّل نتيجة التواصل عشان الليد يفضل معاك','Log the outcome to keep this lead')+'</b>';$('.ntf',d.st).classList.remove('on')})},
 build(d){
  d.st.innerHTML=scr(hd(L('صباح الخير','Good morning'),L('الشاشة الرئيسية','Home screen')),`<div class="tmr">
  <div class="tmr-h"><span class="fb-i" aria-hidden="true">f</span><span><b>${L('ليد جديد من فيسبوك','New Facebook lead')}</b><small>${L('محمد · شقة ٣ غرف في مدينتي','Mohamed · 3-room flat in Madinaty')}</small></span></div>
  <div class="tmr-t"><span>${L('اتصل في أول ١٥ دقيقة','Call within 15 minutes')}</span><b class="tmr-c">${clk(900)}</b></div>
  <div class="prog"><i></i></div>
  <div class="tmr-a"><button type="button" class="btn-m cl">${ic('phone')}${L('اتصل','Call')}</button><button type="button" class="btn-l">${ic('wa')}${L('واتساب','WhatsApp')}</button></div></div>
  <div class="t">${L('النهارده','Today')}</div><div class="rows">${hrow(['clock',L('معاينة ١٢:٣٠ م','Showing at 12:30 PM'),L('التجمع · شقة A1044','New Cairo · flat A1044'),''])}${hrow(['phone',L('متابعة ٤:٠٠ م','Follow-up at 4:00 PM'),L('سارة · فيلا في زايد','Sara · villa in Zayed'),''])}</div>`,
  `<div class="ntf"><b>${L('🔔 ليد جديد من فيسبوك','🔔 New Facebook lead')}</b><small>${L('محمد عايز شقة ٣ غرف في مدينتي','Mohamed wants a 3-room flat in Madinaty')}</small></div>`);
 },
 async run(d,c){
  const s=d.st,card=$('.tmr',s);await c.wait(700);$('.ntf',s).classList.add('on');await c.wait(1800);$('.ntf',s).classList.remove('on');
  await c.wait(400);card.classList.add('on');await c.wait(600);
  for(let t=0;t<=240;t+=12){$('.tmr-c',s).textContent=clk(900-t);$('.prog',s).style.setProperty('--w',Math.round(100-t/9)+'%');await c.wait(90)}
  await c.wait(900);
 }};
// 1b: no answer, so pick the next action and its time

let role='broker',arrived=false,done=false,detail='',gallery='web',report='web';
function renderHero(){
 $('#matches').innerHTML=`<b class="found">${L('٣ وحدات مطابقة','3 matching units')}</b>`+UL().map((u,i)=>`<span class="match-row"><img width="58" height="48" src="${demoPhoto(i)}" alt=""><strong>${u.place}</strong><span>${N(u.price)} ${EGP()}</span></span>`).join('');
}
// The app's bottom menu for each role (roleNav.ts in the app).
function appMenu(r){
 const M={leads:['user',L('الليدز','Leads')],units:['building',L('الوحدات','Units')],search:['search',L('بحث','Search')],calendar:['calendar',L('التقويم','Calendar')],team:['users',L('الفريق','Team')],summary:['chart',L('الملخص','Summary')],more:['menu',L('المزيد','More')]};
 return {broker:['leads','units','search','calendar','more'],lead:['team','leads','search','units','more'],manager:['team','leads','search','summary','more']}[r].map(k=>M[k]);
}
function widgets(){
 const visits=TD().s[1].map(([, ,place,time])=>time+' · '+place);
 const team=role!=='broker';
 const labels={
  late:['phone',L('مكالمات متأخرة','Overdue calls'),[L('سارة · من ساعة','Sara · 1 hour late'),L('عمر · من نص ساعة','Omar · 30 min late')]],
  waiting:['clock',L('مستنيين أول مكالمة','Awaiting first call'),[L('نور · من ساعتين','Nour · 2 hours'),L('علي · من ساعة ونص','Ali · 90 minutes')]],
  visits:['pin',L('معاينات النهارده','Today’s showings'),team?visits.map((v,i)=>v+' · '+BRK()[[0,1,3][i]].n):visits.slice(0,2)],
  goal:['bolt',L('تارجت الشهر','Monthly target'),[L('٣ من ٤ صفقات','3 of 4 deals'),L('١٥٠ ألف من ٢٠٠ ألف جنيه عمولة','EGP 150K of 200K commission')],L('٧٥٪','75%')],
  assign:['users',L('ليدز من غير بروكر','Unassigned leads'),[L('ياسمين · فيسبوك','Yasmin · Facebook'),L('مروان · الموقع','Marwan · Website')]],
  stuck:['user',L('ليدز واقفة','Stalled leads'),[L('نهى · تفاوض','Noha · Negotiation'),L('زياد · مهتم','Ziad · Interested')]],
  approvals:['check',L('طلبات محتاجة موافقة','Pending approvals'),[L('أحمد · كشف تفاصيل المالك','Ahmed · Owner details')]]
 };
 const order={broker:['late','waiting','visits','goal'],lead:['waiting','late','stuck','visits'],manager:['assign','waiting','late','visits','approvals']}[role];
 const action=role==='manager'?L('سلّم الليد لسلمى','Assign to Salma'):L('سجّل المكالمة','Log call');
 const name={broker:L('أحمد','Ahmed'),lead:L('سلمى','Salma'),manager:L('جنى','Jana')}[role];
 $('#roleHint').textContent={broker:L('ليد جديد؟ شوف الوقت المتبقي وسجّل مكالمتك من نفس الكارت.','See how much time is left and log the call right on the card.'),lead:L('تابع مين لسه مستني مكالمة من فريقك ومواعيد المعاينات.','See who is waiting for your team to call and check upcoming showings.'),manager:L('وزّع الليدز اللي ملهاش بروكر وراجع طلبات الفريق.','Assign unclaimed leads and review team requests.')}[role];
 $('#incoming').textContent=arrived||done?L('جرّب تاني','Reset demo'):L('جرّب وصول ليد جديد','Simulate a new lead');
 $$('#roles button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.role===role));
 if(arrived&&role==='manager')labels.assign[2].unshift(L('محمد · فيسبوك','Mohamed · Facebook'));
 const active=labels[detail];
 $('#smartPhone').innerHTML=`<div class="screen smart">
 <div class="smart-top"><strong>${mockLogo()}</strong>${ic('bell')}</div>
 <strong>${L('أهلاً يا ','Welcome, ')}${name}</strong>
 <div class="smart-top"><b>${L('النهارده','Today')}</b><span>${{broker:L('أنا','Me'),lead:L('الفريق','Team'),manager:L('الشركة','Agency')}[role]}</span></div>
 <div aria-live="polite">${arrived?`<div class="live-demo"><b>${L('ليد جديد من فيسبوك','New Facebook lead')}</b><p>${L('محمد · شقة في مدينتي','Mohamed · Madinaty flat')}</p><strong>${role==='manager'?L('مستني توزيع','Unassigned'):L('باقي ٤ دقايق','4 minutes left')}</strong><button data-log>${action}</button></div>`:done?`<b>${role==='manager'?L('اتسلّم لسلمى','Assigned to Salma'):L('اتسجّلت المكالمة','Call logged')}</b>`:''}</div>
 <b>${L('ابدأ من هنا','Start here')}</b>
 <div class="smart-grid">${order.map(k=>{const [icon,title,rows,count]=labels[k];return `<button data-widget="${k}">${ic(icon)}<span>${title}</span><strong>${count||N(rows.length)}</strong></button>`}).join('')}</div>
 <div class="smart-search">${ic('mic')}${L('ابحث أو اسأل','Search or ask')}</div>
 <div class="smart-nav" aria-hidden="true">${appMenu(role).map(([i,t])=>`<span>${ic(i)}${t}</span>`).join('')}</div>
 ${active?`<div class="smart-detail"><button data-back>${L('رجوع','Back')}</button><strong>${active[1]}</strong>${active[2].map(row=>`<p>${row}</p>`).join('')}</div>`:''}</div>`;
}
function resetRole(next){
 role=next;arrived=done=false;detail='';widgets();
}
function showCapture(){
 const choices={
  web:[L('ملخص الشركة','Agency dashboard'),L('راجع الليدز والصفقات والعمولات على الموقع وعلى الموبايل.','Review leads, closed deals and commissions on desktop and mobile.')],
  team:[L('أداء الفريق','Team performance'),L('قارن وقت الرد والمكالمات والمعاينات والصفقات لكل بروكر.','Compare response times, calls, showings and deals by broker.')],
  targets:[L('تارجت كل بروكر','Individual targets'),L('شوف كل بروكر حقّق كام من تارجت الصفقات والعمولة الشهر ده.','See each broker’s progress against their monthly deal and commission targets.')],
  campaigns:[L('الحملات','Campaigns'),L('قارن مصاريف كل منصة بالليدز اللي جابتها، وشوف تكلفة الصفقة في كل حملة.','Compare spend and leads by platform, then check the cost per deal for each campaign.')],
  units:[L('الوحدات','Inventory'),L('راجع صور الوحدات وأسعارها وفلتر المتاح للبيع أو الإيجار.','Browse photos and prices and filter homes for sale or rent.')],
  projects:[L('مشاريع المطورين','Projects'),L('قارن بيانات المشاريع اللي مكتبك ضافها.','Compare project details entered by your agency.')]
 };
 const agency=document.documentElement.dataset.view==='agency';
 const keys=agency?Object.keys(choices):['units','projects'];
 if(!keys.includes(gallery))gallery=keys[0];
 $('#screenMenu').innerHTML=keys.map(k=>`<button data-shot="${k}" aria-pressed="${gallery===k}">${choices[k][0]}</button>`).join('');
 $('#screenInfo').textContent=choices[gallery][1]+' '+L('دوس على الصورة عشان تكبّرها.','Select a screen to enlarge it.');
 $('#reportRange').hidden=gallery!=='web';
 $$('#reportRange button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.report===report));
 if(gallery==='web'&&report!=='web')$('#screenInfo').textContent=report==='week'
  ?L('آخر ٧ أيام على الموقع. دوس على الصورة عشان تكبّرها.','The last seven days on the web dashboard. Select the screen to enlarge it.')
  :L('أداء عبد الله في آخر ٣٠ يوم. دوس على الصورة عشان تكبّرها.','Abdallah’s last 30 days on the web dashboard. Select the screen to enlarge it.');
 const section=$('.tour-shots');
 section.classList.toggle('campaign-shots',gallery==='campaigns');
 if(gallery==='campaigns'){
  section.innerHTML=campaignShots(['campaigns','platform','campaign-table']);
  return;
 }
 const shots=gallery==='web'?(report==='web'?['web','dashboard']:[report]):gallery==='units'?['stock','units']:[gallery];
 $('.tour-shots').innerHTML=shots.map(k=>`<button class="${['dashboard','units','projects'].includes(k)?'mobile-shot':'web-shot'}" data-zoom><img loading="lazy" src="${DATA.screens[k][lang]}" alt="${(choices[k]||choices[gallery])[0]} · ${['units','projects','dashboard'].includes(k)?L('الموبايل','Mobile'):L('الموقع','Web')}"></button>`).join('');
}
function initTourControls(){
 $('#agencyPreview').onclick=()=>{
  setView('agency');$('#captures').scrollIntoView({block:'start'});
  $('#screenMenu button').focus({preventScroll:true});
 };
 $('#roles').onclick=e=>{if(e.target.dataset.role)resetRole(e.target.dataset.role)};
 $('#incoming').onclick=()=>{
  arrived=!arrived&&!done;done=false;detail='';widgets();
  if(arrived&&innerWidth<=760)$('[data-log]').scrollIntoView({block:'center',behavior:RM?'instant':'smooth'});
 };
 $('#smartPhone').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  const previous=detail;
  detail=b.dataset.widget||'';
  if(b.hasAttribute('data-log')){arrived=false;done=true}
  widgets();
  $(detail?'[data-back]':previous?`[data-widget="${previous}"]`:'#incoming').focus({preventScroll:true});
 };
 $('#reportRange').onclick=e=>{if(e.target.dataset.report){report=e.target.dataset.report;showCapture()}};
 $('#screenMenu').onclick=e=>{
  if(!e.target.dataset.shot)return;
  gallery=e.target.dataset.shot;showCapture();$('#screenMenu [aria-pressed=true]').focus({preventScroll:true});
 };
 const modal=$('#enlarge');
 modal.querySelector('button').onclick=()=>modal.close();
 document.addEventListener('click',e=>{
  const image=e.target.closest('[data-zoom]')?.querySelector('img');
  if(!image)return;
  const full=$('img',modal);full.src=image.src;full.alt=image.alt;modal.showModal();
 });
}

function notificationScreen(title,rows){
 return scr(hd(L('الشاشة الرئيسية','Home screen'),title),`<div class="notice-list">${rows.map(([who,what])=>`<div>${ic('bell')}<b>${who}</b><p>${what}</p></div>`).join('')}</div>`);
}
DEFS.warning={once:true,build(d){
 d.st.innerHTML=notificationScreen(L('تنبيهات أحمد','Ahmed’s alerts'),[
 [L('آخر تنبيه · باقي دقيقتين','Last warning · 2 minutes left'),L('محمد هيتحوّل لزميل لو مسجّلتش تواصل.','Log contact before Mohamed moves to a colleague.')],
 [L('نص المهلة عدّى','Half the time has passed'),L('محمد لسه مستني مكالمتك.','Mohamed is waiting for your call.')],
 [L('ليد جديد من فيسبوك','New Facebook lead'),L('محمد · شقة في مدينتي','Mohamed · Madinaty flat')]]);
},run(){}};
DEFS.handoff={once:true,build(d){
 d.st.innerHTML=notificationScreen(L('تحويل الليد','Lead handoff'),[
 [L('إشعار لسلمى','Salma’s notification'),L('ليد جديد ليكي · محمد، من فيسبوك','New lead for you · Mohamed from Facebook')],
 [L('إشعار لأحمد','Ahmed’s notification'),L('الليد اتحوّل لسلمى.','The lead moved to Salma.')],
 [L('إشعار للمدير','Manager notification'),L('الليد اتحوّل من أحمد لسلمى بعد انتهاء المهلة.','The lead moved from Ahmed to Salma when the response window expired.')]]);
},run(){}};
DEFS.supervisor={once:true,build(d){
 d.st.innerHTML=notificationScreen(L('متابعة الفريق','Team activity'),[
 [L('سلمى حدّدت متابعة','Salma set a follow-up'),L('محمد · بكرة الساعة ١٠ الصبح','Mohamed · Tomorrow at 10 am')],
 [L('سلمى كلّمت محمد','Salma called Mohamed'),L('مهتم بشقة ٣ أوض في مدينتي','Interested in a 3-bedroom flat in Madinaty')]]);
},run(){}};
function campaignShots(keys){
 const titles={campaigns:L('أداء الحملات','Campaign overview'),platform:L('حسب المنصة','By platform'),'campaign-table':L('مقارنة الحملات','Compare campaigns')};
 return keys.map(k=>`<button class="web-shot" data-zoom><img loading="lazy" src="${DATA.screens[k][lang]}" alt="${titles[k]}"></button>`).join('');
}
DEFS.campaigns={once:true,build(d){
 d.st.innerHTML=`<div class="campaign-shots">${campaignShots(['platform','campaign-table'])}</div>`;
},run(){}};
DEFS.targets={once:true,build(d){
 d.st.innerHTML=`<button class="story-shot" data-zoom><img src="${DATA.screens.targets[lang]}" alt="${L('كبّر أهداف الشهر','Enlarge monthly targets')}"></button>`;
},run(){}};

DEFS.match={
 build(d){
  d.st.innerHTML=scr(hd(L('طلب L-0042','Request L-0042'),L('وحدة مطابقة','A match')),`<div class="uc-m">${photo(5,'unit-photo')}<span><b>${L('شقة ٣ غرف · الشيخ زايد','3-room flat · Sheikh Zayed')}</b><small>A1061 · ${N(4600000)} ${EGP()}</small></span></div>
  <div class="t">${L('مطابقة لطلب العميل','Fits the client\'s request')}</div><div class="rows">${[L('الشيخ زايد','Sheikh Zayed'),L('٣ غرف','3 rooms'),L('تحت ٥ مليون','Under 5M')].map(x=>`<div class="mtk">${ic('check')}<span>${x}</span></div>`).join('')}</div>
  <button type="button" class="btn-m sd">${ic('share')}${L('ابعتها للعميل','Send to the client')}</button>`,
  `<div class="ntf"><b>${L('🔔 وحدة جديدة مطابقة لطلب L-0042','🔔 New unit matches request L-0042')}</b><small>${L('الشيخ زايد · ٣ غرف · ٤٫٦ مليون','Sheikh Zayed · 3 rooms · 4.6M')}</small></div>`);
 },
 async run(d,c){
  const s=d.st;await c.wait(600);$('.ntf',s).classList.add('on');await c.wait(1800);$('.ntf',s).classList.remove('on');
  for(const m of $$('.mtk',s)){await c.wait(500);m.classList.add('on')}
  await c.wait(900);await press(c,$('.sd',s));await c.wait(2000);
 }};
// 3b: market price for the area before you list
DEFS.mprice={
 build(d){
  const B=[[22,.45],[26,.75],[29,1],[31,.85],[34,.5],[38,.25]];
  d.st.innerHTML=scr(hd(L('مدينتي · شقق','Madinaty · flats'),L('سعر السوق','Market price')),`<div class="cn">${kpi('',L('متوسط المتر','Average per m²'),29000,EGP())}${kpi('ok',L('وحدتك','Your unit'),30000,L('في النطاق','In range'))}</div>
  <div class="t">${L('سعر المتر في الكمبوند (ألف ج.م)','Price per m² in the compound (thousand EGP)')}</div><div class="vbar mp">${B.map(b=>`<span style="--h:${Math.round(b[1]*100)}%" data-k="${b[0]}"></span>`).join('')}</div>
  <div class="mp-x">${B.map(b=>`<small>${N(b[0])}</small>`).join('')}</div>
  <p class="mp-n">${L('من وحدات شركتك في نفس الكمبوند.','From your company\'s units in the same compound.')}</p>`);
 },
 async run(d,c){const s=d.st;await c.wait(500);$('.vbar',s).classList.add('on');cuAll(s);await c.wait(1400);$('[data-k="29"]',s).classList.add('you');await c.wait(3000)}};

/* ---------- groups: tab list + ONE device per group ---------- */
const STO=['s1','s2','s3','s4'];
const GRP=[
 {id:'s1',t:[['nlead',6,0,'','s1a'],['warning',5,0,'','s1b'],['handoff',5,0,'','s1c'],['supervisor',5,0,'','s1d']]},
 {id:'s2',t:[['req',7,0,'','s2a'],['match',6,0,'','s2b'],['link',12,0,'','s2c']]},
 {id:'s3',t:[['voice',9,0,'','s3a'],['mprice',5,0,'','s3b'],['ads',7,0,'','s3c']]},
 {id:'s4',t:[['showing',5,0,'','s4a'],['home',7,0,'','s4b'],['targets',5,1,location.host+'/app/dashboard','s4c'],['team',6,0,'','s4d'],['campaigns',6,1,location.host+'/app/campaigns','s4e']]},
 {id:'g1',t:[['voice',16],['wa',10],['map',14],['xl',9,1,location.host+'/app/units/import']]},
 {id:'gp',t:[['pask',11],['pinfo',9],['pplan',10],['pfiles',10]]},
 {id:'g2',t:[['home',9],['leads',16],['calls',10]]},
 {id:'g3',t:[['showing',6],['team',9],['rr',9],['board',8,1,location.host+'/app/leads/board'],['src',8,1,location.host+'/app/sources'],['priv',8]]}];
const GTX=()=>({
 voice:[L('قولها بصوتك: دوّر أو ضيف','Just say it: search or add'),L('اطلب أي حاجة بصوتك، التطبيق يفهم ويعمل','Ask by voice; the app understands and does it')],
 wa:[L('شيّر جروب الواتساب، والوحدات تتسجل لوحدها','Share a WhatsApp group. The units save themselves.'),L('اعمل تصدير للشات، وراجع واحفظ دفعة واحدة','Export the chat, then check and save in one go')],
 map:[L('شوف وحداتك على الخريطة، بدل ما تدوّر في قوايم','See your units on the map instead of digging through lists'),L('دوس على أي مكان تشوف الوحدات اللي فيه','Tap a place to see its units')],
 ads:[L('إعلان جاهز بلوجو شركتك','A ready ad with your logo'),L('اختار المنصة، والنص والصورة يتجهزوا لوحدهم','Pick the platform; the text and photo get ready')],
 link:[L('العميل فتح اللينك؟ هتعرف في ساعتها','Client opened your link? You know right away.'),L('ابعت لينك الوحدة على واتساب، وحيوصلك إشعار','Send the unit link on WhatsApp, and a notification reaches you')],
 xl:[L('إكسيل؟ ارفعه من الموقع','Got Excel? Upload it on the website'),L('اسحب الملف، وصّل الأعمدة، واستورد','Drop the file, match the columns, import')],
 pask:[L('اسأل بكلامك: المقدم والسنين والمساحة','Ask in your own words: down payment, years, size'),L('«١٢٠ متر في التجمع، مقدم ١٠٪ على ٨ سنين» وشوف إيه المناسب من مشاريع مكتبك','"120m in New Cairo, 10% down over 8 years" searches your agency’s saved projects')],
 pinfo:[L('المشروع كله قدامك وإنت على التليفون','The whole project in front of you, mid-call'),L('المساحة والسعر والمقدم والتقسيط والمميزات المسجلة، وسابقة أعمال المطور في صفحته. ضيفه من المكتبة أو اكتبه بنفسك، وحدّثه في أي وقت','Size, price, down payment, term and saved features; the developer\'s past projects are on their page. Add it from the library or type it in, and update it any time')],
 pplan:[L('جدول سداد للعميل','A payment schedule for your client'),L('لوحدة متسجلة على المشروع بسعرها: اختار المقدم والسنين وحمّل الجدول بالتواريخ إكسيل','For a unit saved on the project with its price: pick down payment and years, then download the dated schedule as Excel')],
 pfiles:[L('ابعت الملفات من غير ما تدوّر في فولدرات','Send files without digging through folders'),L('علّم على البروشور والماستر بلان وابعتهم في رسالة واتساب واحدة','Tick the brochure and master plan and send them in one WhatsApp message')],
 home:[L('مين مستني رد؟ مين متأخر؟ التطبيق بيقولك','Who\'s waiting? Who\'s late? The app tells you.'),L('أولويات النهارده والفلوس وأهداف الشهر قدامك','Today\'s priorities, money and the month\'s targets in front of you')],
 leads:[L('ليدز فيسبوك والمنصات تدخل لقايمتك','Facebook and portal leads land in your list'),L('والرقم تكتبه مرة واحدة بس','And you type the number only once')],
 req:[L('العميل عايز حاجة مش عندك؟ سجّل طلبه','Client wants something you don\'t have? Save the request'),L('والبرنامج حينبهك أول ما تظهر وحدة مطابقة','You are alerted when a matching unit shows up')],
 calls:[L('قوايم مكالمات بترجعلك ليدز ووحدات','Call lists that bring back leads and units'),L('كلّم اللي في القايمة واحد ورا التاني: سجّل اللي حصل بدوسة، والرقم اللي بعده يظهرلك على طول.','Call down the list: log what happened in one tap, and the next number is right there.')],
 board:[L('كل ليد في مرحلته، اسحبه لما يتحرك','Every lead in its stage. Drag it when it moves.'),L('من الموقع: اسحب الكارت للمرحلة اللي بعدها','On the website: drag a card to the next stage')],
 showing:[L('مين عنده معاينة النهارده؟','Who has a showing today?'),L('معاينات الفريق كلها في مكان واحد','All the team\'s showings in one place')],
 team:[L('أداء الفريق، بالأرقام','Team performance, in numbers'),L('رتّب بالمعاينات أو الصفقات أو وقت الرد','Sort by showings, deals or response time')],
 rr:[L('وزّع الليدز حسب ضغط الشغل','Distribute leads by workload'),L('اللي عنده أقل ليدز مفتوحة بياخد الأول','The broker with the fewest open leads goes first')],
 src:[L('كل جنيه إعلان… جاب كام عميل وكام صفقة','Every ad pound: how many leads, how many deals.'),L('اكتب مصروف المصدر، والتكلفة تتحسب لوحدها','Type the spend; the cost is worked out for you')],
 priv:[L('البروكر يمشي، والليدز تفضل في شركتك','A broker leaves. The leads stay with your company.'),L('الحساب يتقفل فورًا، والليدز ترجع لمخزن الشركة','The account closes at once, and the leads go back to the pool')],
 s1a:[L('ليد جديد وصل لأحمد','Ahmed gets a new lead'),L('أحمد جاله إشعار، وكارت محمد ظهر على الشاشة الرئيسية بالوقت المتبقي لأول مكالمة.','A notification and a home screen card show how much time Ahmed has to call Mohamed.')],
 s1b:[L('الوقت بيخلص','Time is running out'),L('لو لسه مسجّلش تواصل، يجيله تنبيه في نص المهلة وتنبيه أخير قبل التحويل.','If no contact is logged, Ahmed gets a halfway warning and a final alert.')],
 s1c:[L('محدش كلّمه؟ الليد يتحوّل','No call logged? Pass it on'),L('لو الشركة مفعّلة التحويل التلقائي، الليد يروح لزميل متاح بعد المهلة والمدير يجيله إشعار.','With automatic reassignment on, an available colleague takes over after the deadline. The manager gets an alert.')],
 s1d:[L('التيم ليدر متابع','The team lead stays informed'),L('سلمى كلّمت محمد وحدّدت متابعة. التيم ليدر وصله تحديث وعارف مين لسه مستني مكالمة.','Salma logs a call and schedules a follow-up. Her team lead gets the update and can see who is still waiting.')],
 s2a:[L('سجّل الطلب بكلامك','Save the request in your own words'),L('شقة ٣ أوض في زايد بأقل من ٥ مليون.','A three-bedroom flat in Zayed under EGP 5M.')],
 s2b:[L('بعد أسبوع نزلت شقة مناسبة','A week later, a flat matches'),L('أول ما الشقة اتضافت، جالك تنبيه إنها مطابقة لطلب العميل.','As soon as the flat was added, you got a match alert.')],
 s2c:[L('العميل فتح اللينك','The client opened your link'),L('ابعتله تفاصيل الشقة، وأول ما يفتحها يوصلك إشعار عشان تتابع معاه.','Share the listing and get notified when they open it so you can follow up.')],
 s3a:[L('ضيف الشقة بصوتك','Add the flat by voice'),L('بعد المكالمة، قول تفاصيل الشقة وراجع البيانات قبل ما تحفظها.','After the call, dictate the details and review them before saving.')],
 s3b:[L('السعر مناسب؟','Is the price right?'),L('قارن سعر المتر بالشقق اللي عندك في مدينتي.','Compare the price per square metre with your other Madinaty flats.')],
 s3c:[L('جهّز الإعلان','Prepare the ad'),L('اختار المنصة وراجع النص والصورة بلوجو شركتك قبل النشر.','Choose a platform and review the copy and branded photo before posting.')],
 s4a:[L('عندنا كام معاينة النهارده؟','How many showings today?'),L('شوف المواعيد، وكل معاينة مع مين وفين.','Check times, locations and the broker for each showing.')],
 s4b:[L('مين لسه مستني مكالمة؟','Who is waiting for a call?'),L('دوس على كارت الليدز المستنية وشوف مين محتاج متابعة.','Open the waiting leads card to see who needs attention.')],
 s4c:[L('مين قرب يحقّق التارجت؟','Who is close to target?'),L('كبّر الجدول وشوف كل بروكر حقّق كام من تارجت الصفقات والعمولة الشهر ده.','Enlarge the table to check each broker’s monthly deals and commission against their goals.')],
 s4d:[L('مين بيقفل صفقات أكتر؟','Who closes the most deals?'),L('رتّب الفريق حسب المعاينات أو الصفقات أو سرعة الرد.','Rank brokers by showings, closed deals or response time.')],
 s4e:[L('أنهي حملة جابت صفقات؟','Which campaign brought in deals?'),L('قارن تكلفة الليد حسب المنصة وشوف كل حملة جابت كام صفقة.','Compare lead costs by platform and deals by campaign.')]
});
function markTabs(g){
 const toggle=$('.story-toggle',g.el);
 if(toggle)toggle.textContent=g.paused?L('إعادة التشغيل','Replay'):L('إيقاف مؤقت','Pause');
 const ul=$('.gt-l',g.el),X=GTX(),c=X[g.all[g.i][4]||g.all[g.i][0]];
 $$('li',ul).forEach((li,j)=>{const on=j===g.i;li.classList.toggle('on',on);$('.gt-b',li).setAttribute('aria-pressed',on);if(on){const b=$('.gt-bar i',li);b.style.animation='none';b.offsetWidth;b.style.animation=''}});
  $('.gt-cur',g.el).innerHTML=`<b>${c[0]}</b><span>${c[1]}</span>`;
 const k=$('.gt-k',g.el);if(k){k.textContent=L(`خطوة ${N(g.i+1)} من ${N(g.t.length)}`,`Step ${g.i+1} of ${g.t.length}`);$('.gt-dots',g.el).innerHTML=g.t.map((_,j)=>`<i class="${j===g.i?'on':''}"></i>`).join('')}
 const li=$('li.on',ul);
 if(li&&ul.scrollWidth>ul.clientWidth+4){const a=li.getBoundingClientRect(),b=ul.getBoundingClientRect();ul.scrollBy({left:(a.left+a.width/2)-(b.left+b.width/2),behavior:RM?'auto':'smooth'})}
}
function buildTabs(){
 const X=GTX();
 GRP.forEach(g=>{
  if(!g.el)return;
  $('.gt-l',g.el).innerHTML=g.t.map((t,i)=>`<li data-i="${i}" style="--dur:${t[1]}s"><button type="button" class="gt-b"><span class="gt-n"></span><span class="gt-t">${X[t[4]||t[0]][0]}</span></button><p class="gt-s">${X[t[4]||t[0]][1]}</p><span class="gt-bar"><i></i></span></li>`).join('');
  $('.dev-bar .pill',g.dev).textContent=L('على الموقع','On the website');
  $('.gt-pv',g.el).setAttribute('aria-label',L('الخطوة اللي فاتت','Previous step'));$('.gt-nx',g.el).setAttribute('aria-label',L('الخطوة الجاية','Next step'));
  g.dev.setAttribute('aria-label',L('شاشة توضيحية','Demo screen'));
  markTabs(g);
 });
}
function gAct(g,i){
 g.i=i;g.paused=false;const t=g.all[i];
 g.dev.classList.toggle('web',!!t[2]);$('.url',g.dev).textContent=t[3]||'';
 $$('.dev-sc',g.dev).forEach((e,j)=>{const d=e._d;e.classList.toggle('on',j===i);d.tok++;if(j===i){d.vis=g.vis;d.manual=false;if(g.vis)d.play();else d.build()}else d.vis=false});
 markTabs(g);
}
function initGroups(){
 const rio=new IntersectionObserver(es=>es.forEach(en=>{if(en.isIntersecting){en.target.classList.add('in');rio.unobserve(en.target)}}),{threshold:.35});$$('.gxh').forEach(e=>rio.observe(e));
 const fio=new IntersectionObserver(es=>es.forEach(en=>{
  if(!en.isIntersecting)return;
  $$('.fx-t',en.target).forEach(t=>t.classList.add('in'));
  fio.unobserve(en.target);
 }));
 fio.observe($('.fx'));
 const fx=$('.fx');if(fx)fx.addEventListener('pointermove',e=>{const t=e.target.closest('.fx-t');if(!t)return;const r=t.getBoundingClientRect();t.style.setProperty('--mx',(e.clientX-r.left)+'px');t.style.setProperty('--my',(e.clientY-r.top)+'px')});
 // Build only the selected preview when its section enters the viewport.
 const gio=new IntersectionObserver(es=>es.forEach(en=>{const g=en.target._g;g.vis=en.isIntersecting;g.el.classList.toggle('pz',!g.vis);if(g.vis){if(!g.paused)gAct(g,g.i)}else{const d=$$('.dev-sc',g.dev)[g.i]._d;d.tok++;d.vis=false}}),{threshold:.08});
 GRP.forEach(g=>{
  const el=g.el=$('#'+g.id);g.dev=$('.dev',el);g.all=[...g.t,...(g.x?[g.x]:[])];g.i=0;g.vis=false;g.stopped=false;el._g=g;
  g.dev.innerHTML=`<i class="notch"></i><div class="dev-in"><div class="dev-bar"><i></i><i></i><i></i><span class="url"></span><span class="pill ok"></span></div><div class="dev-v">${g.all.map((t,j)=>`<div class="dv dev-sc${j?'':' on'}" data-demo="${t[0]}"></div>`).join('')}</div></div>`;
  const stop=()=>{g.stopped=true;el.classList.add('stopped')},gx=$('.gx',el),go=k=>{stop();gAct(g,(g.i+k+g.t.length)%g.t.length)};
  gx.insertAdjacentHTML('beforeend',`<div class="gt-f"><button type="button" class="gt-pv"><svg class="forward" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg></button><span class="gt-k" aria-live="polite"></span><span class="gt-dots" aria-hidden="true"></span><button type="button" class="gt-nx"><svg class="forward" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button></div>`);
  if(STO.includes(g.id)){
   const toggle=document.createElement('button');
   toggle.className='story-toggle';toggle.type='button';
   $('.gt',el).append(toggle);
   toggle.onclick=()=>{
    g.paused=!g.paused;g.stopped=g.paused;
    el.classList.toggle('stopped',g.stopped);
    if(g.stopped)$$('.dev-sc',g.dev)[g.i]._d.stop();else gAct(g,g.i);
    markTabs(g);
   };
  }
  $('.gt-pv',el).addEventListener('click',()=>go(-1));$('.gt-nx',el).addEventListener('click',()=>go(1));
  let sx=null;g.dev.addEventListener('touchstart',e=>{sx=e.touches[0].clientX},{passive:true});
  g.dev.addEventListener('touchend',e=>{if(sx==null)return;const dx=e.changedTouches[0].clientX-sx;sx=null;if(Math.abs(dx)>50)go((dx<0)===(lang!=='ar')?1:-1)},{passive:true});
  $('.gt-l',el).addEventListener('click',e=>{const li=e.target.closest('li');if(!li)return;stop();gAct(g,+li.dataset.i)});
  $('.gt-l',el).addEventListener('animationend',e=>{if(e.animationName==='gtb'&&g.vis&&!g.stopped)gAct(g,(g.i+1)%g.t.length)});
  g.dev.addEventListener('pointerdown',stop);
  gx.addEventListener('focusin',stop);
  gx.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')gx.classList.add('hov')});
  gx.addEventListener('pointerleave',()=>gx.classList.remove('hov'));
  gx.addEventListener('touchstart',()=>gx.classList.add('hov'),{passive:true});
  gx.addEventListener('touchend',()=>setTimeout(()=>gx.classList.remove('hov'),1500),{passive:true});
  gio.observe(el);
 });
}

/* ---------- boot ---------- */
function initScene(){
 const bars=[5,10,16,9,20,27,14,7,11,17,9,5,12,20,25,15,9,14,20,12,6,9,16,11,5,8,13,6];
 $('.voice-query .wave').innerHTML=bars.map((h,i)=>`<i style="height:${h}px;animation-delay:${i*.045}s"></i>`).join('');
 const example=$('.example');
 if(RM||!matchMedia('(hover:hover)').matches)return;
 const hero=$('.hero');
 hero.addEventListener('pointermove',e=>{
  example.style.setProperty('--dx',((e.clientX/innerWidth-.5)*18)+'px');
  example.style.setProperty('--dy',((e.clientY/innerHeight-.5)*14)+'px');
 });
 hero.addEventListener('pointerleave',()=>{example.style.removeProperty('--dx');example.style.removeProperty('--dy')});
}
function boot(){
 initTourControls();initGroups();applyLang();
 const requestedView=new URLSearchParams(location.search).get('view');
 const agency=(requestedView==='agency'||(requestedView!=='solo'&&ls.get('wh_view')==='agency'))||location.hash==='#g3'||location.hash==='#s4';
 setView(agency?'agency':'solo');
 if(agency&&location.hash==='#captures'&&new URLSearchParams(location.search).get('screen')==='campaigns'){
  gallery='campaigns';showCapture();
 }
 showTour(location.hash.slice(1));
 addEventListener('hashchange',()=>showTour(location.hash.slice(1)));
 document.addEventListener('click',e=>{
  const link=e.target.closest('a[href^="#"]');
  if(!link)return;
  showTour(link.hash.slice(1));
  if(link.matches('.voice-query,#matches'))gAct($('#g1')._g,0);
 });
 $('#mqP').addEventListener('click',e=>{const b=e.currentTarget,p=$('.mqs').classList.toggle('paused');b.setAttribute('aria-pressed',p);b.setAttribute('aria-label',p?L('شغّل الحركة','Play motion'):L('إيقاف الحركة','Pause motion'));b.firstElementChild.innerHTML=p?'<path d="M7 5l12 7-12 7z"/>':'<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'});
 $('#stPk').addEventListener('click',e=>{const b=e.target.closest('[data-s]');if(b)pickStory(b.dataset.s)});
 const nav=$('.nav'),tourBar=$('#tour');
 function fitPhones(){
  const root=document.documentElement.style;
  const bottom=Math.ceil(nav.getBoundingClientRect().bottom);
  const sticky=getComputedStyle(tourBar).position==='sticky';
  const height=document.documentElement.clientHeight-bottom;
  const available=Math.max(1,height-(sticky?tourBar.offsetHeight+72:24));
  root.setProperty('--navb',bottom+'px');
  // The interactive home preview sits above the sticky tour bar.
  root.setProperty('--home-scale',Math.min(.88,Math.max(1,height-40)/680,innerWidth*.88/338));
  root.setProperty('--tour-space',available+'px');
  root.setProperty('--phone-scale',Math.min(.86,available/620,innerWidth*.88/350));
 }
 fitPhones();
 addEventListener('resize',fitPhones);
 const barSize=new ResizeObserver(fitPhones);
 barSize.observe(nav);
 barSize.observe(tourBar);
 // The tour bar only sticks while its open section is on screen, so it never covers plans, questions or the footer.
 const tb=$('#tour'),tg=()=>{const v=TOUR.map(t=>$('#'+t)).find(e=>!e.hidden);if(tb&&v)tb.classList.toggle('gone',v.getBoundingClientRect().bottom<tb.getBoundingClientRect().bottom+40)};addEventListener('scroll',tg,{passive:true});tg();
 $$('#viewSeg,#viewSeg2').forEach(s=>s.addEventListener('click',e=>{const b=e.target.closest('button');if(b)setView(b.dataset.view)}));
 $('#lang').addEventListener('click',()=>{lang=lang==='ar'?'en':'ar';ls.set('wh_lang',lang);applyLang();refreshTour()});
 const mb=$('#menuB'),mn=$('#menu');
 mb.addEventListener('click',()=>{const o=mn.hidden;mn.hidden=!o;mb.setAttribute('aria-expanded',o)});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!mn.hidden){mb.click();mb.focus()}});
 mn.addEventListener('click',e=>{if(e.target.closest('a')){mn.hidden=true;mb.setAttribute('aria-expanded',false)}});
 initForm();$('#thm').addEventListener('click',()=>{const t=document.documentElement.dataset.theme==='light'?'dark':'light';ls.set('wh_theme',t);applyTheme(t)});$('#cmpL').addEventListener('click',e=>{const b=e.target.closest('[data-c]');if(b){cmpSel=+b.dataset.c;renderCmp()}});$('#bill').addEventListener('click',e=>{const b=e.target.closest('button');if(b){period=+b.dataset.p;swapPlans()}});
 $$('[data-demo]').forEach(el=>demo(el,DEFS[el.dataset.demo]));
 const rv=new IntersectionObserver(es=>es.forEach(en=>{if(en.isIntersecting){en.target.classList.add('in');if(en.target.dataset.n)cu(en.target,+en.target.dataset.n,900)}}),{threshold:.15});
 $$('.head,.ft,.card:not(.hov)').forEach(e=>{e.classList.add('reveal');rv.observe(e)});
 
}
boot();initScene();
})();
