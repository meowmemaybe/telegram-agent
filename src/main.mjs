#!/usr/bin/env node

import { OpenCodeApi } from "./opencode.mjs";
import { loadConfig } from "./config.mjs";
import { ctx, loadState, saveState } from "./state.mjs";
import { initTelegram, sleep, tg } from "./telegram.mjs";
import { handleEvent, syncActiveRuns } from "./runs.mjs";
import { handleUpdate } from "./handlers.mjs";

async function main() {
  ctx.cfg = loadConfig();
  initTelegram(ctx.cfg);
  ctx.state = loadState();

  ctx.api = new OpenCodeApi({ log: console.log, logError: console.error });
  try {
    const info = await ctx.api.ready();
    console.log(
      `OpenCode API ready at ${info.url}${info.version ? ` (v${info.version})` : ""}`,
    );
  } catch (e) {
    console.error(`OpenCode API not ready yet: ${e.message}`);
  }

  ctx.api.subscribe(handleEvent, {
    onConnect: () => {
      const wasConnected = ctx.sseConnected;
      ctx.sseConnected = true;
      if (!wasConnected) console.log("OpenCode event stream connected");
      syncActiveRuns();
    },
    onDisconnect: (why) => {
      if (ctx.sseConnected) console.log(`OpenCode event stream disconnected: ${why}`);
      ctx.sseConnected = false;
    },
  });

  const fallbackTimer = setInterval(() => {
    if (ctx.sseConnected || ctx.activeRuns.size === 0) return;
    syncActiveRuns();
  }, 2000);
  fallbackTimer.unref?.();

  const me = await tg("getMe");
  console.log(
    `bot @${me.username} online. allowlist=[${ctx.cfg.allowedUserIds.join(", ")}] model=${ctx.cfg.model ?? "default"} agent=${ctx.cfg.agent ?? "default"}`,
  );
  console.log(`workdir=${ctx.cfg.workdir}`);

  let offset = ctx.state.offset || 0;

  while (true) {
    try {
      const updates = await tg("getUpdates", {
        offset,
        timeout: ctx.cfg.pollingTimeout,
        allowed_updates: ["message", "callback_query"],
      });
      for (const u of updates) {
        offset = u.update_id + 1;
        ctx.state.offset = offset;
        saveState();
        handleUpdate(u).catch((e) =>
          console.error(`handleUpdate failed: ${e.message}`),
        );
      }
    } catch (e) {
      console.error(`polling error: ${e.message}`);
      await sleep(ctx.cfg.pollErrorBackoffMs);
    }
  }
}

process.on("SIGINT", () => {
  console.log("received SIGINT, shutting down");
  ctx.api?.stop();
  process.exit(0);
});
process.on("SIGTERM", () => {
  console.log("received SIGTERM, shutting down");
  ctx.api?.stop();
  process.exit(0);
});

main().catch((e) => {
  console.error(`fatal: ${e.message}`);
  process.exit(1);
});
