// server/index/sdk-worker.mjs
import { parentPort } from "node:worker_threads";
import { getSessionInfo, listSessions, renameSession } from "./agent-sdk.cjs";
var ops = { listSessions, getSessionInfo, renameSession };
parentPort.on("message", async ({ id, op, args }) => {
  try {
    parentPort.postMessage({ id, ok: true, value: await ops[op](...args) });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
