"use strict";
const CFG = window.MATTINO_CONFIG;
const view = document.getElementById("view");
let current = { tab: "oggi", date: null };

// ------------------------------------------------------------ utilità
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2600);
}

function store(k, v) {
  try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; }
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Buongiorno" : h < 18 ? "Buon pomeriggio" : "Buonasera";
}

function hhmm(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
}

async function getJSON(path) {
  const r = await fetch(CFG.dataUrl + path + "?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// ------------------------------------------------------------ Oggi / giorno
function skeleton() {
  view.innerHTML = `<div class="masthead"><div class="skel" style="width:40%"></div>
    <div class="skel" style="height:34px;width:70%"></div></div>
    <div class="card">${'<div class="skel"></div>'.repeat(3)}</div>`;
}

function weatherCard() {
  // Spazio riservato al modulo meteo (progetto a parte, da collegare qui).
  return `<div class="card weather">
    <div class="sun"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></div>
    <div><b>Meteo Camerata Picena</b><span>Il modulo meteo arriverà qui</span></div>
  </div>`;
}

function renderBriefing(b, isArchive) {
  const sections = b.sections || [];
  view.innerHTML = `
    ${isArchive ? `<button class="back" data-go="archivio">← Archivio</button>` : ""}
    <header class="masthead">
      <div class="kicker">${esc(b.label)}</div>
      <h1>${isArchive ? "Briefing" : greeting()}</h1>
      <div class="meta">${b.count} notizie · preparato alle ${hhmm(b.generated_at)}${b.ai ? "" : " · senza riassunti IA"}</div>
    </header>
    ${isArchive ? "" : weatherCard()}
    ${b.intro ? `<div class="card intro"><div class="label">In breve</div><p>${esc(b.intro)}</p></div>` : ""}
    <div class="chips">${sections.map((s) => `<button class="chip" data-jump="${esc(s.id)}">${esc(s.name)}</button>`).join("")}</div>
    ${sections.map((s) => `
      <section class="sec" id="sec-${esc(s.id)}">
        <h2>${esc(s.name)} <small>${s.items.length}</small></h2>
        ${s.items.map((it) => `
          <a class="item" href="${esc(it.url)}" target="_blank" rel="noopener">
            <h3>${esc(it.title)}</h3>
            ${it.summary ? `<p>${esc(it.summary)}</p>` : ""}
            <div class="src">${esc(it.source)}${it.time ? " · " + hhmm(it.time) : ""}</div>
          </a>`).join("")}
      </section>`).join("")}
    <div class="foot">${b.failed_sources?.length ? "Fonti non raggiunte: " + esc(b.failed_sources.join(", ")) : "Tutte le fonti raggiunte"}</div>`;
}

async function showToday() {
  skeleton();
  try {
    renderBriefing(await getJSON("latest.json"), false);
  } catch {
    view.innerHTML = `<div class="empty"><h2>Nessun briefing ancora</h2>
      <p>Il primo arriva domattina, oppure avvialo a mano da GitHub (Actions → Briefing → Run workflow).</p></div>`;
  }
}

async function showDay(date) {
  skeleton();
  try { renderBriefing(await getJSON(`archive/${date}.json`), true); }
  catch { view.innerHTML = `<div class="empty"><h2>Non trovato</h2><p>Briefing del ${esc(date)} non disponibile offline.</p></div>`; }
}

// ------------------------------------------------------------ Archivio
async function showArchive() {
  skeleton();
  let list = [];
  try { list = await getJSON("index.json"); } catch {}
  view.innerHTML = `<header class="masthead"><div class="kicker">Ultimi 60 giorni</div><h1>Archivio</h1></header>
    ${list.length ? list.map((d) => `
      <div class="day" data-day="${esc(d.date)}">
        <div><b>${esc(d.label)}</b><span>${esc(d.push)}</span></div><i>${d.count}</i>
      </div>`).join("") : `<div class="empty"><p>Ancora vuoto.</p></div>`}`;
}

// ------------------------------------------------------------ Impostazioni e notifiche
function b64ToBytes(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function getSubscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function enablePush() {
  if (!("PushManager" in window)) return toast("Questo browser non supporta le notifiche");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return toast("Permesso notifiche negato");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: b64ToBytes(CFG.vapidPublicKey),
    });
  }
  await copySubscription(sub);
  showSettings();
}

