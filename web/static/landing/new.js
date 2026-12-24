// The new landing page at /new. Words and language switch, then the feature section, then the 3D city (WebGL2, no library).
'use strict';
const WHKit=window.WHKit;
// Words, language switch and the small DOM parts. city.js draws the 3D scene and reads window.S.
const DATA=JSON.parse(document.getElementById('wh-data').textContent);
var S={en:DATA.lang==='en',query:0,typed:0,still:matchMedia('(prefers-reduced-motion:reduce)').matches,onQuery(){}};
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)],L=(a,e)=>S.en?e:a;
const QUERIES=[
 {q:['شقة ٣ نوم في التجمع بأقل من ٥ مليون','3-bed flat in New Cairo under 5M'],s:['شقة في التجمع','Flat in New Cairo'],at:[-1,3],
  pins:[['اللوتس','Lotus','٤٫٤ مليون','EGP 4.4M'],['النرجس','Narges','٣٫٨ مليون','EGP 3.8M'],['بيت الوطن','Beit El Watan','٤٫٩ مليون','EGP 4.9M']]},
 {q:['فيلا في زايد بجنينة ومقدم ٢٠٪','Villa in Zayed with a garden, 20% down'],s:['فيلا في زايد','Villa in Zayed'],at:[2,-7],
  pins:[['بيفرلي هيلز','Beverly Hills','١٨ مليون','EGP 18M'],['الربوة','Rabwa','٢٢ مليون','EGP 22M']]},
 {q:['إيجار مفروش في المعادي بـ ٢٥ ألف','Furnished rent in Maadi for 25K'],s:['إيجار في المعادي','Rent in Maadi'],at:[0,9],
  pins:[['دجلة','Degla','٢٤ ألف','EGP 24K'],['السرايات','Sarayat','٢٥ ألف','EGP 25K'],['زهراء المعادي','Zahraa','٢٠ ألف','EGP 20K']]}];
