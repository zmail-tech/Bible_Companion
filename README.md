# Bible Companion

Bible Companion is a server-driven, multi-user Bible reader with AI commentary,
review quizzes, notes, and Prayer Companion. The web app is an installable PWA;
Android support and a custom F-Droid repository are included.

The reader uses BSB with Strong's numbers. Accounts, settings, notes, prayer
lists, and reading tabs are persisted in PostgreSQL.

## Features

### Bible reading and study

- Complete 66-book BSB text, loaded on demand from `data/books/*.json` and
  gzip-compressed by nginx. Books are cached in the browser after loading.
- Strong's number annotations, chapter headings, book/chapter navigation, and
  multiple reading tabs.
- Eight AI intents: Commentary, Reference Verses, Context & Background, Word
  Study, Modern Application, Study Questions, Summary, and Cross-Commentary.
- Follow-up chat on AI responses and AI-generated multiple-choice review quizzes.
- Per-user Markdown notes with preview, copy, and export.
- Thinking effort: Off, Minimal, Low, Medium (default), High, XHigh, or Max.
  Requests use the top-level `reasoning_effort` field. If a provider rejects an
  effort, the client clamps it to a supported level or omits it and retries.

### Prayer Companion

- Markdown prayer lists with preview, AI enhancement, and undo.
- Named email recipients, customizable greeting/subject, copy, and `mailto:` email.
- Prayer lists and recipients are saved to the signed-in user's account.

### Accounts and AI providers

- Multi-user accounts with 30-day HttpOnly cookie sessions, PBKDF2 password
  hashing, and a 15-character password minimum; the first account is admin.
- TOTP MFA with backup codes; active and pending TOTP secrets are Fernet-encrypted
  in PostgreSQL using `MFA_ENCRYPTION_KEY`.
- Login/registration rate limiting, self-service password changes, an admin
  registration toggle, and user management under **Settings → Users**.
- Multiple OpenAI-compatible providers (OpenAI, LiteLLM, Ollama, and others).
  FastAPI proxies AI requests and keeps API keys on the server; the browser gets
  only a masked key-presence flag. One selected model serves all AI features.

### Interface and platforms

- Light (Classic), Dark, and Modern (Slate) themes.
- Responsive mobile layout with tap-tap range selection, long-press verse
  toggling, a sticky copy chip, compact header, merged mode tabs, and `100dvh`
  sizing.
- Installable PWA. The service worker caches the app shell and fetched static/data
  assets; authentication, account state, and AI API traffic require the server.
- Android app with native login, instance selection, session checks, cookie
  handoff, and Production/Test icon shortcuts.

## Architecture

```text
.
├── index.html              # Single-page web app and login/settings UI
├── manifest.json           # PWA manifest
├── sw.js                   # Service worker and offline fallback
├── css/app.css             # Themes and responsive layout
├── js/
│   ├── api.js              # Auth, server state, AI proxy, and admin client
│   ├── app.js              # Reader, AI, prayer, notes, review, and mobile UI
│   ├── bible.js            # On-demand Bible loading and navigation
│   └── settings.js         # Server-backed settings and provider/model UI
├── data/
│   ├── books/              # 66 per-book JSON files
│   └── bsb-strongs.json    # Combined source data used by data scripts
├── server/
│   ├── main.py             # FastAPI auth, state, admin, and AI endpoints
│   ├── db.py               # asyncpg pool and PostgreSQL schema
│   ├── auth.py             # Password hashing and cookie sessions
│   ├── mfa.py              # TOTP, backup codes, and Fernet encryption
│   └── ratelimit.py        # Login/registration sliding-window limits
├── android/                # Capacitor Android shell and native login
├── fdroid/                 # Custom F-Droid repo config, metadata, and output
├── bibles/                 # BSB source EPUB
├── bsb-data/               # BSB preprocessing pipeline and source data
├── scripts/                # Bible JSON build/conversion helpers
├── nginx.conf              # Static hosting, gzip, and /api/ reverse proxy
├── Dockerfile              # nginx web image
└── docker-compose.yml      # web, API, and internal PostgreSQL services
```

nginx serves the static app and proxies `/api/` to FastAPI. FastAPI uses asyncpg
for per-user state and provider credentials; only the web service is published
to the host in the supplied Compose file.

## Setup with Docker Compose

