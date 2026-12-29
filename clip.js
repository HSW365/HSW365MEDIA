/* HSW365 Stream: Clip any stream with Klipit. Talks to the Klipit API (its own server) from this page. */
const API = (window.KLIPIT_API || "https://klipit.onrender.com").replace(/\/$/, "");
const SB_URL = "https://lsxdlmrjrcivxwgfkpop.supabase.co";
const SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxzeGRsbXJqcmNpdnh3Z2ZrcG9wIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODgxMjY1NTcsImV4cCI6MjEwMzcwMjU1N30.F34TbogHzNEjgS22oIicHZ71HMOqOkJ-Z9uBsYOoT6s";
const TOKEN_KEY = "hsw-klipit", CH_KEY = "hsw-clip-channels";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }, del: (k) => { try { localStorage.removeItem(k); } catch {} } };
function toast(t) { const d = document.createElement("div"); d.className = "toast"; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 3200); }

// Link reading comes from Klipit itself, so both sites accept exactly the same links.
let L;
try { L = await import(API + "/links.js"); }
catch {
  L = {
    normalizeSource: (v) => { const m = String(v || "").match(/https?:\/\/\S+/i); return m ? { ok: true, platform: "web", url: m[0] } : { ok: false, error: "Paste the full link, starting with https://" }; },
    PLATFORM_NAMES: { web: "Video" }, needsRights: () => true,
  };
}
const NAMES = { ...L.PLATFORM_NAMES };

