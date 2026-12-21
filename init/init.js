import path from "node:path";
import { fileURLToPath } from "node:url";
import { D1Database } from "../adapter/db.js";
import { ensureDatabase } from "../adapter/init.js";

const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv.includes("--mode") ? process.argv[process.argv.indexOf("--mode") + 1] : "clean";
const dataDir = process.env.DATA_DIR || path.join(baseDir, "data");
const db = new D1Database(path.join(dataDir, "crm.db"));

ensureDatabase(db, { mode, baseDir });
console.log(`[init] mode=${mode} db=${db.file}`);
console.log(`[init] users=${db.count("users")} customers=${db.count("customers")} quotes=${db.count("quotes")}`);
db.close();
