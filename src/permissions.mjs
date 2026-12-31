import { ctx } from "./state.mjs";
import { tg } from "./telegram.mjs";

const permTokens = new Map();
const pendingPerms = new Map();
let permSeq = 0;

function findChatForSession(sessionID) {
  ctx.state.sessions = ctx.state.sessions || {};
  for (const [chatId, s] of Object.entries(ctx.state.sessions)) {
    if (s && s.sessionID === sessionID) return Number(chatId);
  }
  const runs = [...ctx.activeRuns.values()];
  if (runs.length === 1) return runs[0].chatId;
  return null;
}

export async function handlePermissionAsked(data) {
  const requestID = data?.id;
  const sessionID = data?.sessionID;
  const action = data?.action;
  const resources = Array.isArray(data?.resources) ? data.resources : [];
  if (!requestID || !sessionID) return;

  if (ctx.cfg.autoApprove) {
    console.log(`auto-approve permission: action=${action} session=${sessionID}`);
    try {
      await ctx.api.replyPermission(sessionID, requestID, "once");
    } catch (e) {
      console.error(`auto-approve failed: ${e.message}`);
    }
    return;
  }

  const chatId = findChatForSession(sessionID);
  if (!chatId) {
    console.error(
      `permission ${requestID}: no chat for session ${sessionID}, rejecting`,
    );
    try {
      await ctx.api.replyPermission(sessionID, requestID, "reject");
    } catch {}
    return;
  }

  const token = String(++permSeq);
  permTokens.set(token, requestID);
  const body = [
    "🔐 Permission request",
    `Action: ${action ?? "?"}`,
    resources.length ? `Resource: ${resources.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);

  try {
    const msg = await tg("sendMessage", {
      chat_id: chatId,
      text: body,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ Allow", callback_data: `p:once:${token}` },
            { text: "❌ Deny", callback_data: `p:reject:${token}` },
          ],
        ],
      },
    });
    pendingPerms.set(requestID, {
      chatId,
      messageId: msg.message_id,
      sessionID,
      body,
    });
  } catch (e) {
    console.error(`send permission prompt failed: ${e.message}`);
    try {
      await ctx.api.replyPermission(sessionID, requestID, "reject");
    } catch {}
  }
}

export async function handlePermissionReplied(data) {
  const requestID = data?.requestID;
  if (!requestID) return;
  const p = pendingPerms.get(requestID);
  if (!p) return;
  pendingPerms.delete(requestID);

  const replied = data?.reply;
  const label = replied === "reject" ? "❌ Denied" : "✅ Allowed";
  try {
    await tg("editMessageText", {
      chat_id: p.chatId,
      message_id: p.messageId,
      text: `${p.body}\n\n${label}`,
      reply_markup: { inline_keyboard: [] },
    });
  } catch (e) {
    if (!/not modified/i.test(e.message))
      console.error(`edit permission message failed: ${e.message}`);
  }
}

export async function handleCallback(cq) {
  if (!cq?.from || !ctx.cfg.allowedUserIds.includes(cq.from.id)) return;
  const m = /^p:(once|reject):(\d+)$/.exec(cq.data || "");
  if (!m) {
    await tg("answerCallbackQuery", { callback_query_id: cq.id }).catch(
      () => {},
    );
    return;
  }
  const [, decision, token] = m;
  const requestID = permTokens.get(token);

  const p = requestID ? pendingPerms.get(requestID) : null;
  if (!p || !requestID) {
    await tg("answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Already handled",
    }).catch(() => {});
    return;
  }
  if (cq.message?.chat?.id && p.chatId && cq.message.chat.id !== p.chatId) {
    await tg("answerCallbackQuery", { callback_query_id: cq.id }).catch(
      () => {},
    );
    return;
  }
  permTokens.delete(token);
  await tg("answerCallbackQuery", {
    callback_query_id: cq.id,
    text: decision === "reject" ? "Denied" : "Allowed",
  }).catch(() => {});

  try {
    await ctx.api.replyPermission(p.sessionID, requestID, decision);
  } catch (e) {
    console.error(`permission reply failed: ${e.message}`);
  }
  await handlePermissionReplied({ requestID, reply: decision }).catch(() => {});
}