const BROKERS=[['سلمى','Salma',.92],['أحمد','Ahmed',.71],['ندى','Nada',1.13],['كريم','Karim',.54],['يوسف','Youssef',.79],['مريم','Mariam',1]];
const num=n=>S.en?String(n):String(n).replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[d]);
const steps=rows=>rows.map(r=>`<li><i>${r[0]}</i><span><b>${r[1]}</b><span>${r[2]}</span></span></li>`).join('');
function storyWords(){
 document.documentElement.lang=S.en?'en':'ar';document.documentElement.dir=S.en?'ltr':'rtl';
 for(const e of $$('[data-en]')){e.dataset.ar??=e.textContent;e.textContent=S.en?e.dataset.en:e.dataset.ar}
 $('#lang').textContent=S.en?'ع':'EN';$('#lang').setAttribute('aria-label',S.en?'العربية':'English');
 $('#mic').setAttribute('aria-label',L('شغّل المثال تاني','Play the example again'));
 $('#tries').innerHTML=QUERIES.map((q,i)=>`<button data-i="${i}" aria-pressed="${i===S.query}">${L(...q.s)}</button>`).join('');
 $('#msg').innerHTML=L('للبيع <mark>شقة</mark> في <mark>اللوتس</mark> <mark>١٥٠م</mark> <mark>٣ نوم</mark> و٢ حمام تشطيب كامل، المطلوب <mark>٤٫٤ مليون</mark> وفيه تفاوض بسيط','For sale: <mark>flat</mark> in <mark>Lotus</mark>, <mark>150m</mark>, <mark>3 beds</mark>, 2 baths, fully finished. Asking <mark>4.4M</mark>, slightly negotiable');
 $('#fields').innerHTML=[['النوع','Type','شقة للبيع','Flat for sale'],['المكان','Place','اللوتس، التجمع','Lotus, New Cairo'],['المساحة','Size','١٥٠ م²','150 m²'],['الغرف','Bedrooms','٣ نوم','3'],['السعر','Price','٤٬٤٠٠٬٠٠٠ ج.م','EGP 4,400,000'],['سعر المتر','Per m²','٢٩٬٣٣٣ ج.م','EGP 29,333']].map(f=>`<li>${L(f[0],f[1])}<b>${L(f[2],f[3])}</b></li>`).join('');
 $('#clients').innerHTML=steps(S.en?[['N','Nada Samy','3 beds in New Cairo, up to 5M'],['M','Mahmoud Hassan','Lotus or Narges, 140 m² or more'],['H','Hala Fouad','Fully finished flat, up to 4.5M']]:[['ن','ندى سامي','٣ نوم في التجمع لحد ٥ مليون'],['م','محمود حسن','اللوتس أو النرجس، من ١٤٠ متر'],['ه','هالة فؤاد','شقة تشطيب كامل لحد ٤٫٥ مليون']]);
 $('#lead').innerHTML=steps(S.en?[['f','Mohamed asked about the flat','From a Facebook lead ad'],['A','Ahmed gets the alert','15 minutes to make the first call'],['S','Ahmed is busy, so it moves to Salma','She calls Mohamed and books a viewing']]:[['f','محمد سأل على الشقة','من إعلان فيسبوك'],['أ','أحمد وصله التنبيه','قدامه ١٥ دقيقة لأول مكالمة'],['س','أحمد مشغول، فراح لسلمى','كلّمت محمد وحجزت معاينة']]);
 const f=n=>num(n.toLocaleString('en')).replace(/,/g,S.en?',':'٬'),per={1:['في الشهر','a month'],6:['لـ ٦ شهور','for 6 months'],12:['في السنة','a year']};
 $('#tbl').innerHTML=DATA.plans.map(p=>{const m=[1,6,12].find(x=>p.prices[x]!=null);return m?`<article><h3>${L(...p.name)}</h3><div class="p">${f(p.prices[m])}</div><small>${L('ج.م '+per[m][0],'EGP '+per[m][1])}</small><ul><li>${p.seats===1?L('مستخدم واحد','1 user'):L(num(p.seats)+(p.seats>10?' مستخدم':' مستخدمين'),p.seats+' users')}</li><li>${p.units==='unlimited'?L('وحدات بلا حدود','Unlimited units'):L(f(p.units)+' وحدة',f(p.units)+' units')}</li><li>${L(f(p.credits)+' رصيد ذكاء اصطناعي في الشهر',f(p.credits)+' AI credits a month')}</li></ul></article>`:''}).join('');
 $('#faq').innerHTML=[['وحداتي كلها على واتساب وإكسيل، أبدأ من الأول؟','My units are in WhatsApp and Excel. Do I start over?','لأ. شيّر شات الجروب مع التطبيق أو ارفع ملف الإكسيل من الموقع، وراجع قبل الحفظ.','No. Share the group chat to the app or upload the Excel file on the website, then check before saving.'],['بيفهم المصري؟','Does it understand Egyptian Arabic?','أيوه، صوت أو كتابة، وبالإنجليزي كمان.','Yes, spoken or typed, and English too.'],['لو بروكر ساب الشركة؟','What if a broker leaves?','حسابه يتقفل فورًا، والليدز ترجع للشركة وزميل يكمل معاها.','The account closes at once and the leads go back to the company for a colleague to continue.'],['بياناتي بتاعتي؟','Is my data mine?','أيوه. نزّل كل وحداتك إكسيل في أي وقت.','Yes. Download all your units as Excel at any time.']].map(q=>`<details><summary>${L(q[0],q[1])}</summary><p>${L(q[2],q[3])}</p></details>`).join('');
}
let run=0;
async function play(i){
 const id=++run,q=L(...QUERIES[i].q),out=$('#q'),ask=$('#ask');S.query=i;S.ready=false;
 $$('#tries button').forEach((b,k)=>b.setAttribute('aria-pressed',k===i));
 $('#res').textContent=L('بيسمعك…','Listening…');ask.classList.add('busy');
 const w=q.split(' ');
 for(let k=S.still?w.length:1;k<=w.length;k++){out.textContent=w.slice(0,k).join(' ');if(!S.still)await new Promise(r=>setTimeout(r,130));if(id!==run)return}
 ask.classList.remove('busy');S.ready=true;S.onQuery(QUERIES[i]);
 const n=QUERIES[i].pins.length;$('#res').textContent=S.en?`${n} matching units`:n===2?'وحدتين مطابقتين':`${num(n)} وحدات مطابقة`;
}
$('#tries').onclick=e=>{const b=e.target.closest('button');if(b)play(+b.dataset.i)};
$('#mic').onclick=()=>play((S.query+1)%QUERIES.length);
$('#lang').onclick=()=>{S.en=!S.en;try{localStorage.setItem('wh_lang',S.en?'en':'ar')}catch{/* private mode */}history.replaceState(null,'',(S.en?'?lang=en':'?lang=ar')+location.hash);words();play(S.query);S.relabel?.()};
// Tabs of features. who: b = both, c = company only, s = solo only. A screen is an APP name, or web:<page> for a real website page.
const FEATS=[
 {n:['الوحدات','Units'],f:[
  ['b','units','كل وحداتك قدامك','All your units in front of you','بالسعر والمساحة والحالة، وفلتر في ثانية.','Price, size and status, filtered in a second.'],
  ['b','review','ضيف من رسايل واتساب','Add from WhatsApp messages','شيّر الرسايل، وراجعها وضيفها وحدة أو ليد بدوسة.','Share messages, check them, and add each as a unit or a lead in one tap.'],
  ['b','unit','ابعت الوحدة للعميل','Send a unit to a client','لينك بالصور والمواصفات من غير بيانات المالك، وتعرف أول ما يفتحه.','A link with photos and specs, never the owner’s details. You know when it is opened.'],
  ['b','owner','اسأل المالك لسه متاحة؟','Ask the owner if it is still available','المالك يرد من لينك، وإنت توافق على السعر الجديد.','The owner answers from a link and you approve the new price.'],
  ['b','ad','إعلان جاهز بالصورة والنص','A ready ad with photo and text','اختار المنصة، راجع، وانشر.','Pick the platform, check it, and post.']],
  also:['الخريطة، استيراد إكسيل، مقارنة الوحدات، أسعار المتر، عقود الإيجار، الوحدات القديمة','Map, Excel import, unit comparison, price per metre, rent contracts, old units']},
 {n:['العملاء','Clients'],f:[
  ['b','home','النهارده تبدأ بمين','Who to start with today','الليد الجديد والمكالمة المتأخرة والمعاينة، بالترتيب.','New leads, late calls and viewings, in order.'],
  ['b','lead','ملف العميل وخطوته الجاية','The client file and next step','اتصل، ابعت واتساب، وسجّل اللي حصل من نفس الشاشة.','Call, WhatsApp and log what happened from one screen.'],
  ['b','match','وحدات مناسبة لكل طلب','Units that fit each request','سجّل الطلب مرة، وتنبيه أول ما تنزل وحدة مناسبة. فضّل الأحسن وابعته.','Save the request once and get an alert when a match arrives. Shortlist the best and send it.'],
  ['b','calendar','كل المعاينات في جدول','All viewings in one calendar','مين أكّد، ومين عايز ميعاد تاني.','Who confirmed, and who wants another time.'],
  ['b','reason','رأي العميل بعد المعاينة','What the client thought','سبب واحد بدوسة، فتعرف تعرض إيه بعد كده.','One tap for the reason, so you know what to offer next.']],
  also:['قوايم المكالمات، العروض والتفاوض، استفسارات المواقع، رسايل متابعة جاهزة','Call lists, offers and negotiation, portal enquiries, ready follow-up messages']},
 {n:['الفريق','Team'],c:1,f:[
  ['c','web:dashboard','ملخص الشركة','The company at a glance','الليدز والصفقات والعمولة، ومين محتاج تدخّلك دلوقتي.','Leads, deals, commission and what needs you now.'],
  ['c','web:board','كل ليد في مرحلته','Every lead in its stage','شوف الشغل واقف فين وعند مين.','See where work is stuck and with whom.'],
  ['c','web:campaigns','أنهي حملة بتجيب شغل','Which campaign brings business','المصروف وتكلفة الليد وتكلفة الصفقة.','Spend, cost per lead and cost per deal.'],
  ['c','web:commissions','العمولات بالمليم','Commissions to the pound','المستحق والمتحصّل لكل صفقة.','What is due and collected for every deal.']],
  also:['توزيع الليدز بالدور وتحويل المتأخر، تارجت كل بروكر، صلاحيات الفريق، سجل الحركات، المكسب والخسارة','Lead rotation and reassignment, broker targets, permissions, activity log, win and loss']},
 {n:['أدوات ذكية','Smart tools'],f:[
  ['b','search','بحث بصوتك','Search by voice','قول الجملة زي ما بتكلم زميلك.','Say it the way you would to a colleague.'],
  ['b','ask','اسأل عن عملائك','Ask about your clients','مين بيدوّر على إيه، ومين مستني.','Who wants what, and who is waiting.'],
  ['b','plan','نظام السداد وأول سنة','Payment plan and first-year cash','العميل يعرف هيدفع كام أول سنة قبل ما يقرر.','The client knows the first year’s cash before deciding.']],
  also:['إضافة وحدة بالصوت، أسئلة المشروعات، البحث بالقسط الشهري، أولويات النهارده','Add a unit by voice, project questions, monthly installment search, today’s priorities']}];
