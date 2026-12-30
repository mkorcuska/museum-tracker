## Addendum: Weekly Triage, Bilingual Curation & Contributor Nominations

### Goals
- Support a ~10-minute weekly curation ritual centered on discovery and fast sign-off instead of search + drawer editing.
- Give English and French equal standing across UI copy, tags, editorial notes, and emails.
- Let approved contributors nominate existing exhibitions right after marking them `Seen`, using the same weekly queue and laying the groundwork for future co-curators and user avatars.

### 1. Data Model (SQLite)

> Migration note: Inspect the existing `users` and `exhibitions` schemas first. If an `is_admin` column exists, migrate `is_admin = 1` rows to `role = 'admin'`. Map any currently pinned shows to `triage_status = 'pinned'`, and consider backfilling older/already-live rows to `'approved'` so the initial `/admin/curation` queue starts with upcoming/newly ingested exhibitions rather than the full historical catalog.

```sql
-- Role-based access & profile fields on users
ALTER TABLE users ADD COLUMN role           TEXT NOT NULL DEFAULT 'user'; -- 'user' | 'contributor' | 'co_curator' | 'admin'
ALTER TABLE users ADD COLUMN display_name   TEXT NULL;                    -- e.g. "Claire" or "Claire M."
ALTER TABLE users ADD COLUMN avatar_url     TEXT NULL;                    -- reserved for future avatar stack
ALTER TABLE users ADD COLUMN preferred_lang TEXT NOT NULL DEFAULT 'en';   -- 'en' | 'fr'

-- Triage & bilingual editorial fields on exhibitions
ALTER TABLE exhibitions ADD COLUMN source_type         TEXT    NOT NULL DEFAULT 'museum_api'; -- 'museum_api' | 'gallery_newsletter' | 'manual'
ALTER TABLE exhibitions ADD COLUMN triage_status       TEXT    NOT NULL DEFAULT 'new';        -- 'new' | 'approved' | 'pinned' | 'hidden' | 'snoozed'
ALTER TABLE exhibitions ADD COLUMN snoozed_until       TEXT    NULL;                          -- ISO date; resurfaces to 'new' when reached
ALTER TABLE exhibitions ADD COLUMN reviewed_at         TEXT    NULL;                          -- ISO timestamp
ALTER TABLE exhibitions ADD COLUMN reviewed_by_user_id INTEGER NULL REFERENCES users(id);     -- optional audit trail
ALTER TABLE exhibitions ADD COLUMN noise_flag          INTEGER NOT NULL DEFAULT 0;            -- 0/1 (talk, workshop, duplicate, non-exhibition)
ALTER TABLE exhibitions ADD COLUMN ai_score            INTEGER NULL;                          -- 0–100 Under-the-Radar / Pépites score
ALTER TABLE exhibitions ADD COLUMN ai_rationale        TEXT    NULL;                          -- internal EN summary (admin/co_curator only)
ALTER TABLE exhibitions ADD COLUMN ai_draft_note_en    TEXT    NULL;                          -- frozen original draft; not exposed publicly
ALTER TABLE exhibitions ADD COLUMN ai_draft_note_fr    TEXT    NULL;                          -- frozen original draft; not exposed publicly
ALTER TABLE exhibitions ADD COLUMN ai_sources          TEXT    NULL;                          -- JSON [{ title, url }]
ALTER TABLE exhibitions ADD COLUMN editorial_note_en   TEXT    NULL;                          -- public when triage_status = 'pinned'
ALTER TABLE exhibitions ADD COLUMN editorial_note_fr   TEXT    NULL;                          -- public when triage_status = 'pinned'
ALTER TABLE exhibitions ADD COLUMN pinned_at           TEXT    NULL;

-- Contributor nominations (single source of truth for Lane 1, credits & future avatars)
CREATE TABLE show_nominations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  exhibition_id  INTEGER NOT NULL REFERENCES exhibitions(id),
  user_id        INTEGER NOT NULL REFERENCES users(id),
  note           TEXT    NULL,                         -- raw EN or FR comment
  status         TEXT    NOT NULL DEFAULT 'pending',   -- 'pending' | 'accepted' | 'dismissed'
  created_at     TEXT    NOT NULL,
  reviewed_at    TEXT    NULL,
  UNIQUE(exhibition_id, user_id)
);
```

