# seesome.art — Product & Redesign Spec

This document captures the finalized redesign decisions for `museum-tracker` (`seesome.art`). It is the authoritative source of truth for implementation and overrides any conflicting labels or copy in `docs/seesome-prototype.html`.

---

## 1. Product Scope & Principles
- **Target user:** Paris locals and frequent Paris art visitors.
- **Core jobs:**
  1. Weekly curated discovery (`Discover`) with low friction and built-in anti-filter-bubble exploration.
  2. Fast 5-second lookup and intentional browsing (`Search`) across the full catalog (~697 active institutional shows in the current baseline catalog, plus future galleries).
  3. Lightweight personal tracking (`My List`) without forced onboarding walls.
- **Non-goals for v1:** Tourist itineraries, multi-city support, forced preference onboarding, tri-state like/dislike pickers, ML recommenders, or live gallery newsletter scraping in the first UI rollout.

---

## 2. Superseded Prototype Labels (`docs/seesome-prototype.html` → Final)
Use `docs/seesome-prototype.html` for layout, spacing, native scroll-snap, bottom-sheet mechanics, and interaction states, but apply these label updates everywhere:

| Legacy Prototype Label | Final Label / Behavior |
| :--- | :--- |
| `Radar` (tab) | `Discover` |
| `My Radar` (tab) | `My List` |
| `On Your Shortlist` (homepage carousel) | Removed — `My List` owns its own tab |
| `Just Opened` (carousel & filter chip) | `New & Opening` |
| `★ On Radar` (active `Must See` state) | `★ On List` |
| 4-row homepage | 5-row homepage (adds `At the Galleries` as Row 5; no separate gallery tab/toggle on `Discover`) |

---

## 3. Navigation & Information Architecture
Bottom navigation bar with **4 tabs**:
1. **`Discover`** — 5 horizontal scroll-snap carousels (`overflow-x: auto`, CSS scroll-snap).
2. **`Search`** — Instant search, zero-query quick filters/genres, and compact vertical Browse All list.
3. **`My List`** — Saved `Must See` shows and `Seen` history (exact sub-tab layout deferred; see Section 14).
4. **`Profile`** — Account, settings, and entry to Tune Preferences (exact layout deferred; see Section 14).

Do **not** add a `Museums | Galleries` toggle or separate Galleries tab on `Discover`.

---

## 4. Homepage (`Discover`): 5-Row Carousel Stack
Each row renders roughly **4–5 cards** horizontally with native CSS scroll-snap and an optional end-of-row utility card.

| Row | Title | Contents | Sorting / Personalization | End-of-Row Prompt |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **`Closing Soon`** | `Must See` and favorite/high-value venue shows ending in `≤ 21 days` (verify Tier 1 gallery inclusion rule in Section 14) | `Must See` / favorite venue first, then soonest closing date | `See all closing soon →` (`Search` pre-filtered) |
| **2** | **`Under the Radar`** | Manual editor picks (`is_editor_pick`) with 1-line italicized note; may include institutions, Tier 1, or Tier 2 galleries | **Completely unpersonalized** (ignore taste weights; only hide `Seen` and `Ignore`) | Optional `See all →` |
| **3** | **`Major Shows`** | Flagship museum and foundation (`highValueVenue`) exhibitions | Scored with Bridge + optional Wildcard slot (Section 10) | *"Missing your go-to museums?"* → opens Tune Preferences on **`Venues`** tab |
| **4** | **`New & Opening`** | Recently opened (~last 14 days) and soon-to-open shows from **institutions + Tier 1 galleries** | Scored with freshness/pre-opening nudge + **soft cap ~1–2 Tier 1 gallery cards** per visible row + Bridge/Wildcard | *"Tune your genres"* → opens Tune Preferences on **`Genres & Styles`** tab |
| **5** | **`At the Galleries`** | **Tier 2** mid-tier & neighborhood gallery shows (both opening-week and ongoing runs) | Upcoming opening/vernissage first, then newest openings | *"See all galleries →"* → `Search` pre-filtered to galleries |

