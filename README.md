# Mattino

App personale per il briefing del mattino. Gira tutta gratis su GitHub:

- **GitHub Actions** ogni mattina legge i feed RSS di `config/sources.yaml`, li fa riassumere all'IA (Groq o Mistral) e salva il briefing in `data/`.
- **GitHub Pages** ospita l'app (una PWA: si installa sul telefono come un'app vera, funziona anche offline).
- **Web Push** manda la notifica al telefono quando il briefing è pronto. Non serve nessun PC acceso.

## Installazione (una volta sola, ~20 minuti)

### 1. Crea il repository
1. Su github.com → **New repository** → nome `mattino` → **Public** (Pages gratis richiede repo pubblico; dentro ci sono solo notizie, le chiavi stanno nei secret).
2. Carica tutto il contenuto di questa cartella, compresa la cartella nascosta `.github`.
   Dal mini PC (WSL) è il modo più sicuro:
   ```bash
   cd mattino
   git init -b main && git add . && git commit -m "Prima versione"
   git remote add origin https://github.com/TUONOME/mattino.git
   git push -u origin main
   ```

### 2. Attiva Pages
**Settings → Pages → Build and deployment → Source: GitHub Actions.**
(Il workflow partito in automatico col push del punto 1 fallisce perché Pages non era ancora attivo: è normale, ignoralo.)

### 3. Inserisci le chiavi
**Settings → Secrets and variables → Actions → New repository secret:**

| Nome | Valore |
|---|---|
| `LLM_API_KEY` | la tua chiave Groq (console.groq.com → API Keys) |
| `VAPID_PRIVATE_KEY` | la riga che trovi nel file `SEGRETI.txt` |

Facoltativo, scheda **Variables**: `LLM_PROVIDER` = `mistral` se vuoi usare Mistral invece di Groq (in quel caso `LLM_API_KEY` è la chiave Mistral).

### 4. Primo giro
**Actions → Briefing → Run workflow.** Dopo ~2 minuti l'app è online su
`https://TUONOME.github.io/mattino/` (il link compare anche nel riepilogo del workflow).

### 5. Installa sul telefono
1. Apri il link con **Chrome** sul S25 → menu ⋮ → **Aggiungi a schermata Home → Installa**.
2. Apri l'app → **Impostazioni → Attiva** e consenti le notifiche. Il codice viene copiato.
3. Sempre dal telefono, su GitHub: aggiungi il secret `PUSH_SUBSCRIPTION` e incolla il codice.
4. **Actions → Briefing → Run workflow** di nuovo: deve arrivarti la notifica.

### 6. Samsung: non saltare questo
**Impostazioni → App → Chrome → Batteria → Senza restrizioni.**
One UI mette in pausa le app che usi poco e può ritardare le notifiche.

## Uso quotidiano

- Il briefing parte da solo dopo le **6:25** (ora italiana). GitHub a volte ritarda di 5-20 minuti; c'è un giro di recupero alle 7:10 (8:10 con l'ora legale).
- Se la notifica non arriva, GitHub ti manda una mail con l'errore. Se dice "il telefono non è più iscritto": app → Impostazioni → Riattiva → incolla il nuovo codice nel secret.
- Rifare il briefing a mano: **Actions → Briefing → Run workflow**.

## Personalizzare

- **Fonti e sezioni**: `config/sources.yaml`. Basta modificarlo su GitHub dal browser; le fonti che non rispondono sono elencate in fondo al briefing.
- **Orario**: `target_hour` / `target_minute` nello stesso file, e gli orari `cron` in `.github/workflows/briefing.yml` (sono in UTC).
- **Grafica**: colori in cima a `app/app.css`.
- **Meteo**: la scheda è già al suo posto, funzione `weatherCard()` in `app/app.js`. Quando il modulo meteo è pronto, il workflow può scrivere `data/meteo.json` e l'app lo legge da lì.

## Struttura

```
.github/workflows/briefing.yml   automazione (mattina + pubblicazione app)
backend/briefing.py              raccolta feed, IA, notifica
config/sources.yaml              fonti e impostazioni
app/                             l'app (HTML, CSS, JS, service worker, icone)
data/                            briefing generati (latest, archivio 60 giorni)
```
