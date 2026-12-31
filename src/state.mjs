import fs from "node:fs";
import { STATE_PATH } from "./paths.mjs";

export const ctx = {
  cfg: null,
  state: null,
  api: null,
  sseConnected: false,
  activeRuns: new Map(),
  runByChat: new Map(),
  chatQueues: new Map(),
};

export function loadState() {
  if (fs.existsSync(STATE_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    } catch (e) {
      console.error(`Could not parse ${STATE_PATH}, starting fresh: ${e.message}`);
    }
  }
  return { offset: 0, sessions: {} };
}

export function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(ctx.state, null, 2), {
      mode: 0o600,
    });
  } catch (e) {
    console.error(`Could not write ${STATE_PATH}: ${e.message}`);
  }
}