**Why no "Vernissage" row label:** Reception nights are one evening, while rows cover both pre-opening and active runs. Keep optional reception timestamps inside the Detail Drawer instead.

---

## 5. Card Anatomy, Interactions & Badge Strategy

### Card Anatomy (`Discover` Carousels)
- **Header:** 16:10 exhibition image with at most **one** top-left status pill (one-pill rule).
- **Info block (3 compact lines):** Title, Venue, Dates (plus optional italicized 1-line Editor's Note in `Under the Radar`).
- **Action footer:**
  - Default: `[ ★ Must See ]` `[ ✓ Seen ]` `[ × Ignore ]`
  - **`Must See` tapped:** Fills with warm accent (`★ On List`). Card stays in place so scroll position is preserved.
  - **`Seen` tapped:** Footer swaps inline for ~4 seconds to: `How was it?` `[ Loved it ]` `[ It was okay ]` `[ Skip ]`. Once chosen (or after timeout), card slides out of discovery carousels and moves to `My List` history.
  - **`Ignore` tapped:** Card collapses/slides out immediately; slim bottom toast appears for ~3 seconds: `Hidden · Undo`.

### Contextual Badge Rules (One-Pill Rule)
Row headers already convey row context—avoid repeating `Major Show` or `Under the Radar` pills inside those rows.

| Surface | Top-Left Image Pill | Inline Card Metadata |
| :--- | :--- | :--- |
| **`Closing Soon`** | `Closing in X days` (warm amber/red urgency) | Dates (`Through Jan 3`) |
| **`Under the Radar`** | *None* | Venue + Dates + italicized 1-line Editor's Note |
| **`Major Shows`** | *None* (unless closing in `≤ 21 days` → urgency pill; tighten to `≤ 14 days` if too dense) | Venue + Dates |
| **`New & Opening`** / **`At the Galleries`** | Before opening day: cool/neutral `Opens Thu` or `Opens Jan 12`. Last ~14 days: subtle `New` or omit | Venue + Dates (e.g., `Opened Jan 3 · Through Feb 15`) |
| **Wildcard slot** | `Something different` (muted slate, soft sage/teal, or quiet outlined pill; optional tiny compass/shuffle icon) | If also closing soon, keep `Something different` on image and tint date line amber (e.g., `Ends Jan 4`) — avoid stacking two pills |
| **`Search` / Browse All** | At most **one** pill, priority: `Closing in Xd` > `Under the Radar` > `Major Show` > `New` | Venue + Dates + subtle user status (`★ Must See` / `✓ Seen`) |

**`Something different` guardrails:**
- Display only after a user has **at least ~3 positive venue or tag signals** (avoid on Day 1 / logged-out cold start).
- Omit robotic `"Recommended because..."` copy on carousel cards; echo the `Something different` pill inside the Detail Drawer directly above the tag pills so users immediately see how it diverges.

---

## 6. Search & "Browse All" Experience
Supports both quick lookups (*"Someone mentioned a show at Palais Galliera"*) and full-catalog browsing.

- **Sticky Instant Search Bar:** Auto-focuses on tab tap; live-matches exhibition title, artist, and venue name.
- **Zero-Query Landing State (before typing):**
  - Horizontal Quick Filter Chips: `Open Now`, `Closing Soon`, `New & Opening`, `Top Venues`, `Galleries`, and `Free` *(if data supports it)*.
  - Compact `Browse by Genre` grid tapping directly into a filtered list.
  - `"Show All Active Shows (N)"` link at bottom.
- **Browse All Controls (single compact row below search bar):**
  - **Left:** Active count (e.g., `42 exhibitions`) + `Filter` button → bottom sheet containing `Venue`, `Venue Type` (`All` / `Museums` / `Galleries`), `Genre`, `Status` (`Open` / `Upcoming`), and `Hide Ignored / Seen` toggle (default: **on**).
  - **Right:** `Sort` dropdown: `Recommended` (default, using scoring model), `Closing Soonest`, `Newest`, `A–Z`.
- **Compact Vertical List Rows:** Square thumbnail (left), 2-line title + venue + dates (middle), single `★` Must See toggle (right). Fits ~5–6 shows per mobile viewport.

---

## 7. Exhibition Detail Drawer
Tapping any card or search row opens a **bottom sheet / slide-over drawer** (no full page reload; closing restores exact scroll position).

Top-to-bottom structure:
1. **Hero Image (16:9)** with floating Close (`×`) and Share (native Web Share API, copy-link fallback) controls.
2. **Header Block:** Full unclamped title; tappable venue name (filters `Search` to that venue, paired with a heart/star Favorite Venue toggle); dates & status (amber callout if closing in `≤ 21 days`).
3. **Conditional Editor's Note:** Soft tinted callout box shown if pinned as `Under the Radar`.
4. **Conditional Opening Reception Line:** Quiet timestamp line (e.g., `Opening reception Thu 18:00–21:00`) when `vernissage_start` / `vernissage_end` is present.
5. **Tag Pills:** Optional `Something different` pill (when opened from a wildcard slot) followed by 1–3 tappable genre/style tags.
6. **Description:** ~4 lines collapsed with `Read more` toggle.
7. **Practical Info Row:** Arrondissement/neighborhood, `Directions` (Maps link), `Official Site / Tickets`.
8. **Sticky Action Footer:** Mirrors card actions (`Must See`, `Seen` with `Loved it / It was okay` toggle if seen, `Ignore`), plus a discrete admin-only `✎ Curate` toggle to pin/unpin `Under the Radar` and edit the 1-line note inline.

---

## 8. Exhibition Tags & Taxonomy
Use **17 structured tags** grouped across 3 axes so opt-in preference tuning feels art-literate without becoming cluttered.

### Medium & Subject (10)
1. `Photography` — fine art, documentary, photojournalism (e.g., MEP, Jeu de Paume, Fondation HCB)
2. `Sculpture & Installation` — 3D works, ceramics, spatial installations (e.g., Rodin, Bourdelle, Zadkine, Maillol)
3. `Performance & Live Art` — live art, durational, movement-based work (helps ingestion *keep* live art while filtering out talks/workshops)
4. `Fashion & Textiles` — couture, ready-to-wear, costume history (e.g., Palais Galliera, Musée YSL, Galerie Dior)
5. `Design & Decorative Arts` — furniture, graphic design, jewelry, craft (e.g., MAD, Mobilier National)
6. `Architecture & Urbanism` — buildings, cities, landscape design (e.g., Cité de l'Architecture, Pavillon de l'Arsenal)
7. `Cinema, Music & Pop Culture` — film, sound, comics/BD, illustration, gaming (e.g., Cinémathèque, Philharmonie, Grand Palais Immersif)
8. `History & Society` — Paris history, politics, biographies, archives (e.g., Carnavalet, Mémorial de la Shoah, Archives Nationales)
9. `World Cultures` — non-Western art, ethnography, civilizations (e.g., Quai Branly, Musée Guimet, Institut du Monde Arabe)
10. `Science & Nature` — natural history, space, ecology, tech (e.g., Muséum d'Histoire Naturelle, Cité des Sciences)

### Era (3)
11. `Classical & Old Masters` — pre-1850 painting, Renaissance, antiquities (e.g., Louvre, Petit Palais, Jacquemart-André)
12. `Modern Art` — Impressionism through ~1970s (e.g., Musée d'Orsay, Orangerie, Picasso, MAM)
13. `Contemporary` — living artists, post-1980, multimedia (e.g., Palais de Tokyo, Bourse de Commerce, Lafayette Anticipations)

### Style & Approach (4)
14. `Abstract` — polarizing style marker (allows softening abstract picks without penalizing `Modern Art` or `Contemporary`)
15. `Figurative & Realism` — portraits, landscapes, representational painting/work
16. `Conceptual` — idea-driven / text / institutional critique work *(review distribution after first backfill)*
17. `Immersive & Digital` — projection spaces and digital installations (e.g., Atelier des Lumières, AURA Invalides, CENTQUATRE digital works)

*(Optional candidate to evaluate later against real catalog coverage: `Street & Urban Art`.)*

---

## 9. Tune Preferences Modal (Positive-Only, Opt-In)
- **Positive-only selection in v1:** Simple toggle (`Selected` / `Not selected`). Do **not** build tri-state Neutral → Like → Dislike pills (prone to accidental mis-taps and over-filtering). Negative feedback comes from card-level `Ignore` actions.
- **Two tabs at top of sheet:**
  - **`Venues`:** Curated grid of ~20–25 recognizable flagship and mid-sized Paris spaces as Favorite toggles, plus a compact search bar to add smaller favorites.
  - **`Genres & Styles`:** All 17 tags organized under `Medium & Subject`, `Era`, and `Style & Approach`.
- **Future fallback (not v1):** If polarizing categories like `Immersive & Digital` or `Abstract` still appear too often in testing, add a separate `"Anything you'd rather see less of?"` row at the bottom instead of tri-state toggles.

---

## 10. Recommendation Scoring & Exploration Model
Implement as one pure, easily tunable TypeScript module (no ML infrastructure needed). Weights below are starting rules of thumb to calibrate against real catalog output.

### Layer 1: Affinity Map Deltas
Initialize `venueAffinity` and `tagAffinity` to `0` for every venue and tag, then sum interaction deltas:

| User Signal | Venue Delta | Each Tag Delta |
| :--- | :---: | :---: |
| Explicit: Favorite Venue | `+4` | `—` |
| Explicit: Genre / Style Pick | `—` | `+3` |
| `Seen` + Loved it | `+2` | `+2` |
| `Must See` | `+1.5` | `+1.5` |
| `Seen` + It was okay | `0` | `0` |
| `Seen` + Skip | `+0.5` | `+0.5` |
| `Ignore` / Hide | `−0.25` | `−0.5` |
| No interaction | `0` | `0` |

**Clamping (prevents runaway tunnel vision):**
- Clamp each `venueAffinity[v]` to **`[-2, +6]`**.
- Clamp each `tagAffinity[t]` to **`[-3, +6]`**.
- Omit time decay in v1.

### Layer 2: Candidate Exhibition Score
For an active exhibition with venue `V` and assigned tags `T` (1–3 tags):

```text
score = Base
      + venueAffinity[V]
      + clamp(sum(tagAffinity[t] for t in T), -5, +7)
      + Context
```

- **`Base` (powers Day 1 / logged-out visitors):**
  - `highValueVenue`: `+3`
  - `is_editor_pick`: `+3`
  - Has image: `+1`
- **Clamped sum vs. average:** Do **not** average tag scores (averaging dilutes strong matches paired with a neutral second tag).
- **`Context` nudges:**
  - `Closing Soon` (`≤ 21 days`): sort by `Must See` / favorite venue first, then soonest closing date.
  - `New & Opening`: `+2` if opened in last ~3 days (or inside short upcoming pre-opening window), `+1` if opened ~4–7 days ago.
  - `Major Shows`: `Base + Venue + Tag` (`+1.5` if closing in `≤ 21 days`).
  - `Search` (`Recommended` sort): `Base + Venue + Tag` (`+1.5` if closing in `≤ 21 days`, `+1` if opened in last 14 days).

### Worked Unit-Test Sanity Check
Assume a user favorited **Jeu de Paume** (`+4`), picked **Photography** (`+3`) and **Modern Art** (`+3`), and ignored 3 **Immersive & Digital** shows (`−1.5`) and 2 **Abstract** shows (`−1.0`) elsewhere. With images (`+1`) and no urgency/freshness nudges:

| Exhibition | Base | Venue | Tags | Total |
| :--- | :---: | :---: | :---: | :---: |
| Jeu de Paume · `Photography`, `History & Society` (`highValue`) | `4` | `+4` | `+3` | **`11.0`** |
| Musée d'Orsay · `Modern Art` (`highValue`) | `4` | `0` | `+3` | **`7.0`** |
| Centre Pompidou · `Modern Art`, `Abstract` (`highValue`) | `4` | `0` | `+2` (`+3 − 1`) | **`6.0`** |
| Fondation HCB · `Photography` (non-`highValue`) | `1` | `0` | `+3` | **`4.0`** |
| Louvre · `Classical & Old Masters` (`highValue`, unmatched) | `4` | `0` | `0` | **`4.0`** |
| Atelier des Lumières · `Immersive & Digital`, `Modern Art` (non-`highValue`) | `1` | `0` | `+1.5` (`−1.5 + 3`) | **`2.5`** |

### Anti-Filter-Bubble Carousel Slot Recipe
Apply to `Major Shows` and `New & Opening` (before the end-of-row utility card):

| Position | Role | Rule |
| :--- | :--- | :--- |
| **Cards 1–2** | Top match | Highest `score` (max **1** show per venue per carousel) |
| **Card 3** | **Bridge** | Matches a positive tag at an unseen venue, **or** sits at a favorite/`highValue` venue with an untested tag (`tagAffinity === 0`) |
| **Card 4** | Top match | Next highest `score` (avoid repeating the same primary tag more than twice in a row) |
| **Card 5** *(optional)* | **Wildcard** | High base score (`highValueVenue` or `is_editor_pick`) with zero positive **and** non-negative affinity (`=== 0`, not `< 0` — never surface ignored genres as wildcards). Render `Something different` pill if user has `≥ 3` positive signals |

- **4-card fallback:** Place **Bridge** at position 3 in `Major Shows` and **Wildcard** at position 3 in `New & Opening`.
- **Cold-start diversity:** When all affinities are `0`, enforce a soft max of **1 show per primary tag** inside each carousel.
- **Rotation:** Use a weekly rotating tie-breaker (e.g., seeded by `user_id + iso_week`) so the same wildcard does not camp in Card 5 for weeks.

---

## 11. Two-Tier Gallery Ingestion Plan (Follow-Up Phase)
**Do not build the newsletter parser in the initial UI redesign.** Stub the schema fields now and implement ingestion in a dedicated phase afterward.

- **Ingestion mechanism:** Dedicated ingestion inbox (e.g., `shows@seesome.art`) subscribed to ~20–40 curated Paris gallery newsletters, parsed via an LLM extractor into SQLite. Avoid brittle scraping of third-party aggregators where practical. (Paris Gallery Weekend and CPGA directories are good curation starting lists.)
- **Tier 1 (~10–15 blue-chip/flagship galleries):** Examples include Perrotin, Thaddaeus Ropac, David Zwirner, Hauser & Wirth, Gagosian, White Cube, Almine Rech, Templon, Mennour, Marian Goodman, Chantal Crousel, Max Hetzler, Galleria Continua, Lelong.
  - Eligible for **`New & Opening`** (soft cap ~1–2 per visible row), **`Search`**, and manual **`Under the Radar`** pins.
- **Tier 2 (~15–25 mid-tier & neighborhood galleries):** Examples include Semiose, Les filles du calvaire, Nathalie Obadia, Christophe Gaillard, Suzanne Tarasieve, Galerie XII, mor charpentier, Komunuma/Romainville spaces (In Situ – Fabienne Leclerc, Jocelyn Wolff, Air de Paris, 22,48 m²).
  - Routed to **`At the Galleries`** (Row 5), **`Search`**, and manual **`Under the Radar`** pins.
- **Extractor & data-quality rules (for when built):**
  - Keep **only physical Paris-area (Île-de-France) exhibitions**; skip online viewing rooms, non-Paris locations, routine art-fair booths (except selected major Paris fairs if desired), *"by appointment"* stock hangings, permanent inventory, and talks/seminars.
  - Key venues by **physical address** (not just gallery brand name) so multi-address galleries remain distinct and enable future neighborhood-walk linking.
  - If a closing date is omitted, set `end_date_estimated = 1` with a rough ~6-week default and suppress fake `Closing Soon` urgency pills.
  - Include a short pre-opening window (~3–5 days before opening / `vernissage_start`) for `New & Opening`.
  - Deduplicate using normalized `venue_id` + overlapping dates + fuzzy title/artist match.
  - Watch newsletter image CDNs for hotlink blocking or tracking pixels during initial testing.

---

## 12. Minimal Schema Additions & Tag Ingestion Rules
Inspect the actual SQLite schema first and add only what is missing using `try/catch` `ALTER TABLE` statements (exact column names may be adapted to match repo conventions):

- **`exhibitions`:**
  - `tags TEXT` — JSON array of 1–3 exact strings from Section 8 (e.g., `["Photography", "History & Society"]`).
  - `is_editor_pick` *(reuse if present)* & `editor_note TEXT` — 1-line note for `Under the Radar`.
  - `vernissage_start TEXT`, `vernissage_end TEXT` — optional ISO timestamps for opening receptions.
  - `end_date_estimated INTEGER` — `0`/`1` flag so estimated gallery end dates do not trigger urgency pills.
- **`venues` (or equivalent venue metadata table/map):**
  - `venue_type TEXT` — `'institution' | 'gallery' | 'independent'`
  - `tier INTEGER` — `1 | 2 | NULL` (for galleries)
  - Verify existing flags for `highValueVenue`, arrondissement/address, and official links.
- **User state:** Reuse/verify tables for `Must See`, `Seen` (plus reaction `'loved' | 'okay' | 'skip'`), `Ignore`, Favorite Venues, and selected Genre/Style tags.

### One-Time Tag Backfill & Ongoing Ingestion
- Query only rows where `tags IS NULL`.
- Pass title, venue, and short description to a fast, low-cost model with a strict prompt: *"Return a JSON array of 1 to 3 tags from this exact list. If none fit, return `[]`."*
- Validate output strictly against the 17-tag enum before writing; reject or drop unknown strings.
- Baseline cost estimate: ~697 existing shows backfilled once, then roughly ~20–30 newly ingested institutional shows per week.

---

## 13. Suggested Implementation Phases
Break work into small, independently testable phases once the `#4 priority codebase refactor` status is confirmed:

1. **Schema additions & tag backfill script** — `try/catch` migrations (`tags`, editor note, gallery/vernissage stubs), enum validator, and tag ingestion script (`WHERE tags IS NULL`).
2. **Scoring & 5-row selector module** — pure TypeScript module implementing affinity maps, clamps, scoring, Bridge/Wildcard slots, weekly rotation, venue/tag diversity caps, and unit tests covering Section 10's sanity check.
3. **Mobile shell, `Discover` carousels & card states** — 4-tab nav, 5 scroll-snap rows, updated badge rules, `Must See` / inline `Seen` reaction / `Ignore` + `Undo` toast, and end-of-row prompts.
4. **`Search` / Browse All & Exhibition Detail Drawer** — sticky live search, zero-query chips & genre grid, Filter bottom sheet, Sort dropdown, compact rows, Detail Drawer with share/directions/favorite venue, and admin-only `✎ Curate` toggle.
5. **`My List` & Tune Preferences modal** — positive-only 2-tab sheet (`Venues` + grouped `Genres & Styles`) and basic `My List` view wired to saved/seen state.
6. **Gallery newsletter ingestion *(separate follow-up project)*** — inbox polling, LLM extractor, physical-address venue keying, deduplication, and image checks.

---

## 14. Open Decisions (Confirm Before or During Phases 4–5)
- **`My List` layout:** Confirm sub-tabs (e.g., `Must See` vs. `Seen` history) and sort order.
- **`Profile` tab:** Confirm account/settings items beyond Tune Preferences.
- **Logged-out / anonymous state:** Define whether `Must See` / `Ignore` / preferences persist in `localStorage` until sign-in or prompt sign-in.
- **Tier 1 galleries in `Closing Soon`:** Decide whether Tier 1 shows appear in `Closing Soon` only when starred as `Must See` (or never / always).
- **Tag distribution check:** After the first backfill, inspect frequencies for `Conceptual` (and evaluate whether `Street & Urban Art` is needed).
- **Future neighborhood-walk UI:** Once gallery addresses/coordinates exist, consider a `Nearby in Le Marais (N open)` link inside the Detail Drawer.
