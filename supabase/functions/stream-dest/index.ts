// HSW365 Stream multistream destinations. Stream keys stay server-side.
//  {a:"list", token}                       owner PIN token -> destinations, keys masked (last 4 only)
//  {a:"save", token, id, server, key?, enabled}  owner -> save one destination (empty key keeps the saved one)
//  {a:"clear", token, id}                   owner -> remove the saved key
//  {a:"relay", secret}                      multistream relay only -> enabled destinations with full keys
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const enc = new TextEncoder();
const hex = (u: Uint8Array) => Array.from(u).map((b) => b.toString(16).padStart(2, "0")).join("");
const b64u = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const eq = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const sha = async (s: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
async function hmac(secret: string, payload: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(payload))));
}
// Same token format as owner-pin: "<exp>.<HMAC(token_secret, exp)>"
async function owner(token: unknown) {
  const t = String(token ?? "");
  const [exp, sig] = t.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const { data } = await db.from("owner_pin").select("token_secret").eq("id", 1).single();
  if (!data?.token_secret) return false;
  return eq(sig, await hmac(data.token_secret, exp));
}
const IDS = ["youtube", "twitch", "kick", "custom"];
const mask = (k: string) => (k ? "•••• " + k.slice(-4) : "");
const cleanServer = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, "");
const okServer = (s: string) => s === "" || /^rtmps?:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s|\[\]]*)?$/i.test(s);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "POST only." }, 405);
  try {
    const b = await req.json().catch(() => ({}));
    const a = b.a ?? b.action;

    if (a === "relay") {
      const { data: cfg } = await db.from("stream_relay_config").select("secret_hash").eq("id", 1).single();
      if (!cfg || !eq(await sha(String(b.secret ?? "")), cfg.secret_hash)) return json({ ok: false, error: "Not allowed." }, 403);
      const { data } = await db.from("stream_destinations").select("id,label,server_url,stream_key,enabled").eq("enabled", true);
      return json({ ok: true, destinations: (data ?? []).map((d) => ({ id: d.id, label: d.label, server: d.server_url, key: d.stream_key, enabled: d.enabled })) });
    }

    if (!(await owner(b.token))) return json({ ok: false, auth: false, error: "Sign in with your owner PIN." }, 401);

    if (a === "list") {
      const { data } = await db.from("stream_destinations").select("id,label,server_url,stream_key,enabled,updated_at");
      const rows = (data ?? []).sort((x, y) => IDS.indexOf(x.id) - IDS.indexOf(y.id));
      return json({ ok: true, destinations: rows.map((d) => ({ id: d.id, label: d.label, server: d.server_url, hasKey: !!d.stream_key, keyHint: mask(d.stream_key), enabled: d.enabled, updated_at: d.updated_at })) });
    }

    const id = String(b.id ?? "");
    if (!IDS.includes(id)) return json({ ok: false, error: "Unknown destination." }, 400);

    if (a === "clear") {
      await db.from("stream_destinations").update({ stream_key: "", enabled: false, updated_at: new Date().toISOString() }).eq("id", id);
      return json({ ok: true });
    }

    if (a === "save") {
      const server = cleanServer(b.server);
      if (!okServer(server)) return json({ ok: false, error: "Server URL must start with rtmp:// or rtmps://" }, 400);
      if (id === "kick" && server && !/^rtmps:\/\//i.test(server)) return json({ ok: false, error: "Kick needs the rtmps:// server URL from your Kick dashboard." }, 400);
      const patch: Record<string, unknown> = { server_url: server, enabled: !!b.enabled, updated_at: new Date().toISOString() };
      const key = String(b.key ?? "").trim();
      if (key) {
        if (key.length > 300 || /[\s|\[\]\\]/.test(key)) return json({ ok: false, error: "That stream key has characters it shouldn't. Copy it again." }, 400);
        patch.stream_key = key;
      }
      const { data: cur } = await db.from("stream_destinations").select("stream_key").eq("id", id).single();
      if (patch.enabled && !(key || cur?.stream_key)) return json({ ok: false, error: "Add the stream key first." }, 400);
      if (patch.enabled && !server) return json({ ok: false, error: "Add the server URL first." }, 400);
      await db.from("stream_destinations").update(patch).eq("id", id);
      return json({ ok: true });
    }
    return json({ ok: false, error: "Unknown action." }, 400);
  } catch (_e) {
    return json({ ok: false, error: "Server error." }, 500);
  }
});