**Visibility boundary:**
- Public endpoints and email digests return only `editorial_note_en` / `editorial_note_fr` and attribution derived from `accepted` `show_nominations` (only when `triage_status = 'pinned'`).
- All `ai_*` columns, `reviewed_by_user_id`, and `pending`/`dismissed` nominations remain restricted to `admin` and `co_curator` endpoints.

---

### 2. Equal EN / FR Experience

- **UI dictionary & tags:** Store interface strings in a paired `en` / `fr` dictionary. Store the 17 canonical tags as stable IDs mapped to `{ en, fr }` display labels. Keep exhibition titles and venue names canonical; format dates using the active locale (e.g., `24 Jan 2027` vs. `24 janv. 2027`).
- **Locale resolution:**
  1. Logged-in user: `users.preferred_lang`
  2. Guest: browser locale (`Accept-Language` / `navigator.language`), falling back to `'en'`
  3. Explicit `EN | FR` toggle in the header or `Profile`, persisted to `localStorage` for guests and to `users.preferred_lang` for logged-in users.
  4. Transactional magic-link emails and future weekly digests follow `users.preferred_lang`.
- **Discover row labels:**

| English | French | Notes |
| :--- | :--- | :--- |
| `Closing Soon` | `Derniers jours` | — |
| `Under the Radar` | `Pépites cachées` | Short pill badge: `Pépite` |
| `Major Shows` | `Grandes expos` | — |
| `New & Opening` | `Nouveautés` | — |
| `At the Galleries` | `En galerie` | Hide row when 0 shows match |

- **Card action labels (mobile-compact):**
  - EN: `+ List` (`✓ On List`) · `Seen` · `Ignore`
  - FR: `+ Liste` (`✓ Liste`) · `Vu` · `Ignorer`
- **Bilingual note fallback:** Render `preferred_lang` first; if empty, fall back to whichever language is populated. `/admin/curation` displays a soft warning before pinning if either language input is blank.

---

### 3. Two-Stage Gemini Prep Pass & Collective Voice Learning

Trigger after weekly ingest (and when exposing a scheduled trigger on Render, invoke a secret-protected endpoint on the web service so it can access the persistent SQLite disk—Render cron jobs have ephemeral disks). Before scoring, resurface any rows where `triage_status = 'snoozed' AND snoozed_until <= date('now')` back to `'new'`.

Use the `@google/genai` SDK (Interactions API: `response_format: { type: 'text', mime_type: 'application/json', schema }`, `store: false`, reading `interaction.output_text`).

- **Stage A — Bulk triage & tagging (`gemini-3.5-flash-lite`):**
  Runs on all `new` unreviewed rows alongside 17-tag assignment. Place `ai_rationale` before `ai_score` in the JSON schema so reasoning precedes scoring. Outputs `tags`, `noise_flag`, `ai_rationale`, and `ai_score` (`0–100`).
- **Stage B — Shortlist & parallel bilingual drafts (`gemini-4-hydrogen` or `gemini-helium`):**
  Runs on the top ~15–25 non-noise candidates. Gate `tools: [{ type: 'google_search' }]` behind `ENABLE_SEARCH_GROUNDING` (Paid tier only; keep `false` on Free tier so drafts rely on ingested descriptions).
  - Writes `ai_draft_note_en` and `ai_draft_note_fr` **independently in parallel** in the same JSON call (not EN → FR translation) so French reads naturally.
  - Captures citation URLs (`url_citation`) in `ai_sources`.
  - Do not overwrite `ai_draft_note_en` / `ai_draft_note_fr` when humans edit notes at Pin time, so the anti-echo diff stays intact.
- **Shared curatorial voice (pooled across all curators):**
  - Baseline (until edited pins exist): one concise sentence, concrete reason to visit, avoid press-release adjectives (*sweeping*, *luminous*, *must-see*, *incontournable*, *bouleversant*).
  - Ongoing: pull the 6 most recent pinned human-edited notes per language across all `admin` and `co_curator` edits (excluding untouched AI drafts to avoid reinforcing model phrasing):

```sql
-- EN voice pool (mirror the same query for editorial_note_fr / ai_draft_note_fr)
SELECT editorial_note_en FROM exhibitions
WHERE triage_status = 'pinned'
  AND editorial_note_en IS NOT NULL
  AND TRIM(editorial_note_en) != ''
  AND editorial_note_en != COALESCE(ai_draft_note_en, '')
ORDER BY pinned_at DESC
LIMIT 6;
```

- **Cost guardrail:** On Paid tier billing, Search grounding shares 5,000 free search requests/month across Gemini 3+ models (~$14/1,000 thereafter, capped at 1,500/day). Grounding ~15–25 shows/week generally stays well within that allowance.

