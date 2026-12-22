// Fake stand-in for tools/spikes/stop.ts: records that the supervisor ran the
// stop fallback. Reads DSH_RUNS_DIR like the real script does.
import fs from "node:fs";
import path from "node:path";

const runs = process.env.DSH_RUNS_DIR;
if (!runs) {
  console.error("fake stop: DSH_RUNS_DIR is not set");
  process.exit(1);
}
fs.mkdirSync(path.join(runs, "desktop"), { recursive: true });
fs.writeFileSync(path.join(runs, "desktop", "stop.json"), JSON.stringify({ stoppedAt: new Date().toISOString() }));
