import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetch } from "undici";

function stateDir() {
  const xdg = process.env.XDG_STATE_HOME;
  return xdg
    ? path.join(xdg, "opencode")
    : path.join(os.homedir(), ".local", "state", "opencode");
}

function configDir() {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg
    ? path.join(xdg, "opencode")
    : path.join(os.homedir(), ".config", "opencode");
}

export function parseModel(ref) {
  if (!ref || typeof ref !== "string") return null;
  const slash = ref.indexOf("/");
  if (slash <= 0) return null;
  const providerID = ref.slice(0, slash);
  const rest = ref.slice(slash + 1);
  const hash = rest.indexOf("#");
  const id = hash >= 0 ? rest.slice(0, hash) : rest;
  const variant = hash >= 0 ? rest.slice(hash + 1) : "";
  if (!id) return null;
  const out = { providerID, id };
  if (variant) out.variant = variant;
  return out;
}

export class OpenCodeApi {
  constructor({ log, logError } = {}) {
    this.log = log || (() => {});
    this.logError = logError || (() => {});
    this.url = null;
    this.password = null;
    this.version = null;
    this._lastStart = 0;
    this._sseAbort = null;
  }

  _serviceFiles() {
    return [
      path.join(stateDir(), "service.json"),
      path.join(configDir(), "service.json"),
    ];
  }

  _ensureDiscovered() {
    let url = this.url;
    let password = this.password;
    let version = this.version;
    for (const p of this._serviceFiles()) {
      try {
        const j = JSON.parse(fs.readFileSync(p, "utf8"));
        if (j.url) {
          url = String(j.url).replace(/\/+$/, "");
          password = j.password || password;
          version = j.version ?? version;
        } else if (j.password && !password) {
          password = j.password;
        }
        if (url && password) break;
      } catch {
      }
    }
    this.url = url;
    this.password = password;
    this.version = version;
    return Boolean(this.url && this.password);
  }

  _headers(extra) {
    const token = Buffer.from(`opencode:${this.password}`).toString("base64");
    return { Authorization: `Basic ${token}`, ...(extra || {}) };
  }