---

### 4. Weekly `/admin/curation` Queue & Role Manager

Accessible to `admin` and `co_curator` (`Users & Roles` tab restricted to `admin` only). Designed as a compact, single-screen Inbox Zero workflow without drawer-hopping:

- **Lane 1 — Pending Nominations (`show_nominations.status = 'pending'`):**
  Grouped by `exhibition_id` so multiple tips on the same show render as one row displaying each contributor's name and raw note. Includes an optional **"Draft EN/FR"** button to turn raw contributor comment(s) into paired one-sentence drafts while preserving the raw quote(s) above the inputs. Pinning marks all pending nominations on that show as `accepted`.
- **Lane 2 — AI Shortlist (`triage_status = 'new' AND noise_flag = 0`, ordered by `ai_score DESC`):**
  Shows thumbnail, title, venue, arrondissement, dates, `source_type` badge, clickable `ai_sources`, internal `ai_rationale`, and two stacked single-line inputs pre-filled with `ai_draft_note_en` and `ai_draft_note_fr`.
- **Collapsed Lane 3 — `Noise / Low Score`:**
  Quick skim safety valve for shows flagged as noise or scoring low.
- **Row actions:**
  - **Pin** → saves inline text to `editorial_note_en` / `editorial_note_fr` (leaving `ai_draft_note_*` intact), sets `triage_status = 'pinned'`, `pinned_at`, `reviewed_at`, and `reviewed_by_user_id`.
  - **OK** → sets `triage_status = 'approved'`, `reviewed_at`, and `reviewed_by_user_id`.
  - **Hide** → sets `triage_status = 'hidden'` (excluded from Discover/Search), sets `reviewed_at` and `reviewed_by_user_id`.
  - **Snooze** → sets `triage_status = 'snoozed'` and `snoozed_until` (e.g., 14 days before opening).
- **Header helpers:** Active `Under the Radar` / `Pépites cachées` pin count + **"Mark remaining visible as OK"**.
- **`Users & Roles` tab (`admin` only):** Search users by email/name, update `role`, and edit `display_name`.

---

### 5. `Seen → Suggest` Contributor Flow & Attribution

- **Eligibility:** Logged-in users with `role IN ('contributor', 'co_curator', 'admin')` only.
- **Trigger:** When toggling `Seen` / `Vu` **on** for an exhibition where `triage_status != 'pinned'` and the user has no existing row in `show_nominations` for that show.
- **UX:** Non-blocking confirmation toast (`Marked as Seen · Suggest it?` / `Vu · Le suggérer ?`) plus a quiet inline link inside the detail drawer's `Seen` state. Opens a compact input for one optional sentence (blank submissions are accepted).
- **Attribution payload** (computed from `accepted` rows ordered by `created_at ASC`, skipping users with empty `display_name` rather than leaking an email prefix):
  `{ users: [{ id, display_name, avatar_url }], total, label }`

| Accepted count | EN label | FR label |
| :--- | :--- | :--- |
| `1` | `Suggested by {Name}` | `Suggéré par {Name}` |
| `2` | `Suggested by {Name} + 1 other` | `Suggéré par {Name} + 1 autre` |
| `3+` (`N = total - 1`) | `Suggested by {Name} + {N} others` | `Suggéré par {Name} + {N} autres` |

---

### Deferred / Out of Scope for This Phase
- New-show user submissions from external URLs (depends on wider user base + deduping).
- Automated weekly email digest cron wiring and Resend tier decision (free tier caps at 100 emails/day UTC / 3,000/month).
- Avatar stack rendering in the UI (data shape already reserves `avatar_url`).

### Verification Criteria
- Public API responses omit `ai_*` columns, `reviewed_by_user_id`, and `pending`/`dismissed` nominations.
- Editing a draft and pinning leaves `ai_draft_note_en` / `ai_draft_note_fr` unchanged and surfaces the edited note in the anti-echo query.
- Unprivileged `'user'` accounts do not see the `Seen → Suggest` prompt and receive `403` on `/admin/curation` and nomination endpoints.
- Two `contributor` nominations on the same show group into one Lane 1 row, both flip to `'accepted'` on Pin, and public attribution displays `+ 1 other` / `+ 1 autre`.
- Empty `At the Galleries` / `En galerie` row stays hidden on Discover; switching `EN | FR` updates nav, row titles, tags, card buttons, dates, and editorial notes consistently.