async function copySubscription(sub) {
  sub = sub || (await getSubscription());
  if (!sub) return toast("Prima attiva le notifiche");
  const text = JSON.stringify(sub);
  try { await navigator.clipboard.writeText(text); toast("Codice copiato: incollalo in GitHub"); }
  catch { prompt("Copia questo codice:", text); }
}

async function testNotification() {
  const reg = await navigator.serviceWorker.ready;
  if (Notification.permission !== "granted") return toast("Prima attiva le notifiche");
  reg.showNotification("☀️ Prova", { body: "Se vedi questo, le notifiche funzionano.", icon: "icons/icon-192.png", badge: "icons/badge-96.png" });
}

function setTheme(t) {
  if (t === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
  store("theme", t);
}

async function showSettings() {
  const sub = await getSubscription().catch(() => null);
  const perm = "Notification" in window ? Notification.permission : "unsupported";
  const on = sub && perm === "granted";
  const theme = store("theme") || "auto";
  view.innerHTML = `<header class="masthead"><div class="kicker">Mattino</div><h1>Impostazioni</h1></header>
    <div class="card">
      <div class="row"><div><b>Notifiche del mattino</b>
        <span class="status ${on ? "on" : "off"}">${on ? "Attive su questo telefono" : perm === "denied" ? "Bloccate: sbloccale dalle impostazioni di Chrome" : "Non attive"}</span></div>
        <button class="btn" data-act="push" ${perm === "denied" ? "disabled" : ""}>${on ? "Riattiva" : "Attiva"}</button></div>
      <div class="row"><div><b>Codice notifiche</b><small>Da incollare una volta nel secret PUSH_SUBSCRIPTION su GitHub</small></div>
        <button class="btn ghost" data-act="copy" ${on ? "" : "disabled"}>Copia</button></div>
      <div class="row"><div><b>Prova</b><small>Mostra una notifica di prova</small></div>
        <button class="btn ghost" data-act="test" ${on ? "" : "disabled"}>Prova</button></div>
    </div>
    <div class="card">
      <div class="row"><div><b>Tema</b></div>
        <div class="seg">${["auto", "light", "dark"].map((t) =>
          `<button data-theme-set="${t}" class="${t === theme ? "on" : ""}">${{ auto: "Auto", light: "Chiaro", dark: "Scuro" }[t]}</button>`).join("")}</div></div>
    </div>
    <div class="card">
      <div class="row"><div><b>Samsung: batteria</b><small>Impostazioni → App → Chrome → Batteria → <i>Senza restrizioni</i>. Senza questo One UI può ritardare le notifiche.</small></div></div>
    </div>
    <p class="foot">Mattino v1</p>`;
}

// ------------------------------------------------------------ navigazione
function go(tab, date) {
  current = { tab, date: date || null };
  document.querySelectorAll(".tabs button").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === (tab === "giorno" ? "archivio" : tab)));
  window.scrollTo(0, 0);
  if (tab === "oggi") showToday();
  else if (tab === "archivio") showArchive();
  else if (tab === "giorno") showDay(date);
  else showSettings();
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab],[data-go],[data-day],[data-jump],[data-act],[data-theme-set]");
  if (!t) return;
  if (t.dataset.tab) go(t.dataset.tab);
  else if (t.dataset.go) go(t.dataset.go);
  else if (t.dataset.day) go("giorno", t.dataset.day);
  else if (t.dataset.jump) document.getElementById("sec-" + t.dataset.jump)?.scrollIntoView({ behavior: "smooth" });
  else if (t.dataset.themeSet) { setTheme(t.dataset.themeSet); showSettings(); }
  else if (t.dataset.act === "push") enablePush().catch((err) => toast("Errore: " + err.message));
  else if (t.dataset.act === "copy") copySubscription();
  else if (t.dataset.act === "test") testNotification();
});

// riaprendo l'app (o toccando la notifica) si aggiorna il briefing
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && current.tab === "oggi") showToday();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js");
  navigator.serviceWorker.addEventListener("message", (e) => { if (e.data === "refresh") go("oggi"); });
}

const savedTheme = store("theme");
if (savedTheme && savedTheme !== "auto") setTheme(savedTheme);
go("oggi");
