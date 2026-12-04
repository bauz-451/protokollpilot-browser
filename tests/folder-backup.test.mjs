import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source=ts.createSourceFile("backup.tsx",readFileSync(new URL("../app/folder-backup.tsx",import.meta.url),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const functions=source.statements.filter(node=>ts.isFunctionDeclaration(node)&&["buildFolderBackup","writeFolderBackup"].includes(node.name.text)).map(node=>node.getText(source).replace(/^export /,"")).join("\n");
const context=vm.createContext({crypto,Date,JSON,Uint8Array});
vm.runInContext(ts.transpileModule(functions,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);

test("backup freezes current protocol and embeds session and agenda attachments once",async()=>{
  const attachment={id:"file-1",url:"/api/attachments?id=1",name:"Anlage.txt",type:"text/plain",size:4};
  const session={id:"session-1",date:"2026-09-08",notes:"Original",attachments:[attachment],agenda:[{attachments:[attachment]}]};
  let reads=0;let release;
  const pending=context.buildFolderBackup(session,async()=>{reads++;await new Promise(resolve=>{release=resolve;});return "VGVzdA==";});
  session.notes="Spätere Änderung";release();
  const backup=JSON.parse(await pending);
  assert.equal(backup.session.notes,"Original");
  assert.equal(backup.files[attachment.url].data,"VGVzdA==");
  assert.equal(backup.format,"protokollpilot-backup");
  assert.equal(reads,1);
});
test("each backup gets its own file and successful writes close the stream",async()=>{
  const writes=[];let closed=0;const names=[];
  const directory={async getFileHandle(name){names.push(name);return {async createWritable(){return {async write(data){writes.push(data);},async close(){closed++;},async abort(){throw Error("should not abort");}};}};}};
  await context.writeFolderBackup(directory,{date:"2026-09-08"},"first");
  await context.writeFolderBackup(directory,{date:"2026-09-08"},"second");
  assert.notEqual(names[0],names[1]);assert.deepEqual(writes,["first","second"]);assert.equal(closed,2);
});
test("write errors abort the stream and report failure; missing attachments never yield a complete backup",async()=>{
  let aborted=false;
  const directory={async getFileHandle(){return {async createWritable(){return {async write(){throw Error("disk full");},async close(){throw Error("should not close");},async abort(){aborted=true;}};}};}};
  await assert.rejects(context.writeFolderBackup(directory,{date:"2026-09-08"},"data"),/disk full/);
  assert.equal(aborted,true);
  await assert.rejects(context.buildFolderBackup({attachments:[{url:"missing"}],agenda:[]},async()=>{throw Error("missing attachment");}),/missing attachment/);
});