const PAGE={'units':'property-inventory','review':'property-inventory','unit':'client-sharing','owner':'stale-inventory','home':'daily-priorities','lead':'lead-follow-up','match':'buyer-matching','calendar':'viewing-calendar','reason':'after-viewing','web:dashboard':'team-bottlenecks','web:board':'lead-distribution','web:campaigns':'campaign-tracking','web:commissions':'deals-commissions','search':'voice-search','ask':'client-search','plan':'payment-plans'};
const F={who:'b',cat:0,i:0,seen:false},phone=matchMedia('(max-width:860px)');
WHKit.css=DATA.kitCss;WHKit.appCss=DATA.appCss;WHKit.photos=DATA.demos;
function features(){
 WHKit.lang=S.en?'en':'ar';
 const cats=FEATS.filter(c=>F.who==='c'||!c.c);F.cat=Math.min(F.cat,cats.length-1);const c=cats[F.cat];F.i=Math.min(F.i,c.f.length-1);
 const stage=$('#stage');$('.fg').append(stage);
 $('#who').innerHTML=[['b','بروكر مستقل','Solo broker'],['c','شركة','Company']].map(w=>`<button data-w="${w[0]}" aria-pressed="${F.who===w[0]}">${L(w[1],w[2])}</button>`).join('');
 $('#cats').innerHTML=cats.map((x,i)=>`<button data-i="${i}" aria-pressed="${i===F.cat}">${L(...x.n)}</button>`).join('');
 $('#flist').innerHTML=c.f.map((f,i)=>{const s=PAGE[f[1]];return `<div class="ft"><button data-i="${i}" aria-expanded="${i===F.i}" aria-controls="stage"><b>${L(f[2],f[3])}</b></button><div class="tx"><p>${L(f[4],f[5])}${s?` <a href="/features/${s}${S.en?'?lang=en':''}">${L('اعرف أكتر','Learn more')}</a>`:''}</p></div></div>`}).join('');
 $('#also').innerHTML=`<b>${L('وكمان:','Also:')}</b> ${L(...c.also)}.`;
 show(c);
}
// On a phone the screen opens under the feature you tap; on a laptop it stays beside the list.
function show(c){
 const f=c.f[F.i],stage=$('#stage'),web=f[1].startsWith('web:');
 $$('#flist .ft').forEach((x,i)=>{x.classList.toggle('on',i===F.i);x.firstElementChild.setAttribute('aria-expanded',i===F.i)});
 phone.matches?$$('#flist .ft')[F.i].append(stage):$('.fg').append(stage);
 stage.classList.toggle('wide',web);
 stage.innerHTML=web&&!phone.matches?'<div class="site"><div class="v"></div></div>':'<div class="dev"><div class="v"></div></div>';
 const v=$('.v',stage),title=L(f[2],f[3]);
 v.setAttribute('aria-label',title);
 web?WHKit.web(v,DATA.pages[f[1].slice(4)][S.en?'en':'ar'],0,title):WHKit.mount(v,f[1],F.seen);
}
const cat=()=>FEATS.filter(c=>F.who==='c'||!c.c)[F.cat];
phone.addEventListener('change',()=>show(cat()));
$('#who').onclick=e=>{const b=e.target.closest('button');if(b){F.who=b.dataset.w;F.cat=F.i=0;if(F.who==='c')F.cat=2;features();$(`#who [data-w="${F.who}"]`).focus({preventScroll:true})}};
$('#cats').onclick=e=>{const b=e.target.closest('button');if(b){F.cat=+b.dataset.i;F.i=0;features();$$('#cats button')[F.cat].focus({preventScroll:true})}};
$('#flist').onclick=e=>{const b=e.target.closest('button');if(!b)return;F.i=+b.dataset.i;show(cat());if(phone.matches)scrollTo({top:scrollY+b.getBoundingClientRect().top-72,behavior:'instant'})};
// Sign-up closed: every "try" button books a demo instead, and the trial is not promised.
function words(){
 storyWords();features();
 const q=S.en?'?lang=en':'?lang=ar';
 document.title=DATA.titles[S.en?'en':'ar'];
 // A feature page is Arabic at its bare address; the home and legal pages take ?lang either way.
 $$('.more a').forEach(a=>{a.href=new URL(a.href).pathname+(S.en?'?lang=en':'')});
 $$('footer a').forEach(a=>{a.href=new URL(a.href).pathname+q});
 $$('[data-try]').forEach(a=>{a.href=DATA.signupOpen?'/app/signup'+q:'/'+q+'#try';if(!DATA.signupOpen)a.textContent=L('احجز عرض','Book a demo')});
 $$('[data-book]').forEach(a=>{a.href='/'+q+'#book';a.hidden=!DATA.signupOpen});
 $$('[data-trial]').forEach(e=>{if(!DATA.signupOpen)e.textContent=L('هات وحداتك من واتساب أو إكسيل، وإحنا نساعدك تبدأ.','Bring your units from WhatsApp or Excel and we help you start.');else e.textContent=e.textContent.replace(S.en?/\d+ days/:/[٠-٩]+ يوم/,S.en?DATA.trialDays+' days':num(DATA.trialDays)+' يوم')});
}
words();
new IntersectionObserver((e,o)=>{if(e[0].isIntersecting){F.seen=true;show(cat());o.disconnect()}},{threshold:.2}).observe($('#stage'));
// The city: one instanced box drawn ~1,400 times. Every box has three homes (city, chart, logo) and moves between them on scroll.
{
const cv=$('#gl'),gl=cv.getContext('webgl2',{antialias:true,powerPreference:'high-performance'});
/* ---- scroll: the nav's colour follows the page, with or without the city ---- */
const chs=$$('.ch'),main=$('main'),nav=$('.nav'),short=matchMedia('(max-height:520px)');let nogl=false;
function stage(){let v=0;for(const c of chs){const r=c.getBoundingClientRect(),i=+c.dataset.s;if(i&&r.top<innerHeight)v=i-1+clamp((innerHeight-r.top)/innerHeight);}return v}
// Where the nav has its own background it turns cream only once the last chapter is under it, not when the sky does.
function tint(){nav.classList.toggle('day',main.getBoundingClientRect().top<90);nav.classList.toggle('dawn',nogl||short.matches?chs[5].getBoundingClientRect().top<40:stage()>4.55)}
addEventListener('scroll',tint,{passive:true});addEventListener('resize',tint);
// No WebGL, or the graphics context was lost: a still gradient with every step readable.
function fallback(){nogl=true;document.body.classList.add('nogl');cv.hidden=$('#fx').hidden=true;tint()}
const small=innerWidth<861,N=1400,clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x)),mix=(a,b,t)=>a+(b-a)*t,ss=(a,b,x)=>{x=clamp((x-a)/(b-a));return x*x*(3-2*x)};
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
const river=x=>-3+Math.sin(x*.09)*4+x*.12;           // the Nile's line across the plan

