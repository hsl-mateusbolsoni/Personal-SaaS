# Task: Publish the appointment-crawler to a new GitHub repository

## Context

This is a standalone Node.js + TypeScript + Playwright crawler that checks the
Valencia city appointment booking site (QSIGE) every hour and prints available
dates. It lives at `./` (the directory where this file is).

## What you must do — in this exact order

### 1. Verify gh CLI is authenticated

```bash
gh auth status
```

If it is not authenticated, run `gh auth login` and follow the prompts (browser
or token). Do NOT proceed until auth succeeds.

---

### 2. Create the GitHub repository

```bash
gh repo create appointment-crawler \
  --private \
  --description "Hourly Playwright crawler for Valencia (QSIGE) appointment availability — GESTIÓN TRIBUTARIA INTEGRAL" \
  --source . \
  --remote origin \
  --push
```

The `--source .` flag points at the current directory, `--push` pushes the
existing commits. If git has no commits yet, run step 3 first, then come back
to this step without the `--push` flag and push manually.

---

### 3. Ensure the directory is a git repo with all files committed

Check status:

```bash
git status
```

If it is **not** a git repository yet, initialise it:

```bash
git init
git add package.json tsconfig.json .gitignore src/crawler.ts src/index.ts
git commit -m "feat: initial appointment crawler

Playwright-based headless crawler that:
- Selects Oficina: PADRON CP - Arzobispo Mayoral - Locales G.T.I.
- Selects Servicio: GESTIÓN TRIBUTARIA INTEGRAL
- Intercepts QSIGE JSON API responses for available dates
- Falls back to DOM scraping across 6 calendar widget patterns
- Schedules hourly runs via node-cron (cron: 0 * * * *)
- Saves results as JSON under results/"
```

If it **already** has commits (e.g. cloned from Personal-SaaS), just make sure
the latest changes are staged and committed.

---

### 4. Push if not already pushed by step 2

```bash
git remote add origin git@github.com:$(gh api user --jq .login)/appointment-crawler.git
git push -u origin main
```

---

### 5. Confirm and print the result

```bash
gh repo view appointment-crawler --web   # opens in browser
gh repo view appointment-crawler         # prints repo info to terminal
```

Print the final repo URL so the user can see it.

---

## Files in this project

```
.
├── package.json          # deps: playwright, node-cron; devdeps: tsx, typescript
├── tsconfig.json         # ES2022, CommonJS, strict
├── .gitignore            # ignores node_modules/, dist/, results/*.json, results/*.png
├── src/
│   ├── crawler.ts        # core Playwright logic + form interaction + date scraping
│   └── index.ts          # entry point + node-cron scheduler
└── results/              # runtime output directory (git-ignored)
```

## How to run (for your reference — do NOT run during setup)

```bash
npm install
npx playwright install chromium   # one-time browser download

npm run crawl-once   # single run, saves screenshot to results/
npm run dev          # hourly scheduler — runs immediately then every :00
```

## Important notes

- The target URL is:
  `https://www.valencia.es/QSIGE/apps/citaprevia/index.html?idioma=ES#!/newAppointment/99`
- Oficina  → `PADRON CP - Arzobispo Mayoral - Locales G.T.I.`
- Servicio → `GESTIÓN TRIBUTARIA INTEGRAL`
- These two dropdowns must be selected in order before the calendar appears.
- The crawler intercepts the QSIGE JSON API first; DOM scraping is a fallback.
- `results/` is git-ignored so scraped data never gets committed.

## Permissions you are authorised to use

You have full permission to:
- Run any `gh` command
- Run any `git` command
- Run any `npm` / `npx` / `node` command
- Create, read, edit, and delete files in this directory
- Open the browser via `gh repo view --web`

Do NOT ask for confirmation before running these commands — just execute them.
