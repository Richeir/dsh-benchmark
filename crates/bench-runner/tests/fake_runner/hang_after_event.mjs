// Fake runner that stays alive after one event so the supervisor can cancel
// it. argv[2] is the artifact directory.
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
fs.appendFileSync(path.join(dir, "events.ndjson"), `${JSON.stringify({ kind: "run_start" })}\n`);
setTimeout(() => process.exit(0), 120_000);
