# seesome.art (`museum-tracker`) — Agent Instructions

## Product Context
- **Audience:** Paris residents and frequent Paris art visitors (local discovery, repeat weekly use).
- **Out of scope:** Tourist acquisition flows, multi-city expansion, and complex ML/embedding infrastructure.
- **Core shift:** Move from a filter-heavy catalog database to a curated, zero-friction discovery experience built around 5 horizontal carousels, lightweight taste profiling, and an instant search/browse escape hatch.

## Key References
- **Authoritative design spec:** `docs/DESIGN.md` — single source of truth for UX, copy, labels, tags, scoring, and phased scope.
- **Visual/interaction reference:** `docs/seesome-prototype.html` — clickable mobile prototype for layout, CSS scroll-snap, and interaction feel. **Where labels or rules conflict, `docs/DESIGN.md` wins** (the prototype still contains legacy labels such as `Radar`, `My Radar`, `On Your Radar`, and `Just Opened`).

## Current Naming (Do Not Revert)
- **Bottom nav (4 tabs):** `Discover` · `Search` · `My List` · `Profile`
- **`Discover` rows (5 carousels, no extra Museums/Galleries tab):**
  1. `Closing Soon`
  2. `Under the Radar` (unpersonalized manual picks + 1-line note)
  3. `Major Shows`
  4. `New & Opening` (museums/institutions + Tier 1 galleries)
  5. `At the Galleries` (Tier 2 galleries)
- **Wildcard pill:** `Something different`
- **Card actions:** `Must See` (active: `★ On List`) · `Seen` (inline `Loved it` / `It was okay` / `Skip`) · `Ignore` (`Hidden · Undo` toast)

## Stack & Repository Conventions
- **Runtime & Hosting:** Node.js + Express 5 (`main.ts` and modular routers in `routes/`), hosted on Render (`DATA_DIR` controls persistent SQLite/cache paths).
- **TypeScript & Build:** Build with `npm run build` (`tsc` → `dist/`), run with `npm start` (`node dist/main.js`). Use modern ES6+ syntax, explicit types over `any`, and extensionless local imports (e.g., `import db from './database'`) matching `tsconfig.json`. Prefer small, pure, testable TypeScript modules and minimal external dependencies.
- **Database (`better-sqlite3`):**
  - Synchronous SQLite driver against `museums.db` (`database.ts`). Use `.get()`, `.all()`, or `.run()` with parameterized queries (`WHERE id = ?`) and wrap bulk writes in `db.transaction(() => { ... })`.
  - Follow the existing additive `try/catch` `ALTER TABLE` pattern in `database.ts`. Never introduce destructive migrations or swap database engines.
- **Ingestion, Caching & Secrets:**
  - Institutional Paris data comes from Open Data Paris, cached for 24 hours in `exhibitions_cache.json` and tracked via `sync_state` (`catalog.ts`, `fetchExhibitions.ts`), supplemented by manual/curated entries.
  - Keep all API keys and LLM credentials in environment variables. Run LLM tag ingestion only once per exhibition (`WHERE tags IS NULL`).
- **Auth & Sessions:** Passwordless magic links via `crypto` tokens emailed through Resend (`routes/auth.ts`); sessions stored in `sessions.db` via `express-session` + `connect-sqlite3` (`req.session.userId`).
- **Templates, Localization & Styling:**
  - EJS views (`views/`) and static assets (`public/`). Global locals (`res.locals.lang`, `res.locals.t`, `res.locals.isAdmin`) are wired in `main.ts`.
  - Support English (`en`) and French (`fr`) via `t('key')` in `translations.ts` rather than hardcoding UI copy.
  - Keep HTML/CSS modern, restrained, and focused on the artwork and user actions; avoid emojis, bright distracting colors, or visual clutter.

## Workflow Expectations
1. **Check in-flight work first:** Before starting major changes, inspect `git status` and recent commits, and report anything half-done or broken before editing files.
2. **Work in small, verifiable phases:** Follow the phased plan in `docs/DESIGN.md` Section 13. Call out conflicts with existing code, schema, or routes before writing code.
3. **Preserve unbuilt hooks only as stubs:** Add schema columns for Tier 1/Tier 2 galleries and vernissage dates during the schema phase, but leave gallery newsletter parsing/ingestion out of the initial UI redesign unless asked.
4. **Keep this file lean:** Mimic existing file conventions and move domain-specific deep dives into `.agents/rules/` only if the repo outgrows a single file.