/* ---- homes ---- */
const city=[],chart=[],logo=[];
for(let gx=-26;gx<=26&&city.length<N-3;gx++)for(let gz=-22;gz<=18&&city.length<N-3;gz++){
 const x=gx*2.3+(rnd()-.5)*.3+Math.floor(gx/4)*1.1,z=gz*2.1+(rnd()-.5)*.3+Math.floor(gz/3)*1.3;
 if(Math.abs(z-river(x)+9)<3.4||rnd()<.2)continue;
 const core=Math.exp(-((x+4)**2+(z-2)**2)/700),h=.7+rnd()*1.6+(rnd()<.16?rnd()*7*core:0)+core*rnd()*2.4;
 city.push([x,0,z,1.15+rnd()*.6,h,1.1+rnd()*.5,0]);
}
const HOME=city.reduce((b,c,i)=>Math.hypot(c[0]+6,c[2]-9)<Math.hypot(city[b][0]+6,city[b][2]-9)?i:b,0);city[HOME][4]=6.2;city[HOME][3]=1.7;city[HOME][5]=1.7;
while(city.length<N-3)city.push([0,-5,0,0,0,0,0]);
city.push([-16,0,-72,21,13,21,1],[8,0,-80,19,12,19,1],[26,0,-74,10,6,10,1]);     // Giza on the horizon
const near=(x,z,skip)=>city.reduce((b,c,i)=>i<N-3&&i!==HOME&&!skip.includes(i)&&(b<0||Math.hypot(c[0]-x,c[2]-z)<Math.hypot(city[b][0]-x,city[b][2]-z))?i:b,-1),used=[];
const lift=(x,z,h)=>{const i=near(x,z,used);used.push(i);city[i][4]=h;return i};
const spots=QUERIES.map(q=>q.pins.map((_,k)=>lift(q.at[0]+[-6,1,6][k],q.at[1]+[3,-6,2][k],4+k*.7))),hp=city[HOME];
const cl=[lift(hp[0]-6,hp[2]-5,3.6),lift(hp[0]+.5,hp[2]-12,4.2),lift(hp[0]+5.5,hp[2]-3,3.4)],br=[lift(-3,1,4.4),lift(6,3,4.4)];
city.forEach((c,i)=>{if(i<N-3&&!used.includes(i)&&i!==HOME&&[HOME,...used].some(j=>{const dz=c[2]-city[j][2],dx=c[0]-city[j][0];return dz>-.5&&(j===HOME?dz<11&&dx>-5&&dx<8:dz<5.5&&Math.abs(dx)<3.4)}))c[4]=Math.min(c[4],.9+c[4]*.12)});
const shuf=[...Array(N-3).keys()];for(let i=shuf.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[shuf[i],shuf[j]]=[shuf[j],shuf[i]]}
const lay=(arr,out)=>{for(let i=0;i<N;i++)out.push([0,-3,0,0,0,0]);arr.forEach((a,k)=>{if(k<shuf.length)out[shuf[k]]=a})};
const cells=[],BX=i=>(2.5-i)*4.25,UNIT=.62,TOP=17;
BROKERS.forEach((b,i)=>{const lv=Math.round(b[2]*TOP);for(let y=0;y<lv;y++)for(let a=0;a<3;a++)for(let c=0;c<3;c++)cells.push([BX(i)+(a-1)*.86,y*UNIT,(c-1)*.86,.78,.54,b[2]>=1?1:0])});
lay(cells,chart);
const lc=[],K=.105,BARS=[[10,20,55,0],[38,95,70,0],[66,62,35,1],[94,70,95,0],[122,55,20,0]];
for(const [x0,t0,t1,g] of BARS)for(let c=0;c<4;c++){
 const w=5.5,xm=x0+(c+.5)*w,top=150-mix(t0,t1,(c+.5)/4),n=Math.max(1,Math.floor(top/w)-1),sl=(t0-t1)/22;
 for(let d=0;d<3;d++)for(let y=0;y<n;y++){const last=y===n-1;lc.push([(xm-77)*K,y*w*K,(d-1)*w*K,w*K,(last?top-y*w:w)*K,g*100+(last?10+sl:0)])}
}
lay(lc,logo);

