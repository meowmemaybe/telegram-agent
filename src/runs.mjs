import { ctx } from "./state.mjs";
import { sendText, tg } from "./telegram.mjs";
import {
  handlePermissionAsked,
  handlePermissionReplied,
} from "./permissions.mjs";

export function createRun(chatId, sessionID) {
  let resolveRun;
  const promise = new Promise((resolve) => {
    resolveRun = resolve;
  });
  const blocks = new Map();
  let timer = null;
  let typingTimer = null;

  const recompute = () => {
    run.text = [...blocks.values()]
      .filter((t) => t && t.trim())
      .join("\n")
      .trim();
  };

  const detach = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (typingTimer) {
      clearInterval(typingTimer);
      typingTimer = null;
    }
    ctx.activeRuns.delete(sessionID);
    if (ctx.runByChat.get(chatId) === run) ctx.runByChat.delete(chatId);
  };

  const run = {
    chatId,
    sessionID,
    blocks,
    promise,
    startedAt: Date.now(),
    finished: false,
    text: "",
    onDelta(data) {
      const key = `${data.assistantMessageID}:${data.ordinal}`;
      blocks.set(key, (blocks.get(key) ?? "") + (data.delta ?? ""));
      recompute();
    },
    onTextEnded(data) {
      const key = `${data.assistantMessageID}:${data.ordinal}`;
      blocks.set(key, data.text ?? "");
      recompute();
    },
    setText(text) {
      blocks.clear();
      if (text) blocks.set("fallback", text);
      recompute();
    },
    abort() {
      if (run.finished) return;
      run.finished = true;
      detach();
      resolveRun({ aborted: true });
    },
    async finish(opts = {}) {
      if (run.finished) return;
      run.finished = true;
      detach();

      let finalText = run.text;
      const notes = [];
      if (opts.error) notes.push(`⚠️ ${opts.error}`);
      if (opts.timeout) notes.push("⏱ Timed out — stopped");
      else if (opts.interrupted) notes.push("⏹ Stopped");
      if (notes.length)
        finalText = finalText
          ? `${finalText}\n\n${notes.join("\n")}`
          : notes.join("\n");

      try {
        await sendText(chatId, finalText.trim() || "(no response)");
      } catch (e) {
        console.error(`send reply failed: ${e.message}`);
      }
      console.log(
        `chat ${chatId}: answered in ${((Date.now() - run.startedAt) / 1000).toFixed(1)}s`,
      );
      resolveRun({ text: finalText, error: opts.error || null });
    },
  };

  typingTimer = setInterval(() => {
    if (!run.finished)
      tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(
        () => {},
      );
  }, 4000);

  timer = setTimeout(async () => {
    if (run.finished) return;
    console.error(
      `chat ${chatId}: timeout after ${ctx.cfg.agentTimeoutMs}ms, interrupting`,
    );
    try {
      await ctx.api.interrupt(sessionID);
    } catch (e) {
      console.error(`interrupt failed: ${e.message}`);
    }
    await run.finish({ timeout: true });
  }, ctx.cfg.agentTimeoutMs);

  ctx.activeRuns.set(sessionID, run);
  ctx.runByChat.set(chatId, run);
  return run;
}

export function finishRun(run, opts) {
  if (!run || run.finished) return;
  run.finish(opts).catch((e) => console.error(`finish run failed: ${e.message}`));
}

export function handleEvent(evt) {
  const type = evt?.type;
  const data = evt?.data;
  if (!type || !data) return;

  if (type === "session.text.delta") {
    const run = ctx.activeRuns.get(data.sessionID);
    if (run && !run.finished) run.onDelta(data);
  } else if (type === "session.text.ended") {
    const run = ctx.activeRuns.get(data.sessionID);
    if (run && !run.finished) run.onTextEnded(data);
  } else if (
    type === "session.execution.succeeded" ||
    type === "session.idle"
  ) {
    const run = ctx.activeRuns.get(data.sessionID);
    finishRun(run);
  } else if (type === "session.execution.failed") {
    const run = ctx.activeRuns.get(data.sessionID);
    finishRun(run, { error: data.error?.message || "execution error" });
  } else if (type === "session.execution.interrupted") {
    const run = ctx.activeRuns.get(data.sessionID);
    finishRun(run, { interrupted: true });
  } else if (type === "permission.asked") {
    handlePermissionAsked(data).catch((e) =>
      console.error(`permission ask failed: ${e.message}`),
    );
  } else if (type === "permission.replied") {
    handlePermissionReplied(data).catch((e) =>
      console.error(`permission update failed: ${e.message}`),
    );
  }
}

export async function syncRunFromMessages(run) {
  if (run.finished) return;
  try {
    const res = await ctx.api.getMessages(run.sessionID);
    const msgs = Array.isArray(res?.data) ? res.data : [];
    const since = run.startedAt - 500;
    const textBlocks = [];
    let lastIdle = null;

    for (const m of msgs) {
      if (!m) continue;
      const created = m.time?.created ?? 0;
      if (m.type === "assistant") {
        if (created >= since) {
          for (const c of Array.isArray(m.content) ? m.content : []) {
            if (c?.type === "text" && c.text) textBlocks.push(c.text);
          }
        }
      } else if (m.type === "idle") {
        if (created >= since) lastIdle = m;
      }
    }

    const joined = textBlocks.join("\n").trim();
    if (joined && joined !== run.text) run.setText(joined);

    if (Date.now() - run.startedAt < 2000) return;
    let active = null;
    try {
      active = await ctx.api.getActive();
    } catch {}
    const running =
      active && Object.prototype.hasOwnProperty.call(active, run.sessionID);
    if (!running) {
      if (lastIdle?.outcome === "failed")
        await run.finish({
          error: lastIdle.error?.message || "execution error",
        });
      else if (lastIdle?.outcome === "interrupted")
        await run.finish({ interrupted: true });
      else await run.finish();
    }
  } catch (e) {
    console.error(`fallback sync failed: ${e.message}`);
  }
}

export function syncActiveRuns() {
  for (const run of [...ctx.activeRuns.values()]) {
    syncRunFromMessages(run).catch((e) =>
      console.error(`sync failed: ${e.message}`),
    );
  }
}
