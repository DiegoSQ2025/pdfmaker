# PDFMaker

Editor PDF che gira nel browser: unire, dividere, riordinare, ruotare ed eliminare pagine, modificare il testo già presente, aggiungere testo, immagini, firma, numeri di pagina e filigrana, oscurare dati sensibili. **I file non lasciano mai il tuo computer**: l'elaborazione è fatta dal browser con pdf-lib e PDF.js.

## Funzionalità

- **Caricamento multiplo** — trascina più PDF nella pagina o selezionali. Anche le **immagini** (PNG, JPEG, WebP, GIF…) vengono accettate e diventano pagine A4.
- **Unione e riordino** — trascina le miniature per riordinare le pagine di tutti i file
- **Rotazione, duplicazione, eliminazione** di singole pagine
- **Dividi** — spezza il documento ogni N pagine oppure per intervalli (`1-3, 5, 7-9`); ottieni un archivio ZIP con un PDF per ogni parte
- **Numeri di pagina** — sei posizioni, quattro formati (`1`, `Pagina 1`, `1 / 10`, `Pagina 1 di 10`), numero iniziale e dimensione
- **Filigrana** — testo diagonale o orizzontale, con colore e intensità
- **Testo libero** — dimensione, colore e grassetto; doppio clic per modificarlo
- **Immagini e firma a mano libera** — si spostano e si ridimensionano trascinando l'angolo
- **Oscura** — vedi sotto
- **Zoom** — pulsanti − / + e "Adatta"; il livello viene ricordato nel browser
- **Elimina elementi** — selezionali e premi Canc

I numeri di pagina e la filigrana compaiono in anteprima sulle miniature e vengono applicati al PDF scaricato (e alle parti create con "Dividi").

### Oscura: come funziona davvero

Una casella nera disegnata sopra il testo **non lo elimina**: resterebbe selezionabile e copiabile. Per questo, nel PDF scaricato ogni pagina con almeno una casella di oscuramento viene **trasformata in un'immagine** con le caselle impresse: sotto non c'è più nessun testo. La conseguenza è che quelle pagine non hanno più testo selezionabile né ricercabile (le altre pagine restano invariate). I metadati del documento originale non vengono copiati.

## Uso online (senza installare nulla)

Il sito è statico e funziona senza backend:

1. Abilita GitHub Pages sul repository: **Settings → Pages** → Source: *Deploy from a branch* → branch `main`, cartella `/ (root)` → Save
2. L'app sarà raggiungibile all'indirizzo `https://<utente>.github.io/pdfmaker/`

Le librerie (pdf-lib, PDF.js) sono nella cartella `vendor/`: nessun CDN.

## Avvio locale (opzionale)

```bash
npm install
npm start
```

Apri http://localhost:3000 (porta configurabile con `PORT`). Non richiede permessi di amministratore: le dipendenze vivono nella cartella `node_modules` del progetto. Il server pubblica solo l'interfaccia (`index.html`, `css`, `js`, `shared`, `vendor`) e l'API descritta sotto; l'interfaccia web non lo usa per elaborare i PDF.

## Architettura

| Parte    | Tecnologia                                                         |
| -------- | ------------------------------------------------------------------ |
| Frontend | HTML/CSS/JavaScript puro + PDF.js (anteprime) + pdf-lib (modifica) |
| Condiviso | `shared/export-core.js` (costruzione del PDF), `shared/zip.js` (ZIP e intervalli) |
| Backend opzionale | Node.js + Express + Multer + pdf-lib (stesso `export-core`) |

Le anteprime sono disegnate solo per le pagine vicine alla vista e liberate quando escono, così anche i PDF da centinaia di pagine restano gestibili. Modificare un elemento ridisegna solo la sua pagina.

Le coordinate sono gestite correttamente per pagine ruotate (90°/180°/270°) e per pagine con MediaBox/CropBox che non parte da (0,0).

## Test

```bash
npm test                       # DOM (jsdom) + regressioni in browser reale
npm run test:regressioni       # solo regressioni; CHROME_PATH=/percorso/browser se serve
npm start &                    # poi, con il server attivo:
node scripts/test-export.js
node scripts/test-simulations.js
```

`test-regressions.js` apre l'app in un browser vero con PDF di prova e verifica, tra l'altro: rotazione con annotazioni, oscuramento reale (il testo non è più estraibile), simbolo €, assenza di pagine duplicate, posizione degli elementi su tutte le rotazioni e con MediaBox spostato, nessun invio di file in rete, Dividi, numeri di pagina, filigrana e immagini come pagine.

## API (opzionale)

### `GET /api/health`

Verifica di stato.

### `POST /api/export`

- `files` — uno o più PDF (multipart, campo `files`)
- `spec` — JSON con:
  - `pages`: `[{ file, page, rotation, flatten? }]` ordine e rotazione (0/90/180/270) delle pagine di uscita. `flatten` (`{ image, width, height }`, PNG/JPEG in data URL, dimensioni in punti PDF) sostituisce la pagina con un'immagine ed è **obbligatorio** per le pagine con annotazioni `redact`
  - `annotations`: `[{ kind: "text" | "image" | "redact", page, x, y, ... }]` coordinate in punti PDF, origine in alto a sinistra dell'area visibile della pagina
    - testo: `text`, `size`, `color` (hex), `bold`
    - immagine: `w`, `h`, `image` (data URL PNG/JPEG)
    - oscura: `w`, `h` (già impresso nell'immagine `flatten`; senza `flatten` la richiesta è rifiutata con 400 perché il testo sotto resterebbe leggibile)
  - `watermark` (opzionale): `{ text, size, opacity, color, angle }`
  - `pageNumbers` (opzionale): `{ position, format, start, size, margin, color }` con `format` che usa `{n}` e `{N}`

Risposta: il PDF generato.

## Modifica del testo esistente

Strumento **Modifica**: clicca su una riga di testo del PDF, cambia il testo e premi *Applica*. La riga originale viene coperta e al suo posto viene scritto il nuovo testo (Helvetica; dimensione e colore sono letti dalla pagina).

- Con **"Elimina davvero il testo originale"** attivo (predefinito) la pagina viene appiattita in immagine: il vecchio valore non è più copiabile, ma il resto di quella pagina non è più testo selezionabile.
- Senza, il vecchio testo resta nel file, solo nascosto: va bene per correzioni non sensibili.
- Non funziona su scansioni (non c'è testo) né su testo ruotato rispetto alla pagina.
