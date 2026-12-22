// Fake runner for the supervisor tests: emits events incrementally, including
// a half-written line that must only be delivered once its newline lands, then
// exits successfully. The supervisor passes the artifact directory as argv[2].
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const events = path.join(dir, "events.ndjson");

fs.appendFileSync(events, `${JSON.stringify({ kind: "run_start" })}\n`);
fs.appendFileSync(events, `${JSON.stringify({ kind: "task_start" })}\n`);
fs.appendFileSync(events, '{"kind":"partial"');
await sleep(600);
fs.appendFileSync(events, `}\n`);
fs.appendFileSync(events, `${JSON.stringify({ kind: "run_end" })}\n`);
console.log("fake runner finished");
