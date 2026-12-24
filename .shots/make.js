const fs=require('fs'),path=require('path'),{execSync}=require('child_process');
const root=process.cwd();const {loadAssets}=require(root+'/web/assets');
const {files}=loadAssets();
const appNew=String(files['app.css'].body), ui=String(files['ui.css'].body);
const src=fs.readFileSync('web/static/app.css','utf8'), old=execSync('git show origin/main:web/static/app.css',{encoding:'utf8'});
const appOld=appNew.slice(0,appNew.length)
  .replace(/ --ui-btn-raise: none; --btn-glow: none;/g,'').replace(/var\(--btn-glow, ?(0 4px 12px color-mix\(in srgb, ?var\(--brand\) 28%, ?transparent\))\)/g,'$1');
for(const [n,app] of [['before',appOld],['after',appNew]]){
  fs.writeFileSync(`.shots/${n}.html`,`<!doctype html><html data-theme="dark"><meta charset="utf-8"><style>${app}\n${ui}</style><body style="padding:30px;background:var(--bg)"><h3>${n}</h3><div class="ui-card" style="display:flex;gap:24px;flex-wrap:wrap;padding:30px"><button class="ui-btn">Add unit</button><button>Save</button><button id="hover">Hovered</button><button class="ui-btn secondary">Secondary</button></div></body></html>`);
}
console.log(appOld!==appNew, appOld.includes('--btn-glow: none'));
(async()=>{const {chromium}=require(process.cwd()+'/node_modules/playwright');const b=await chromium.launch();const p=await b.newPage({viewport:{width:640,height:220}});
for(const n of ['before','after']){await p.goto('file://'+process.cwd()+`/.shots/${n}.html`);await p.hover('#hover');await p.waitForTimeout(400);await p.screenshot({path:`.shots/${n}.png`});}await b.close();})();
