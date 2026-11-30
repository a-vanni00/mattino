"""Briefing del mattino.

Legge i feed in config/sources.yaml, fa riassumere le notizie a un modello
(Groq o Mistral, API compatibili OpenAI), salva il risultato in data/ e manda
una notifica Web Push al telefono.

Variabili d'ambiente (in GitHub: Settings > Secrets and variables > Actions):
  LLM_API_KEY         chiave Groq o Mistral (se manca: briefing coi soli titoli)
  LLM_PROVIDER        "groq" (default) o "mistral"
  VAPID_PRIVATE_KEY   chiave privata per le notifiche
  PUSH_SUBSCRIPTION   JSON copiato dall'app (Impostazioni > Copia codice notifiche)
  APP_URL             indirizzo dell'app, es. https://tuonome.github.io/mattino/
  FORCE=1             ignora orario e "già fatto oggi" (per prove manuali)
  DRY_RUN=1           non manda la notifica
"""
from __future__ import annotations

import html
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import feedparser
import requests
import yaml

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ARCHIVE = DATA / "archive"
ROME = ZoneInfo("Europe/Rome")
UA = "Mozilla/5.0 (Android 15; Mobile) MattinoBriefing/1.0"

GIORNI = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"]
MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio",
        "agosto", "settembre", "ottobre", "novembre", "dicembre"]

PROVIDERS = {
    "groq": ("https://api.groq.com/openai/v1/chat/completions", "llama-3.3-70b-versatile"),
    "mistral": ("https://api.mistral.ai/v1/chat/completions", "mistral-small-latest"),
}


def log(msg: str) -> None:
    print(f"[{datetime.now(ROME):%H:%M:%S}] {msg}", flush=True)


def clean(text: str, limit: int = 300) -> str:
    text = html.unescape(re.sub(r"<[^>]+>", " ", text or ""))
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit] + ("…" if len(text) > limit else "")


# ---------------------------------------------------------------- feed

def fetch_feed(src: dict, since: datetime, max_items: int) -> tuple[dict, list[dict], str | None]:
    try:
        r = requests.get(src["url"], headers={"User-Agent": UA}, timeout=20)
        r.raise_for_status()
        parsed = feedparser.parse(r.content)
    except Exception as e:  # noqa: BLE001
        return src, [], f"{type(e).__name__}"
    if not parsed.entries:
        return src, [], "feed vuoto o non valido"
    items = []
    for e in parsed.entries:
        t = e.get("published_parsed") or e.get("updated_parsed")
        when = datetime(*t[:6], tzinfo=timezone.utc) if t else None
        if when and when < since:
            continue
        items.append({
            "title": clean(e.get("title", ""), 200),
            "desc": clean(e.get("summary", "") or e.get("description", "")),
            "url": e.get("link", ""),
            "source": src["name"],
            "section": src["section"],
            "time": when.isoformat() if when else None,
        })
        if len(items) >= max_items:
            break
    return src, items, None


def collect(cfg: dict) -> tuple[list[dict], list[str]]:
    s = cfg["settings"]
    since = datetime.now(timezone.utc) - timedelta(hours=s["hours_back"])
    items, failed = [], []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for src, got, err in pool.map(lambda x: fetch_feed(x, since, s["max_per_feed"]), cfg["sources"]):
            if err:
                failed.append(src["name"])
                log(f"  ✗ {src['name']}: {err}")
            else:
                log(f"  ✓ {src['name']}: {len(got)} notizie")
                items.extend(got)
    return items, failed


# ---------------------------------------------------------------- IA

