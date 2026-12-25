import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("an empty term list is asked for again before the job fails", () => {
  const mock = `let n = 0; globalThis.fetch = async () => Response.json({ data: { data: n++ ? [{ strm: "9992", classSearch: "Y" }] : [] } });`;
  const run = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(mock)}`, "scripts/check-new-term.mjs"],
    { cwd: root, encoding: "utf8", env: { ...process.env, TERM_RETRY_SECONDS: "0,0" } });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /new=true\s+terms=9992/);
});
