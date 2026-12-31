import fs from "node:fs";
import { CONFIG_PATH, DIR } from "./paths.mjs";

export function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(`Config not found: ${CONFIG_PATH}`);
    process.exit(1);
  }
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_PATH, "utf8");
  } catch (e) {
    console.error(`Cannot read ${CONFIG_PATH}: ${e.message}`);
    process.exit(1);
  }

  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    console.error(`Invalid JSON in ${CONFIG_PATH}: ${e.message}`);
    process.exit(1);
  }

  if (!cfg.telegramBotToken || !String(cfg.telegramBotToken).includes(":")) {
    console.error(
      "config.json is missing a valid `telegramBotToken` (get it from @BotFather).",
    );
    process.exit(1);
  }

  const ids = Array.isArray(cfg.allowedUserIds)
    ? cfg.allowedUserIds
    : cfg.allowedUserId
      ? [cfg.allowedUserId]
      : [];
  if (ids.length === 0) {
    console.error(
      "config.json is missing `allowedUserIds` — add your numeric Telegram user id.",
    );
    process.exit(1);
  }

  return {
    telegramBotToken: String(cfg.telegramBotToken).trim(),
    allowedUserIds: ids.map(Number),
    model: cfg.model ?? null,
    agent: cfg.agent ?? null,
    autoApprove: cfg.autoApprove !== false,
    archived: cfg.archived === true,
    workdir: cfg.workdir || DIR,
    agentTimeoutMs: cfg.agentTimeoutMs ?? 300000,
    pollingTimeout: cfg.pollingTimeout ?? 30,
    pollErrorBackoffMs: cfg.pollErrorBackoffMs ?? 5000,
    proxy: cfg.proxy || null,
  };
}