/* ---- GL ---- */
if(gl){
const sh=(t,s)=>{const o=gl.createShader(t);gl.shaderSource(o,s);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))console.error(gl.getShaderInfoLog(o));return o};
const prog=(v,f)=>{const p=gl.createProgram();gl.attachShader(p,sh(gl.VERTEX_SHADER,v));gl.attachShader(p,sh(gl.FRAGMENT_SHADER,f));gl.linkProgram(p);const u={};for(let i=0;i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i++){const n=gl.getActiveUniform(p,i).name;u[n]=gl.getUniformLocation(p,n)}return{p,u}};
const FOG=`uniform vec3 uFog;uniform float uDay;vec3 fog(vec3 c,float d){return mix(c,uFog,smoothstep(42.,125.,d)*.94);}`;
const box=prog(`#version 300 es
layout(location=0) in vec3 p;layout(location=1) in vec3 n;
layout(location=2) in vec3 cP;layout(location=3) in vec4 cS;layout(location=4) in vec3 hP;layout(location=5) in vec3 hS;layout(location=6) in vec3 lP;layout(location=7) in vec3 lS;layout(location=8) in vec2 r;layout(location=9) in float m;
uniform mat4 uVP;uniform float uC,uL,uIn,uRise;uniform int uHome;
out vec3 vN,vW,vQ;flat out vec2 vR;flat out float vM,vA,vB,vK,vG,vT;
void main(){
 float a=smoothstep(r.x*.45,r.x*.45+.55,uC),b=smoothstep(r.x*.45,r.x*.45+.55,uL);
 float g=smoothstep(0.,1.,clamp(uIn*2.6-length(cP.xz)*.022-r.x*.35,0.,1.));
 if(gl_InstanceID==uHome)g*=uRise;
 vec3 s0=vec3(cS.x,cS.y*g,cS.z),s1=vec3(hS.x,hS.y,hS.x)*step(.001,hS.x),s2=vec3(lS.x,lS.y,lS.x);
 vec3 s=mix(mix(s0,s1,a),s2,b),o=mix(mix(cP,hP,a),lP,b);
 o.y+=sin(a*3.1416)*(2.+r.x*7.)*(1.-b)+sin(b*3.1416)*(1.+r.y*4.);
 o.xz+=sin(a*3.1416)*vec2(r.y-.5,r.x-.5)*7.*(1.-b);
 float kg=step(50.,lS.z),kr=lS.z-100.*kg,sl=kr>5.?kr-10.:0.;
 vec3 q=p;q.xz*=1.-cS.w*p.y*(1.-a);
 vec3 w=o+q*s;w.y+=p.y*p.x*s.x*sl*b;
 vK=kg;
 vW=w;vN=n;vQ=p*s;vR=r;vM=m;vA=a;vB=b;vG=hS.z;vT=cS.w;
 gl_Position=uVP*vec4(w,1.);
}`,`#version 300 es
precision highp float;in vec3 vN,vW,vQ;flat in vec2 vR;flat in float vM,vA,vB,vK,vG,vT;uniform vec3 uEye;uniform float uDim,uTime;out vec4 o;${FOG}
float h(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5);}
void main(){
 vec3 L=normalize(vec3(-.5,.75,.45));float df=max(dot(vN,L),0.);
 vec3 wall=mix(vec3(.06,.21,.18),vec3(.12,.32,.27),vR.y);
 vec3 c=wall*(.55+.75*df);
 c+=vec3(.05,.13,.11)*smoothstep(0.,5.,vQ.y)*.6;
 float sideF=1.-abs(vN.y);
 vec2 uv=vec2(abs(vN.x)>.5?vQ.z:vQ.x,vQ.y)*vec2(3.1,2.7);vec2 id=floor(uv),f=fract(uv);
 float aa=fwidth(uv.x)+fwidth(uv.y);
 float win=smoothstep(.2,.2+aa,f.x)*smoothstep(.2,.2+aa,1.-f.x)*smoothstep(.22,.22+aa,f.y)*smoothstep(.2,.2+aa,1.-f.y);
 win=mix(win,.3,smoothstep(.5,1.4,aa));
 float k=h(id+floor(vR*91.)+floor(vN.xz*7.+.5)),lit=step(.5,k);lit*=.75+.25*sin(uTime*.5+k*60.);
 vec3 warm=mix(vec3(1.,.78,.42),vec3(.80,.95,.88),step(.93,k));
 float cityness=(1.-vA)*(1.-vT);
 c+=warm*win*lit*sideF*cityness*(1.-.36*uDim*(1.-vM));
 c=mix(c,c*.8,uDim*(1.-vM)*cityness);
 vec3 gold=vec3(.93,.68,.24);
 vec3 hot=gold*(.62+.5*df)+vec3(1.,.9,.6)*win*sideF*.5;
 c=mix(c,hot,vM*(1.-vA));
 c=mix(c,mix(vec3(.13,.31,.26),vec3(.27,.50,.42),df),vT*(1.-vA));
 vec3 ch=mix(vec3(.36,.76,.64),gold,vG)*(.5+.62*df);c=mix(c,ch,vA*(1.-vB));
 vec3 lg=mix(vec3(.035,.40,.32),vec3(.80,.60,.22),vK)*(.72+.5*df);c=mix(c,lg,vB);
 float d=distance(vW,uEye);o=vec4(mix(fog(c,d*(1.-.25*vT)),c,max(vA,vB)),1.);
}`.replace('fog(c,d*(1.-.25*vT))','fog(c,d*(1.-.42*vT))'));
const land=prog(`#version 300 es
layout(location=0) in vec2 p;uniform mat4 uVP;out vec2 w;void main(){w=p*170.;gl_Position=uVP*vec4(w.x,-.01,w.y,1.);}`,`#version 300 es
precision highp float;in vec2 w;uniform vec3 uEye;uniform vec4 uWave;uniform float uTime,uCity;out vec4 o;${FOG}
void main(){
 float d=distance(vec3(w.x,0.,w.y),uEye);
 vec3 c=vec3(.030,.112,.094);
 float rv=abs(w.y-(-3.+sin(w.x*.09)*4.+w.x*.12)+9.);
 float wat=1.-smoothstep(2.3,2.6,rv);
 float rip=sin(w.x*2.+uTime*.7+sin(w.y*3.)*1.5)*sin(w.y*5.-uTime*.9);
 c=mix(c,vec3(.06,.24,.23)+smoothstep(.72,1.,rip)*vec3(.35,.30,.16),wat*uCity);
 float bank=smoothstep(.16,.0,abs(rv-2.75));
 float car=smoothstep(.93,1.,sin(w.x*1.3+uTime*1.6*sign(w.y-(-12.+sin(w.x*.09)*4.+w.x*.12))));
 c+=bank*uCity*(vec3(.16,.12,.05)+car*vec3(1.,.75,.4));
 float r=distance(w,uWave.xy)-uWave.z;
 c+=(exp(-r*r*.5)*.9+smoothstep(-9.,0.,r)*step(r,0.)*.18)*vec3(.75,.58,.24)*uWave.w;
 c=mix(c,uFog*.93,uDay);
 float sd=length((w-vec2(0.,0.))*vec2(.12,.35));c*=1.-uDay*.16*exp(-sd*sd);
 o=vec4(fog(c,d),mix(mix(.84,.94,uDay),1.,uCity));
}`);
const sky=prog(`#version 300 es
layout(location=0) in vec2 p;out vec2 v;void main(){v=p;gl_Position=vec4(p,.9999,1.);}`,`#version 300 es
precision highp float;in vec2 v;uniform vec3 uTop;uniform float uHor,uTime,uAsp;out vec4 o;${FOG}
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5);}
void main(){float y=(v.y-uHor)/max(.2,1.-uHor);vec3 c=mix(uFog,uTop,smoothstep(0.,1.05,y));
 vec2 g=vec2(v.x*uAsp,v.y)*46.,i=floor(g);float k=h(i);float s=step(.965,k)*smoothstep(.09,.0,length(fract(g)-.5-(k-.98)*9.));
 c+=s*(.45+.4*sin(uTime+k*900.))*smoothstep(.1,.7,y)*(1.-uDay);o=vec4(c,1.);}`);

