import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);

// 杩涘満娆℃暟锛氬厛鎸?deliveries 鏃ц〃缁熻锛屽啀鍙犲姞 projects/project_nodes 涓疄闄呯殑杩涘満鑺傜偣锛堟柊娴佺▼锛?const oldLine =  'const dlvByOwner = {}; R("people").forEach(r => { const k = r.owner_id == null ? "null" : String(r.owner_id); dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.deliv || 0); });';
if (!s.includes(oldLine)) { log("FAIL dlv line"); process.exit(1); }
s = s.replace(oldLine, `const dlvByOwner = {}; R("deliveries").forEach(r => { const k = r.owner_id == null ? "null" : String(r.owner_id); dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.deliv || 0); });
    // 鏂版祦绋嬬殑杩涘満璁板綍鎸傚湪浜や粯椤圭洰鐨勮妭鐐逛笂锛坘ind='install'锛夛紝涓庢棫 deliveries 琛ㄧ浉鍔狅紝閬垮厤"鍛樺伐杩涘満娆℃暟鍏ㄦ槸 0"
    for (const r of await all(env, \`SELECT p.owner_id, COUNT(*) n FROM project_nodes n JOIN projects p ON p.id=n.project_id
      WHERE n.kind='install' GROUP BY p.owner_id\`)) {
      const k = r.owner_id == null ? "null" : String(r.owner_id);
      dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.n || 0);
    }`);
fs.writeFileSync(F, s, "utf8");
log("deliv mapping: deliveries + project install nodes");

