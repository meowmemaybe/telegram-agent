import { parseModel } from "./opencode.mjs";
import { ctx, saveState } from "./state.mjs";
import { sendText, tg } from "./telegram.mjs";
import { createRun } from "./runs.mjs";

export async function ensureSession(chatId) {
  ctx.state.sessions = ctx.state.sessions || {};
  const key = String(chatId);
  const entry = ctx.state.sessions[key];
  const wantModel = ctx.cfg.model || null;

  if (entry?.sessionID) {
    if (wantModel && entry.model !== wantModel) {
      const ref = parseModel(wantModel);
      if (ref) {
        try {
          await ctx.api.switchModel(entry.sessionID, ref);
          entry.model = wantModel;
          saveState();
        } catch (e) {
          console.error(`switchModel failed: ${e.message}`);
        }
      }
    }
    return entry.sessionID;
  }

  const ref = parseModel(wantModel);
  const session = await ctx.api.createSession({
    directory: ctx.cfg.workdir,
    title: "Telegram",
    model: ref || undefined,
    agent: ctx.cfg.agent || undefined,
  });
  const sessionID = session?.id;
  if (!sessionID) throw new Error("OpenCode did not return a session id");

  if (ctx.cfg.archived) {
    try {
      await ctx.api.archiveSession(sessionID);
    } catch (e) {
      console.error(`archive session failed: ${e.message}`);
    }
  }

  ctx.state.sessions[key] = { sessionID, model: wantModel };
  saveState();
  console.log(`chat ${chatId}: created session ${sessionID}`);
  return sessionID;
}

export async function runPrompt(chatId, text) {
  await tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(
    () => {},
  );
  console.log(`chat ${chatId}: prompt (${text.length} chars)`);

  let run = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const sessionID = await ensureSession(chatId);
    run = createRun(chatId, sessionID);
    try {
      await ctx.api.prompt(sessionID, text);
      break;
    } catch (e) {
      run.abort();
      run = null;
      if (e.status === 404 && attempt === 0) {
        console.error(`session ${sessionID} not found, recreating`);
        delete ctx.state.sessions[String(chatId)];
        saveState();
        continue;
      }
      throw e;
    }
  }
  if (!run) throw new Error("failed to send the request");
  return run.promise;
}

export function enqueuePrompt(chatId, text) {
  const prev = ctx.chatQueues.get(chatId) || Promise.resolve();
  const next = prev
    .then(() => runPrompt(chatId, text))
    .catch(async (e) => {
      console.error(`runPrompt failed: ${e.message}`);
      await sendText(chatId, `⚠️ Failed to execute: ${e.message}`).catch(
        () => {},
      );
    });
  ctx.chatQueues.set(
    chatId,
    next.catch(() => {}),
  );
  return next;
}