const buf=(d,loc,size,div,stride=0,off=0,use=gl.STATIC_DRAW)=>{const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,d,use);at(loc,size,div,stride,off);return b};
const at=(loc,size,div,stride,off)=>{gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,size,gl.FLOAT,false,stride*4,off*4);gl.vertexAttribDivisor(loc,div)};
const vb=gl.createVertexArray();gl.bindVertexArray(vb);
const V=[];for(const [n,u,v] of [[[1,0,0],[0,1,0],[0,0,1]],[[-1,0,0],[0,0,1],[0,1,0]],[[0,1,0],[0,0,1],[1,0,0]],[[0,0,1],[1,0,0],[0,1,0]],[[0,0,-1],[0,1,0],[1,0,0]]])
 for(const [a,b] of [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,-.5],[.5,.5],[-.5,.5]]){const q=[0,1,2].map(i=>n[i]*.5+u[i]*a+v[i]*b);V.push(q[0],q[1]+.5,q[2],...n)}
buf(new Float32Array(V),0,3,0,6,0);at(1,3,0,6,3);
buf(new Float32Array(city.flat()),2,3,1,7,0);at(3,4,1,7,3);
buf(new Float32Array(chart.flat()),4,3,1,6,0);at(5,3,1,6,3);
buf(new Float32Array(logo.flat()),6,3,1,6,0);at(7,3,1,6,3);
buf(new Float32Array(Array.from({length:N*2},rnd)),8,2,1);
const M=new Float32Array(N),T=new Float32Array(N),D=new Float32Array(N),mb=buf(M,9,1,1,0,0,gl.DYNAMIC_DRAW);
const vq=gl.createVertexArray();gl.bindVertexArray(vq);buf(new Float32Array([-1,-1,1,-1,-1,1,1,1]),0,2,0);
gl.enable(gl.DEPTH_TEST);