  async _tryStartService() {
    const now = Date.now();
    if (now - this._lastStart < 10000) return;
    this._lastStart = now;
    this.log("OpenCode service not reachable; trying `opencode service start`");
    try {
      spawnSync("opencode", ["service", "start"], {
        timeout: 20000,
        stdio: "ignore",
      });
    } catch (e) {
      this.logError(`opencode service start failed: ${e.message}`);
    }
    for (let i = 0; i < 10; i++) {
      if (this._ensureDiscovered()) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  async ready() {
    try {
      await this._request("GET", "/api/info", undefined, { timeoutMs: 5000 });
      return { url: this.url, version: this.version };
    } catch (e) {
      await this._tryStartService();
      await this._request("GET", "/api/info", undefined, { timeoutMs: 5000 });
      return { url: this.url, version: this.version };
    }
  }

  async _request(method, pathname, body, { timeoutMs = 30000 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.url || !this.password) {
        this._ensureDiscovered();
      }
      if (!this.url || !this.password) {
        await this._tryStartService();
        if (!this._ensureDiscovered())
          throw new Error("OpenCode service not found");
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${this.url}${pathname}`, {
          method,
          headers: this._headers(
            body !== undefined
              ? {
                  "Content-Type": "application/json",
                  Accept: "application/json",
                }
              : { Accept: "application/json" },
          ),
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: ctrl.signal,
        });

        if (res.status === 401 && attempt === 0) {
          clearTimeout(timer);
          this.url = null;
          this.password = null;
          this._ensureDiscovered();
          continue;
        }

        const text = await res.text();
        clearTimeout(timer);
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
        }

        if (!res.ok) {
          const msg =
            json?.message ||
            json?.error ||
            text.slice(0, 300) ||
            res.statusText;
          const err = new Error(
            `OpenCode API ${method} ${pathname} -> ${res.status}: ${msg}`,
          );
          err.status = res.status;
          throw err;
        }
        return json;
      } catch (e) {
        clearTimeout(timer);
        if (e.status) throw e;
        lastErr = e;
        if (attempt === 0) {
          this.url = null;
          this.password = null;
          this._ensureDiscovered();
          await this._tryStartService();
        }
      }
    }
    throw new Error(
      `OpenCode API ${method} ${pathname}: ${lastErr?.message || "unreachable"}`,
    );
  }

  async createSession({ directory, title, model, agent }) {
    const body = { location: { directory } };
    if (title) body.title = title;
    if (model) body.model = model;
    if (agent) body.agent = agent;
    const j = await this._request("POST", "/api/session", body);
    return j?.data ?? j;
  }

  async archiveSession(sessionID) {
    return this._request(
      "PATCH",
      `/api/session/${encodeURIComponent(sessionID)}`,
      { archived: true },
    );
  }

  async switchModel(sessionID, model) {
    return this._request(
      "POST",
      `/api/session/${encodeURIComponent(sessionID)}/model`,
      { model },
    );
  }

  async prompt(sessionID, text) {
    return this._request(
      "POST",
      `/api/session/${encodeURIComponent(sessionID)}/prompt`,
      { text },
    );
  }

  async interrupt(sessionID) {
    return this._request(
      "POST",
      `/api/session/${encodeURIComponent(sessionID)}/interrupt`,
      {},
    );
  }

  async replyPermission(sessionID, requestID, decision) {
    return this._request(
      "POST",
      `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`,
      { decision },
    );
  }

  async getMessages(sessionID) {
    return this._request(
      "GET",
      `/api/session/${encodeURIComponent(sessionID)}/message`,
    );
  }

  async getActive() {
    const j = await this._request("GET", "/api/session/active");
    return j?.data ?? {};
  }

  async getSession(sessionID) {
    const j = await this._request(
      "GET",
      `/api/session/${encodeURIComponent(sessionID)}`,
    );
    return j?.data ?? j;
  }

  subscribe(onEvent, { onConnect, onDisconnect } = {}) {
    this._sseAbort = new AbortController();
    const signal = this._sseAbort.signal;
    let backoff = 1000;

    const loop = async () => {
      while (!signal.aborted) {
        try {
          if (!this.url || !this.password) {
            if (!this._ensureDiscovered()) await this._tryStartService();
            if (!this.url || !this.password)
              throw new Error("OpenCode service not discovered");
          }
          const res = await fetch(`${this.url}/api/event`, {
            headers: this._headers({
              Accept: "text/event-stream",
              "Cache-Control": "no-cache",
            }),
            signal,
          });
          if (res.status === 401) {
            this.url = null;
            this.password = null;
            this._ensureDiscovered();
            throw new Error("SSE unauthorized");
          }
          if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
          backoff = 1000;
          onConnect?.();
          await this._readSse(res.body, onEvent, signal);
          if (!signal.aborted) onDisconnect?.("stream ended");
        } catch (e) {
          if (signal.aborted) break;
          onDisconnect?.(e.message);
          this._ensureDiscovered();
          if (
            !this.url ||
            !this.password ||
            /fetch failed|ECONNREFUSED|unauthorized/i.test(e.message)
          ) {
            await this._tryStartService();
          }
        }
        if (signal.aborted) break;
        await new Promise((resolve) => {
          const t = setTimeout(resolve, backoff);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        backoff = Math.min(backoff * 2, 10000);
      }
    };

    loop().catch((e) => this.logError(`SSE loop crashed: ${e.message}`));
  }

  stop() {
    try {
      this._sseAbort?.abort();
    } catch {
    }
  }

  async _readSse(body, onEvent, signal) {
    const decoder = new TextDecoder();
    let buf = "";
    let dataLines = [];
    const reader = body.getReader();
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          let line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (line === "") {
            if (dataLines.length) {
              const raw = dataLines.join("\n");
              dataLines = [];
              try {
                onEvent(JSON.parse(raw));
              } catch (e) {
                this.logError(`SSE parse error: ${e.message}`);
              }
            }
            continue;
          }
          if (line.startsWith(":")) continue;
          if (line.startsWith("data:"))
            dataLines.push(line.slice(5).trimStart());
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        }
    }
  }
}