PROMPT = """Sei il redattore del briefing mattutino personale di un lettore italiano \
di Ancona, attento a economia, investimenti, politica internazionale e Palestina.

Ti passo le notizie delle ultime 24 ore, numerate e divise per sezione. Per ogni sezione \
scegli al massimo {max_n} notizie davvero rilevanti (unisci i doppioni tra fonti diverse, \
scarta gossip e notizie minori) e scrivi per ognuna un titolo chiaro in italiano e un \
riassunto di 1-2 frasi in italiano, fattuale, senza enfasi. Riporta l'id della notizia \
originale. Poi scrivi "apertura": 2-3 frasi che dicono le cose più importanti della \
giornata, e "notifica": una riga sola (max 110 caratteri) con la notizia principale.

Rispondi SOLO con JSON valido in questo formato:
{{"apertura": "...", "notifica": "...", "sezioni": {{"<id_sezione>": [{{"id": 12, "titolo": "...", "riassunto": "..."}}]}}}}

Sezioni: {sections}

NOTIZIE:
{news}"""


def summarize(items: list[dict], cfg: dict) -> dict | None:
    key = os.environ.get("LLM_API_KEY", "").strip()
    if not key:
        log("Nessuna LLM_API_KEY: briefing coi soli titoli.")
        return None
    provider = os.environ.get("LLM_PROVIDER", "groq").strip().lower() or "groq"
    url, model = PROVIDERS.get(provider, PROVIDERS["groq"])
    model = os.environ.get("LLM_MODEL", "").strip() or model

    names = {s["id"]: s["name"] for s in cfg["sections"]}
    lines = []
    for sid in names:
        lines.append(f"\n## {sid}")
        for i, it in enumerate(items):
            if it["section"] == sid:
                lines.append(f"[{i}] ({it['source']}) {it['title']} — {it['desc'][:220]}")
    prompt = PROMPT.format(
        max_n=cfg["settings"]["max_per_section"],
        sections=", ".join(f"{k} ({v})" for k, v in names.items()),
        news="\n".join(lines)[:60000],
    )
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.3,
        "response_format": {"type": "json_object"},
    }
    for attempt in range(3):
        try:
            r = requests.post(url, json=body, timeout=90,
                              headers={"Authorization": f"Bearer {key}"})
            if r.status_code == 429:
                time.sleep(20 * (attempt + 1))
                continue
            r.raise_for_status()
            return json.loads(r.json()["choices"][0]["message"]["content"])
        except Exception as e:  # noqa: BLE001
            log(f"IA tentativo {attempt + 1} fallito: {e}")
            time.sleep(5)
    return None


# ---------------------------------------------------------------- composizione

def build(items: list[dict], failed: list[str], ai: dict | None, cfg: dict, now: datetime) -> dict:
    max_n = cfg["settings"]["max_per_section"]
    sections = []
    for sec in cfg["sections"]:
        out = []
        picked = (ai or {}).get("sezioni", {}).get(sec["id"]) if ai else None
        if picked:
            for p in picked[:max_n]:
                try:
                    src = items[int(p["id"])]
                except (KeyError, ValueError, IndexError, TypeError):
                    continue
                out.append({"title": p.get("titolo") or src["title"],
                            "summary": p.get("riassunto", ""),
                            "source": src["source"], "url": src["url"], "time": src["time"]})
        else:  # ripiego senza IA: i più recenti, una fonte alla volta
            pool = sorted((i for i in items if i["section"] == sec["id"]),
                          key=lambda i: i["time"] or "", reverse=True)
            seen = set()
            for it in pool:
                key = it["title"].lower()[:60]
                if key in seen:
                    continue
                seen.add(key)
                out.append({"title": it["title"], "summary": it["desc"][:200],
                            "source": it["source"], "url": it["url"], "time": it["time"]})
                if len(out) >= max_n:
                    break
        if out:
            sections.append({"id": sec["id"], "name": sec["name"], "items": out})

    first = next((s["items"][0]["title"] for s in sections if s["items"]), "Nessuna notizia")
    return {
        "date": now.date().isoformat(),
        "label": f"{GIORNI[now.weekday()].capitalize()} {now.day} {MESI[now.month - 1]}",
        "generated_at": now.isoformat(timespec="minutes"),
        "intro": (ai or {}).get("apertura") or "",
        "push": ((ai or {}).get("notifica") or first)[:140],
        "ai": bool(ai),
        "sections": sections,
        "failed_sources": failed,
        "count": sum(len(s["items"]) for s in sections),
    }