/* ---- camera ---- */
const sub=(a,b)=>a.map((x,i)=>x-b[i]),dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],norm=a=>{const l=Math.hypot(...a);return a.map(x=>x/l)};
let VP=[],W=0,H=0;
function camera(e,t,fov,sx,sy){
 const z=norm(sub(e,t)),x=norm(cross([0,1,0],z)),y=cross(z,x),f=1/Math.tan(fov/2),a=W/H,n=.5,r=260,A=(r+n)/(n-r),B=2*r*n/(n-r);
 const ex=-dot(x,e),ey=-dot(y,e),ez=-dot(z,e),o=[];
 const row=(X,Y,Z)=>o.push(f/a*X-sx*Z,f*Y-sy*Z,A*Z,-Z);                       // sx, sy move the picture beside the words
 row(x[0],y[0],z[0]);row(x[1],y[1],z[1]);row(x[2],y[2],z[2]);
 o.push(f/a*ex-sx*ez,f*ey-sy*ez,A*ez+B,-ez);return o;
}
const proj=p=>{const w=VP[3]*p[0]+VP[7]*p[1]+VP[11]*p[2]+VP[15],x=VP[0]*p[0]+VP[4]*p[1]+VP[8]*p[2]+VP[12],y=VP[1]*p[0]+VP[5]*p[1]+VP[9]*p[2]+VP[13];return[(x/w*.5+.5)*W,(.5-y/w*.5)*H,w]};
const roof=i=>[city[i][0],city[i][4],city[i][2]];
const CAM=[[[4,15,40],[0,3,0]],[[hp[0]+10,10,hp[2]+17],[hp[0],2.6,hp[2]]],[[hp[0]-5,17,hp[2]+25],[hp[0],1.5,hp[2]-4]],[[8,17,33],[1.5,1.5,-3]],[[5,7,40],[0,5.4,0]],[[-5,6.6,29],[0,6,0]]];

/* ---- pins and arcs ---- */
const fx=$('#fx'),svg=$('svg',fx);
const PINS=[];const pin=(cls,p,txt,show)=>{const e=document.createElement('div');e.className='pin '+cls;fx.append(e);const o={e,p,txt,show};o.e.innerHTML=txt();PINS.push(o);return o};
QUERIES.forEach((q,i)=>q.pins.forEach((p,k)=>pin('',roof(spots[i][k]),()=>`<b>${L(p[2],p[3])}<small>${L(p[0],p[1])}</small></b>`,()=>S.query===i&&S.ready&&s<.55&&time>S.at+500+k*180)));
let s=0,time=0;
pin('',[hp[0],hp[4],hp[2]],()=>`<b>${L('٤٫٤ مليون','EGP 4.4M')}<small>${L('شقة اللوتس','The Lotus flat')}</small></b>`,()=>s>1.1&&s<2.45);
[['ندى','Nada'],['محمود','Mahmoud'],['هالة','Hala']].forEach((n,i)=>pin('dot',roof(cl[i]),()=>`<b>${L(...n)}</b>`,()=>s>1.62+i*.13&&s<2.52));
const SRC=[1,small?5:8,small?-14:-20];pin('',SRC,()=>`<b>${L('إعلان فيسبوك','Facebook ad')}<small>${L('ليد جديد','New lead')}</small></b>`,()=>s>2.55&&s<3.3);
[['أحمد','Ahmed'],['سلمى','Salma']].forEach((n,i)=>pin('dot',roof(br[i]),()=>`<b>${L(...n)}</b>`,()=>s>2.66+i*.24&&s<3.5));
BROKERS.forEach((b,i)=>pin('bar',[BX(i),Math.round(b[2]*TOP)*UNIT+.5,0],()=>`<b>${L(b[0],b[1])}<small>${num(Math.round(b[2]*100))}${S.en?'%':'٪'}</small></b>`,()=>s>3.93&&s<4.42));
S.relabel=()=>PINS.forEach(p=>p.e.innerHTML=p.txt());
const ARCS=[...cl.map((c,i)=>[roof(HOME),roof(c),1.5+i*.13,2.5]),[SRC,roof(br[0]),2.5,3.45],[roof(br[0]),roof(br[1]),2.72,3.45]];
svg.innerHTML=ARCS.map(()=>'<path pathLength="1"/>').join('');const paths=$$('path',svg);

/* ---- search wave ---- */
let wave=[0,0,0,0],waveAt=-1e9;
S.at=1e9;S.onQuery=()=>{S.at=time;waveAt=time;const q=QUERIES[S.query];wave[0]=q.at[0];wave[1]=q.at[1];T.fill(0);spots[S.query].forEach(i=>T[i]=1);for(let i=0;i<N;i++)D[i]=time+Math.hypot(city[i][0]-q.at[0],city[i][2]-q.at[1])*22};

/* ---- scroll ---- */
const prog01=i=>{const r=chs[i].getBoundingClientRect();return clamp(-r.top/(r.height-innerHeight))};
const marks=()=>{const p=prog01(1);$$('#msg mark').forEach((m,i)=>m.classList.toggle('on',S.still||p>.06+i*.11));$$('#fields li').forEach((m,i)=>m.classList.toggle('on',S.still||p>.1+i*.11));
 $$('#clients li').forEach((l,i)=>{const on=S.still||s>1.8+i*.14||s>=2;l.classList.toggle('on',on);l.classList.toggle('hit',on)});
 const q=prog01(3);$$('#lead li').forEach((l,i)=>{const on=S.still||[s>2.55,q>.12,q>.45][i];l.classList.toggle('on',on);l.classList.toggle('hit',on&&i===2)})};
