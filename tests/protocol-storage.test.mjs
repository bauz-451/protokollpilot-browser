import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync, readdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import vm from "node:vm";

async function sourceModule(path) {
  const code = ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"), {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  return import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
}
const {protocolsApi} = await sourceModule("../worker/protocol-service.ts");
const {ProtocolWriter,berlinDate} = await sourceModule("../app/protocol-writer.ts");
function fixture(id="session-1") {
  return {id,date:"2026-09-08",committee:"Betriebsrat",company:"Firma",start:"06:00",end:"",location:"Raum",chair:"",recorder:"",guests:"",extraNotes:"",previousMinutesReference:"",status:"Entwurf",fixedMembers:0,absentFixed:0,substituteMembers:0,isSpecialSession:false,invitationSentOnTime:true,attachments:[],lateArrivals:[],dialoguePersons:[],previousMinutesVote:{yes:0,no:0,notPresent:0},agenda:[{id:"top-1",number:"1",title:"Begrüßung",description:"",notes:"",decision:""}]};
}
function environment() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(new URL("../drizzle/",import.meta.url)).filter(f=>f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL("../drizzle/"+file,import.meta.url),"utf8"));
  function prepare(sql,args=[]) {return {
    bind(...values){return prepare(sql,values);},
    async first(){return db.prepare(sql).get(...args) || null;},
    async all(){return {results:db.prepare(sql).all(...args)};},
    async run(){const result=db.prepare(sql).run(...args);return {meta:{changes:Number(result.changes)}};}
  };}
  const objects = new Map();
  const env={DB:{prepare,async batch(statements){db.exec("BEGIN");try{const results=[];for(const statement of statements)results.push(await statement.run());db.exec("COMMIT");return results;}catch(e){db.exec("ROLLBACK");throw e;}}},BUCKET:{fail:false,async list({prefix}){return {objects:[...objects.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false};},async delete(keys){if(this.fail)throw Error("R2 interrupted");for(const key of Array.isArray(keys)?keys:[keys])objects.delete(key);}}};
  return {env,db,objects};
}
async function call(env,method="GET",body,query="",email="Owner@example.test") {
  return protocolsApi(new Request("https://test/api/protocols"+query,{method,headers:{"content-type":"application/json",...(email?{"oai-authenticated-user-email":email}:{})},...(body?{body:JSON.stringify(body)}:{})}),env);
}
const write=(session,revision=0,extra={})=>({id:session.id,session,revision,writeId:crypto.randomUUID(),...extra});

