import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"kf-sec-"));
spawnSync("node",["init/init.js","--mode","seed"],{cwd:process.cwd(),env:{...process.env,DATA_DIR:tmp},stdio:"ignore"});
const acc = fs.readFileSync(path.join(tmp,"初始账号.txt"),"utf8");
const pw = u => acc.split("\n").find(l=>l.startsWith(u+"\t"))?.split("\t")[1];
// 造一个"店长级但被授予 user.manage+role.manage"的账号来模拟风险用户
{ const db=new DatabaseSync(path.join(tmp,"crm.db")); const b64=b=>b.toString("base64"); const salt=crypto.randomBytes(16);
  const P="evilpass1";
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(60,'evil','越权者','manager',?,?,0,1,datetime('now'))").run(b64(crypto.pbkdf2Sync(P,salt,100000,32,'sha256')),b64(salt));
  db.prepare("INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({manager:{...JSON.parse('{}'),"user.manage":1,"role.manage":1,"cust.view_all":1}}));
  db.close(); }
const PORT=18793,B=`http://127.0.0.1:${PORT}`;
const srv=spawn("node",["server.js"],{cwd:process.cwd(),env:{...process.env,DATA_DIR:tmp,BACKUP_DIR:path.join(tmp,"bk"),PORT:String(PORT),INIT_MODE:"seed"},stdio:["ignore","ignore","pipe"]});
for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,300));try{if((await fetch(B+"/api/health")).ok)break}catch{}}
let cookie="";
const call=async(m,p,b)=>{const r=await fetch(B+p,{method:m,headers:{"content-type":"application/json",cookie},body:b===undefined?undefined:JSON.stringify(b)});const sc=r.headers.getSetCookie?.();if(sc?.length)cookie=sc[0].split(";")[0];let j=null;try{j=await r.json()}catch{};return[r.status,j]};
const login=async(u,p)=>{cookie="";return (await call("POST","/api/login",{username:u,password:p}))[0]===200};
let pass=0,fail=0; const chk=(n,c,d="")=>{ if(c){pass++;console.log("PASS "+n)} else {fail++;console.log("FAIL "+n+" "+(d||""))} };

await login("evil","evilpass1");
let [s,j]=await call("POST","/api/users",{username:"pwn_owner",name:"偷老板",role:"owner",password:"123456"});
chk("越权者不能建 owner 账号", s===403, `got ${s} ${j?.error||""}`);
[s,j]=await call("POST","/api/users",{username:"pwn_admin",name:"偷管理员",role:"admin",password:"123456"});
chk("越权者不能建 admin 账号", s===403, `got ${s}`);
[s,j]=await call("POST","/api/users",{username:"ok_sales",name:"正常销售",role:"sales",password:"123456"});
chk("越权者能建低于自己的 sales", s===200, `got ${s} ${j?.error||""}`);
[s,j]=await call("POST","/api/roles",{name:"偷全权",perms:["cust.view_all","user.manage","cust.del","role.manage"]});
chk("越权者不能新建含自己没权限的角色", s===403, `got ${s} ${j?.error||""}`);

const roles=await call("GET","/api/roles"); 
const evilRole=roles[1].rows.find(r=>r.key==="manager");
[s,j]=await call("PATCH","/api/roles/manager",{perms:["cust.view_all","user.manage","cust.del"]});
chk("越权者不能给自己角色加 自己没的 cust.del", s===403, `got ${s} ${j?.error||""}`);

let [bs]=await call("GET","/api/backups"); chk("越权者/店长 看不到备份", bs===403);
await login("laoban",pw("laoban"));
[s,j]=await call("POST","/api/users",{username:"pwn2",name:"老板建老板",role:"owner",password:"123456"});
chk("老板也不能再建 owner(同级)", s===403, `got ${s}`);
[s,j]=await call("POST","/api/users",{username:"boss_sales",name:"老板建销售",role:"sales",password:"123456"});
chk("老板能建 sales", s===200, `got ${s} ${j?.error||""}`);
[s,j]=await call("POST","/api/users",{username:"boss_dup",name:"重复",role:"sales",password:"123456"});  // 先建
[s,j]=await call("POST","/api/users",{username:"boss_sales",name:"重复账号",role:"sales",password:"123456"});
chk("重复账号被明确拒绝", s===400 && /已存在/.test(j?.error||""), `got ${s} ${j?.error||""}`);
[bs]=await call("GET","/api/backups"); chk("老板看不到备份 403", bs===403, `got ${bs}`);
const [ws]=await call("POST","/api/wipe",{confirm:"清空"}); chk("老板不能清空 403", ws===403, `got ${ws}`);

await login("admin",pw("admin"));
const [ab]=await call("GET","/api/backups"); chk("系统管理员能看备份", ab===200, `got ${ab}`);

srv.kill(); await new Promise(r=>srv.once("exit",r));
console.log(`\n== ${pass} passed, ${fail} failed ==`);
process.exit(fail?1:0);
