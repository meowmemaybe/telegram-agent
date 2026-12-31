import { fetch, ProxyAgent } from "undici";

const TELEGRAM_API = "https://api.telegram.org/bot";

function splitLong(text, maxLen = 4000) {
  const chunks = [];
  let rest = String(text ?? "");
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf("\n", maxLen);
    if (cut <= 0) cut = maxLen;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest) chunks.push(rest);
  return chunks;
}

let token = null;
let dispatcher = null;

export function initTelegram(cfg) {
  token = cfg.telegramBotToken;
  if (cfg.proxy) {
    dispatcher = new ProxyAgent(cfg.proxy);
    console.log(`using proxy ${cfg.proxy}`);
  }
}

export async function tg(method, params) {
  const res = await fetch(`${TELEGRAM_API}${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    ...(dispatcher ? { dispatcher } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) {
    const code = json.error_code ?? res.status;
    throw new Error(
      `Telegram ${method}: ${json.description ?? "unknown error"} (${code})`,
    );
  }
  return json.result;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function sendText(chatId, text) {
  for (const chunk of splitLong(text)) {
    await tg("sendMessage", { chat_id: chatId, text: chunk });
  }
}