test("deleted protocol and recovery cannot be resurrected by stale tabs or explicit recreation",async()=>{
  const {env,db}=environment(); const session=fixture();
  assert.equal((await call(env,"POST",write(session,0,{create:true,recovery:true}))).status,200);
  assert.equal((await call(env,"DELETE",undefined,"?id=session-1&purge=1")).status,200);
  for(const create of [false,true])assert.equal((await call(env,"POST",write(session,1,{create}))).status,410);
  assert.equal(db.prepare("SELECT count(*) AS n FROM protocol_recoveries").get().n,0);
  assert.equal((await call(env,"GET",undefined,"?id=session-1")).status,404);
});
test("revision check preserves completed session and lost-response retry is idempotent",async()=>{
  const {env}=environment();const draft=fixture();const initial=write(draft,0,{create:true});
  assert.equal((await call(env,"POST",initial)).status,200);
  assert.equal((await call(env,"POST",initial)).status,200);
  const finished=write({...draft,status:"Abgeschlossen"},1);
  assert.equal((await call(env,"POST",finished)).status,200);
  assert.equal((await call(env,"POST",write(draft,1))).status,409);
  const data=await (await call(env,"GET",undefined,"?id=session-1")).json();
  assert.equal(data.protocol.session.status,"Abgeschlossen");assert.equal(data.protocol.revision,2);
});
test("trash retains content, attachments and recovery; explicit restore invalidates stale saves",async()=>{
  const {env,db,objects}=environment();const session=fixture();
  session.status="Abgeschlossen";session.agenda[0].notes="Gesicherter Inhalt";
  session.attachments=[{id:"file-1",name:"Anlage.txt",type:"text/plain",size:1,url:"/api/attachments?sessionId=session-1"}];
  objects.set("attachment",true);
  const original=write(session,0,{create:true,recovery:true});
  await call(env,"POST",original);
  assert.equal((await call(env,"DELETE",undefined,"?id=session-1")).status,200);
  assert.equal((await (await call(env)).json()).total,0);
  assert.equal((await (await call(env,"GET",undefined,"?trash=1")).json()).total,1);
  assert.equal((await (await call(env,"GET",undefined,"?trash=1","other@example.test")).json()).total,0);
  assert.equal((await call(env,"GET",undefined,"?id=session-1")).status,404);
  assert.equal(db.prepare("SELECT count(*) AS n FROM protocol_recoveries").get().n,1);
  assert.equal(objects.size,1);
  assert.equal((await call(env,"POST",original)).status,410);
  assert.equal((await call(env,"POST",{action:"restore",id:session.id},"","other@example.test")).status,404);
  assert.equal((await call(env,"POST",{action:"restore",id:session.id})).status,200);
  const restored=await (await call(env,"GET",undefined,"?id=session-1")).json();
  assert.deepEqual(restored.protocol.session,session);assert.equal(restored.protocol.revision,2);
  assert.equal((await call(env,"POST",write({...session,status:"Entwurf"},1))).status,409);
  assert.equal((await call(env,"POST",original)).status,409);
  assert.equal((await (await call(env,"GET",undefined,"?trash=1")).json()).total,0);
  await call(env,"DELETE",undefined,"?id=session-1");
  await call(env,"DELETE",undefined,"?id=session-1&purge=1");
  assert.equal((await call(env,"POST",{action:"restore",id:session.id})).status,404);
});
test("failed attachment cleanup remains retryable with case-normalized owner prefix",async()=>{
  const {env,db,objects}=environment();await call(env,"POST",write(fixture(),0,{create:true}));
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("owner@example.test"))).toString("hex");
  objects.set("attachments/"+hash+"/session-1/top-1/file-1",true);env.BUCKET.fail=true;
  assert.equal((await call(env,"DELETE",undefined,"?id=session-1&purge=1")).status,202);
  assert.equal(db.prepare("SELECT cleanup_pending AS n FROM protocol_deletions").get().n,1);
  assert.equal((await (await call(env)).json()).pendingDeletions.length,1);
  env.BUCKET.fail=false;assert.equal((await call(env,"DELETE",undefined,"?id=session-1&purge=1")).status,200);
  assert.equal(objects.size,0);assert.equal(db.prepare("SELECT cleanup_pending AS n FROM protocol_deletions").get().n,0);
});
test("archive pages beyond 200, filters, ownership and invalid requests",async()=>{
  const {env,db}=environment();
  const insert=db.prepare("INSERT INTO protocols(id,owner_email,session_date,committee,status,payload) VALUES(?,?,?,?,?,?)");
  for(let i=0;i<225;i++)insert.run("session-"+i,"Owner@example.test",i===224?"2026-09-09":"2026-09-08","Betriebsrat","Entwurf",JSON.stringify(fixture("session-"+i)));
  const page=await (await call(env,"GET",undefined,"?page=5")).json();assert.equal(page.total,225);assert.equal(page.protocols.length,25);
  const filtered=await (await call(env,"GET",undefined,"?from=2026-09-09&q=Betriebsrat")).json();assert.equal(filtered.total,1);
  assert.equal((await call(env,"GET",undefined,"?from=2026-02-31")).status,400);
  assert.equal((await call(env,"GET",undefined,"?id=session-1","other@example.test")).status,404);
  assert.equal((await call(env,"DELETE",undefined,"?id=session-1","other@example.test")).status,404);
  assert.equal((await call(env,"GET",undefined,"","")).status,401);
  for(const session of [{...fixture(),agenda:[]},{...fixture(),date:"2026-02-31"},{...fixture(),fixedMembers:-1},{...fixture(),start:"25:00"}])assert.equal((await call(env,"POST",write(session))).status,400);
  assert.equal((await call(env,"POST",{id:"session-1",session:fixture()})).status,428);
});
test("client serializes saves, retries uncertain writes and blocks conflicting tabs",async()=>{
  const {env}=environment();const original=globalThis.fetch;
  let loseResponse=true; const revisions=[];
  globalThis.fetch=async(_url,init)=>{
    const body=JSON.parse(init.body); revisions.push(body.revision);
    const response=await call(env,"POST",body);
    if(loseResponse){loseResponse=false;throw Error("response lost");}
    return response;
  };
  try{
    const writer=new ProtocolWriter();const session=fixture();
    await assert.rejects(writer.save(session,{create:true}));
    await writer.save(session,{create:true});assert.equal(writer.revisions.get(session.id),1);
    await Promise.all([writer.save({...session,extraNotes:"first"}),writer.save({...session,extraNotes:"second"})]);
    const latest=await (await call(env,"GET",undefined,"?id=session-1")).json();assert.equal(latest.protocol.session.extraNotes,"second");assert.deepEqual(revisions,[0,0,1,2]);
    const stale=new ProtocolWriter();stale.revisions.set(session.id,1);await assert.rejects(stale.save(session));assert.equal(stale.blocked.has(session.id),true);
    await assert.rejects(stale.save(session));
  }finally{globalThis.fetch=original;}
});
test("German calendar date handles midnight and winter offset",()=>{
  assert.equal(berlinDate(new Date("2026-09-08T22:30:00Z")),"2026-09-09");
  assert.equal(berlinDate(new Date("2026-01-01T23:30:00Z")),"2026-01-02");
  assert.equal(berlinDate(new Date("2026-01-01T22:30:00Z")),"2026-01-01");
});