function size(){const d=Math.min(devicePixelRatio||1,small?1.75:1.8);W=cv.clientWidth;H=cv.clientHeight;cv.width=W*d;cv.height=H*d}
addEventListener('resize',size);size();
let mx=0,my=0,px=0,py=0;addEventListener('pointermove',e=>{if(e.pointerType==='mouse'){mx=e.clientX/innerWidth-.5;my=e.clientY/innerHeight-.5}});
const NIGHT=[[.10,.30,.255],[.022,.105,.088]],DAY=[[.955,.90,.77],[.62,.83,.80]],mix3=(a,b,t)=>a.map((x,i)=>mix(x,b[i],t));
let t0=0,shown=false,raf=0;
function frame(now){
 raf=requestAnimationFrame(frame);
 if(document.hidden||main.getBoundingClientRect().top<-40)return;
 t0||=now;time=now-t0;const goal=stage();s=S.still?Math.round(goal):s+(goal-s)*.14;if(Math.abs(goal-s)<.001)s=goal;
 marks();
 const i=Math.min(4,Math.floor(s)),k=ss(0,1,s-i),wide=W>860,dir=S.en?1:-1;
 let e=CAM[i][0].map((x,j)=>mix(x,CAM[i+1][0][j],k)),t=CAM[i][1].map((x,j)=>mix(x,CAM[i+1][1][j],k));
 if(!S.still){px+=(mx-px)*.05;py+=(my-py)*.05}
 const far=wide?1+.1*ss(3.2,4,s)*(1-ss(4.1,5,s)):mix(mix(1.3,2.15,ss(3.2,4,s)),1.55,ss(4.1,5,s)),dr=S.still?0:Math.sin(time*.00012)*2.2;e=e.map((x,j)=>t[j]+(x-t[j])*far);if(S.en&&wide){const q=5*(1-ss(.4,1,s));e[0]-=q;t[0]-=q}e[0]+=px*5+dr;e[1]+=-py*3;
 fx.style.setProperty('--n',1-ss(3.6,4.4,s));const sx=wide?dir*.4:0,sy=wide?0:mix(.34,.40,ss(3.2,4,s));
 VP=camera(e,t,.72,sx,sy);
 const day=ss(4.15,4.9,s),fog=mix3(NIGHT[0],DAY[0],day),top=mix3(NIGHT[1],DAY[1],day);
 const fwd=norm(sub(t,e)),hz=proj([e[0]+fwd[0]*200,0,e[2]+fwd[2]*200]);
 const uC=ss(3.08,3.95,s),uL=ss(4.1,4.95,s),still=S.still;
 const C=s<.6;for(let j=0;j<N;j++){const g=C?(time>D[j]?T[j]:M[j]):(j===HOME&&s>.7?1:0)||(s>1.7&&s<2.6&&cl.includes(j)?1:0)||(s>2.6&&br.includes(j)?1:0);M[j]+=(g-M[j])*(still?1:.12)}
 gl.bindBuffer(gl.ARRAY_BUFFER,mb);gl.bufferSubData(gl.ARRAY_BUFFER,0,M);
 const age=(time-waveAt)/1000;wave[2]=age*34;wave[3]=still?0:clamp(1-age/2)*(1-ss(.3,.8,s));
 const dim=S.ready||s>.5?1:.0;S.dim=mix(S.dim??0,dim,.06);
 gl.viewport(0,0,cv.width,cv.height);gl.clear(gl.DEPTH_BUFFER_BIT|gl.COLOR_BUFFER_BIT);
 const set=(o)=>{gl.useProgram(o.p);const u=o.u;gl.uniform3fv(u.uFog,fog);gl.uniform1f(u.uDay,day);gl.uniform1f(u.uTime,S.still?0:time/1000);if(u.uVP)gl.uniformMatrix4fv(u.uVP,false,VP);if(u.uEye)gl.uniform3fv(u.uEye,e);return u};
 gl.bindVertexArray(vq);
 gl.disable(gl.DEPTH_TEST);let u=set(sky);gl.uniform3fv(u.uTop,top);gl.uniform1f(u.uHor,1-hz[1]/H*2);gl.uniform1f(u.uAsp,W/H);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
 gl.enable(gl.DEPTH_TEST);
 const boxes=V=>{gl.bindVertexArray(vb);const u=set(box);gl.uniformMatrix4fv(u.uVP,false,V);gl.uniform1f(u.uC,uC);gl.uniform1f(u.uL,uL);gl.uniform1f(u.uIn,still?2:clamp(time/2600,0,2));gl.uniform1f(u.uRise,still?1:s<.6?0:ss(.62,1,s)*mix(.25,1,ss(0,.75,prog01(1))));gl.uniform1i(u.uHome,HOME);gl.uniform1f(u.uDim,S.dim*(1-ss(3,3.4,s)));gl.drawArraysInstanced(gl.TRIANGLES,0,30,N)};
 if(uC>.6){boxes(VP.map((v,j)=>j>3&&j<8?-v:v));gl.clear(gl.DEPTH_BUFFER_BIT)}   // the floor mirrors the chart and the logo
 gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.bindVertexArray(vq);u=set(land);gl.uniform4fv(u.uWave,wave);gl.uniform1f(u.uCity,1-uC);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.disable(gl.BLEND);boxes(VP);
 for(const p of PINS){const on=p.show();p.e.classList.toggle('on',!!on);if(on||p.was){const q=proj(p.p),hw=p.e.firstElementChild.offsetWidth/2+6;p.e.style.transform=`translate(${p.e.classList.contains('bar')?q[0]:clamp(q[0],hw,W-hw)}px,${q[1]}px)`}p.was=on}
 ARCS.forEach(([a,b,s0,s1],j)=>{const el=paths[j],v=still?(s>s0&&s<s1+.2?1:0):ss(s0,s0+.22,s);el.style.opacity=s<s1?(v>0?1:0):1-ss(s1,s1+.15,s);if(!v)return;const A=proj(a),B=proj(b),m=proj([(a[0]+b[0])/2,Math.max(a[1],b[1])+7,(a[2]+b[2])/2]);el.setAttribute('d',`M${A[0]} ${A[1]}Q${m[0]} ${m[1]} ${B[0]} ${B[1]}`);el.style.strokeDasharray=`${v} 1`});
}
raf=requestAnimationFrame(frame);
cv.addEventListener('webglcontextlost',e=>{e.preventDefault();cancelAnimationFrame(raf);fallback()});
tint();
}else fallback();
play(0);
}
