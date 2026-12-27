// Shipped stack screens, fixture adapter and real browser. Emits phone-check's US rows.
// Keep this harness free of build tools: CI and --served run without node_modules.
import { isMain } from '../../lib/is-main.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serveDir, sleep } from '../../lib/browser.mjs';
import { wholeApp } from './whole-app.mjs';
import en from '../../web/ui/words/en.js';
import es from '../../web/ui/words/es.js';
export async function stackChecks(shots = '', web = new URL('../../web/', import.meta.url).pathname) {
  const rows = [], errors = [];
  const is = (name, want, got) => rows.push([name, JSON.stringify(want), JSON.stringify(got)].join('\x1f'));
  let server, b;
  try {
    server = await serveDir(web);
    b = await wholeApp(launch({ width: 1280, height: 844 }));
    const until = async (fn, ...args) => {
      for (let i=0;i<100;i++) { if (await b.evaluate(fn, ...args)) return true; await sleep(50); }
      return false;
    };
    b.onEvent((m, p) => { if (m === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text); });
    const members = [{project:'acme-web',session:'onboarding'},{project:'acme-api',session:'onboarding'},{project:'toolbox',session:'onboarding'}];
    const go = async route => {
      const routes = {picker:'/stack-picker', session:'/p/acme-web/s/onboarding', stack:'/stack/'+encodeURIComponent(JSON.stringify(members))};
      await b.evaluate(h => { location.hash = h; }, routes[route] || '/');
      await until(() => !!document.querySelector('.page,.session'));
      await sleep(300);
    };
    const boot = async () => {
      await b.call('Page.navigate', {url:server.base+'/'});
      await until(() => [...document.querySelectorAll('.auth-card button')].some(n => /without it|sin eso/i.test(n.textContent)));
      await b.evaluate(() => [...document.querySelectorAll('.auth-card button')].find(n => /without it|sin eso/i.test(n.textContent)).click());
      await until(() => !!document.querySelector('.main'));
      // Exercise the shipped app; only its adapter data and terminal transport are stand-ins.
      await b.evaluate(() => {
        const find=v=>{if(v?.props?.adapter?.grid)return v.props.adapter;for(const child of v?.__k || []){const r=find(child);if(r)return r;}return null;};
        const fleet=find(document.getElementById('app').__k); if(!fleet) throw new Error('No mounted phone adapter');
        window.calls=[]; const log=(name,...args)=>window.calls.push([name,...args]);
        const projects=['acme-web','acme-api','toolbox','billing-svc','scratch'];
        const cards=()=>Array.from({length:18},(_,i)=>({name:i?'session-'+i:'onboarding',status:'ready',branch:'docs-pass',msg:'Ready for review: this long last message must never appear in the picker.',lead:false}));
        fleet.screenProjects=async()=>({projects:projects.map(name=>({name,sessions:{total:18}}))});
        fleet.grid=async()=>({cards:cards()});
        fleet.session=async()=>({messages:[{role:'user',text:'Check the queue',ts:Date.now()/1000}]});
        fleet.pane=async()=>({pane:'Ready for the next task'});
        window.fleet=fleet;
        fleet.canTerm=()=>true;
        fleet.termOpen=async(project,kind)=>{log('termOpen',project,kind);return {ticket:'fixture',session:'_'+kind+'-'+project};};
        fleet.termSocket=()=>{log('termSocket');const ws={readyState:0,send(){},close(){log('termClose');this.readyState=3;}};setTimeout(()=>{if(ws.readyState===3)return;ws.readyState=1;ws.onopen?.();for(const t of ['hello','ready'])ws.onmessage?.({data:JSON.stringify({t,session:'_term-acme-web'})});ws.onmessage?.({data:new TextEncoder().encode('Fixture terminal ready').buffer});},20);return ws;};
      });
    };
    const shot = async name => { if (shots) { fs.mkdirSync(shots,{recursive:true}); const r=await b.call('Page.captureScreenshot',{format:'png'}); fs.writeFileSync(path.join(shots,name+'.png'),Buffer.from(r.data,'base64')); } };
    // STACKS_PART=sheet or =words asks only the rows of that name, while working on them; without it, all of them.
    const only = process.env.STACKS_PART || '';
    if (!only) for (const width of [390,1280]) {
      await b.viewport(width,844);
      await boot();
      await go('picker');
      is(width+' picker: groups start closed', true, await b.evaluate(() => {
        const groups=[...document.querySelectorAll('.stack-group')]; return groups.length===5 && groups.every(g=>!g.open);
      }));
      await shot(width+'-picker-closed');
      await b.evaluate(() => document.querySelector('.stack-group summary')?.click());
      await sleep(100);
      await shot(width+'-picker-open');
      // The legacy picker has no disclosure, so these selectors still inspect its actual rows.
      is(width+' picker: no last message in any row',false,await b.evaluate(()=>[...document.querySelectorAll('.stack-choice')].some(n=>n.textContent.includes('Ready for review'))));
      await b.evaluate(()=>document.querySelector('.stack-choice input')?.click()); await sleep(100);
      await b.evaluate(()=>document.querySelectorAll('.stack-group').forEach(g=>g.open=true));
      const rect=await b.evaluate(()=>document.querySelector('.page-head .btn').getBoundingClientRect().toJSON());
      await b.evaluate(()=>{
        const list=document.querySelector('.stack-list') || document.querySelector('.main');
        list.scrollTop=list.scrollHeight;
      }); await sleep(100);
      const end=await b.evaluate(()=>{
        const list=document.querySelector('.stack-list'), r=document.querySelector('.page-head .btn').getBoundingClientRect();
        return {top:r.top,bottom:r.bottom,page:document.scrollingElement.scrollTop,main:document.querySelector('.main').scrollTop,scrolled:!!list && list.scrollTop>0};
      });
      is(width+' picker: only list scrolls and Open stack stays pinned',true,end.scrolled && end.top===rect.top && end.bottom<=844 && end.top>=0 && end.page===0 && end.main===0);
      await shot(width+'-picker-end');
      await b.evaluate(()=>{const q=document.querySelector('input[type=search]');q.value='long last message';q.dispatchEvent(new Event('input',{bubbles:true}));}); await sleep(100);
      const noMessageMatch=await b.evaluate(()=>document.querySelectorAll('.stack-choice').length===0);
      await b.evaluate(()=>{const q=document.querySelector('input[type=search]');q.value='session-17';q.dispatchEvent(new Event('input',{bubbles:true}));}); await sleep(100);
      is(width+' picker: search opens matching groups and ignores messages',true,noMessageMatch && await b.evaluate(()=>{
        const groups=[...document.querySelectorAll('.stack-group')];
        return groups.length===5 && groups.every(g=>g.open && g.querySelectorAll('.stack-choice').length===1 && g.querySelector('summary').textContent.includes('18 sessions'));
      }));
    }
    // ── a sheet inside a stack is the sheet of a chat, and a read that fails is told in words ──
    const ASK={kind:'permission',tool:'Bash',command:'npm publish --dry-run',question:'Do you want to proceed?',options:[{n:'1',label:'Yes'},{n:'2',label:'No'}],fingerprint:''};
    const away=()=>b.evaluate(()=>{location.hash='/';});
    if (!only || only==='sheet') for (const width of [390,1280]) {
      await b.viewport(width,844); await boot();
      const head=async route=>{
        // A request of its own for each: one already seen is not opened again by itself, it is offered by a button.
        await away(); await sleep(200); await b.evaluate(ask=>{window.fleet.pane=async()=>({pane:'',prompt:ask});},{...ASK,fingerprint:route}); await go(route);
        await until(()=>!!document.querySelector('.modal > header'));
        await until(()=>document.getAnimations().every(a=>a.effect.getTiming().iterations===Infinity || a.playState==='finished'));
        return b.evaluate(()=>{const h=document.querySelector('.modal > header'),t=h?.querySelector('h2');return h?[Math.round(h.getBoundingClientRect().height),getComputedStyle(t).margin,getComputedStyle(t).fontSize]:'no sheet';});
      };
      const chat=await head('session'), stacked=await head('stack');
      is(width+' stack: a request\'s sheet has the head it has in a chat, as high',[true,chat],[chat[0]>20,stacked]);
      await shot(width+'-stack-sheet');
    }
    // What the client throws (web/api.js get): the browser's own words when nothing answers, the address when it does.
    // "No sessions to choose" counts: under a read that failed it is a second reason, and not a true one.
    const told=()=>b.evaluate(()=>[...document.querySelectorAll('.fleet-extra > .err, .fleet-extra > .unread > .err, .stack-list > .empty')].map(n=>n.textContent.trim()));
    const GRID='/api/grid?project=acme-api → HTTP ';
    const FAILS=[
      ['nothing answers',{message:'Failed to fetch'},W=>W['phone.sessionsUnread'].replace('{why}',W['chat.offline'])],
      ['the project is not there any more',{message:GRID+400,status:400},W=>W['project.readFailed'].replace('{project}','acme-api').replace('{why}',W['phone.whyGone'])],
      ['its computer could not read it',{message:GRID+502,status:502},W=>W['project.readFailed'].replace('{project}','acme-api').replace('{why}',W['phone.whyFailed'])],
      ['the server asked to slow down',{message:'the Mac asked this device to slow down — trying again in 5 s',status:429},W=>W['project.readFailed'].replace('{project}','acme-api').replace('{why}',W['chat.slowDown'])],
      ['the server said why itself',{message:'acme-api is being moved',status:409},W=>W['project.readFailed'].replace('{project}','acme-api').replace('{why}','acme-api is being moved')],
    ];
    if (!only || only==='words') for (const [width,lang] of [[390,'en'],[390,'es'],[1280,'en']]) {
      const W=lang==='es'?es:en;
      await b.viewport(width,844); await b.evaluate(l=>localStorage.setItem('gfw.lang',l),lang); await boot();
      await b.evaluate(()=>{const f=window.fleet,g=f.grid,p=f.screenProjects;const raise=e=>{throw Object.assign(new Error(e.message),e.status?{status:e.status}:{});};
        f.grid=async name=>window.bad&&(name==='acme-api'||!window.bad.status)?raise(window.bad):g(name);
        f.screenProjects=async()=>window.badList?raise(window.badList):p();});
      for (const [what,e,want] of lang==='es'?FAILS.slice(0,3):FAILS) for (const screen of ['picker','stack']) {
        await away(); await sleep(150); await b.evaluate(x=>{window.bad=x;},e); await go(screen);
        await until(()=>!!document.querySelector('.fleet-extra .err'));
        is(`${width} ${lang}, ${screen==='picker'?'choosing a stack':'a stack'} when ${what}: it says so in words, once`,[want(W)],await told());
        if (e.status===400||!e.status) await shot(`${width}-${lang}-${screen}-${e.status||'offline'}`);
      }
      await away(); await b.evaluate(()=>{window.bad=null;window.badList={message:'/api/projects → HTTP 500',status:500};}); await go('picker');
      await until(()=>!!document.querySelector('.fleet-extra .err'));
      is(`${width} ${lang}, choosing a stack when the list of projects cannot be read: it says so in words`,[W['phone.sessionsUnread'].replace('{why}',W['phone.whyFailed'])],await told());
      await away(); await b.evaluate(()=>{window.badList=null;}); await go('picker');
      is(`${width} ${lang}, ...and when every read answers it says nothing`,[],await told());
    }
    if (only) return rows;
    await b.evaluate(()=>localStorage.removeItem('gfw.lang')); await boot();
    await b.viewport(1280,844);
    await go('session');
    const status=await b.evaluate(()=>document.querySelector('.sess-title .pill')?.textContent.trim() || '(missing status)');
    await go('stack');
    is('desktop stack: no member tab bar',0,await b.evaluate(()=>document.querySelectorAll('.fleet-extra > .seg[role=tablist]').length));
    is('stack: status equals the session page',status,await b.evaluate(()=>document.querySelector('.stack-column .sess-title .pill')?.textContent.trim() || '(missing status)'));
    const hash=await b.evaluate(()=>location.hash);
    await b.evaluate(()=>document.querySelector('.stack-column .tool-tab')?.click());
    await until(()=>window.calls.some(c=>c[0]==='termSocket') && !!document.querySelector('.stack-column .tool-host .xterm'));
    await sleep(100);
    is('stack: Terminal stays in its column and keeps the hash',true,await b.evaluate(h=>location.hash===h && !!document.querySelector('.stack-column .tool.k-term'),hash));
    await shot('1280-stack-terminal');
    // Focus another column: the old socket must close; returning opens a fresh one.
    const before=await b.evaluate(()=>window.calls.filter(c=>c[0]==='termOpen').length);
    await b.evaluate(()=>document.querySelectorAll('.stack-column')[1]?.querySelector('.sess-tools button')?.focus()); await sleep(150);
    const paused=await b.evaluate(()=>window.calls.filter(c=>c[0]==='termClose').length);
    await b.evaluate(()=>document.querySelector('.stack-column > header button')?.focus());
    await until(n=>window.calls.filter(c=>c[0]==='termOpen').length>n,before);
    is('stack: quiet terminal pauses and resumes on focus',true,paused>0 && await b.evaluate(n=>window.calls.filter(c=>c[0]==='termOpen').length>n,before));
    await b.viewport(390,844); await sleep(200);
    await shot('390-stack-terminal');
    // Editor must follow the same local path as Terminal.
    await b.evaluate(()=>document.querySelectorAll('.stack-column.stack-active .tool-tab')[1]?.click()); await sleep(300);
    is('stack: Editor stays in its column and keeps the hash',true,await b.evaluate(h=>location.hash===h && !!document.querySelector('.stack-column .tool.k-edit'),hash));
  } finally { await b?.close(); server?.close(); }
  if (errors.length) throw new Error(errors[0]);
  return rows;
}
if (isMain(import.meta.url)) console.log((await stackChecks(process.argv[2], process.argv[3])).join('\n'));