function pageFunctions(names, globals) {
  const source=ts.createSourceFile("page.tsx",readFileSync(new URL("../app/page.tsx",import.meta.url),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const found=[];
  function visit(node){if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))found.push(node.getText(source));ts.forEachChild(node,visit);}
  visit(source);assert.equal(found.length,names.length);
  const context=vm.createContext({uploadTaskRef:{current:null},...globals});
  vm.runInContext(ts.transpileModule(found.join("\n"),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  return context;
}
test("home and archive transitions wait for dirty edits; failed save keeps current view",async()=>{
  const states=[];let resolveSave;
  const globals={writer:{queue:Promise.resolve(),blocked:new Set()},sessionReady:true,autoSaveDirtyRef:{current:true},latestSessionRef:{current:fixture()},transitionRef:{current:false},setTransitionBusy:()=>{},setPendingImport:()=>{},setAppMode:mode=>states.push(mode),setTab:tab=>states.push(tab),loadArchives:()=>{},saveProtocol:()=>new Promise(resolve=>{resolveSave=resolve;})};
  const context=pageFunctions(["flushSession","navigate"],globals);
  const moving=context.navigate("home");await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(states,[]);
  resolveSave(false);await moving;assert.deepEqual(states,[]);
  const retry=context.navigate("home");await new Promise(resolve=>setImmediate(resolve));resolveSave(true);await retry;assert.deepEqual(states,["home"]);
  globals.autoSaveDirtyRef.current=false;await context.navigate("archiv");assert.deepEqual(states,["home","workspace","archiv"]);
});
test("agenda replacement requires confirmation and a successful backup; append preserves notes",async()=>{
  const current=fixture();current.agenda[0].notes="Wichtige Notiz";
  const imported={...current.agenda[0],id:"top-2",notes:"",title:"Import"};
  const calls=[];let accepted=false;
  const globals={pendingImport:{id:current.id,agenda:[imported]},transitionRef:{current:false},latestSessionRef:{current},autoSaveDirtyRef:{current:false},window:{confirm:()=>accepted},setTransitionBusy:()=>{},setSession:()=>{},setActive:()=>{},setPendingImport:()=>{},setNotice:()=>{},persist:async(value,options)=>{calls.push({value,options});}};
  const context=pageFunctions(["applyAgendaImport"],globals);
  await context.applyAgendaImport(true);assert.equal(calls.length,0);
  await context.applyAgendaImport(false);assert.equal(calls[0].options.recovery,true);assert.equal(calls[0].value.agenda[0].notes,"Wichtige Notiz");assert.equal(calls[1].value.agenda.length,2);assert.equal(calls[1].value.agenda[0].notes,"Wichtige Notiz");
  calls.length=0;accepted=true;globals.latestSessionRef.current=current;
  await context.applyAgendaImport(true);assert.equal(calls[0].options.recovery,true);assert.equal(calls[1].value.agenda.length,1);assert.equal(calls[1].value.agenda[0].title,"Import");
});

test("session transitions wait for uploads and save the attachment before leaving",async()=>{
  let finishUpload;let session=fixture();const events=[];
  const globals={session,uploadingAttachment:false,uploadTaskRef:{current:null},transitionRef:{current:false},latestSessionRef:{current:session},autoSaveDirtyRef:{current:false},writer:{queue:Promise.resolve(),blocked:new Set()},sessionReady:true,setUploadingAttachment:()=>{},setNotice:()=>{},setTransitionBusy:()=>{},setPendingImport:()=>{},setAppMode:()=>events.push("left"),setTab:()=>{},loadArchives:()=>{},setSession:update=>{session=update(session);},saveProtocol:async value=>{events.push(value.attachments.length);return true;},fetch:()=>new Promise(resolve=>{finishUpload=()=>resolve({ok:true,json:async()=>({attachment:{id:"file-1",url:"/api/attachments?id=file-1",name:"Test.txt",type:"text/plain",size:4}})});})};
  const context=pageFunctions(["uploadAttachments","uploadAttachmentsImpl","flushSession","navigate"],globals);
  const uploading=context.uploadAttachments([{name:"Test.txt",type:"text/plain",size:4}]);
  const leaving=context.navigate("home");await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(events,[]);
  finishUpload();await uploading;await leaving;assert.deepEqual(events,[1,"left"]);assert.equal(session.attachments.length,1);
});
test("late upload never attaches to a different session",async()=>{
  let finishUpload;const original=fixture();let shown=original;let cleaned=false;
  const globals={session:original,uploadingAttachment:false,uploadTaskRef:{current:null},transitionRef:{current:false},latestSessionRef:{current:original},autoSaveDirtyRef:{current:false},writer:{blocked:new Set()},setUploadingAttachment:()=>{},setNotice:()=>{},setSession:update=>{shown=update(shown);},fetch:(_url,options)=>options.method==="DELETE"?(cleaned=true,Promise.resolve({ok:true})):new Promise(resolve=>{finishUpload=()=>resolve({ok:true,json:async()=>({attachment:{id:"file-1",url:"/api/attachments?id=file-1"}})});})};
  const context=pageFunctions(["uploadAttachments","uploadAttachmentsImpl"],globals);
  const uploading=context.uploadAttachments([{name:"Test.txt",type:"text/plain",size:4}]);
  shown=fixture("session-2");globals.latestSessionRef.current=shown;
  finishUpload();await uploading;assert.equal(shown.attachments.length,0);assert.equal(cleaned,true);
});

test("conversation topics survive saving, reopening and reassignment with legacy entries", async () => {
  const {env} = environment();
  const session = fixture();
  session.agenda[0].dialogueTopic = "Dienstplanung";
  session.agenda[0].dialogue = [
    {id:"talk-1",speaker:"Mitglied A",kind:"Frage",text:"Wie planen wir?",topic:"Dienstplanung"},
    {id:"talk-2",speaker:"Mitglied B",kind:"Antwort",text:"Gemeinsam.",topic:"Dienstplanung"},
    {id:"talk-3",speaker:"Mitglied A",kind:"Wortbeitrag",text:"Alter Beitrag ohne Thema"},
  ];
  assert.equal((await call(env,"POST",write(session,0,{create:true}))).status,200);
  const reopened = (await (await call(env,"GET",undefined,"?id=session-1")).json()).protocol.session;
  assert.deepEqual(reopened.agenda,session.agenda);
  reopened.agenda[0].dialogue[2].topic = "Sonstiges";
  assert.equal((await call(env,"POST",write(reopened,1))).status,200);
  const updated = (await (await call(env,"GET",undefined,"?id=session-1")).json()).protocol.session;
  assert.equal(updated.agenda[0].dialogue[2].topic,"Sonstiges");
  assert.equal(updated.agenda[0].dialogue[0].topic,"Dienstplanung");
});
