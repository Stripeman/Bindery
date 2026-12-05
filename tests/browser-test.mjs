// Drives headless Chrome over CDP to exercise Bindery Task List.html end to end.
// Usage: node tests/browser-test.mjs "Bindery Task List.html" <output-folder-for-screenshots>
// Needs Node 22+ and Google Chrome. Uses a throwaway browser profile, so your real data is untouched.
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, , pagePath, outDir] = process.argv;
const CHROME = process.platform === "win32"
  ? "C:/Program Files/Google/Chrome/Application/chrome.exe"
  : process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome";
const profile = mkdtempSync(join(outDir, "prof-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let results = [], errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  — " + detail : "")); };

let sessionId, msgId = 0, incoming = "";
const pending = new Map();
const pipeWrite = chrome.stdio[3], pipeRead = chrome.stdio[4];
const failPending = (error) => {
  for (const request of pending.values()) request.rej(error);
  pending.clear();
};
chrome.on("error", failPending);
chrome.on("exit", (code, signal) => failPending(new Error(`Chrome exited (${code ?? signal}).`)));
pipeWrite.on("error", failPending);
pipeRead.on("error", failPending);
pipeRead.setEncoding("utf8");
pipeRead.on("data", (chunk) => {
  incoming += chunk;
  let end;
  while ((end = incoming.indexOf("\0")) !== -1) {
    const frame = incoming.slice(0, end);
    incoming = incoming.slice(end + 1);
    const d = JSON.parse(frame);
    if (d.id && pending.has(d.id)) {
      const p = pending.get(d.id); pending.delete(d.id);
      d.error ? p.rej(new Error(JSON.stringify(d.error))) : p.res(d.result);
    }
    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map((a) => a.value ?? a.description).join(" "));
    if (d.method === "Log.entryAdded" && d.params.entry.level === "error" && !/favicon/.test(d.params.entry.url || "")) errors.push("log: " + d.params.entry.text + " " + (d.params.entry.url || ""));
  }
});
function send(method, params = {}, targetSession = sessionId) {
  const id = ++msgId;
  const message = { id, method, params };
  if (targetSession) message.sessionId = targetSession;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    pipeWrite.write(JSON.stringify(message) + "\0", (error) => {
      if (error) { pending.delete(id); rej(error); }
    });
  });
}
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error("eval failed: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + "\n" + expr);
  return r.result.value;
}
async function shot(name) { const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); writeFileSync(join(outDir, name + ".png"), Buffer.from(r.data, "base64")); }
async function load() {
  await send("Page.navigate", { url: pathToFileURL(pagePath).href }); await wait(900);
  await ev(`window.loadJSON=(text)=>{ selectionEpoch++; let backup; try { backup=parseBackup(text); } catch(e) { stamp('That file could not be read; your data was left unchanged.'); return false; } restoreBackup(backup); return true; };`);
}