def save(b: dict) -> None:
    ARCHIVE.mkdir(parents=True, exist_ok=True)
    text = json.dumps(b, ensure_ascii=False, indent=1)
    (DATA / "latest.json").write_text(text, encoding="utf-8")
    (ARCHIVE / f"{b['date']}.json").write_text(text, encoding="utf-8")
    days = sorted((p.stem for p in ARCHIVE.glob("*.json")), reverse=True)
    for old in days[60:]:  # tiene due mesi
        (ARCHIVE / f"{old}.json").unlink()
    index = []
    for d in days[:60]:
        j = json.loads((ARCHIVE / f"{d}.json").read_text(encoding="utf-8"))
        index.append({"date": d, "label": j["label"], "push": j["push"], "count": j["count"]})
    (DATA / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------- notifica

def push(b: dict) -> bool:
    sub, vapid = os.environ.get("PUSH_SUBSCRIPTION"), os.environ.get("VAPID_PRIVATE_KEY")
    if os.environ.get("DRY_RUN") == "1":
        log("DRY_RUN: notifica non inviata.")
        return True
    if not sub or not vapid:
        log("Notifica saltata: mancano PUSH_SUBSCRIPTION o VAPID_PRIVATE_KEY.")
        return False
    from pywebpush import WebPushException, webpush
    payload = {"title": f"☀️ {b['label']}", "body": b["push"],
               "url": os.environ.get("APP_URL", "./"), "date": b["date"]}
    try:
        webpush(json.loads(sub), json.dumps(payload, ensure_ascii=False),
                vapid_private_key=vapid.strip(),
                vapid_claims={"sub": "mailto:briefing@example.com"}, ttl=6 * 3600)
        log("Notifica inviata.")
        return True
    except WebPushException as e:
        code = getattr(e.response, "status_code", None)
        if code in (404, 410):
            log("::error::Il telefono non è più iscritto (codice %s). Apri l'app, "
                "Impostazioni > Attiva notifiche e copia di nuovo il codice nel secret "
                "PUSH_SUBSCRIPTION." % code)
        else:
            log(f"::error::Notifica fallita: {e}")
        return False


# ---------------------------------------------------------------- main

def set_output(key: str, value: str) -> None:
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


def generate() -> int:
    cfg = yaml.safe_load((ROOT / "config" / "sources.yaml").read_text(encoding="utf-8"))
    now = datetime.now(ROME)
    force = os.environ.get("FORCE") == "1"
    s = cfg["settings"]
    if not force:
        if (now.hour, now.minute) < (s["target_hour"], s["target_minute"]):
            log(f"Troppo presto ({now:%H:%M}), riprovo al prossimo giro.")
            set_output("made", "false")
            return 0
        if (ARCHIVE / f"{now.date().isoformat()}.json").exists():
            log("Briefing di oggi già fatto.")
            set_output("made", "false")
            return 0

    log(f"Leggo {len(cfg['sources'])} fonti…")
    items, failed = collect(cfg)
    log(f"{len(items)} notizie raccolte, {len(failed)} fonti non raggiunte.")
    ai = summarize(items, cfg) if items else None
    b = build(items, failed, ai, cfg, now)
    save(b)
    log(f"Briefing salvato: {b['count']} notizie in {len(b['sections'])} sezioni (IA: {b['ai']}).")
    set_output("made", "true")
    return 0


def send() -> int:
    b = json.loads((DATA / "latest.json").read_text(encoding="utf-8"))
    return 0 if push(b) else 1


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "generate"
    sys.exit({"generate": generate, "push": send}[cmd]())

