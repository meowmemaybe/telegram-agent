import { ctx, saveState } from "./state.mjs";
import { sendText } from "./telegram.mjs";
import { enqueuePrompt } from "./sessions.mjs";
import { finishRun } from "./runs.mjs";
import { handleCallback } from "./permissions.mjs";

const HELP_TEXT = [
  "🤖 telegram-agent — a bridge between Telegram and OpenCode.",
  "",
  "Just send a message and I'll reply.",
  "Commands:",
  "/new — start a new conversation (reset context)",
  "/stop — stop the current answer",
  "/status — show session id, model and state",
].join("\n");

export async function handleText(chatId, userId, text) {
  const cmd = text.split(/\s+/)[0].toLowerCase();

  switch (cmd) {
    case "/start":
      await sendText(chatId, HELP_TEXT);
      return;

    case "/new":
    case "/reset": {
      if (ctx.runByChat.has(chatId)) {
        await sendText(chatId, "An answer is in progress — run /stop first.");
        return;
      }
      ctx.state.sessions = ctx.state.sessions || {};
      delete ctx.state.sessions[String(chatId)];
      saveState();
      await sendText(chatId, "🆕 New conversation. Context reset.");
      return;
    }

    case "/stop": {
      const run = ctx.runByChat.get(chatId);
      if (!run || run.finished) {
        await sendText(chatId, "Nothing to stop.");
        return;
      }
      await sendText(chatId, "⏹ Stopping…");
      try {
        await ctx.api.interrupt(run.sessionID);
      } catch (e) {
        console.error(`interrupt failed: ${e.message}`);
      }
      setTimeout(() => {
        if (!run.finished) finishRun(run, { interrupted: true });
      }, 5000);
      return;
    }

    case "/status": {
      const s = (ctx.state.sessions && ctx.state.sessions[String(chatId)]) || {};
      const sessionID = s.sessionID || "(no active session)";
      const model = s.model || ctx.cfg.model || "(OpenCode default)";
      await sendText(
        chatId,
        `session: ${sessionID}\nmodel: ${model}\nauto-approve: ${ctx.cfg.autoApprove}\nsse: ${ctx.sseConnected ? "connected" : "reconnecting"}`,
      );
      return;
    }
  }

  enqueuePrompt(chatId, text);
}

export async function handleUpdate(u) {
  if (u.callback_query) {
    await handleCallback(u.callback_query);
    return;
  }

  const msg = u.message;
  if (!msg) return;
  if (msg.from?.is_bot) return;

  const userId = msg.from?.id;
  const chatId = msg.chat?.id;
  if (!userId || !chatId) return;

  if (!ctx.cfg.allowedUserIds.includes(userId)) {
    console.log(
      `ignoring message from non-allowed user id=${userId} (@${msg.from?.username ?? "?"})`,
    );
    return;
  }

  const chatType = msg.chat?.type;
  if (chatType !== "private") {
    console.log(`ignoring message in ${chatType} chat ${chatId}`);
    return;
  }

  const text = (msg.text ?? "").trim();
  if (!text) {
    console.log(
      `chat ${chatId}: ignoring non-text message (type=${
        Object.keys(msg)
          .filter((k) =>
            /^(photo|document|video|audio|voice|sticker|animation|location|contact)$/.test(
              k,
            ),
          )
          .join(",") || "unknown"
      })`,
    );
    return;
  }

  await handleText(chatId, userId, text);
}