// ---------- who is signed in ----------
const sb = window.supabase?.createClient(SB_URL, SB_KEY, { auth: { storageKey: "hsw365stream-auth", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
let session = ls.get(TOKEN_KEY); // { token, email, via }
let me = null;

async function signInToKlipit() {
  const owner = window.HSW_OWNER_TOKEN;
  if (owner) return exchange("/api/auth/owner", { token: owner }, "owner");
  const s = sb ? (await sb.auth.getSession()).data.session : null;
  if (s?.access_token) return exchange("/api/auth/stream", { access_token: s.access_token }, "stream");
  return null;
}
async function exchange(path, body, via) {
  const r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(j.error || "Klipit did not answer. Try again in a minute.");
  session = { token: j.token, email: j.email, via };
  ls.set(TOKEN_KEY, session);
  return session;
}

async function api(path, { method = "GET", body, raw, retry = true } = {}) {
  if (!session) await signInToKlipit();
  if (!session) throw Object.assign(new Error("Sign in to HSW365 Stream to clip streams."), { status: 401 });
  const headers = { Authorization: `Bearer ${session.token}` };
  if (body && !raw) headers["Content-Type"] = "application/json";
  if (raw) headers["Content-Type"] = "application/octet-stream";
  let r;
  try { r = await fetch(API + path, { method, headers, body: raw || (body ? JSON.stringify(body) : undefined) }); }
  catch { throw new Error("Klipit is waking up. Try again in a minute."); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && retry) { session = null; ls.del(TOKEN_KEY); return api(path, { method, body, raw, retry: false }); }
  if (!r.ok && r.status !== 409) throw Object.assign(new Error(j.error || "Something went wrong. Try again."), { status: r.status, data: j });
  if (r.status === 409) return Object.assign(j, { conflict: true });
  return j;
}

// ---------- gate: signed out, or no clipping plan ----------
const gate = $("#gate"), form = $("#form");
function showGate(kind, msg) {
  gate.classList.remove("hidden");
  form.classList.toggle("hidden", kind === "signin");
  $("#gateMsg").textContent = msg;
  $("#gateActs").innerHTML = kind === "signin"
    ? `<a class="btn go" href="./#/login">Sign in</a><a class="btn" href="./#/login">Create a free account</a>`
    : `<a class="btn go" href="${esc(API)}/#pricing" target="_blank" rel="noopener">Pick a Klipit plan</a><button class="btn" type="button" id="recheck">I have a plan</button>`;
  $("#recheck")?.addEventListener("click", () => { session = null; ls.del(TOKEN_KEY); boot(); });
}
const hideGate = () => { gate.classList.add("hidden"); form.classList.remove("hidden"); };

let poll = null;
async function loadMe() {
  me = await api("/api/me");
  $("#who").innerHTML = me.email ? `Clipping as <b>${esc(me.email)}</b>` : "";
  if (!me.plan) showGate("plan", "Your account is signed in. Clipping needs a Klipit plan on this email.");
  else hideGate();
  renderJobs(me.jobs || []);
  const busy = (me.jobs || []).some((j) => j.status === "queued" || j.status === "processing");
  clearTimeout(poll);
  if (busy) poll = setTimeout(() => loadMe().catch(() => {}), 5000);
}

async function boot() {
  try {
    if (!session && !(await signInToKlipit())) return showGate("signin", "Sign in to HSW365 Stream to clip streams. It is free to join.");
    await loadMe();
  } catch (e) {
    if (e.status === 401) return showGate("signin", e.message);
    setSay(e.message, "err");
  }
}

// ---------- paste box ----------
const url = $("#url"), say = $("#say");
const SAY = "Works with live streams, replays, clips and channel links.";
function setSay(t, k) { say.textContent = t; say.className = "say" + (k ? " " + k : ""); }
function detect() {
  const v = url.value.trim();
  const r = v ? L.normalizeSource(v) : null;
  document.querySelectorAll(".plat").forEach((p) => p.classList.toggle("on", !!(r?.ok && (p.dataset.p === r.platform || (p.dataset.p === "web" && !["kick", "twitch", "youtube", "instagram", "facebook"].includes(r.platform))))));
  if (!v) setSay(SAY);
  else if (r.ok) setSay(`${NAMES[r.platform] || "Video"} link ready${r.channel ? ". Clips what is live now, or the latest stream" : ""}.`, "ok");
  else setSay(r.error, v.length > 12 ? "err" : "");
  return r;
}
url.addEventListener("input", detect);
url.addEventListener("paste", () => setTimeout(detect, 0));
setSay(SAY);

form.addEventListener("submit", async (e) => { e.preventDefault(); await startClip(url.value); });

async function startClip(link) {
  const r = L.normalizeSource(link);
  if (!r.ok) { setSay(r.error, "err"); url.focus(); return; }
  if (!$("#rights").checked) { setSay("Tick the box to confirm you own this stream or have permission to clip it.", "err"); $("#rights").focus(); return; }
  const go = $("#go"); go.disabled = true; go.textContent = "Starting";
  try {
    const j = await api("/api/clip", { method: "POST", body: { sourceUrl: r.url, rightsConfirmed: true, from: "stream" } });
    if (j.conflict) { setSay(j.error || "You already have a stream being clipped. It shows below when it is done.", "err"); return; }
    url.value = ""; detect();
    setSay(r.channel ? "Got it. If the channel is live, Klipit records a few minutes first, then cuts the clips." : "Got it. Klipit is on it. Your clips show below.", "ok");
    await loadMe();
    $("#jobs").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    if (err.status === 402) showGate("plan", err.message);
    else if (err.status === 401) showGate("signin", err.message);
    else setSay(err.message, "err");
  } finally { go.disabled = false; go.textContent = "Clip it"; }
}

// ---------- upload a recording ----------
const upBtn = $("#upBtn"), upFile = $("#upFile"), prog = $("#upProg");
upBtn.addEventListener("click", () => {
  if (!$("#rights").checked) { setSay("Tick the box to confirm you own this video or have permission to clip it.", "err"); return; }
  upFile.click();
});
upFile.addEventListener("change", () => { const f = upFile.files?.[0]; upFile.value = ""; if (f) upload(f); });
async function upload(file) {
  const mb = (n) => (n / 1048576).toFixed(0);
  const leave = (e) => { e.preventDefault(); e.returnValue = ""; };
  upBtn.disabled = true; prog.classList.remove("hidden"); window.addEventListener("beforeunload", leave);
  try {
    const st = await api("/api/upload/start", { method: "POST", body: { name: file.name, size: file.size } });
    if (st.conflict) throw new Error(st.error);
    let sent = 0, fails = 0;
    while (sent < file.size) {
      const part = file.slice(sent, Math.min(file.size, sent + st.chunk));
      let res = null;
      try { res = await fetch(`${API}/api/upload/${st.id}?offset=${sent}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${session.token}` }, body: part }); } catch {}
      const d = res ? await res.json().catch(() => ({})) : {};
      if (res && (res.ok || res.status === 409) && Number.isFinite(d.received)) { sent = d.received; fails = 0; }
      else if (res && res.status < 500) throw new Error(d.error || "The upload stopped. Pick the file again.");
      else if (++fails > 5) throw new Error("The upload keeps dropping. Check your internet and pick the file again.");
      else { await new Promise((r) => setTimeout(r, 2000 * fails)); continue; }
      $("i", prog).style.width = Math.floor((sent / file.size) * 100) + "%";
      setSay(`Uploading ${file.name}: ${mb(sent)} of ${mb(file.size)} MB. Keep this page open.`, "ok");
    }
    await api(`/api/upload/${st.id}/finish`, { method: "POST" });
    setSay("Upload done. Klipit is clipping it now.", "ok");
    await loadMe();
  } catch (err) {
    if (err.status === 402) showGate("plan", err.message); else setSay(err.message, "err");
  } finally { upBtn.disabled = false; prog.classList.add("hidden"); $("i", prog).style.width = "0"; window.removeEventListener("beforeunload", leave); }
}

// ---------- my channels ----------
const chans = () => ls.get(CH_KEY) || [];
function renderChans() {
  const list = chans();
  $("#mine").innerHTML = list.length ? list.map((c, i) => {
    const r = L.normalizeSource(c);
    const p = r.ok ? r.platform : "web";
    return `<div class="ch" data-p="${esc(["kick", "twitch", "youtube", "instagram", "facebook"].includes(p) ? p : "web")}"><div class="n"><b>${esc(NAMES[p] || "Channel")}</b><span>${esc(c.replace(/^https?:\/\/(www\.)?/, ""))}</span></div>
      <button class="btn sm" type="button" data-clip="${i}">Clip</button><button class="x" type="button" data-del="${i}" aria-label="Remove ${esc(c)}">&times;</button></div>`;
  }).join("") : '<div class="empty">Add your Kick, Twitch, YouTube, Instagram or Facebook channel.</div>';
}
$("#addForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const r = L.normalizeSource($("#addUrl").value);
  if (!r.ok) return toast(r.error);
  const list = chans();
  if (!list.includes(r.url)) { list.push(r.url); ls.set(CH_KEY, list.slice(-8)); }
  $("#addUrl").value = ""; renderChans();
});
$("#mine").addEventListener("click", (e) => {
  const c = e.target.closest("[data-clip]"), d = e.target.closest("[data-del]");
  if (c) { url.value = chans()[Number(c.dataset.clip)]; detect(); startClip(url.value); window.scrollTo({ top: 0, behavior: "smooth" }); }
  if (d) { const l = chans(); l.splice(Number(d.dataset.del), 1); ls.set(CH_KEY, l); renderChans(); }
});
renderChans();

