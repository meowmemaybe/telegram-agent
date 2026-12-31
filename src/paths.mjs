import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DIR =
  process.env.TELEGRAM_AGENT_DIR || path.join(os.homedir(), ".telegram-agent");
export const CONFIG_PATH = path.join(DIR, "config.json");
export const STATE_PATH = path.join(DIR, "state.json");

try {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
} catch {}