try {
  const targets = await send("Target.getTargets", {}, null);
  const target = targets.targetInfos.find((t) => t.type === "page");
  if (!target) throw new Error("Chrome did not create a page target.");
  sessionId = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
  await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
  await send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Berlin" });
  await send("Emulation.setDeviceMetricsOverride", { width: 760, height: 1000, deviceScaleFactor: 1, mobile: false });

  // 1. fresh start is empty
  await load();
  await ev(`localStorage.clear();`); await load();
  check("fresh start has no demo tasks", await ev(`return items.length===0 && workouts.length===0`));
  check("empty state message", await ev(`return document.querySelector('.empty')?.textContent`) === "All clear. Add the next task below.");
  check("only two tabs", await ev(`return document.querySelectorAll('.head .seg button').length`) === 2);
  check("bundled fonts load", await ev(`await document.fonts.ready; return ['Newsreader','Bodoni Moda','Spline Sans Mono'].every(f=>document.fonts.check('16px "'+f+'"'))`));

  check("invalid task calendar dates reject backup", await ev(`
    const before=JSON.stringify(items);
    await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Bad date',date:'2026-00-01'}],workouts:[]})});
    return JSON.stringify(items)===before;
  `));
  check("restore retains a separate pre-restore recovery snapshot", await ev(`
    items=[{id:1,title:'Recovery original',note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null}]; workouts=[]; save();
    await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Replacement'}],workouts:[]})});
    const snapshot=JSON.parse(localStorage.getItem('bindery.recovery.v1'));
    return snapshot && snapshot.tasks[0].title==='Recovery original' && items[0].title==='Replacement';
  `));
  check("extreme workout input cannot serialize as null", await ev(`
    tab='progress'; render(); el('wVal').value='1e308'; el('wVal').dispatchEvent(new Event('input')); el('wAdd').click();
    return !workouts.length || (Number.isFinite(workouts[0].value) && JSON.parse(payload()).workouts[0].value!==null);
  `));
  await ev(`items=[]; workouts=[]; tab='today'; save(); render(); return 1`);

  // 2. add tasks quickly -> unique ids
  await ev(`for (const t of ['Bench press','Leg day: Squat','Buy groceries','Call mum']) { el('draft').value=t; el('write').click(); } return 1`);
  check("rapid adds get unique ids", await ev(`return new Set(items.map(i=>i.id)).size===items.length && items.length===4`));

  // 3. edit title
  await ev(`[...document.querySelectorAll('.text')].find(t=>t.textContent==='Call mum').click(); return 1`);
  const editing = await ev(`const i=document.querySelector('.row .edit'); if(!i) return false; i.value='Call mum back'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true`);
  check("click title edits it", editing && (await ev(`return items.some(i=>i.title==='Call mum back')`)));
  // Escape cancels
  await ev(`[...document.querySelectorAll('.text')].find(t=>t.textContent==='Buy groceries').click(); const i=document.querySelector('.row .edit'); i.value='zzz'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1`);
  check("Escape cancels title edit", await ev(`return items.some(i=>i.title==='Buy groceries') && !items.some(i=>i.title==='zzz')`));

  // 4. note
  await ev(`const r=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Buy groceries')); r.querySelector('.act[aria-label="Add a note"]').click(); const ta=document.querySelector('.row textarea'); ta.value='Milk, eggs'; ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new FocusEvent('blur')); return 1`);
  check("note saved", await ev(`return items.find(i=>i.title==='Buy groceries').note==='Milk, eggs' && !!document.querySelector('.note')`));

  // 5. delete + undo restores position
  const beforeOrder = await ev(`return items.map(i=>i.title).join('|')`);
  await ev(`const r=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Buy groceries')); r.querySelector('.act[aria-label="Delete"]').click(); return 1`);
  check("delete removes task", await ev(`return !items.some(i=>i.title==='Buy groceries')`));
  check("delete shows undo toast", await ev(`return !el('toast').hidden && el('toastMsg').textContent.startsWith('Deleted')`));
  await ev(`el('toastAct').click(); return 1`);
  check("undo delete restores same position", (await ev(`return items.map(i=>i.title).join('|')`)) === beforeOrder);
  check("toast hides after undo", await ev(`return el('toast').hidden`));

  // 6. move to later
  await ev(`const r=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Call mum back')); r.querySelector('.pill').click(); return 1`);
  check("move to Later", await ev(`return items.find(i=>i.title==='Call mum back').bucket==='later' && [...document.querySelectorAll('.fold-head')].some(h=>h.textContent.includes('Later'))`));
  await ev(`[...document.querySelectorAll('.fold-head')].find(h=>h.textContent.includes('Later')).click(); return 1`);
  check("Later fold opens and remembers", await ev(`return document.querySelectorAll('.fold-body .row').length===1 && JSON.parse(localStorage.getItem('bindery.ui.v1')).later===true`));

  // 7. complete -> done today
  await ev(`const r=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Bench press')); r.querySelector('.box').click(); return 1`);
  await wait(450);
  check("complete sets doneAt today (local)", await ev(`const i=items.find(i=>i.title==='Bench press'); return i.done && i.doneAt===localISO()`));
  check("Done today fold shows count", await ev(`return [...document.querySelectorAll('.fold-head')].some(h=>h.textContent.includes('Done today') && h.textContent.includes('01'))`));
  check("no log prompt without known exercise", await ev(`return !document.querySelector('.prompt')`));

  // 8. reorder by keyboard and by drag
  await ev(`el('draft').value='Third'; el('write').click(); return 1`);
  const order0 = await ev(`return [...document.querySelectorAll('.rows > .row .text')].map(t=>t.textContent).join('|')`);
  await ev(`document.querySelectorAll('.rows > .row .grip')[2].dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true})); return 1`);
  const order1 = await ev(`return [...document.querySelectorAll('.rows > .row .text')].map(t=>t.textContent).join('|')`);
  check("arrow key on grip reorders", order1 !== order0 && order1.split("|")[1] === order0.split("|")[2], order0 + " -> " + order1);
  const pos = await ev(`const g=document.querySelectorAll('.rows > .row .grip'); const rows=document.querySelectorAll('.rows > .row'); const a=g[2].getBoundingClientRect(); const b=rows[0].getBoundingClientRect(); return {x:a.x+a.width/2,y:a.y+a.height/2,ty:b.y+4}`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
  for (let k = 1; k <= 6; k++) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y + (pos.ty - pos.y) * (k / 6), button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.ty, button: "left", clickCount: 1 });
  await wait(100);
  const order2 = await ev(`return [...document.querySelectorAll('.rows > .row .text')].map(t=>t.textContent).join('|')`);
  check("drag grip reorders and persists", order2.split("|")[0] === order1.split("|")[2] && (await ev(`return items.filter(i=>!i.done&&i.bucket==='today').map(i=>i.title).join('|')`)) === order2, order1 + " -> " + order2);

  // 9. workout prompt after ticking a workout task
  await ev(`workouts.push({id:uid(),date:addDays(localISO(),-3),name:'Squat',value:70,unit:'kg'}); save(); render(); return 1`);
  await ev(`const r=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Leg day: Squat')); r.querySelector('.box').click(); return 1`);
  await wait(450);
  check("ticking a workout task offers to log it", await ev(`const p=document.querySelector('.prompt'); return !!p && p.textContent.includes('Squat') && p.querySelector('input[type=number]').value==='70'`));
  await ev(`document.querySelector('.prompt .step[aria-label=Increase]').click(); return 1`);
  check("+ steps by 2.5 for kg", await ev(`return document.querySelector('.prompt input[type=number]').value==='72.5'`));
  await shot("01-today-prompt");
  await ev(`document.querySelector('.prompt .btn').click(); return 1`);
  check("prompt logs the session", await ev(`return workouts.length===2 && workouts[1].value===72.5 && workouts[1].date===localISO()`));
  check("new best is announced", await ev(`return el('toastMsg').textContent.startsWith('New best · Squat 72.5 kg')`));

  // 10. repeating task picker
  await ev(`const r=[...document.querySelectorAll('.rows > .row')].find(r=>r.textContent.includes('Third')); r.querySelector('.act[aria-label=Repeat]').click(); return 1`);
  check("repeat picker opens", await ev(`return !!document.querySelector('.picker')`));
  await ev(`[...document.querySelectorAll('.picker button')].find(b=>b.textContent==='Mo').click(); return 1`);
  await ev(`[...document.querySelectorAll('.picker button')].find(b=>b.textContent==='Th').click(); return 1`);
  check("repeat days saved", await ev(`return JSON.stringify(items.find(i=>i.title==='Third').repeat)==='[1,4]'`));
  await shot("02-today-repeat-picker");
  await ev(`[...document.querySelectorAll('.picker button')].find(b=>b.textContent==='Done').click(); return 1`);
  check("repeat label shown", await ev(`return [...document.querySelectorAll('.meta')].some(m=>m.textContent.includes('Mon · Thu'))`));
  await ev(`for (const h of document.querySelectorAll('.fold-head[aria-expanded=false]')) h.click(); return 1`);
  await ev(`for (const h of document.querySelectorAll('.fold-head[aria-expanded=false]')) h.click(); return 1`);
  await shot("03-today-full");

  // 11. rollover + earlier + duplicate-id file
  const file = JSON.stringify({ app: "Bindery", version: 1, tasks: [
    { id: 5, title: "Dup A", done: false }, { id: 5, title: "Dup B", done: false },
    { id: 7, title: "Stretch", done: true, doneAt: "2026-01-01", repeat: [0, 1, 2, 3, 4, 5, 6] },
    { id: 8, title: "Old finished", done: true },
    { id: 9, title: "Gym <b>x</b>", done: false, bucket: "later" } ],
    workouts: [{ id: 1, date: "2026-11-01", name: "Bench", value: 50, unit: "kg" }, { id: 1, date: "2026-11-20", name: "Bench", value: 55, unit: "kg", sets: 3, reps: 5 }] });
  await ev(`loadJSON(${JSON.stringify(file)}); return 1`);
  check("duplicate task ids made unique on load", await ev(`return new Set(items.map(i=>i.id)).size===items.length && items.filter(i=>i.title.startsWith('Dup')).length===2`));
  check("duplicate workout ids made unique", await ev(`return workouts.length===2 && workouts[0].id!==workouts[1].id`));
  check("repeating task reopens on a new due day", await ev(`const s=items.find(i=>i.title==='Stretch'); return !s.done && s.doneAt===null`));
  await ev(`ui.earlier=true; render(); return 1`);
  check("undated finished task goes to Earlier", await ev(`return [...document.querySelectorAll('.fold.nested .text')].some(t=>t.textContent==='Old finished')`));
  check("task titles are not HTML-injected", await ev(`return !document.querySelector('.text b') && [...document.querySelectorAll('.text')].some(t=>t.textContent==='Gym <b>x</b>')`));

  const unsafeIdsFile = JSON.stringify({ tasks: [
    { id: 9007199254740992, title: "Unsafe task id" } ],
    workouts: [{ id: Number.MAX_SAFE_INTEGER, date: "2026-11-20", name: "Unsafe workout id", value: 1 }] });
  await ev(`loadJSON(${JSON.stringify(unsafeIdsFile)}); return 1`);
  check("unsafe imported IDs are replaced", await ev(`return Number.isSafeInteger(items[0].id) && items[0].id!==9007199254740992 && Number.isSafeInteger(workouts[0].id) && workouts[0].id!==Number.MAX_SAFE_INTEGER`));
  check("ID generator refuses unsafe integer exhaustion", await ev(`const old=lastId; lastId=Number.MAX_SAFE_INTEGER; let rejected=false; try{uid()}catch(e){rejected=e instanceof RangeError} lastId=old; return rejected`));

  const invalidBackup = JSON.stringify({
    tasks: [{ id: 0, title: "Partial replacement" }],
    workouts: [{ date: "2026-11-20", name: { toString: 1 }, value: 1 }],
  });
  check("invalid backup leaves all application and stored data unchanged", await ev(`
    const beforeItems=JSON.stringify(items), beforeWorkouts=JSON.stringify(workouts);
    const beforeTaskStore=localStorage.getItem(KEY), beforeWorkoutStore=localStorage.getItem(WKEY), beforeLastId=lastId;
    cleanTasks([{id:0,title:'Partial replacement'}]);
    const advanced=lastId>beforeLastId;
    lastId=beforeLastId;
    const rejected=!loadJSON(${JSON.stringify(invalidBackup)});
    const malformedWorkouts=!loadJSON(JSON.stringify({tasks:[],workouts:{}}));
    const invalidRow=!loadJSON(JSON.stringify({tasks:[],workouts:[{date:'bad',value:1}]}));
    return advanced && rejected && malformedWorkouts && invalidRow && JSON.stringify(items)===beforeItems && JSON.stringify(workouts)===beforeWorkouts &&
      localStorage.getItem(KEY)===beforeTaskStore && localStorage.getItem(WKEY)===beforeWorkoutStore && lastId===beforeLastId;
  `));
  check("impossible workout dates reject the whole backup without changing data or the linked file", await ev(`
    const oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    const beforeItems=JSON.stringify(items), beforeWorkouts=JSON.stringify(workouts);
    const beforeTaskStore=localStorage.getItem(KEY), beforeWorkoutStore=localStorage.getItem(WKEY), beforeLastId=lastId;
    let content=payload();
    const linked={name:'linked',createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{}})};
    fileHandle=linked;
    try {
      for (const date of ['2025-02-29','2024-02-30','1900-02-29','2100-02-29','2026-04-31','2026-00-01','2026-13-01','2026-01-00']) {
        const backup=JSON.stringify({tasks:[{id:0,title:'Replacement'}],workouts:[{date,value:1}]});
        await importBackup({text:async()=>backup});
        if (JSON.stringify(items)!==beforeItems || JSON.stringify(workouts)!==beforeWorkouts ||
            localStorage.getItem(KEY)!==beforeTaskStore || localStorage.getItem(WKEY)!==beforeWorkoutStore ||
            lastId!==beforeLastId || fileHandle!==linked || !el('whereNote').textContent.includes('left unchanged')) return false;
      }
      await flushAutosaves(); await writeQueue;
      const saved=JSON.parse(content);
      return JSON.stringify(saved.tasks)===beforeItems && JSON.stringify(saved.workouts)===beforeWorkouts;
    } finally { fileHandle=oldHandle; }
  `));
  check("valid workout leap days and legacy timestamp dates remain accepted", await ev(`
    const backup=parseBackup(JSON.stringify({tasks:[],workouts:[
      {date:'2000-02-29',value:1},{date:'2024-02-29',value:2},{date:'2026-04-30T12:00:00Z',value:3}
    ]}));
    return backup.workouts.map(w=>w.date).join(',')==='2000-02-29,2024-02-29,2026-04-30';
  `));
  check("invalid existing file stays unlinked and unwritten", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    const currentHandle={name:'current.json',isSameEntry:async()=>false,createWritable:async()=>({write:async()=>{},close:async()=>{}})};
    let writes=0;
    const invalidHandle={name:'invalid.json',getFile:async()=>({text:async()=>${JSON.stringify(invalidBackup)}}),createWritable:async()=>{writes++;return {write:async()=>{},close:async()=>{}}}};
    fileHandle=currentHandle;
    window.showOpenFilePicker=async()=>[invalidHandle];
    try {
      await openExisting();
      return fileHandle===currentHandle && writes===0 && el('whereNote').textContent.includes('left unchanged');
    } finally { window.showOpenFilePicker=oldPicker; fileHandle=oldHandle; }
  `));
  check("invalid persisted file stays unlinked on startup", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle;
    const invalidHandle={name:'persisted-invalid.json',queryPermission:async()=> 'granted',getFile:async()=>({text:async()=>${JSON.stringify(invalidBackup)}})};
    recallHandle=async()=>invalidHandle;
    fileHandle=null;
    try {
      await bootData();
      return FS_OK && fileHandle===null && el('whereNote').textContent.includes('not linked');
    } finally { recallHandle=oldRecall; fileHandle=oldHandle; }
  `));
  check("existing file with invalid entries is not linked or overwritten", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let writes=0;
    const invalidHandle={name:'invalid-row.json',getFile:async()=>({text:async()=>JSON.stringify({tasks:[{title:'Valid'},{}]})}),createWritable:async()=>{writes++;}};
    window.showOpenFilePicker=async()=>[invalidHandle];
    fileHandle=null;
    try { await openExisting(); return fileHandle===null && writes===0 && el('whereNote').textContent.includes('left unchanged'); }
    finally { window.showOpenFilePicker=oldPicker; fileHandle=oldHandle; }
  `));
  check("legacy task-array backup keeps existing workouts", await ev(`const oldWorkouts=workouts; return loadJSON(JSON.stringify([{id:1,title:'Legacy task'}])) && items.length===1 && items[0].title==='Legacy task' && workouts===oldWorkouts`));
  check("restoring a backup clears stale undo actions", await ev(`
    toast('Old action','Undo',()=>{items=[]});
    return loadJSON(JSON.stringify([{title:'Restored task'}])) && el('toast').hidden && items[0].title==='Restored task';
  `));

  await ev(`el('draft').value='Created after unsafe import'; addTask(); addWorkout({name:'Created after unsafe import',value:1,unit:'',date:localISO()}); return 1`);
  await load();
  check("new task and workout IDs stay safe and unique after reload", await ev(`const ids=[...items,...workouts].map(x=>x.id); return ids.every(Number.isSafeInteger) && new Set(ids).size===ids.length`));
  await ev(`loadJSON(${JSON.stringify(file)}); return 1`);

  // 12. progress tab
  await ev(`el('tabProgress').click(); return 1`);
  check("form opens prefilled with last entry", await ev(`el('tabProgress').click(); return el('wName').value==='Bench' && el('wVal').value==='55'`));
  check("progress shows exercise chips", await ev(`return document.querySelectorAll('.chip').length===1`));
  check("week line under title", await ev(`return el('dateLabel').textContent.length>0`), await ev(`return el('dateLabel').textContent`));
  await ev(`document.querySelector('.chip').click(); return 1`);
  check("chip fills last values", await ev(`return el('wName').value==='Bench' && el('wVal').value==='55' && el('wUnit').value==='kg'`));
  await ev(`document.querySelector('.log-more .linkish').click(); return 1`);
  check("sets × reps fields toggle on", await ev(`return document.querySelectorAll('.log .w-sm').length===2 && el('wVal').value==='55'`));
  await ev(`const [s,r]=document.querySelectorAll('.log .w-sm'); s.value='3'; s.dispatchEvent(new Event('input')); r.value='5'; r.dispatchEvent(new Event('input')); document.querySelector('.log .step[aria-label=Increase]').click(); el('wAdd').click(); return 1`);
  check("quick log with sets×reps", await ev(`const w=workouts[workouts.length-1]; return w.name==='Bench' && w.value===57.5 && w.sets===3 && w.reps===5 && w.date===localISO()`));
  check("PB marker shown", await ev(`return !!document.querySelector('.pb')`));
  await ev(`document.querySelector('.log input[type=text], .log .w-name').value='bench'; const n=el('wName'); n.value='bench'; n.dispatchEvent(new Event('input')); el('wVal').value='40'; el('wVal').dispatchEvent(new Event('input')); el('wAdd').click(); return 1`);
  check("exercise name matched case-insensitively", await ev(`return exerciseNames().filter(n=>n.toLowerCase()==='bench').length===1`));
  check("chart spaces points by date", await ev(`const c=[...document.querySelectorAll('.chart .g-dot')].map(c=>+c.getAttribute('cx')); const r=(c[1]-c[0])/(c[2]-c[1]); const exp=19/((Date.parse(localISO())-Date.parse('2026-11-20'))/864e5); return c.length===3 && Math.abs(r-exp)<0.02`));
  check("chart plots each day's best", await ev(`const ys=[...document.querySelectorAll('.chart .g-dot')].map(c=>+c.getAttribute('cy')); return ys[2]<ys[1]`));
  await ev(`document.querySelectorAll('.chart .g-hit')[1].dispatchEvent(new MouseEvent('click',{bubbles:true})); return 1`);
  check("tapping a point shows its value", await ev(`return (document.querySelector('.g-sel')||{}).textContent?.startsWith('55 kg · 3×5')`));
  await shot("04-progress");
  // edit a session
  await ev(`document.querySelector('.sess').click(); return 1`);
  check("session editor opens", await ev(`return !!document.querySelector('.sess-edit')`));
  await ev(`const e=document.querySelector('.sess-edit'); const v=e.querySelector('.w-val'); v.value='41'; e.querySelector('.btn:not(.ghost)').click(); return 1`);
  check("session edit saves", await ev(`return workouts.some(w=>w.value===41) && !workouts.some(w=>w.value===40)`));
  await ev(`document.querySelector('.sess').click(); [...document.querySelectorAll('.sess-edit .btn')].find(b=>b.textContent==='Delete').click(); return 1`);
  check("session delete with undo", await ev(`const n=workouts.length; el('toastAct').click(); return workouts.length===n+1`));

  // 12a. range switch (60/120/180 days, year menu, all time) + per-exercise history in pages of 30
  check("default is All time while history is under 60 days", await ev(`return el('yearBtn').getAttribute('aria-selected')==='true' && el('yearBtn').textContent.startsWith('All time') && document.querySelector('.range-lbl').textContent==='Bench · All time'`));
  check("history shows only the selected exercise", await ev(`return document.querySelector('.sec').textContent==='History · Bench' && document.querySelectorAll('.sess').length===4`));
  await ev(`const base=Date.parse('2025-01-01T12:00'); for(let k=0;k<35;k++){ const d=new Date(base+k*7*864e5); workouts.push({id:uid(),date:localISO(d),name:'Bench',value:30+k,unit:'kg'}); } save(); render(); return 1`);
  check("default switches to 60D once history is older than 60 days", await ev(`return [...document.querySelectorAll('.rangebar .seg button')].find(b=>b.textContent==='60D').getAttribute('aria-selected')==='true'`));
  check("span rule: under 60 days between first and latest entry stays All time", await ev(`const keep=workouts; workouts=[{id:1,date:'2025-01-01',name:'Bench',value:1,unit:''},{id:2,date:addDays(localISO(),-1),name:'Bench',value:2,unit:''}]; const a=autoRange(); workouts=[{id:1,date:addDays(localISO(),-59),name:'Bench',value:1,unit:''},{id:2,date:localISO(),name:'Bench',value:2,unit:''}]; const b=autoRange(); workouts=[{id:1,date:'2025-01-01',name:'Bench',value:1,unit:''},{id:2,date:'2025-06-01',name:'Bench',value:2,unit:''}]; const c=autoRange(); workouts=keep; return a==='60' && b==='all' && c==='all'`));
  check("old entries are outside the 60-day range", await ev(`return document.querySelectorAll('.sess').length===4 && !document.querySelector('.sess .d').textContent.includes('2025')`));
  await ev(`el('yearBtn').click(); return 1`);
  check("year menu lists years with entries plus All time", await ev(`return [...document.querySelectorAll('.range-menu button')].map(b=>b.firstChild.textContent).join(',')==='2026,2025,All time'`));
  await shot("13-year-menu");
  await ev(`[...document.querySelectorAll('.range-menu button')].find(b=>b.textContent.startsWith('2025')).click(); return 1`);
  check("picking a year shows that year, 30 at a time", await ev(`return rangeChoice==='y2025' && !('range' in JSON.parse(localStorage.getItem('bindery.ui.v1'))) && document.querySelectorAll('.sess').length===30 && el('histMore').textContent==='Show 5 more' && el('yearBtn').textContent.startsWith('2025')`));
  check("history grouped by month headings", await ev(`const m=[...document.querySelectorAll('.month')].map(x=>x.textContent); return m.length>=7 && m[0].includes('2025')`));
  check("chart spans the whole year", await ev(`const l=[...document.querySelectorAll('.chart .lbl')].slice(-2).map(t=>t.textContent); return l[0].startsWith('Jan 1') && l[1].startsWith('Dec 31')`));
  await ev(`el('histMore').click(); return 1`);
  check("Show more loads the rest", await ev(`return document.querySelectorAll('.sess').length===35 && !el('histMore')`));
  await ev(`[...document.querySelectorAll('.rangebar .seg button')].find(b=>b.textContent==='180D').click(); return 1`);
  check("180D selects", await ev(`return rangeChoice==='180' && document.querySelectorAll('.sess').length===4`));
  await ev(`el('yearBtn').click(); return 1`);
  await ev(`document.querySelector('.stat').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); return 1`);
  check("clicking elsewhere closes the year menu", await ev(`return !document.querySelector('.range-menu')`));
  await ev(`el('yearBtn').click(); [...document.querySelectorAll('.range-menu button')].find(b=>b.textContent.startsWith('All time')).click(); return 1`);
  check("All time shows everything", await ev(`return document.querySelectorAll('.sess').length===30 && el('histMore').textContent==='Show 9 more'`));
  await ev(`workouts=workouts.filter(w=>!w.date.startsWith('2025')); setRange('60'); return 1`);
  await ev(`goDay(localISO()); el('tabProgress').click(); [...document.querySelectorAll('.chip')].find(c=>c.textContent==='Bench').click(); setRange('y2024'); return 1`);
  check("empty range explains and offers all time", await ev(`const e=document.querySelector('.empty'); return e && e.textContent.startsWith('No Bench entries in 2024') && !!e.querySelector('.linkish')`));
  await ev(`setRange('60'); return 1`);

  // 12b. chip × asks first: rename, merge into an existing exercise, or delete (with undo)
  await ev(`workouts.push({id:uid(),date:localISO(),name:'Push Ups',value:20,unit:''},{id:uid(),date:addDays(localISO(),-1),name:'Push Ups',value:18,unit:''},{id:uid(),date:addDays(localISO(),-2),name:'Pushups',value:15,unit:''}); save(); render(); return 1`);
  check("each chip has a ×", await ev(`return document.querySelectorAll('.chip-wrap .chip-x').length===3`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Push Ups').click(); return 1`);
  check("× opens a confirm panel and deletes nothing", await ev(`return !!document.querySelector('.expanel') && workouts.filter(w=>w.name==='Push Ups').length===2 && el('exName').value==='Push Ups'`));
  await ev(`el('exCancel').click(); return 1`);
  check("Cancel closes the panel, nothing changed", await ev(`return !document.querySelector('.expanel') && workouts.filter(w=>w.name==='Push Ups').length===2`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Push Ups').click(); const i=el('exName'); i.value='pushups'; i.dispatchEvent(new Event('input')); return 1`);
  check("typing an existing name offers a merge", await ev(`return el('exRename').textContent==='Merge into Pushups' && !el('exRename').disabled`));
  await ev(`el('exRename').click(); return 1`);
  check("merge moves entries to the existing exercise", await ev(`return !workouts.some(w=>w.name==='Push Ups') && workouts.filter(w=>w.name==='Pushups').length===3 && document.querySelectorAll('.chip').length===2 && el('toastMsg').textContent==='Merged · Push Ups → Pushups'`));
  await ev(`el('toastAct').click(); return 1`);
  check("undo merge restores the original", await ev(`return workouts.filter(w=>w.name==='Push Ups').length===2 && workouts.filter(w=>w.name==='Pushups').length===1`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Push Ups').click(); const i=el('exName'); i.value='Press Ups'; i.dispatchEvent(new Event('input')); el('exRename').click(); return 1`);
  check("plain rename", await ev(`return workouts.filter(w=>w.name==='Press Ups').length===2 && el('toastMsg').textContent==='Renamed · Push Ups → Press Ups'`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Press Ups').click(); el('exDelete').click(); return 1`);
  check("explicit Delete removes with undo offered", await ev(`return !workouts.some(w=>w.name==='Press Ups') && el('toastMsg').textContent==='Removed · Press Ups (2 entries)'`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Pushups').click(); el('exDelete').click(); return 1`);
  check("Cancel sits next to Log it", await ev(`const c=el('wCancel'); return !!c && c.nextElementSibling===el('wAdd')`));
  await ev(`el('wCancel').click(); return 1`);
  check("Cancel clears the form and it stays clear", await ev(`return el('wName').value==='' && el('wVal').value==='' && document.activeElement===el('wName')`));
  await ev(`document.querySelector('.chip').click(); return 1`);
  check("chip refills after Cancel", await ev(`return el('wName').value==='Bench' && el('wVal').value!==''`));

  // 12c. theme and accent selector under the cog
  await ev(`el('cog').click(); return 1`);
  check("cog shows theme and colour options", await ev(`return !el('panel').hidden && document.querySelectorAll('#themeSeg button').length===3 && document.querySelectorAll('#swatches .swatch').length===5`));
  await ev(`document.querySelector('#themeSeg [data-v=light]').click(); return 1`);
  check("Light theme forced", await ev(`return document.documentElement.dataset.theme==='light' && getComputedStyle(document.querySelector('.window')).backgroundColor==='rgb(253, 251, 246)'`));
  await ev(`document.querySelector('#themeSeg [data-v=dark]').click(); return 1`);
  check("Dark theme forced", await ev(`return document.documentElement.dataset.theme==='dark' && getComputedStyle(document.querySelector('.window')).backgroundColor==='rgb(34, 30, 26)'`));
  await ev(`[...document.querySelectorAll('.swatch')].find(b=>b.title==='Indigo').click(); return 1`);
  check("background picker has 5 options", await ev(`return document.querySelectorAll('#bgSwatches .swatch').length===5`));
  await ev(`[...document.querySelectorAll('#bgSwatches .swatch')].find(b=>b.title==='Stone').click(); return 1`);
  await ev(`getComputedStyle(el('wAdd')).backgroundColor; await Promise.all(el('wAdd').getAnimations().map(a=>a.finished)); return 1`);
  check("background colour applies and is remembered", await ev(`return getComputedStyle(document.querySelector('.window')).backgroundColor==='rgb(28, 32, 38)' && JSON.parse(localStorage.getItem('bindery.ui.v1')).bg==='stone'`));
  const accentState = await ev(`const ui=JSON.parse(localStorage.getItem('bindery.ui.v1')); return {color:getComputedStyle(el('wAdd')).backgroundColor,accent:ui.accent,theme:ui.theme,root:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),inline:document.documentElement.style.getPropertyValue('--accent')}`);
  check("accent colour applies and is remembered", accentState.color==="rgb(116, 143, 252)" && accentState.accent==="indigo" && accentState.theme==="dark", JSON.stringify(accentState));
  await shot("08-settings-dark-indigo");
  await ev(`document.querySelector('#themeSeg [data-v=auto]').click(); document.querySelector('#swatches .swatch').click(); document.querySelector('#bgSwatches .swatch').click(); el('cog').click(); return 1`);
  check("Auto removes the forced theme", await ev(`return !document.documentElement.dataset.theme`));

  // 12d. calendar: Today tab opens it; pick a day; plan a task; past day shows history
  await ev(`el('tabToday').click(); return 1`);
  check("first tap on Today switches tab, no calendar", await ev(`return !document.querySelector('.cal')`));
  await ev(`el('tabToday').click(); return 1`);
  check("second tap opens calendar with year picker", await ev(`return !!document.querySelector('.cal') && !!document.querySelector('.cal select') && document.querySelector('.cal-day.today')!==null`));
  await ev(`const s=document.querySelector('.cal select'); s.value='2027'; s.dispatchEvent(new Event('change')); return 1`);
  check("year picker changes the shown year", await ev(`return document.querySelector('.cal select').value==='2027' && !document.querySelector('.cal-day.today')`));
  await ev(`[...document.querySelectorAll('.cal-foot .linkish')].find(b=>b.textContent==='Today').click(); el('tabToday').click(); return 1`);
  const tmr = await ev(`return addDays(localISO(),1)`);
  await ev(`document.querySelector('.cal-day[aria-label="'+longDate(addDays(localISO(),1))+'"]').click(); return 1`);
  check("picking a day shows that day", await ev(`return viewDay===addDays(localISO(),1) && el('viewTitle').textContent==='Tomorrow' && !!el('backToday') && !document.querySelector('.cal')`));
  await ev(`el('draft').value='Dentist'; el('write').click(); return 1`);
  check("task added on a future day is planned for it", await ev(`const t=items.find(i=>i.title==='Dentist'); return t.date===addDays(localISO(),1) && [...document.querySelectorAll('.rows .text')].some(x=>x.textContent==='Dentist')`));
  await ev(`el('backToday').click(); return 1`);
  check("planned task is not on Today; counted as upcoming", await ev(`return viewDay===localISO() && ![...document.querySelectorAll('.text')].some(x=>x.textContent==='Dentist') && el('tally').textContent.includes('1 upcoming')`));
  await ev(`el('tabToday').click(); return 1`);
  check("planned day has a dot in the calendar", await ev(`return !!document.querySelector('.cal-day[aria-label="'+longDate(addDays(localISO(),1))+'"] .dot:not(.hist)')`));
  await ev(`goDay('2026-11-20'); return 1`);
  check("past day shows what was logged", await ev(`return el('composer').style.display==='none' && [...document.querySelectorAll('.sess.static')].some(r=>r.textContent.includes('Bench'))`));
  await shot("09-calendar-past-day");
  await ev(`goDay(localISO()); return 1`);
  // task date picker in edit mode
  await ev(`[...document.querySelectorAll('.text')].find(t=>t.textContent==='Dup A').click(); return 1`);
  check("edit mode shows a date picker", await ev(`return !!document.querySelector('.editbox input[type=date]') && !!document.querySelector('.editbox .edit')`));
  await ev(`const d=document.querySelector('.editbox input[type=date]'); d.value=addDays(localISO(),-2); d.dispatchEvent(new Event('change')); [...document.querySelectorAll('.editbox .btn')].find(b=>b.textContent==='Done').click(); return 1`);
  check("past date shows as overdue on Today", await ev(`return [...document.querySelectorAll('.meta.late')].some(m=>m.textContent.startsWith('Overdue'))`));
  await ev(`[...document.querySelectorAll('.text')].find(t=>t.textContent==='Dup A').click(); const d=document.querySelector('.editbox input[type=date]'); d.value=addDays(localISO(),5); d.dispatchEvent(new Event('change')); d.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return 1`);
  check("future date moves task off Today", await ev(`return items.find(i=>i.title==='Dup A').date===addDays(localISO(),5) && ![...document.querySelectorAll('.text')].some(t=>t.textContent==='Dup A')`));
  await ev(`const r=document.querySelector('.rows > .row'); r.querySelector('.act[aria-label="Set a date"]').click(); return 1`);
  check("calendar action opens edit with date focused", await ev(`return document.activeElement && document.activeElement.type==='date'`));
  await ev(`[...document.querySelectorAll('.editbox .linkish')].find(b=>b.textContent==='No date').click(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1`);
  await shot("10-today-after-dates");

  // 12e. credits icon in the footer
  check("credits card hidden until hover/focus", await ev(`return getComputedStyle(el('creditPop')).visibility==='hidden'`));
  const cb = await ev(`el('tabToday').click(); const r=el('creditBtn').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cb.x, y: cb.y });
  await wait(300);
  check("hovering the icon shows credits and license", await ev(`const p=el('creditPop'); return getComputedStyle(p).visibility==='visible' && p.textContent.includes('Terry Remsik') && p.textContent.includes('MIT License') && p.querySelector('a').href==='https://github.com/Stripeman/Bindery'`));
  check("credits card stays inside the window", await ev(`const p=el('creditPop').getBoundingClientRect(), w=document.querySelector('.window').getBoundingClientRect(); return p.left>=w.left && p.right<=w.right && p.top>=w.top`));
  await shot("11-credits-hover");
  check("card has no scrollbar and reads 'Created by @Stripeman'", await ev(`const p=el('creditPop'); return getComputedStyle(p).overflow==='visible' && p.querySelector('.cp-by').textContent==='Created by @Stripeman'`));
  check("card offers About", await ev(`return getComputedStyle(el('aboutBtn')).display!=='none' && getComputedStyle(el('aboutText')).display==='none'`));
  await ev(`el('aboutBtn').click(); return 1`);
  check("About expands the card in place", await ev(`return document.querySelector('.credit').classList.contains('about') && getComputedStyle(el('aboutText')).display==='block' && el('aboutText').textContent.includes('lives in one file')`));
  await wait(250);
  check("expanded card fits on screen", await ev(`const r=el('creditPop').getBoundingClientRect(); return r.top>=0 && r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight`));
  await shot("11b-about");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await wait(250);
  check("About stays open after the mouse leaves", await ev(`return getComputedStyle(el('creditPop')).visibility==='visible'`));
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return 1`);
  await wait(250);
  check("Esc closes it", await ev(`return !document.querySelector('.credit').classList.contains('pinned') && getComputedStyle(el('creditPop')).visibility==='hidden'`));
  await ev(`el('creditBtn').click(); el('aboutBtn').click(); return 1`);
  await ev(`document.querySelector('h1').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); return 1`);
  check("clicking elsewhere closes it", await ev(`return !document.querySelector('.credit').classList.contains('pinned')`));
  await ev(`el('creditBtn').click(); el('creditClose').click(); el('creditBtn').blur(); return 1`);
  check("× closes it", await ev(`return !document.querySelector('.credit').classList.contains('pinned')`));
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await wait(300);
  check("credits card hides when the mouse leaves", await ev(`return getComputedStyle(el('creditPop')).visibility==='hidden'`));

  // 12f. styled tooltips replace native title tooltips
  const cg = await ev(`const r=el('cog').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cg.x, y: cg.y });
  check("native title removed as soon as the pointer arrives", await ev(`return !el('cog').hasAttribute('title') && el('cog').dataset.tip==='Data & backup'`));
  await wait(350);
  check("styled tooltip appears with the text", await ev(`const t=document.querySelector('.tip'); return t.classList.contains('on') && t.textContent==='Data & backup'`));
  check("tooltip stays on screen", await ev(`const r=document.querySelector('.tip').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0`));
  const tt = await ev(`const r=document.querySelector('.rows .text').getBoundingClientRect(); return {x:r.x+10,y:r.y+r.height/2}`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: tt.x, y: tt.y });
  await wait(30);
  check("moving to another control switches instantly", await ev(`const t=document.querySelector('.tip'); return t.classList.contains('on') && t.textContent==='Click to edit'`));
  check("tooltip on a wide title sits near the pointer", await ev(`const r=document.querySelector('.tip').getBoundingClientRect(); return Math.abs((r.left+r.width/2)-${tt.x})<4 || r.left<=12`));
  await shot("12-tooltip");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await wait(200);
  check("tooltip hides when the pointer leaves", await ev(`return !document.querySelector('.tip').classList.contains('on')`));

  // 13. local date helper vs UTC
  check("local date is not UTC date (Berlin 00:30)", await ev(`const d=new Date(2026,11,3,0,30); return localISO(d)==='2026-12-03' && d.toISOString().slice(0,10)==='2026-12-02'`));

  // 14. linked-file writes never drop a change
  const fileOk = await ev(`
    let content='', writes=0;
    fileHandle={ name:'mock.json', createWritable: async()=>{ let buf=''; return { write: async(s)=>{ await new Promise(r=>setTimeout(r,60)); buf=s; }, close: async()=>{ content=buf; writes++; } }; } };
    items.push({id:uid(),title:'first change',note:'',done:false,bucket:'today',doneAt:null,repeat:null});
    const p1=writeLinkedFile();
    await new Promise(r=>setTimeout(r,20));
    items.push({id:uid(),title:'second change mid-write',note:'',done:false,bucket:'today',doneAt:null,repeat:null});
    const p2=writeLinkedFile();
    await Promise.all([p1,p2]); await new Promise(r=>setTimeout(r,50));
    fileHandle=null;
    return JSON.parse(content).tasks.some(t=>t.title==='second change mid-write') && writes===2;`);
  check("change made during a file write is still saved", fileOk);
  check("switching file handles during a write preserves each target's snapshot", await ev(`
    let release, firstContent='', secondContent='';
    const gate=new Promise(r=>release=r);
    const first={name:'first.json',createWritable:async()=>({write:async(s)=>{await gate;firstContent=s},close:async()=>{}})};
    const second={name:'second.json',createWritable:async()=>({write:async(s)=>{secondContent=s},close:async()=>{}})};
    fileHandle=first;
    const firstWrite=writeLinkedFile();
    items.push({id:uid(),title:'Change for second file',note:'',done:false,bucket:'today',doneAt:null,repeat:null});
    fileHandle=second;
    const secondWrite=writeLinkedFile();
    release();
    await Promise.all([firstWrite,secondWrite]);
    fileHandle=null;
    return !JSON.parse(firstContent).tasks.some(t=>t.title==='Change for second file') &&
      JSON.parse(secondContent).tasks.some(t=>t.title==='Change for second file');
  `));
  check("opening a file does not discard changes made while it is being read", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let release; const gate=new Promise(r=>release=r);
    const candidate={name:'candidate.json',getFile:async()=>({text:async()=>{await gate;return JSON.stringify({tasks:[]})}})};
    fileHandle=null;
    window.showOpenFilePicker=async()=>[candidate];
    try {
      const opening=openExisting();
      await new Promise(r=>setTimeout(r,20));
      el('draft').value='Changed while opening'; el('write').click();
      release(); await opening;
      return fileHandle===null && items.some(t=>t.title==='Changed while opening') && el('whereNote').textContent.includes('changed');
    } finally { window.showOpenFilePicker=oldPicker; fileHandle=oldHandle; }
  `));
  check("completion requested during a backup read invalidates it before the animation finishes", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let release, entered;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const candidate={name:'candidate',getFile:async()=>({text:async()=>{entered();await gate;return JSON.stringify({tasks:[]})}})};
    fileHandle=null; window.showOpenFilePicker=async()=>[candidate];
    try {
      el('draft').value='Complete while reading'; el('write').click();
      const task=items.find(t=>t.title==='Complete while reading');
      const opening=openExisting(); await started;
      const revision=dataRevision;
      document.querySelector('.row[data-id="'+task.id+'"] .box').click();
      const advanced=dataRevision===revision+1 && !task.done;
      release(); await opening;
      const retained=fileHandle===null && items.includes(task) && !task.done;
      await new Promise(r=>setTimeout(r,350));
      return advanced && retained && task.done && items.includes(task);
    } finally { release(); window.showOpenFilePicker=oldPicker; fileHandle=oldHandle; }
  `));
  check("a pending completion is not discarded by a new backup import", await ev(`
    const oldHandle=fileHandle; fileHandle=null;
    try {
      el('draft').value='Pending completion'; el('write').click();
      const task=items.find(t=>t.title==='Pending completion');
      document.querySelector('.row[data-id="'+task.id+'"] .box').click();
      await importBackup({text:async()=>JSON.stringify({tasks:[]})});
      const retained=items.includes(task) && !task.done;
      await new Promise(r=>setTimeout(r,350));
      return retained && task.done && items.includes(task);
    } finally { fileHandle=oldHandle; }
  `));
  check("file-input restore validates linked source before any preservation write", await ev(`
    const oldHandle=fileHandle, oldText=File.prototype.text;
    await flushAutosaves(); await writeQueue;
    let content='not a backup', writes=0, reads=0;
    const linked={name:'linked',createWritable:async()=>({write:async(s)=>{writes++;content=s},close:async()=>{}})};
    fileHandle=linked;
    File.prototype.text=async function(){reads++;return content};
    try {
      const beforeItems=JSON.stringify(items), beforeWorkouts=JSON.stringify(workouts), beforeId=lastId;
      const picker=el('picker'), transfer=new DataTransfer();
      transfer.items.add(new File(['placeholder'],'linked.json',{type:'application/json'}));
      picker.files=transfer.files; picker.dispatchEvent(new Event('change'));
      await new Promise(r=>setTimeout(r,50));
      return reads===1 && writes===0 && content==='not a backup' && fileHandle===linked &&
        JSON.stringify(items)===beforeItems && JSON.stringify(workouts)===beforeWorkouts &&
        lastId===beforeId && el('whereNote').textContent.includes('left unchanged');
    } finally { File.prototype.text=oldText; fileHandle=oldHandle; }
  `));
  check("file-input restore reads a valid linked source before preserving and restores its snapshot", await ev(`
    const oldHandle=fileHandle, oldText=File.prototype.text;
    await flushAutosaves(); await writeQueue;
    let content=JSON.stringify({tasks:[{id:0,title:'Selected source'}],workouts:[]}), reads=0, writes=0;
    const linked={name:'linked',createWritable:async()=>({write:async(s)=>{writes++;content=s},close:async()=>{}})};
    fileHandle=linked; File.prototype.text=async function(){reads++;return content};
    try {
      const picker=el('picker'), transfer=new DataTransfer();
      transfer.items.add(new File(['placeholder'],'linked.json',{type:'application/json'}));
      picker.files=transfer.files; picker.dispatchEvent(new Event('change'));
      await new Promise(r=>setTimeout(r,50)); await flushAutosaves(); await writeQueue;
      const restored=items.length===1 && items[0].title==='Selected source' && items[0].id<=lastId;
      el('draft').value='After source restore'; el('write').click();
      return reads===1 && writes>=1 && restored && items[1].id!==items[0].id && fileHandle===linked;
    } finally { File.prototype.text=oldText; await flushAutosaves(); await writeQueue; fileHandle=oldHandle; }
  `));
  check("failed preservation leaves validated backup IDs provisional for import and existing-file restore", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let reads=0, writes=0;
    const old={name:'old',isSameEntry:async()=>false,createWritable:async()=>{writes++;throw new Error('failed')}};
    const text=JSON.stringify({tasks:[{id:0,title:'Provisional ID'}],workouts:[]});
    const candidate={name:'candidate',getFile:async()=>({text:async()=>{reads++;return text}})};
    fileHandle=old; window.showOpenFilePicker=async()=>[candidate];
    try {
      const beforeItems=JSON.stringify(items), beforeId=lastId;
      await importBackup({text:async()=>{reads++;return text}});
      const importSafe=lastId===beforeId && JSON.stringify(items)===beforeItems && fileHandle===old;
      await openExisting();
      return importSafe && lastId===beforeId && JSON.stringify(items)===beforeItems &&
        fileHandle===old && reads===2 && writes===2 && !el('fileWarning').hidden;
    } finally { fileHandle=oldHandle; window.showOpenFilePicker=oldPicker; fileFailures.delete(old); updateFileWarning(); }
  `));
  check("edits during preservation retain their IDs and cancel the provisional restore", await ev(`
    const oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let release, entered, first=true;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const old={name:'old',createWritable:async()=>({write:async()=>{if(first){first=false;entered();await gate}},close:async()=>{}})};
    fileHandle=old;
    try {
      const beforeId=lastId;
      const restoring=importBackup({text:async()=>JSON.stringify({tasks:[{id:0,title:'Provisional'}],workouts:[]})});
      await started;
      const provisional=lastId===beforeId;
      el('draft').value='Created during preservation'; el('write').click();
      const created=items.find(t=>t.title==='Created during preservation'), createdId=created.id;
      release(); await restoring; await flushAutosaves(); await writeQueue;
      return provisional && fileHandle===old && items.includes(created) && lastId>=createdId &&
        !items.some(t=>t.title==='Provisional');
    } finally { release(); fileHandle=oldHandle; }
  `));
  check("invalid existing-file backup is validated before preserving the current file", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let reads=0, writes=0;
    const old={name:'old',isSameEntry:async()=>false,createWritable:async()=>{writes++;return {write:async()=>{},close:async()=>{}}}};
    const candidate={name:'invalid',getFile:async()=>({text:async()=>{reads++;return JSON.stringify({tasks:[{id:0,title:'New'}],workouts:[{date:'2025-02-29',value:1}]})}})};
    fileHandle=old; window.showOpenFilePicker=async()=>[candidate];
    try {
      const before=JSON.stringify(items), beforeId=lastId;
      await openExisting();
      return reads===1 && writes===0 && lastId===beforeId && JSON.stringify(items)===before &&
        fileHandle===old && el('whereNote').textContent.includes('left unchanged');
    } finally { fileHandle=oldHandle; window.showOpenFilePicker=oldPicker; }
  `));
  check("a failed pending write prevents switching after validating the selected file", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    const previous={name:'previous.json',isSameEntry:async()=>false,createWritable:async()=>{throw new Error('write failed')}};
    let read=false;
    const candidate={name:'candidate.json',getFile:async()=>{read=true;return {text:async()=>JSON.stringify({tasks:[]})}}};
    fileHandle=previous;
    window.showOpenFilePicker=async()=>[candidate];
    try { await openExisting(); return fileHandle===previous && read && !el('fileWarning').hidden; }
    finally { fileFailures.delete(previous); updateFileWarning(); window.showOpenFilePicker=oldPicker; fileHandle=oldHandle; }
  `));
  check("startup reconnect does not discard changes made while reading", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle;
    let release; const gate=new Promise(r=>release=r);
    const candidate={name:'startup.json',queryPermission:async()=> 'granted',getFile:async()=>({text:async()=>{await gate;return JSON.stringify({tasks:[]})}})};
    fileHandle=null; recallHandle=async()=>candidate;
    try {
      const reconnect=bootData();
      await new Promise(r=>setTimeout(r,20));
      el('draft').value='Changed while reconnecting'; el('write').click();
      release(); await reconnect;
      return fileHandle===null && items.some(t=>t.title==='Changed while reconnecting') && el('whereNote').textContent.includes('changed');
    } finally { recallHandle=oldRecall; fileHandle=oldHandle; }
  `));
  check("each queued write retains its target, snapshot and individual outcome", await ev(`
    let release, order=[];
    const gate=new Promise(r=>release=r);
    const a={name:'a',createWritable:async()=>({write:async(s)=>{await gate;order.push(['a',JSON.parse(s).tasks.at(-1).title])},close:async()=>{}})};
    const b={name:'b',createWritable:async()=>({write:async(s)=>{order.push(['b',JSON.parse(s).tasks.at(-1).title]);throw new Error('failed')},close:async()=>{}})};
    const c={name:'c',createWritable:async()=>({write:async(s)=>{order.push(['c',JSON.parse(s).tasks.at(-1).title])},close:async()=>{}})};
    const oldHandle=fileHandle;
    try {
      const task=(title)=>({id:uid(),title,note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null});
      fileHandle=a; items.push(task('snapshot A')); const pa=writeLinkedFile();
      fileHandle=b; items.push(task('snapshot B')); const pb=writeLinkedFile();
      fileHandle=c; items.push(task('snapshot C')); const pc=writeLinkedFile();
      release(); const results=await Promise.all([pa,pb,pc]);
      return JSON.stringify(order)===JSON.stringify([['a','snapshot A'],['b','snapshot B'],['c','snapshot C']]) &&
        JSON.stringify(results)==='[true,false,true]' && !el('fileWarning').hidden;
    } finally { fileHandle=oldHandle; fileFailures.delete(b); updateFileWarning(); }
  `));
  check("autosaves coalesce to the latest snapshot without merging explicit saves", await ev(`
    const oldHandle=fileHandle; let writes=[];
    const handle={name:'autosave',createWritable:async()=>({write:async(s)=>{writes.push(JSON.parse(s).tasks.at(-1).title)},close:async()=>{}})};
    const task=(title)=>({id:uid(),title,note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null});
    try {
        fileHandle=handle;
        items.push(task('autosave one')); scheduleLinkedAutosave(handle,payload());
        items.push(task('autosave two')); scheduleLinkedAutosave(handle,payload());
        items.push(task('explicit save')); const explicit=writeLinkedFile(handle,payload());
        const result=await explicit;
        await flushAutosaves();
        return result && JSON.stringify(writes)===JSON.stringify(['autosave two','explicit save']);
    } finally { fileHandle=oldHandle; pendingAutosaves.clear(); clearTimeout(autosaveTimer); }
  `));
  check("autosave coalescing preserves explicit write order across targets", await ev(`
    const oldHandle=fileHandle; let order=[];
    const a={name:'auto-target',createWritable:async()=>({write:async(s)=>{order.push(['auto',JSON.parse(s).tasks.at(-1).title])},close:async()=>{}})};
    const b={name:'explicit-target',createWritable:async()=>({write:async(s)=>{order.push(['explicit',JSON.parse(s).tasks.at(-1).title])},close:async()=>{}})};
    try {
        scheduleLinkedAutosave(a,JSON.stringify({tasks:[{title:'queued auto'}]}));
        const explicit=writeLinkedFile(b,JSON.stringify({tasks:[{title:'explicit'}]}));
        return await explicit && JSON.stringify(order)===JSON.stringify([['auto','queued auto'],['explicit','explicit']]);
    } finally { fileHandle=oldHandle; pendingAutosaves.clear(); clearTimeout(autosaveTimer); }
  `));
  check("slow autosaves keep one pending snapshot through hundreds of edits", await ev(`
    const oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let release, entered, first=true, writes=[], active=0, maxActive=0;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const handle={name:'slow',createWritable:async()=>({write:async(s)=>{
      active++; maxActive=Math.max(maxActive,active);
      if(first){first=false;entered();await gate}
      writes.push(JSON.parse(s).tasks.at(-1).title); active--;
    },close:async()=>{}})};
    fileHandle=handle;
    try {
      const task={id:uid(),title:'initial',note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null};
      items.push(task); save(); const initial=flushAutosaves(); await started;
      task.title='edit 0'; save(); const pending=flushAutosaves(); const queued=writeQueue;
      for(let i=1;i<=500;i++){task.title='edit '+i;save();flushAutosaves()}
      const bounded=pendingAutosaves.size===1 && writeQueue===queued;
      release(); await Promise.all([initial,pending]); await writeQueue;
      return bounded && maxActive===1 && JSON.stringify(writes)===JSON.stringify(['initial','edit 500']) &&
        pendingAutosaves.size===0;
    } finally { release(); await flushAutosaves(); await writeQueue; fileHandle=oldHandle; }
  `));
  check("explicit barriers preserve snapshots and latest autosave ordering during slow writes", await ev(`
    const oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let release, entered, first=true, writes=[];
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const handle={name:'barrier',createWritable:async()=>({write:async(s)=>{
      const title=JSON.parse(s).tasks.at(-1).title;
      if(first){first=false;entered();await gate} writes.push(title);
    },close:async()=>{}})};
    const snap=title=>JSON.stringify({tasks:[{title}]});
    try {
      scheduleLinkedAutosave(handle,snap('active')); const firstWrite=flushAutosaves(); await started;
      scheduleLinkedAutosave(handle,snap('before barrier')); const prior=flushAutosaves();
      const explicit=writeLinkedFile(handle,snap('explicit'));
      for(let i=0;i<300;i++){scheduleLinkedAutosave(handle,snap('after '+i));flushAutosaves()}
      release(); const [,,ok]=await Promise.all([firstWrite,prior,explicit]);
      await flushAutosaves(); await writeQueue;
      return ok && JSON.stringify(writes)===JSON.stringify(['active','before barrier','explicit','after 299']);
    } finally { release(); await flushAutosaves(); await writeQueue; fileHandle=oldHandle; }
  `));
  check("updating a queued autosave restarts its debounce when a slow write ends", await ev(`
    await flushAutosaves(); await writeQueue;
    let release, entered, first=true, writes=[];
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const handle={name:'debounce',createWritable:async()=>({write:async(s)=>{
      if(first){first=false;entered();await gate} writes.push(s);
    },close:async()=>{}})};
    try {
      scheduleLinkedAutosave(handle,'active'); const active=flushAutosaves(); await started;
      scheduleLinkedAutosave(handle,'queued'); const pending=flushAutosaves();
      scheduleLinkedAutosave(handle,'latest');
      release(); await active; await new Promise(r=>setTimeout(r,100));
      const debounced=JSON.stringify(writes)==='["active"]';
      await pending;
      return debounced && JSON.stringify(writes)==='["active","latest"]';
    } finally { release(); await flushAutosaves(); await writeQueue; }
  `));
  check("failed slow autosave warns until a pending latest snapshot succeeds", await ev(`
    const oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let release, entered, releaseRecovery, first=true, content='';
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r), recovery=new Promise(r=>releaseRecovery=r);
    const handle={name:'recover',createWritable:async()=>({write:async(s)=>{
      if(first){first=false;entered();await gate;throw new Error('failed')}
      await recovery; content=s;
    },close:async()=>{},abort:async()=>{}})};
    try {
      scheduleLinkedAutosave(handle,'old'); const active=flushAutosaves(); await started;
      scheduleLinkedAutosave(handle,'latest'); const pending=flushAutosaves();
      release(); const firstResult=await active;
      const warned=!el('fileWarning').hidden;
      releaseRecovery();
      const lastResult=await pending; await writeQueue;
      return !firstResult[0] && warned && lastResult[0] && content==='latest' && !fileFailures.has(handle);
    } finally { release(); releaseRecovery(); await flushAutosaves(); await writeQueue; fileHandle=oldHandle; fileFailures.delete(handle); updateFileWarning(); }
  `));
  check("restoring a backup waits for pending autosaves and preserves the latest old state", await ev(`
    const oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let release, entered, first=true, writes=[];
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const old={name:'restore-target',createWritable:async()=>({write:async(s)=>{
      if(first){first=false;entered();await gate} writes.push(JSON.parse(s));
    },close:async()=>{}})};
    fileHandle=old;
    try {
      el('draft').value='Before slow restore'; el('write').click();
      const active=flushAutosaves(); await started;
      const task=items.find(t=>t.title==='Before slow restore');
      for(let i=0;i<200;i++){task.note='note '+i;save();queueAutosaves()}
      const restoring=importBackup({text:async()=>JSON.stringify({tasks:[{title:'Restored after slow write'}],workouts:[]})});
      await new Promise(r=>setTimeout(r,20));
      const waited=items.includes(task);
      release(); await Promise.all([active,restoring]); await flushAutosaves(); await writeQueue;
      const oldSnapshots=writes.filter(w=>w.tasks.some(t=>t.title==='Before slow restore'));
      return waited && oldSnapshots.length>=2 && oldSnapshots.at(-1).tasks.find(t=>t.title==='Before slow restore').note==='note 199' &&
        items.length===1 && items[0].title==='Restored after slow write';
    } finally { release(); await flushAutosaves(); await writeQueue; fileHandle=oldHandle; }
  `));
  check("switching files waits for pending autosaves and preserves the latest snapshot on both files", await ev(`
    const oldHandle=fileHandle, oldPicker=window.showSaveFilePicker, oldKeep=keepHandle;
    await flushAutosaves(); await writeQueue;
    let release, entered, first=true, oldContent='', newContent='';
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const old={name:'old',createWritable:async()=>({write:async(s)=>{if(first){first=false;entered();await gate} oldContent=s},close:async()=>{}})};
    const candidate={name:'new',createWritable:async()=>({write:async(s)=>{newContent=s},close:async()=>{}})};
    fileHandle=old; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>candidate;
    try {
      el('draft').value='Before slow switch'; el('write').click();
      const active=flushAutosaves(); await started;
      const task=items.find(t=>t.title==='Before slow switch');
      for(let i=0;i<200;i++){task.note='note '+i;save();queueAutosaves()}
      const switching=linkFile(); await new Promise(r=>setTimeout(r,20));
      const waited=fileHandle===old;
      release(); await Promise.all([active,switching]); await writeQueue;
      return waited && fileHandle===candidate &&
        JSON.parse(oldContent).tasks.find(t=>t.title===task.title).note==='note 199' &&
        JSON.parse(newContent).tasks.find(t=>t.title===task.title).note==='note 199';
    } finally { release(); await flushAutosaves(); await writeQueue; fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; }
  `));
  check("successful save through another handle clears same-entry failures only", await ev(`
    const sameA={fileKey:'same',isSameEntry:async other=>other.fileKey==='same'};
    const sameB={fileKey:'same',isSameEntry:async other=>other.fileKey==='same',createWritable:async()=>({write:async()=>{},close:async()=>{}})};
    const other={fileKey:'other'};
    fileFailures.add(sameA); fileFailures.add(other);
    try {
        const ok=await enqueueFileWrite(sameB,'{}');
        return ok && !fileFailures.has(sameA) && fileFailures.has(other) && !el('fileWarning').hidden;
    } finally { fileFailures.clear(); updateFileWarning(); }
  `));
  check("a completed failed autosave is retried and blocks file switching", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let attempts=0, read=false;
    const old={name:'failed.json',isSameEntry:async()=>false,createWritable:async()=>{attempts++;throw new Error('failed')}};
    const candidate={name:'candidate',getFile:async()=>{read=true;return {text:async()=>JSON.stringify({tasks:[]})}}};
    fileHandle=old; window.showOpenFilePicker=async()=>[candidate];
    try {
      const first=await writeLinkedFile();
      await openExisting();
      return !first && attempts===2 && read && fileHandle===old && !el('fileWarning').hidden;
    } finally { fileHandle=oldHandle; fileFailures.delete(old); updateFileWarning(); window.showOpenFilePicker=oldPicker; }
  `));
  check("an edit during the old file flush blocks switching without losing that edit", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let release, entered, read=false, content='';
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    let first=true;
    const old={name:'old',isSameEntry:async()=>false,createWritable:async()=>({write:async(s)=>{if(first){first=false;entered();await gate} content=s},close:async()=>{}})};
    const candidate={name:'candidate',getFile:async()=>{read=true;return {text:async()=>JSON.stringify({tasks:[]})}}};
    fileHandle=old; window.showOpenFilePicker=async()=>[candidate];
    try {
      const opening=openExisting(); await started;
      el('draft').value='Edit during flush'; el('write').click();
      release(); await opening; await flushAutosaves(); await writeQueue;
      return read && fileHandle===old && items.some(t=>t.title==='Edit during flush') &&
        JSON.parse(content).tasks.some(t=>t.title==='Edit during flush');
    } finally { release(); fileHandle=oldHandle; window.showOpenFilePicker=oldPicker; }
  `));
  check("reselecting the linked file or a same-entry alias never flushes over its backup", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    await flushAutosaves(); await writeQueue;
    let content='', writes=0, reads=0;
    const current={name:'linked',key:'same',isSameEntry:async other=>other.key==='same',
      getFile:async()=>{reads++;return {text:async()=>content}},
      createWritable:async()=>{writes++;return {write:async(s)=>{content=s},close:async()=>{}}}};
    const alias={name:'alias',key:'same',getFile:current.getFile,createWritable:current.createWritable};
    fileHandle=current;
    try {
      for (const [candidate,backup] of [[current,'not JSON'],[alias,JSON.stringify({tasks:[{title:'Different valid backup'}]})]]) {
        content=backup; const before=JSON.stringify(items);
        window.showOpenFilePicker=async()=>[candidate];
        await openExisting();
        if (content!==backup || writes || reads || fileHandle!==current || JSON.stringify(items)!==before ||
            !el('whereNote').textContent.includes('already linked')) return false;
      }
      return true;
    } finally { fileHandle=oldHandle; window.showOpenFilePicker=oldPicker; }
  `));
  check("failed file identity checks refuse a selection without overwriting it", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let writes=0, reads=0;
    const current={name:'linked',isSameEntry:async()=>{throw new Error('identity unavailable')},
      createWritable:async()=>{writes++;return {write:async()=>{},close:async()=>{}}}};
    const candidate={name:'unknown',isSameEntry:async()=>{throw new Error('identity unavailable')},
      getFile:async()=>{reads++;return {text:async()=>JSON.stringify({tasks:[]})}}};
    fileHandle=current; window.showOpenFilePicker=async()=>[candidate];
    try {
      const before=JSON.stringify(items); await openExisting();
      return writes===0 && reads===0 && fileHandle===current && JSON.stringify(items)===before &&
        el('whereNote').textContent.includes('Could not verify');
    } finally { fileHandle=oldHandle; window.showOpenFilePicker=oldPicker; }
  `));
  check("a confirmed different file is read and restored after preserving the linked file", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle, oldKeep=keepHandle;
    await flushAutosaves(); await writeQueue;
    let oldContent='', newContent=JSON.stringify({tasks:[{id:777,title:'Separate backup'}],workouts:[]}), reads=0;
    const current={name:'linked',isSameEntry:async()=>false,
      createWritable:async()=>({write:async(s)=>{oldContent=s},close:async()=>{}})};
    const candidate={name:'separate',getFile:async()=>{reads++;return {text:async()=>newContent}},
      createWritable:async()=>({write:async(s)=>{newContent=s},close:async()=>{}})};
    fileHandle=current; keepHandle=async()=>{}; window.showOpenFilePicker=async()=>[candidate];
    try {
      const before=JSON.stringify(items);
      await openExisting(); await flushAutosaves(); await writeQueue;
      return reads===1 && fileHandle===candidate && JSON.stringify(JSON.parse(oldContent).tasks)===before &&
        items.length===1 && items[0].title==='Separate backup' && JSON.parse(newContent).tasks[0].title==='Separate backup';
    } finally { fileHandle=oldHandle; keepHandle=oldKeep; window.showOpenFilePicker=oldPicker; }
  `));
  check("edits during file identity checks cancel the selection before flushing", await ev(`
    const oldPicker=window.showOpenFilePicker, oldHandle=fileHandle;
    let release, entered, writes=0, reads=0;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const current={name:'linked',isSameEntry:async()=>{entered();await gate;return false},
      createWritable:async()=>{writes++;return {write:async()=>{},close:async()=>{}}}};
    const candidate={name:'candidate',getFile:async()=>{reads++;return {text:async()=>JSON.stringify({tasks:[]})}}};
    fileHandle=current; window.showOpenFilePicker=async()=>[candidate];
    try {
      const opening=openExisting(); await started;
      el('draft').value='Edit during identity check'; el('write').click();
      release(); await opening;
      const unchanged=fileHandle===current && reads===0 && writes===0 && items.some(t=>t.title==='Edit during identity check');
      await flushAutosaves(); await writeQueue;
      return unchanged && writes===1;
    } finally { release(); fileHandle=oldHandle; window.showOpenFilePicker=oldPicker; }
  `));
  check("linking a new file requires the old file to flush successfully", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle;
    let writes=0;
    const old={name:'old',createWritable:async()=>{throw new Error('failed')}};
    const candidate={name:'new',createWritable:async()=>{writes++;return {write:async()=>{},close:async()=>{}}}};
    fileHandle=old; window.showSaveFilePicker=async()=>candidate;
    try { await linkFile(); return fileHandle===old && writes===0 && !el('fileWarning').hidden; }
    finally { fileHandle=oldHandle; fileFailures.delete(old); updateFileWarning(); window.showSaveFilePicker=oldPicker; }
  `));
  check("a failed new-file write leaves the existing link intact and aborts its stream", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle;
    let aborted=false;
    const old={name:'old',createWritable:async()=>({write:async()=>{},close:async()=>{}})};
    const candidate={name:'new',createWritable:async()=>({write:async()=>{throw new Error('failed')},close:async()=>{},abort:async()=>{aborted=true}})};
    fileHandle=old; window.showSaveFilePicker=async()=>candidate;
    try { await linkFile(); return fileHandle===old && aborted && !el('fileWarning').hidden; }
    finally { fileHandle=oldHandle; fileFailures.delete(candidate); updateFileWarning(); window.showSaveFilePicker=oldPicker; }
  `));
  check("overlapping save pickers only link the latest selection", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle, oldKeep=keepHandle;
    let resolveFirst, firstWrites=0, secondWrites=0, calls=0;
    const first={name:'first',createWritable:async()=>{firstWrites++;return {write:async()=>{},close:async()=>{}}}};
    const second={name:'second',createWritable:async()=>{secondWrites++;return {write:async()=>{},close:async()=>{}}}};
    fileHandle=null; keepHandle=async()=>{};
    window.showSaveFilePicker=()=>++calls===1 ? new Promise(r=>resolveFirst=r) : Promise.resolve(second);
    try {
      const earlier=linkFile(), later=linkFile();
      await later; resolveFirst(first); await earlier;
      return fileHandle===second && firstWrites===0 && secondWrites===1;
    } finally { fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; }
  `));
  check("linking a file can rescue unlinked data when browser storage fails", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle, oldKeep=keepHandle, original=Storage.prototype.setItem;
    let content='';
    const candidate={name:'rescue',createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{}})};
    fileHandle=null; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>candidate;
    Storage.prototype.setItem=function(){throw new DOMException('Quota exceeded','QuotaExceededError')};
    try { await linkFile(); return fileHandle===candidate && JSON.parse(content).tasks.length===items.length; }
    finally { Storage.prototype.setItem=original; fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; }
  `));
  check("edits during a new-file write prevent switching and remain in the previous file", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle, oldKeep=keepHandle;
    let release, entered, content='', aborted=false, closed=false;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const old={name:'old',createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{}})};
    const candidate={name:'new',createWritable:async()=>({write:async()=>{entered();await gate},close:async()=>{closed=true},abort:async()=>{aborted=true}})};
    fileHandle=old; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>candidate;
    try {
      const linking=linkFile(); await started;
      el('draft').value='Edit during new file write'; el('write').click();
      release(); await linking; await flushAutosaves(); await writeQueue;
      return fileHandle===old && aborted && !closed && JSON.parse(content).tasks.some(t=>t.title==='Edit during new file write');
    } finally { release(); fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; }
  `));
  await ev(`
    const t=window.commitTest={oldPicker:window.showSaveFilePicker,oldOpen:window.showOpenFilePicker,oldHandle:fileHandle,oldKeep:keepHandle,openCalls:0,saveCalls:0,content:''};
    t.gate=new Promise(r=>t.release=r); t.started=new Promise(r=>t.entered=r);
    t.candidate={name:'commit',createWritable:async()=>({write:async(s)=>{t.content=s},close:async()=>{t.entered();await t.gate}})};
    fileHandle=null; keepHandle=async()=>{};
    window.showSaveFilePicker=async()=>{t.saveCalls++;return t.candidate};
    window.showOpenFilePicker=()=>{t.openCalls++;return new Promise(r=>t.resolveOlder=r)};
    el('tabToday').click();
    el('draft').value='Undo during commit'; el('write').click();
    const row=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Undo during commit'));
    row.querySelector('.act[aria-label="Delete"]').click();
    el('draft').value='Edit during close'; el('panel').hidden=false;
    t.olderOpen=openExisting(); t.linking=linkFile(); await t.started;
    return 1;
  `);
  const commitTargets = await ev(`
    const at=(node)=>{const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}};
    return {write:at(el('write')),open:at(el('openFile')),undo:at(el('toastAct'))};
  `);
  for (const point of Object.values(commitTargets)) {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  check("final file close blocks edits, undo, and file selections until linking commits", await ev(`
    const t=window.commitTest;
    try {
      el('write').click(); el('openFile').click(); el('toastAct').click();
      t.resolveOlder([{name:'superseded',getFile:async()=>({text:async()=>JSON.stringify({tasks:[]})})}]);
      await t.olderOpen;
      await Promise.all([linkFile(),openExisting(),importBackup({text:async()=>JSON.stringify({tasks:[]})})]);
      const blocked=commitInProgress && document.querySelector('main').inert && el('toast').inert &&
        !el('commitStatus').hidden && t.openCalls===1 && t.saveCalls===1 &&
        !items.some(i=>i.title==='Edit during close' || i.title==='Undo during commit') && fileHandle===null;
      t.release(); await t.linking;
      const linked=fileHandle===t.candidate && !commitInProgress && !document.querySelector('main').inert &&
        !el('toast').inert && el('commitStatus').hidden && JSON.parse(t.content).tasks.length===items.length;
      el('toastAct').click(); el('write').click();
      await flushAutosaves(); await writeQueue;
      return blocked && linked && items.some(i=>i.title==='Undo during commit') &&
        items.some(i=>i.title==='Edit during close') && JSON.parse(t.content).tasks.some(i=>i.title==='Edit during close');
    } finally {
      t.release(); fileHandle=t.oldHandle; keepHandle=t.oldKeep;
      window.showSaveFilePicker=t.oldPicker; window.showOpenFilePicker=t.oldOpen; delete window.commitTest;
    }
  `));
  check("a failed final close unlocks the interface and retains the old linked file", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle, oldKeep=keepHandle;
    let release, entered, aborted=false;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const old={name:'old',createWritable:async()=>({write:async()=>{},close:async()=>{}})};
    const candidate={name:'new',createWritable:async()=>({write:async()=>{},close:async()=>{entered();await gate;throw new Error('close failed')},abort:async()=>{aborted=true}})};
    fileHandle=old; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>candidate;
    try {
      const linking=linkFile(); await started;
      el('draft').value='After failed close'; el('write').click();
      const blocked=!items.some(i=>i.title==='After failed close') && commitInProgress;
      release(); await linking;
      const unlocked=!commitInProgress && !document.querySelector('main').inert && el('commitStatus').hidden;
      el('write').click(); await flushAutosaves(); await writeQueue;
      return blocked && unlocked && aborted && fileHandle===old && fileFailures.has(candidate) &&
        items.some(i=>i.title==='After failed close') && !el('fileWarning').hidden;
    } finally { release(); fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; fileFailures.delete(candidate); updateFileWarning(); }
  `));
  check("daily rollover waits for file commit and then saves to the newly linked file", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle, oldKeep=keepHandle;
    let release, entered, content='', first=true;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const candidate={name:'rollover',createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{if(first){first=false;entered();await gate}}})};
    fileHandle=null; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>candidate;
    try {
      const task={id:uid(),title:'Rollover during close',note:'',done:true,bucket:'today',
        doneAt:addDays(localISO(),-1),repeat:[0,1,2,3,4,5,6],date:null};
      items.push(task); save(); render();
      const linking=linkFile(); await started;
      lastDay=addDays(localISO(),-1);
      dayTick();
      const deferred=task.done && lastDay!==localISO();
      release(); await linking; await flushAutosaves(); await writeQueue;
      return deferred && !task.done && lastDay===localISO() && fileHandle===candidate &&
        JSON.parse(content).tasks.some(t=>t.id===task.id && !t.done);
    } finally { release(); fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; }
  `));
  check("a queued editor closure prevents linking until its edit is saved", await ev(`
    const oldPicker=window.showSaveFilePicker, oldHandle=fileHandle, oldKeep=keepHandle;
    let writes=0;
    const candidate={name:'new',createWritable:async()=>{writes++;return {write:async()=>{},close:async()=>{}}}};
    fileHandle=null; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>candidate;
    try {
      el('draft').value='Deferred edit'; el('write').click();
      const task=items.find(i=>i.title==='Deferred edit');
      document.querySelector('.row[data-id="'+task.id+'"] .text').click();
      const input=document.querySelector('.row .edit');
      input.value='Deferred edit saved'; input.dispatchEvent(new Event('input'));
      input.blur();
      editing=null;
      await linkFile();
      await new Promise(r=>setTimeout(r,30));
      return writes===0 && fileHandle===null && task.title==='Deferred edit saved';
    } finally { fileHandle=oldHandle; keepHandle=oldKeep; window.showSaveFilePicker=oldPicker; editing=null; render(); }
  `));
  check("handle persistence serializes transactions and reports failures", await ev(`
    const oldIdb=idb;
    let release, started, stored=[];
    const gate=new Promise(r=>release=r), entered=new Promise(r=>started=r);
    idb=async()=>({transaction:()=>{const tx={objectStore:()=>({put:(h)=>{(async()=>{if(h==='first'){started();await gate} await Promise.resolve(); stored.push(h);tx.oncomplete()})()}})};return tx}});
    try {
      const first=keepHandle('first'); await entered;
      const second=keepHandle('second'); release(); await Promise.all([first,second]);
      idb=async()=>{throw new Error('unavailable')};
      await keepHandle('failed');
      const warned=!el('fileWarning').hidden && el('fileWarning').textContent.includes('remember');
      idb=oldIdb; handleFailure=false; updateFileWarning();
      return JSON.stringify(stored)==='["first","second"]' && warned;
    } finally { release(); idb=oldIdb; handleFailure=false; updateFileWarning(); }
  `));
  check("a newer link selection supersedes an older existing-file read", await ev(`
    const oldOpen=window.showOpenFilePicker, oldSave=window.showSaveFilePicker, oldKeep=keepHandle, oldHandle=fileHandle;
    let release, entered, content='';
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const older={name:'older',getFile:async()=>({text:async()=>{entered();await gate;return JSON.stringify({tasks:[{title:'Old read'}]})}})};
    const newer={name:'newer',createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{}})};
    fileHandle=null; keepHandle=async()=>{}; window.showOpenFilePicker=async()=>[older]; window.showSaveFilePicker=async()=>newer;
    try {
      const opening=openExisting(); await started;
      await linkFile(); release(); await opening; await writeQueue;
      return fileHandle===newer && !items.some(t=>t.title==='Old read') && JSON.parse(content).tasks.length===items.length;
    } finally { release(); fileHandle=oldHandle; keepHandle=oldKeep; window.showOpenFilePicker=oldOpen; window.showSaveFilePicker=oldSave; }
  `));
  check("an older selection cannot replace a newer restored backup", await ev(`
    const oldOpen=window.showOpenFilePicker, oldKeep=keepHandle, oldHandle=fileHandle;
    let release, entered;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const older={name:'older',getFile:async()=>({text:async()=>{entered();await gate;return JSON.stringify({tasks:[{title:'Superseded'}]})}})};
    fileHandle=null; keepHandle=async()=>{}; window.showOpenFilePicker=async()=>[older];
    try {
      const opening=openExisting(); await started;
      await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Newer backup'}]})});
      release(); await opening;
      return fileHandle===null && items.length===1 && items[0].title==='Newer backup';
    } finally { release(); fileHandle=oldHandle; keepHandle=oldKeep; window.showOpenFilePicker=oldOpen; }
  `));
  check("overlapping backup reads retain only the latest restore", await ev(`
    const oldHandle=fileHandle;
    let release, entered;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    fileHandle=null;
    try {
      const older=importBackup({text:async()=>{entered();await gate;return JSON.stringify({tasks:[{title:'Older import'}]})}});
      await started;
      await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Newer backup'}]})});
      release(); await older;
      return items.length===1 && items[0].title==='Newer backup';
    } finally { release(); fileHandle=oldHandle; }
  `));
  check("a superseded startup reconnect cannot overwrite a newer link", await ev(`
    const oldRecall=recallHandle, oldSave=window.showSaveFilePicker, oldKeep=keepHandle, oldHandle=fileHandle;
    let release, entered;
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    const older={name:'older',queryPermission:async()=> 'granted',getFile:async()=>({text:async()=>{entered();await gate;return JSON.stringify({tasks:[]})}})};
    const newer={name:'newer',createWritable:async()=>({write:async()=>{},close:async()=>{}})};
    fileHandle=null; recallHandle=async()=>older; keepHandle=async()=>{}; window.showSaveFilePicker=async()=>newer;
    try {
      const boot=bootData(); await started;
      await linkFile(); release(); await boot;
      return fileHandle===newer && items.some(t=>t.title==='Newer backup');
    } finally { release(); fileHandle=oldHandle; recallHandle=oldRecall; keepHandle=oldKeep; window.showSaveFilePicker=oldSave; }
  `));
  check("startup preserves browser data when a recalled file is stale", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle;
    const older={name:'stale',queryPermission:async()=> 'granted',getFile:async()=>({text:async()=>JSON.stringify({tasks:[]})})};
    fileHandle=null; recallHandle=async()=>older;
    try { await bootData(); return fileHandle===null && items.some(t=>t.title==='Newer backup') && el('whereNote').textContent.includes('differs'); }
    finally { fileHandle=oldHandle; recallHandle=oldRecall; }
  `));
  check("startup divergence leaves IDs from a parsed backup provisional", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle;
    const older={name:'stale',queryPermission:async()=> 'granted',
      getFile:async()=>({text:async()=>JSON.stringify({tasks:[{id:0,title:'Stale generated ID'}],workouts:[]})})};
    fileHandle=null; recallHandle=async()=>older;
    try {
      const before=JSON.stringify(items), beforeId=lastId;
      await bootData();
      return fileHandle===null && JSON.stringify(items)===before && lastId===beforeId &&
        el('whereNote').textContent.includes('differs');
    } finally { fileHandle=oldHandle; recallHandle=oldRecall; }
  `));
  check("startup divergence compares after daily rollover normalization", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle, oldItems=items, oldWorkouts=workouts;
    const yesterday=addDays(localISO(),-1);
    const raw={id:123,title:'Daily task',done:true,doneAt:yesterday,repeat:[0,1,2,3,4,5,6]};
    const handle={name:'rolled',queryPermission:async()=> 'granted',getFile:async()=>({text:async()=>JSON.stringify({tasks:[raw],workouts:[]})})};
    items=cleanTasks([raw]); workouts=[];
    rollover(); writeLS(KEY,items); writeLS(WKEY,workouts);
    fileHandle=null; recallHandle=async()=>handle;
    try {
      await bootData();
      return fileHandle===handle && items.length===1 && !items[0].done && items[0].doneAt===null &&
        el('whereNote').textContent.includes('Linked to rolled');
    } finally { items=oldItems; workouts=oldWorkouts; fileHandle=oldHandle; recallHandle=oldRecall; }
  `));
  check("startup crossing midnight reconnects matching data and autosaves later edits", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle, oldItems=items, oldWorkouts=workouts, OldDate=Date;
    const taskStore=localStorage.getItem(KEY), workoutStore=localStorage.getItem(WKEY), oldLastDay=lastDay, oldViewDay=viewDay;
    await flushAutosaves(); await writeQueue;
    let clock=new OldDate(2026,11,5,23,59,59).getTime(), release, entered, content='';
    const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
    Date=class extends OldDate {
      constructor(...args){super(...(args.length?args:[clock]))}
      static now(){return clock}
    };
    const raw={id:123,title:'Midnight daily',done:true,doneAt:'2026-12-05',repeat:[0,1,2,3,4,5,6]};
    const handle={name:'midnight',queryPermission:async()=> 'granted',
      getFile:async()=>({text:async()=>{entered();await gate;return JSON.stringify({tasks:[raw],workouts:[]})}}),
      createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{}})};
    try {
      items=cleanTasks([raw]); workouts=[]; lastDay='2026-12-05'; viewDay=lastDay;
      rollover(); writeLS(KEY,items); writeLS(WKEY,workouts);
      fileHandle=null; recallHandle=async()=>handle;
      const boot=bootData(); await started;
      clock=new OldDate(2026,11,6,0,0,1).getTime();
      release(); await boot;
      const linked=fileHandle===handle && !items[0].done;
      el('draft').value='After midnight reconnect'; el('write').click();
      await flushAutosaves(); await writeQueue;
      return linked && JSON.parse(content).tasks.some(t=>t.title==='After midnight reconnect');
    } finally {
      release(); await flushAutosaves(); await writeQueue;
      Date=OldDate; fileHandle=oldHandle; recallHandle=oldRecall; items=oldItems; workouts=oldWorkouts;
      lastDay=oldLastDay; viewDay=oldViewDay;
      if(taskStore===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,taskStore);
      if(workoutStore===null)localStorage.removeItem(WKEY);else localStorage.setItem(WKEY,workoutStore);
      render();
    }
  `));
  await ev(`
    window.midnightStartupCase=async(mode)=>{
      const oldRecall=recallHandle, oldHandle=fileHandle, oldItems=items, oldWorkouts=workouts, OldDate=Date;
      const taskStore=localStorage.getItem(KEY), workoutStore=localStorage.getItem(WKEY), oldLastDay=lastDay, oldViewDay=viewDay;
      await flushAutosaves(); await writeQueue;
      const after=mode==='after';
      let clock=new OldDate(2026,11,after?6:5,after?0:23,after?0:59,after?1:59).getTime(), release, entered, content='', writes=0;
      const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
      Date=class extends OldDate {
        constructor(...args){super(...(args.length?args:[clock]))}
        static now(){return clock}
      };
      const raw={id:123,title:'Midnight task',done:true,doneAt:after?'2026-12-05':mode==='before'?'2026-12-04':'2026-12-05',repeat:[0,1,2,3,4,5,6]};
      const candidate={...raw,title:mode==='divergent'?'Different backup':raw.title};
      const handle={name:'midnight',queryPermission:async()=> 'granted',
        getFile:async()=>({text:async()=>{entered();await gate;return JSON.stringify({tasks:[candidate],workouts:[]})}}),
        createWritable:async()=>({write:async(s)=>{writes++;content=s},close:async()=>{}})};
      try {
        items=cleanTasks([raw]); workouts=[]; lastDay=after?'2026-12-06':'2026-12-05'; viewDay=lastDay;
        rollover(); writeLS(KEY,items); writeLS(WKEY,workouts);
        fileHandle=null; recallHandle=async()=>handle;
        const boot=bootData(); await started;
        if(mode==='tick' || mode==='divergent' || mode==='edit' || mode==='edit-after') {
          clock=new OldDate(2026,11,6,0,0,1).getTime();
          if(mode==='edit') { el('draft').value='Concurrent edit'; el('write').click(); }
          dayTick();
          if(mode==='edit-after') { el('draft').value='Concurrent edit'; el('write').click(); }
        }
        release(); await boot;
        if(mode==='divergent' || mode==='edit' || mode==='edit-after') {
          await flushAutosaves(); await writeQueue;
          return fileHandle===null && writes===0 && items.some(t=>t.title==='Midnight task') &&
            (mode==='divergent' ? el('whereNote').textContent.includes('differs') : items.some(t=>t.title==='Concurrent edit'));
        }
        const linked=fileHandle===handle && !items[0].done && items[0].doneAt===null &&
          lastDay===(after || mode==='tick'?'2026-12-06':'2026-12-05');
        el('draft').value='Autosave after '+mode; el('write').click();
        await flushAutosaves(); await writeQueue;
        return linked && JSON.parse(content).tasks.some(t=>t.title==='Autosave after '+mode);
      } finally {
        release(); await flushAutosaves(); await writeQueue;
        Date=OldDate; fileHandle=oldHandle; recallHandle=oldRecall; items=oldItems; workouts=oldWorkouts;
        lastDay=oldLastDay; viewDay=oldViewDay;
        if(taskStore===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,taskStore);
        if(workoutStore===null)localStorage.removeItem(WKEY);else localStorage.setItem(WKEY,workoutStore);
        render();
      }
    };
    return 1;
  `);
  check("startup before midnight reconnects normalized matching data and autosaves", await ev(`return await window.midnightStartupCase('before')`));
  check("startup after midnight reconnects normalized matching data and autosaves", await ev(`return await window.midnightStartupCase('after')`));
  check("a midnight rollover tick during file read still reconnects and autosaves", await ev(`return await window.midnightStartupCase('tick')`));
  check("genuinely divergent backup remains unlinked during midnight rollover", await ev(`return await window.midnightStartupCase('divergent')`));
  check("an edit before a midnight rollover tick still cancels startup reconnection", await ev(`return await window.midnightStartupCase('edit')`));
  check("an edit after a midnight rollover tick still cancels startup reconnection", await ev(`return await window.midnightStartupCase('edit-after')`));
  await ev(`delete window.midnightStartupCase; return 1`);
  check("a valid existing file is restored, linked and saved", await ev(`
    const oldPicker=window.showOpenFilePicker, oldKeep=keepHandle, oldHandle=fileHandle;
    let content='', remembered=null;
    const candidate={name:'valid',getFile:async()=>({text:async()=>JSON.stringify({tasks:[{id:1,title:'Valid existing'}],workouts:[]})}),
      createWritable:async()=>({write:async(s)=>{content=s},close:async()=>{}})};
    fileHandle=null; keepHandle=async(h)=>{remembered=h}; window.showOpenFilePicker=async()=>[candidate];
    try { await openExisting(); await flushAutosaves(); await writeQueue; return fileHandle===candidate && remembered===candidate && items[0].title==='Valid existing' && JSON.parse(content).tasks[0].title==='Valid existing'; }
    finally { fileHandle=oldHandle; keepHandle=oldKeep; window.showOpenFilePicker=oldPicker; }
  `));
  check("redraw cancels a drag before backup restore and stale pointer events cannot corrupt it", await ev(`
    const oldHandle=fileHandle; fileHandle=null;
    try {
      loadJSON(JSON.stringify({tasks:[{id:101,title:'Drag A'},{id:102,title:'Drag B'}],workouts:[]}));
      const grip=document.querySelector('.row .grip');
      grip.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:41,button:0}));
      const started=!!activeDrag;
      await importBackup({text:async()=>JSON.stringify({tasks:[{id:103,title:'Blocked'}],workouts:[]})});
      const blocked=items.some(t=>t.title==='Drag A') && !!activeDrag;
      render();
      const cancelled=!activeDrag;
      await importBackup({text:async()=>JSON.stringify({tasks:[{id:101,title:'Restored'}],workouts:[]})});
      const before=JSON.stringify(items), revision=dataRevision;
      window.dispatchEvent(new PointerEvent('pointermove',{pointerId:41,clientY:10000}));
      window.dispatchEvent(new PointerEvent('pointerup',{pointerId:41,clientY:10000}));
      return started && blocked && cancelled && items.length===1 && items[0].title==='Restored' &&
        JSON.stringify(items)===before && dataRevision===revision && JSON.parse(localStorage.getItem(KEY))[0].title==='Restored';
    } finally { cancelDrag(); fileHandle=oldHandle; }
  `));
  check("backup restoration cancels an active drag and its stale cancellation callback", await ev(`
    const oldHandle=fileHandle; fileHandle=null;
    try {
      loadJSON(JSON.stringify({tasks:[{id:201,title:'Before drag'},{id:202,title:'Other'}],workouts:[]}));
      document.querySelector('.row .grip').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:42,button:0}));
      const started=!!activeDrag;
      loadJSON(JSON.stringify({tasks:[{id:203,title:'After restore'}],workouts:[]}));
      const before=JSON.stringify(items), revision=dataRevision;
      window.dispatchEvent(new PointerEvent('pointercancel',{pointerId:42}));
      return started && !activeDrag && items.length===1 && items[0].title==='After restore' &&
        JSON.stringify(items)===before && dataRevision===revision;
    } finally { cancelDrag(); fileHandle=oldHandle; }
  `));
  check("completion callbacks and captured undo actions are invalidated by restore", await ev(`
    fileHandle=null;
    loadJSON(JSON.stringify({tasks:[{id:1,title:'Before'}],workouts:[]}));
    toast('Old action','Undo',()=>{items=[]});
    const staleUndo=el('toastAct').onclick;
    const row=document.querySelector('.row'); row.querySelector('.box').click();
    loadJSON(JSON.stringify({tasks:[{id:1,title:'After',done:true,doneAt:localISO()}],workouts:[]}));
    staleUndo();
    await new Promise(r=>setTimeout(r,350));
    return items.length===1 && items[0].title==='After' && items[0].done && el('toast').hidden;
  `));
  check("a deferred title-editor callback cannot alter restored data", await ev(`
    loadJSON(JSON.stringify({tasks:[{id:1,title:'Before'}],workouts:[]}));
    document.querySelector('.row .text').click();
    const input=document.querySelector('.row .edit');
    input.value='Old edit'; input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));
    loadJSON(JSON.stringify({tasks:[{id:1,title:'After'}],workouts:[]}));
    document.querySelector('.row .text').click();
    await new Promise(r=>setTimeout(r,30));
    return items[0].title==='After' && editing && editing.id===items[0].id;
  `));
  await ev(`editing=null; render(); return 1`);
  await ev(`loadJSON(${JSON.stringify(file)}); return 1`);

  // 15. dark mode + phone layout screenshots, touch tray
  await ev(`el('tabToday').click(); return 1`);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await wait(150); await shot("05-today-dark");
  check("dark theme applies", await ev(`return getComputedStyle(document.querySelector('.window')).backgroundColor`) === "rgb(34, 30, 26)");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }, { name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await load();
  check("touch: actions hidden until ⋯ tapped", await ev(`return getComputedStyle(document.querySelector('.rows .acts')).display==='none' && getComputedStyle(document.querySelector('.more')).display!=='none'`));
  await ev(`document.querySelector('.rows .more').click(); return 1`);
  check("touch: ⋯ opens the action tray", await ev(`return getComputedStyle(document.querySelector('.row.tray .acts')).display==='flex'`));
  check("phone: no horizontal scroll", await ev(`return document.documentElement.scrollWidth<=window.innerWidth`));
  await shot("06-phone-today");
  await ev(`el('tabProgress').click(); return 1`);
  check("phone progress: no horizontal scroll", await ev(`return document.documentElement.scrollWidth<=window.innerWidth`));
  await shot("07-phone-progress");
  await ev(`
    window.testSetItem=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){if(key===KEY || key===WKEY || key===UIKEY) throw new DOMException('Quota exceeded','QuotaExceededError'); return window.testSetItem.call(this,key,value)};
    el('tabToday').click(); el('draft').value='Storage failure test'; el('write').click();
    const row=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Storage failure test'));
    row.querySelector('.act[aria-label="Delete"]').click();
    return 1;
  `);
  check("deleting a task keeps the storage warning and undo visible", await ev(`return !el('storageWarning').hidden && el('storageWarning').textContent.includes("Couldn't save") && el('toastMsg').textContent.startsWith('Deleted') && !el('toastAct').hidden`));
  await ev(`el('toastAct').click(); const row=[...document.querySelectorAll('.row')].find(r=>r.textContent.includes('Storage failure test')); row.querySelector('.box').click(); return 1`);
  await wait(400);
  check("completing a task keeps the storage warning and undo visible", await ev(`return !el('storageWarning').hidden && el('toastMsg').textContent.startsWith('Done') && !el('toastAct').hidden`));
  await ev(`el('tabProgress').click(); el('wName').value='Storage test'; el('wName').dispatchEvent(new Event('input')); el('wVal').value='10'; el('wVal').dispatchEvent(new Event('input')); el('wAdd').click(); return 1`);
  check("logging a workout keeps the storage warning and undo visible", await ev(`return !el('storageWarning').hidden && el('toastMsg').textContent.startsWith('Logged') && !el('toastAct').hidden`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Storage test').click(); const i=el('exName'); i.value='Renamed storage test'; i.dispatchEvent(new Event('input')); el('exRename').click(); return 1`);
  check("renaming an exercise keeps the storage warning and undo visible", await ev(`return !el('storageWarning').hidden && el('toastMsg').textContent.startsWith('Renamed') && !el('toastAct').hidden`));
  await ev(`[...document.querySelectorAll('.chip-x')].find(x=>x.title==='Rename or remove Renamed storage test').click(); el('exDelete').click(); return 1`);
  check("deleting an exercise keeps the storage warning and undo visible", await ev(`return !el('storageWarning').hidden && el('toastMsg').textContent.startsWith('Removed') && !el('toastAct').hidden`));
  await ev(`el('cog').click(); document.querySelector('#themeSeg [data-v=light]').click(); return 1`);
  check("settings changes keep the storage warning visible", await ev(`return !el('storageWarning').hidden && el('storageWarning').textContent.includes("Couldn't save")`));
  check("restore is refused when browser storage cannot preserve unlinked data", await ev(`
    const picker=el('picker'), transfer=new DataTransfer();
    const before=JSON.stringify(items), beforeId=lastId;
    transfer.items.add(new File([JSON.stringify({tasks:[{title:'Restored under quota error'}],workouts:[]})],'backup.json',{type:'application/json'}));
    picker.files=transfer.files; picker.dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,100));
    return JSON.stringify(items)===before && lastId===beforeId && !el('storageWarning').hidden && el('whereNote').textContent.includes('Could not preserve');
  `));
  await ev(`Storage.prototype.setItem=window.testSetItem; el('draft').value='Storage recovery'; el('write').click(); document.querySelector('#themeSeg [data-v=auto]').click(); return 1`);
  check("storage warning clears only after failed data and settings writes succeed", await ev(`return el('storageWarning').hidden`));

  check("invalid due and completion dates reject atomically for all task states", await ev(`
    const before=JSON.stringify({items,workouts}), beforeId=lastId, stored=localStorage.getItem(KEY);
    for (const date of ['2026-00-01','2026-13-01','2026-04-31','2025-02-29','1900-02-29','2100-02-29','2026-01-00']) {
      for (const field of ['date','doneAt']) for (const done of [false,true]) {
        const row={title:'Bad date',done,repeat:[0,1,2,3,4,5,6],[field]:date};
        await importBackup({text:async()=>JSON.stringify({tasks:[{id:0,title:'Valid'},row],workouts:[]})});
        if (JSON.stringify({items,workouts})!==before || lastId!==beforeId || localStorage.getItem(KEY)!==stored) return false;
      }
    }
    return true;
  `));
  check("shared date validation accepts leap days and legacy task timestamps", await ev(`
    const b=parseBackup(JSON.stringify({tasks:[
      {title:'Leap',date:'2000-02-29',done:true,doneAt:'2024-02-29T12:00:00Z',repeat:[1]},
      {title:'Timestamp',date:'2026-04-30T12:00:00Z'}],workouts:[{date:'2024-02-29T12:00:00Z',value:1}]}));
    return b.items[0].date==='2000-02-29' && b.items[0].doneAt==='2024-02-29' &&
      b.items[1].date==='2026-04-30' && b.workouts[0].date==='2024-02-29';
  `));
  check("null, empty, non-finite and non-numeric workout values reject backup atomically", await ev(`
    const before=JSON.stringify({items,workouts}), beforeId=lastId;
    for (const value of [null,'','  ','Infinity','NaN',{},true]) {
      await importBackup({text:async()=>JSON.stringify({tasks:[{id:0,title:'Replacement'}],workouts:[{date:'2024-02-29',value}]})});
      if (JSON.stringify({items,workouts})!==before || lastId!==beforeId) return false;
    }
    return true;
  `));
  check("finite extremes survive import, rendering and JSON round trips", await ev(`
    const values=[Number.MAX_VALUE,-Number.MAX_VALUE,1e308,-1e308,Number.MIN_VALUE,0,123.456];
    const b=parseBackup(JSON.stringify({tasks:[],workouts:values.map((value,i)=>({id:i+1,date:'2024-02-29',name:'Extreme',value}))}));
    const copy=JSON.parse(JSON.stringify(b.workouts));
    if (!values.every((v,i)=>Object.is(copy[i].value,v))) return false;
    const before=workouts; workouts=b.workouts; tab='progress'; series='Extreme'; render(); workouts=before;
    tab='today'; render();
    return num(Number.MAX_VALUE)===Number.MAX_VALUE && num(-Number.MAX_VALUE)===-Number.MAX_VALUE;
  `));
  check("workout form and editor safely save extreme values and reject non-finite input", await ev(`
    fileHandle=null; editing=null; tab='progress'; series=null; workouts=[]; draft={name:'Extreme form',value:'',unit:'',date:'',sets:'',reps:''}; render();
    el('wVal').value='1e308'; el('wVal').dispatchEvent(new Event('input')); el('wAdd').click();
    if (workouts.length!==1 || workouts[0].value!==1e308 || JSON.parse(payload()).workouts[0].value!==1e308) return false;
    document.querySelector('.sess').click();
    let input=document.querySelector('.sess-edit .w-val');
    input.value='-1e308'; [...document.querySelectorAll('.sess-edit button')].find(b=>b.textContent==='Save').click();
    if (workouts[0].value!==-1e308 || JSON.parse(payload()).workouts[0].value!==-1e308) return false;
    document.querySelector('.sess').click();
    input=document.querySelector('.sess-edit .w-val'); input.value='';
    [...document.querySelectorAll('.sess-edit button')].find(b=>b.textContent==='Save').click();
    const ok=workouts[0].value===-1e308 && !!editing;
    editing=null; tab='today'; render(); return ok;
  `));
  check("snapshot failure blocks import and linked-file restoration without losing prior recovery", await ev(`
    fileHandle=null; editing=null; items=[{id:1,title:'Current',note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null}];
    workouts=[{id:2,date:'2024-02-29',name:'Current',value:5,unit:''}]; save();
    localStorage.setItem(RECOVERYKEY,JSON.stringify({tasks:[{title:'Older recovery'}],workouts:[]}));
    const prior=localStorage.getItem(RECOVERYKEY), before=JSON.stringify({items,workouts}), beforeId=lastId;
    const original=Storage.prototype.setItem, picker=window.showOpenFilePicker;
    const h={name:'other.json',getFile:async()=>({text:async()=>JSON.stringify({tasks:[{id:0,title:'New'}],workouts:[]})})};
    Storage.prototype.setItem=function(k,v){if(k===RECOVERYKEY) throw new DOMException('Quota','QuotaExceededError'); return original.call(this,k,v)};
    window.showOpenFilePicker=async()=>[h];
    try {
      await importBackup({text:async()=>JSON.stringify({tasks:[{id:0,title:'New'}],workouts:[]})});
      const first=JSON.stringify({items,workouts})===before && lastId===beforeId && localStorage.getItem(RECOVERYKEY)===prior && !el('storageWarning').hidden;
      await openExisting();
      return first && JSON.stringify({items,workouts})===before && lastId===beforeId && fileHandle===null &&
        localStorage.getItem(RECOVERYKEY)===prior && el('whereNote').textContent.includes('recovery snapshot');
    } finally { Storage.prototype.setItem=original; window.showOpenFilePicker=picker; storageFailures.delete(RECOVERYKEY); writeLS(KEY,items); }
  `));
  check("failed current-file preservation does not replace the previous recovery snapshot", await ev(`
    const prior=localStorage.getItem(RECOVERYKEY), before=JSON.stringify({items,workouts}), oldHandle=fileHandle;
    const bad={name:'bad',createWritable:async()=>{throw new Error('disk full')}};
    fileHandle=bad;
    try {
      await importBackup({text:async()=>JSON.stringify({tasks:[{title:'New'}],workouts:[]})});
      return JSON.stringify({items,workouts})===before && localStorage.getItem(RECOVERYKEY)===prior && fileFailures.has(bad);
    } finally { fileHandle=oldHandle; fileFailures.delete(bad); updateFileWarning(); }
  `));
  check("linked restore snapshot remains independent of subsequent autosaves", await ev(`
    let disk=''; const oldHandle=fileHandle;
    const h={name:'current',createWritable:async()=>({write:async(s)=>{disk=s},close:async()=>{}})};
    fileHandle=h;
    try {
      const before=JSON.stringify({tasks:items,workouts});
      await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Imported'}],workouts:[]})});
      const recovery=localStorage.getItem(RECOVERYKEY);
      items[0].title='Edited after import'; save(); await flushAutosaves(); await writeQueue;
      const snap=JSON.parse(recovery);
      return JSON.stringify({tasks:snap.tasks,workouts:snap.workouts})===before &&
        localStorage.getItem(RECOVERYKEY)===recovery && JSON.parse(disk).tasks[0].title==='Edited after import';
    } finally { fileHandle=oldHandle; }
  `));
  check("edits during a pending preservation write do not replace the recovery snapshot", await ev(`
    await flushAutosaves(); await writeQueue;
    fileHandle=null; editing=null; tab='today'; items=[{id:1,title:'Before flush',note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null}]; workouts=[]; save(); render();
    const snapshot=localStorage.getItem(RECOVERYKEY);
    let release, started;
    const gate=new Promise(r=>release=r), entered=new Promise(r=>started=r);
    const h={name:'slow',createWritable:async()=>({write:async()=>{},close:async()=>{started(); await gate}})};
    fileHandle=h;
    try {
      const importing=importBackup({text:async()=>JSON.stringify({tasks:[{title:'Imported'}],workouts:[]})});
      await entered;
      el('draft').value='Concurrent edit'; el('write').click();
      release(); await importing;
      await flushAutosaves(); await writeQueue;
      return items.some(i=>i.title==='Concurrent edit') && !items.some(i=>i.title==='Imported') &&
        localStorage.getItem(RECOVERYKEY)===snapshot;
    } finally { release(); fileHandle=null; }
  `));
  check("superseded backup reads cannot replace the winning recovery snapshot", await ev(`
    fileHandle=null; editing=null; tab='today'; items=[{id:1,title:'Original',note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null}]; workouts=[]; save(); render();
    let release, started;
    const gate=new Promise(r=>release=r), entered=new Promise(r=>started=r);
    const stale=importBackup({text:async()=>{started(); await gate; return JSON.stringify({tasks:[{title:'Stale'}],workouts:[]})}});
    await entered;
    await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Winner'}],workouts:[]})});
    const snapshot=localStorage.getItem(RECOVERYKEY);
    release(); await stale;
    return items[0].title==='Winner' && JSON.parse(snapshot).tasks[0].title==='Original' && localStorage.getItem(RECOVERYKEY)===snapshot;
  `));
  check("small nonzero workout values survive manual entry and serialization", await ev(`
    fileHandle=null; tab='progress'; series=null; workouts=[]; draft={name:'Small',value:'',unit:'',date:'',sets:'',reps:''}; render();
    el('wVal').value='1e-308'; el('wVal').dispatchEvent(new Event('input')); el('wAdd').click();
    const ok=workouts.length===1 && workouts[0].value===1e-308 && JSON.parse(payload()).workouts[0].value===1e-308;
    tab='today'; render(); return ok;
  `));
  await ev(`
    fileHandle=null; editing=null; items=[{id:1,title:'Before restore',note:'',done:false,bucket:'today',doneAt:null,repeat:null,date:null}];
    workouts=[{id:2,date:'2024-02-29',name:'Before restore',value:12.34,unit:'kg'}]; save();
    const transfer=new DataTransfer();
    transfer.items.add(new File([JSON.stringify({tasks:[{title:'After restore'}],workouts:[]})],'backup.json',{type:'application/json'}));
    el('picker').files=transfer.files; el('picker').dispatchEvent(new Event('change'));
    await new Promise(r=>setTimeout(r,100)); return 1;
  `);
  check("file-input restore creates a complete independent snapshot", await ev(`
    const s=JSON.parse(localStorage.getItem(RECOVERYKEY));
    return items[0].title==='After restore' && s.tasks[0].title==='Before restore' && s.workouts[0].value===12.34 && !el('recoverFile').disabled;
  `));
  await load();
  check("recovery option survives closing and reopening the application", await ev(`
    return !el('recoverFile').disabled && JSON.parse(localStorage.getItem(RECOVERYKEY)).tasks[0].title==='Before restore';
  `));
  check("repeated recovery swaps the single snapshot and preserves both states", await ev(`
    el('recoverFile').click(); await new Promise(r=>setTimeout(r,100));
    const first=items[0].title==='Before restore' && workouts[0].value===12.34 &&
      JSON.parse(localStorage.getItem(RECOVERYKEY)).tasks[0].title==='After restore';
    el('recoverFile').click(); await new Promise(r=>setTimeout(r,100));
    return first && items[0].title==='After restore' && workouts.length===0 &&
      JSON.parse(localStorage.getItem(RECOVERYKEY)).tasks[0].title==='Before restore';
  `));
  check("recovery storage failure leaves current state and previous snapshot untouched", await ev(`
    const before=JSON.stringify({items,workouts}), snapshot=localStorage.getItem(RECOVERYKEY), original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){if(k===RECOVERYKEY) throw new DOMException('Quota','QuotaExceededError'); return original.call(this,k,v)};
    try {
      el('recoverFile').click(); await new Promise(r=>setTimeout(r,100));
      return JSON.stringify({items,workouts})===before && localStorage.getItem(RECOVERYKEY)===snapshot && !el('storageWarning').hidden;
    } finally { Storage.prototype.setItem=original; }
  `));
  check("matching startup reconnection does not replace the previous recovery snapshot", await ev(`
    const oldRecall=recallHandle, oldHandle=fileHandle, snapshot=localStorage.getItem(RECOVERYKEY);
    fileHandle=null;
    const h={name:'matching',queryPermission:async()=> 'granted',getFile:async()=>({text:async()=>payload()})};
    recallHandle=async()=>h;
    try { await bootData(); return fileHandle===h && localStorage.getItem(RECOVERYKEY)===snapshot; }
    finally { recallHandle=oldRecall; fileHandle=oldHandle; }
  `));
  await ev(`
    localStorage.setItem(KEY,JSON.stringify([{id:1,title:'Invalid stored date',date:'2026-00-01'}]));
    localStorage.setItem(WKEY,JSON.stringify([{id:2,date:'2024-02-29',name:'Invalid stored value',value:null}]));
    return 1;
  `);
  await load();
  check("invalid existing browser data is protected and exportable without silent replacement", await ev(`
    const originalTasks=localStorage.getItem(KEY), originalWorkouts=localStorage.getItem(WKEY);
    const oldURL=URL.createObjectURL, oldClick=HTMLAnchorElement.prototype.click;
    let blob;
    URL.createObjectURL=(b)=>{blob=b;return 'blob:test'};
    HTMLAnchorElement.prototype.click=function(){};
    try {
      el('draft').value='Unsaved task'; el('write').click();
      await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Replacement'}],workouts:[]})});
      el('exportFile').click();
      const saved=JSON.parse(await blob.text());
      return !el('storageWarning').hidden && el('storageWarning').textContent.includes('invalid entries') &&
        localStorage.getItem(KEY)===originalTasks && localStorage.getItem(WKEY)===originalWorkouts &&
        saved.tasks[0].date==='2026-00-01' && saved.workouts[0].value===null &&
        el('whereNote').textContent.includes('Unsaved changes are not included');
    } finally { URL.createObjectURL=oldURL; HTMLAnchorElement.prototype.click=oldClick; }
  `));
  await ev(`localStorage.clear(); return 1`);
  await load();
  check("date suffixes and invalid timestamp times reject atomically", await ev(`
    const before=JSON.stringify({items,workouts}), beforeId=lastId, snapshot=localStorage.getItem(RECOVERYKEY);
    for (const date of ['2026-12-05INVALID','2026-12-05T25:00:00Z','2026-12-05T12:60:00Z','2026-12-05T12:00:60Z','2026-12-05T12:00:00+24:00','2026-12-05T12:00:00Z\\n']) {
      for (const data of [{tasks:[{title:'Bad',date}]},{tasks:[{title:'Bad',done:true,doneAt:date}]},{tasks:[],workouts:[{date,value:1}]}]) {
        await importBackup({text:async()=>JSON.stringify(data)});
        if(JSON.stringify({items,workouts})!==before || lastId!==beforeId || localStorage.getItem(RECOVERYKEY)!==snapshot) return false;
      }
    }
    return true;
  `));
  check("valid legacy timestamp variants normalize without shifting the calendar day", await ev(`
    const dates=['2024-02-29','2024-02-29T23:59:59.123Z','2024-02-29T00:15:00+05:30','2024-02-29T12:00'];
    const b=parseBackup(JSON.stringify({tasks:dates.map(date=>({title:'Valid',date,done:true,doneAt:date})),workouts:dates.map(date=>({date,value:1}))}));
    return b.items.every(i=>i.date==='2024-02-29' && i.doneAt==='2024-02-29') && b.workouts.every(w=>w.date==='2024-02-29');
  `));
  for (const [label, raw] of [['malformed JSON','{"broken":'],['object','{"unexpected":1}'],['JSON null','null'],['scalar','42']]) {
    await ev(`localStorage.clear(); localStorage.setItem(KEY,${JSON.stringify(raw)}); localStorage.setItem(WKEY,${JSON.stringify(raw)}); return 1`);
    await load();
    check("protect and export raw stored " + label, await ev(`
      const beforeT=localStorage.getItem(KEY), beforeW=localStorage.getItem(WKEY);
      const oldURL=URL.createObjectURL, oldClick=HTMLAnchorElement.prototype.click; let blob;
      URL.createObjectURL=b=>{blob=b;return 'blob:test'}; HTMLAnchorElement.prototype.click=function(){};
      try {
        el('draft').value='Unsaved'; el('write').click();
        await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Replacement'}],workouts:[]})});
        el('exportFile').click(); const exported=JSON.parse(await blob.text());
        let refused=false; try {parseBackup(JSON.stringify(exported))} catch(e){refused=true}
        return invalidStoredData && !el('storageWarning').hidden && localStorage.getItem(KEY)===beforeT && localStorage.getItem(WKEY)===beforeW &&
          exported.originalStorage.tasks.raw===beforeT && exported.originalStorage.workouts.raw===beforeW && refused;
      } finally {URL.createObjectURL=oldURL; HTMLAnchorElement.prototype.click=oldClick;}
    `));
  }
  await ev(`localStorage.clear(); return 1`);
  await load();
  check("missing storage is distinct from malformed and unreadable storage", await ev(`
    const original=Storage.prototype.getItem;
    if(invalidStoredData || readStoredData(KEY).status!=='missing') return false;
    Storage.prototype.getItem=function(k){if(k===KEY) throw new Error('denied'); return original.call(this,k)};
    try {const source=readStoredData(KEY); return source.status==='unreadable' && invalidSource(source,[]);}
    finally {Storage.prototype.getItem=original;}
  `));
  for (const [label, taskFields, workoutFields] of [
    ['invalid repeat days', {repeat:[1,8]}, {}],
    ['invalid task fields', {bucket:'invalid',done:'false',note:{text:'note'}}, {}],
    ['invalid workout counts', {}, {sets:'3abc',reps:2.5}],
    ['invalid workout text', {}, {name:{label:'Bench'},unit:[]}]
  ]) {
    await ev(`localStorage.clear(); localStorage.setItem(KEY,JSON.stringify([{id:1,title:'Stored task',...${JSON.stringify(taskFields)}}])); localStorage.setItem(WKEY,JSON.stringify([{id:2,date:'2024-02-29',value:1,...${JSON.stringify(workoutFields)}}])); return 1`);
    await load();
    check("protect and export stored " + label, await ev(`
      const beforeT=localStorage.getItem(KEY), beforeW=localStorage.getItem(WKEY), beforeRecovery=localStorage.getItem(RECOVERYKEY);
      const oldURL=URL.createObjectURL, oldClick=HTMLAnchorElement.prototype.click; let blob;
      URL.createObjectURL=b=>{blob=b;return 'blob:test'}; HTMLAnchorElement.prototype.click=function(){};
      try {
        el('draft').value='Unsaved task'; el('write').click();
        await importBackup({text:async()=>JSON.stringify({tasks:[{title:'Replacement'}],workouts:[]})});
        el('exportFile').click(); const exported=JSON.parse(await blob.text());
        return invalidStoredData && !el('storageWarning').hidden &&
          localStorage.getItem(KEY)===beforeT && localStorage.getItem(WKEY)===beforeW &&
          localStorage.getItem(RECOVERYKEY)===beforeRecovery &&
          exported.originalStorage.tasks.raw===beforeT && exported.originalStorage.workouts.raw===beforeW;
      } finally {URL.createObjectURL=oldURL; HTMLAnchorElement.prototype.click=oldClick;}
    `));
  }
  await ev(`localStorage.clear(); return 1`);
  await load();
  check("malformed known fields reject backups atomically", await ev(`
    const before=JSON.stringify({items,workouts}), beforeId=lastId, snapshot=localStorage.getItem(RECOVERYKEY);
    const tasks=[{repeat:[1,8]},{repeat:[null]},{repeat:[true]},{repeat:'1'},{bucket:'bad'},{done:'false'},{note:{}},{title:42},{done:false,doneAt:'2024-02-29'}];
    const sessions=[{sets:'3abc'},{reps:2.5},{sets:-1},{reps:true},{sets:1e30},{name:{}},{unit:[]}];
    for (const data of [...tasks.map(fields=>({tasks:[{title:'Task',...fields}],workouts:[]})),...sessions.map(fields=>({tasks:[],workouts:[{date:'2024-02-29',value:1,...fields}]}))]) {
      let refused=false; try {parseBackup(JSON.stringify(data))} catch(e){refused=true}
      if(!refused) return false;
      await importBackup({text:async()=>JSON.stringify(data)});
      if(JSON.stringify({items,workouts})!==before || lastId!==beforeId || localStorage.getItem(RECOVERYKEY)!==snapshot) return false;
    }
    return true;
  `));
  await ev(`
    localStorage.setItem(KEY,JSON.stringify([{id:1,title:' Legacy ',repeat:['1',1,3],date:'2024-02-29T12:00:00Z'},{id:1,title:'Defaults'}]));
    localStorage.setItem(WKEY,JSON.stringify([{id:2,date:'2024-02-29T12:00:00Z',value:'12.5',sets:'03',reps:5},{id:2,date:'2024-02-29',value:1}])); return 1;
  `);
  await load();
  check("valid legacy field normalization and ID repair remain supported", await ev(`
    if(invalidStoredData || items.length!==2 || workouts.length!==2) return false;
    if(items[0].title!=='Legacy' || items[0].date!=='2024-02-29' || JSON.stringify(items[0].repeat)!=='[1,3]') return false;
    if(workouts[0].value!==12.5 || workouts[0].sets!==3 || workouts[0].reps!==5 || workouts[1].name!=='Session') return false;
    if(new Set(items.map(x=>x.id)).size!==2 || new Set(workouts.map(x=>x.id)).size!==2) return false;
    return save() && JSON.parse(localStorage.getItem(KEY)).length===2 && JSON.parse(localStorage.getItem(WKEY)).length===2;
  `));
  await ev(`localStorage.clear(); return 1`);
  await load();
  check("workout creation rejects invalid counts before ID allocation or persistence", await ev(`
    const before=JSON.stringify(workouts), id=lastId, rev=dataRevision, raw=localStorage.getItem(WKEY);
    const entry={name:'Count validation',date:localISO(),value:10,unit:'kg'};
    for(const bad of ['3abc','1e2','1.5','-1','9007199254740992',' 3',true,{},1.5,-1,Infinity,Number.MAX_SAFE_INTEGER+1]) {
      for(const field of ['sets','reps']) {
        if(addWorkout({...entry,[field]:bad})!==false || JSON.stringify(workouts)!==before || lastId!==id || dataRevision!==rev || localStorage.getItem(WKEY)!==raw) return false;
      }
    }
    return true;
  `));
  check("workout form rejects invalid counts without discarding the draft", await ev(`
    ui.sets=true; tab='progress'; series=null; editing=null; draft={name:'Count form',value:'10',unit:'kg',date:'',sets:'',reps:''}; render();
    const before=JSON.stringify(workouts), id=lastId, raw=localStorage.getItem(WKEY);
    for(const bad of ['1.5','-1','1e2','9007199254740992']) {
      for(const index of [0,1]) {
        const fields=document.querySelectorAll('.log .w-sm'), input=fields[index];
        input.value=bad; input.dispatchEvent(new Event('input')); el('wAdd').click();
        if(JSON.stringify(workouts)!==before || lastId!==id || localStorage.getItem(WKEY)!==raw || !input.isConnected || input.value!==bad) return false;
        input.value=''; input.dispatchEvent(new Event('input'));
      }
    }
    const fields=document.querySelectorAll('.log .w-sm');
    fields[0].value='3'; fields[0].dispatchEvent(new Event('input')); fields[1].value='5'; fields[1].dispatchEvent(new Event('input')); el('wAdd').click();
    return workouts.length===1 && workouts[0].sets===3 && workouts[0].reps===5;
  `));
  check("workout edit rejects invalid counts atomically and preserves the editor", await ev(`
    document.querySelector('.sess').click();
    const before=JSON.stringify(workouts), raw=localStorage.getItem(WKEY), rev=dataRevision;
    const name=document.querySelector('.sess-edit .w-name'); name.value='Changed name';
    const fields=document.querySelectorAll('.sess-edit .w-sm'), saveButton=[...document.querySelectorAll('.sess-edit button')].find(b=>b.textContent==='Save');
    for(const bad of ['1.5','-1','1e2','9007199254740992']) {
      for(const input of fields) {
        const previous=input.value; input.value=bad; saveButton.click();
        if(JSON.stringify(workouts)!==before || localStorage.getItem(WKEY)!==raw || dataRevision!==rev || !editing || !input.isConnected) return false;
        input.value=previous;
      }
    }
    fields[0].value=''; fields[1].value='0'; saveButton.click();
    return workouts[0].name==='Changed name' && !Object.hasOwn(workouts[0],'sets') && !Object.hasOwn(workouts[0],'reps') && !editing;
  `));
  check("accepted optional and safe integer workout counts round trip through backup validation", await ev(`
    const entry={name:'Count boundary',date:localISO(),value:10,unit:'kg'};
    if(!addWorkout({...entry,sets:'03',reps:String(Number.MAX_SAFE_INTEGER)})) return false;
    if(!addWorkout({...entry,sets:0,reps:''})) return false;
    const b=parseBackup(payload()), rows=b.workouts.slice(-2);
    return rows[0].sets===3 && rows[0].reps===Number.MAX_SAFE_INTEGER && !Object.hasOwn(rows[1],'sets') && !Object.hasOwn(rows[1],'reps');
  `));
  await ev(`localStorage.clear(); return 1`);
} catch (e) {
  check("harness", false, e.message);
} finally {
  check("no console errors or exceptions", errors.length === 0, errors.join(" | "));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  try { pipeWrite.end(); pipeRead.destroy(); } catch (e) {}
  chrome.kill();
  process.exitCode = failed ? 1 : 0;
}