// ---------- clips ----------
const clock = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`; };
const fileName = (t, k) => `clip-${String(k + 1).padStart(2, "0")}-${String(t || "clip").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)}.mp4`;
function renderJobs(jobs) {
  const box = $("#jobs");
  if (!jobs.length) { box.innerHTML = '<div class="empty">Your clips show up here. Paste a stream link above to start.</div>'; return; }
  box.innerHTML = jobs.map((j) => {
    const title = j.source_title || String(j.source_url || "").replace(/^upload:/, "Uploaded: ").replace(/^https?:\/\/(www\.)?/, "");
    const label = { done: "Ready", failed: "Failed", processing: "Working", queued: "In line" }[j.status] || j.status;
    const msg = j.status === "failed" ? `<p class="jp err">${esc(j.error || "This one did not finish.")}</p>`
      : j.status === "done" ? "" : `<p class="jp">${esc((j.status === "queued" && j.position > 1 ? `Number ${j.position} in line. ` : "") + (j.progress || "Waiting to start"))}</p>`;
    const clips = (j.clips || []).map((c, k) => `<div class="clip"><video src="${esc(c.url)}#t=0.5" preload="metadata" controls playsinline></video>
      <div class="cb"><b>${esc(c.title)}</b><div class="ca"><a class="btn sm" href="${esc(c.url)}" download="${esc(fileName(c.title, k))}">Download</a><button class="btn sm ghost" type="button" data-cap="${esc(c.caption || c.title)}">Caption</button></div></div></div>`).join("");
    return `<article class="job"><div class="jh"><b title="${esc(title)}">${esc(title)}</b><small>${(j.clips || []).length ? (j.clips || []).length + " clips" : ""}</small><span class="st ${esc(j.status)}">${esc(label)}</span></div>${msg}${clips ? `<div class="gal">${clips}</div>` : ""}</article>`;
  }).join("");
}
$("#jobs").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-cap]");
  if (b) { try { await navigator.clipboard.writeText(b.dataset.cap); toast("Caption copied"); } catch { toast(b.dataset.cap); } }
});

// Owner PIN sign-in on this page switches the session to the owner account.
window.addEventListener("hsw-owner", () => { session = null; ls.del(TOKEN_KEY); boot(); });
sb?.auth.onAuthStateChange((ev, s) => {
  if (ev === "SIGNED_OUT" && session?.via === "stream") { session = null; ls.del(TOKEN_KEY); boot(); }
  if (ev === "SIGNED_IN" && s?.user?.email && session?.email !== s.user.email.toLowerCase() && session?.via !== "owner") { session = null; ls.del(TOKEN_KEY); boot(); }
});
boot();