Requirements: Docker with the Compose plugin and, for AI features, an OpenAI-compatible endpoint.

Create `.env` with deployment-specific values:

```dotenv
POSTGRES_PASSWORD=replace-with-a-strong-password
WEB_PORT=7777
ALLOW_REGISTRATION=1
MFA_ENCRYPTION_KEY=paste-a-valid-fernet-key
```

Generate a Fernet key without installing Python dependencies on the host:

```bash
docker run --rm --entrypoint python \
  ghcr.io/zmail-tech/bible_companion_api:latest \
  -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
```

Start the three services from the repository root:

```bash
docker compose up -d --build
# Open http://localhost:7777
```

PostgreSQL data is stored in the `pgdata` volume. The `db` and `api` services are
internal-only; set `WEB_PORT` to publish the web/nginx service on another port.
For pre-built release images, use `docker compose pull && docker compose up -d`.

## First run

1. Open the web app and choose **Create account**. The first account becomes the
   administrator; choose a password of at least 15 characters.
2. Under **Settings → Account**, enable TOTP MFA if `MFA_ENCRYPTION_KEY` is set,
   scan the QR code, and save the one-time backup codes.
3. Under **Settings → Providers**, add an OpenAI-compatible base URL (for example,
   `https://api.openai.com/v1`) and API key; the server appends `/chat/completions`.
   Under **Settings → Models**, select a model and thinking effort, then save.
4. Administrators can disable open registration and create, reset, promote, or
   remove users under **Settings → Users**.

## Deployments

| Environment | Compose directory | Web port | HTTPS URL |
| --- | --- | ---: | --- |
| Production | `/opt/docker/bible-companion` | 7777 | `https://bible.zmailapp.org` |
| Test | `/opt/docker/bible-companion-test` | 7778 | `https://testbible.zmailapp.org` |

## Android and F-Droid

Android **1.1.0** (`versionCode 2`) uses native login with Production
(`https://bible.zmailapp.org`, default), Test (`https://testbible.zmailapp.org`),
and custom HTTPS instances. It checks sessions, hands the session cookie to the
WebView, and supports long-press **Open Production** / **Open Test** shortcuts.

Build from the repository root (see [android/README.md](android/README.md) for
JDK, Android SDK, and installation prerequisites):

```bash
cd android
npm install
npx cap sync
(cd android && ./gradlew assembleDebug)
```

The debug APK is `android/android/app/build/outputs/apk/debug/app-debug.apk`
relative to the repository root.

The custom F-Droid repository is configured by `fdroid/config.yml`; generated
files are in `fdroid/repo/`, with QR code `fdroid/qr-code.png`. The deployment
serves it on port **7779**. Signing keys and passwords remain outside Git; app
metadata is in `fdroid/metadata/org.zmailapp.biblecompanion.yml`.

## Release process

1. Develop and test on the `test` branch.
2. Tag `REL-x.y.z`, push the tag, publish a GitHub release, then merge `test`
   into `main`.
3. GitHub Actions builds multi-platform web and API images to
   `ghcr.io/zmail-tech/bible_companion` and `ghcr.io/zmail-tech/bible_companion_api`.
4. On the test deployment, then production, update the containers:

   ```bash
   cd /opt/docker/bible-companion-test   # or /opt/docker/bible-companion
   docker compose pull && docker compose up -d
   ```

## Bible data

The Berean Standard Bible (BSB) is CC0 1.0 with Strong's numbers. `data/books/`
has the 66 runtime JSON files; `data/bsb-strongs.json` feeds `scripts/`. The
`bsb-data/` pipeline converts BSB-USJ/USFM; `bibles/bsb.epub` is the source EPUB.

## License

Original application code is MIT-licensed; see [LICENSE](LICENSE).

BSB text and preprocessing scripts have their own licenses (CC0, CC-BY 4.0,
CC-BY-SA 4.0, public domain, etc.). See [ATTRIBUTION.md](ATTRIBUTION.md) and
[bsb-data/ATTRIBUTION.md](bsb-data/ATTRIBUTION.md) for terms and required credits.

## Acknowledgments

See [ATTRIBUTION.md](ATTRIBUTION.md) for credit to BSB Publishing, Strong's
Concordance, Treasury of Scripture Knowledge, Nave's Topical Bible, and other
sources. AI output may contain mistakes; verify it against trusted sources.
