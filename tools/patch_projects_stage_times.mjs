import fs from "node:fs";
const F = "src/projects.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);

const anchor = "    const stageChecklist = checklistFor(pr.stage); const nextStage = wf.stages[idxOf(wf, pr.stage) + 1] || null;\n";
if (!s.includes(anchor)) { log("MISSING detail anchor"); process.exit(1); }

const block = `    // 各阶段起止：按阶段节点（推进/更正）推算每段开始、离开时间；最后一段为当前进行中
    const ascNodes = (nodes.results || []).slice().reverse();
    let curKey = wf.stages[0]?.key, curStart = pr.created_at, curActor = null;
    const stageTimes = [];
    for (const n of ascNodes) {
      if ((n.kind === "stage" || n.kind === "correct") && n.to_stage) {
        if (curKey) stageTimes.push({ stage_key: curKey, started_at: curStart, ended_at: n.created_at, actor_name: curActor });
        curKey = n.to_stage; curStart = n.created_at; curActor = n.actor_name || null;
      }
    }
    if (curKey) stageTimes.push({ stage_key: curKey, started_at: curStart, ended_at: null, actor_name: curActor });
    for (const st of stageTimes) st.stage_name = stageName(wf, st.stage_key);

`;
s = s.replace(anchor, block + anchor);

const ret = "require_handover: stageChecklist.length > 0 && !!nextStage,\n";
if (!s.includes(ret)) { log("MISSING return anchor"); process.exit(1); }
s = s.replace(ret, ret + "      stage_times: stageTimes,\n");

if (!s.includes("stage_times: stageTimes")) { log("FAIL stage_times not in return"); process.exit(1); }
fs.writeFileSync(F, s, "utf8");
log("stage_times ok");
