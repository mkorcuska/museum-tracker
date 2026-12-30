import db from './database';
import {
    DEFAULT_BATCH_SIZE,
    DEFAULT_DELAY_MS,
    DEFAULT_GEMINI_MODEL,
    DailyQuotaError,
    GeminiSource,
    callGeminiStructured,
} from './backfillTags';
import { EXHIBITION_TAGS, ExhibitionTag, stripHtmlToText, validateTags } from './tags';

export const DEFAULT_DRAFT_MODEL =
    process.env.GEMINI_DRAFT_MODEL || process.env.GEMINI_TAG_MODEL || DEFAULT_GEMINI_MODEL;
export const DEFAULT_SHORTLIST_SIZE = 20;
export const DEFAULT_DRAFT_BATCH_SIZE = 10;

const TRIAGE_SUMMARY_MAX_CHARS = 350;
const DRAFT_SUMMARY_MAX_CHARS = 700;

export interface VoicePool {
    en: string[];
    fr: string[];
}

export interface TriagePrepOptions {
    apiKey?: string;
    triageModel?: string;
    draftModel?: string;
    batchSize?: number;
    draftBatchSize?: number;
    shortlistSize?: number;
    delayMs?: number;
    limit?: number | null;
    enableSearchGrounding?: boolean;
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
    database?: Pick<typeof db, 'prepare' | 'transaction'>;
    logger?: Pick<Console, 'log' | 'error'>;
    now?: Date;
}

export interface StageASummary {
    skippedReason?: 'missing_api_key' | 'no_candidates';
    totalFound: number;
    succeeded: number;
    failed: number;
    abortedForQuota: boolean;
}

export interface StageBSummary {
    skippedReason?: 'missing_api_key' | 'no_candidates';
    totalFound: number;
    succeeded: number;
    failed: number;
    abortedForQuota: boolean;
}

export interface TriagePrepPassSummary {
    resurfaced: number;
    stageA: StageASummary;
    stageB: StageBSummary;
}

export interface StageATriageItem {
    id: string;
    title: string;
    venueName: string;
    leadText?: string | null;
    description?: string | null;
    sourceType?: string | null;
}

export interface StageBDraftItem {
    id: string;
    title: string;
    venueName: string;
    leadText?: string | null;
    description?: string | null;
    aiRationale?: string | null;
}

interface StageARow {
    id: string;
    title: string;
    venue_name: string;
    lead_text: string | null;
    description: string | null;
    tags: string | null;
    source_type: string | null;
}

interface StageBRow {
    id: string;
    title: string;
    venue_name: string;
    lead_text: string | null;
    description: string | null;
    ai_score: number | null;
    ai_rationale: string | null;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function formatSummary(
    leadText: string | null | undefined,
    description: string | null | undefined,
    maxChars: number
): string {
    const cleanLead = stripHtmlToText(leadText);
    const cleanDesc = stripHtmlToText(description);

    let summary = '';
    if (cleanLead && cleanDesc && !cleanDesc.toLowerCase().startsWith(cleanLead.toLowerCase().slice(0, 40))) {
        summary = `${cleanLead} — ${cleanDesc}`;
    } else {
        summary = cleanLead || cleanDesc;
    }

    if (summary.length > maxChars) {
        summary = `${summary.slice(0, maxChars - 1).trimEnd()}…`;
    }
    return summary;
}

function clampScore(raw: unknown): number {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n)));
}

function cleanDraftNote(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.replace(/\s+/g, ' ').trim();
    if (!trimmed) return null;
    return trimmed.slice(0, 240);
}

/**
 * Resurfaces snoozed exhibitions whose snoozed_until date has arrived.
 */
export function resurfaceSnoozedExhibitions(
    targetDb: Pick<typeof db, 'prepare'> = db,
    todayIsoDate: string = new Date().toISOString().slice(0, 10)
): number {
    const info = targetDb.prepare(`
        UPDATE exhibitions
        SET triage_status = 'new',
            snoozed_until = NULL
        WHERE triage_status = 'snoozed'
          AND snoozed_until IS NOT NULL
          AND snoozed_until <= ?
    `).run(todayIsoDate);
    return info.changes;
}

/**
 * Pulls up to `limit` recent human-edited pinned notes per language (excluding
 * untouched AI drafts to avoid reinforcing model phrasing).
 */
export function loadVoicePool(
    targetDb: Pick<typeof db, 'prepare'> = db,
    limit: number = 6
): VoicePool {
    const enRows = targetDb.prepare(`
        SELECT editorial_note_en AS note FROM exhibitions
        WHERE triage_status = 'pinned'
          AND editorial_note_en IS NOT NULL
          AND TRIM(editorial_note_en) != ''
          AND TRIM(editorial_note_en) != COALESCE(TRIM(ai_draft_note_en), '')
        ORDER BY pinned_at DESC
        LIMIT ?
    `).all(limit) as Array<{ note: string }>;

    const frRows = targetDb.prepare(`
        SELECT editorial_note_fr AS note FROM exhibitions
        WHERE triage_status = 'pinned'
          AND editorial_note_fr IS NOT NULL
          AND TRIM(editorial_note_fr) != ''
          AND TRIM(editorial_note_fr) != COALESCE(TRIM(ai_draft_note_fr), '')
        ORDER BY pinned_at DESC
        LIMIT ?
    `).all(limit) as Array<{ note: string }>;

    return {
        en: enRows.map(r => r.note.trim()).filter(Boolean),
        fr: frRows.map(r => r.note.trim()).filter(Boolean),
    };
}

export function buildStageATriagePrompt(items: StageATriageItem[]): string {
    const tagList = EXHIBITION_TAGS.map(tag => `- ${tag}`).join('\n');
    const serialized = items.map(item => ({
        id: item.id,
        title: item.title,
        venue: item.venueName,
        source_type: item.sourceType || 'museum_api',
        description: formatSummary(item.leadText, item.description, TRIAGE_SUMMARY_MAX_CHARS),
    }));

    return [
        'Triage and classify each Paris art exhibition candidate below for an "Under the Radar" (Pépites cachées) editorial queue.',
        'For each item, output an object with these exact keys IN ORDER: "id", "tags", "noise_flag", "ai_rationale", "ai_score".',
        '- "tags": JSON array of 1 to 3 canonical tags from the allowed list below (or [] if none fit).',
        '- "noise_flag": true if this is NOT a real exhibition to visit (guided tour, workshop, talk, lecture, concert, sports/wellness event, duplicate, or generic venue listing); false otherwise.',
        '- "ai_rationale": one concise English sentence explaining why this is or is not an interesting Under-the-Radar pick (focus on originality, overlooked venue, rare subject, or curatorial angle). Write reasoning before scoring.',
        '- "ai_score": integer 0 to 100 estimating editorial discovery interest (80-100 compelling overlooked/rare/independent pick; 40-79 solid standard show; 0-39 generic, blockbuster needing no radar push, or noise).',
        'Include every input item exactly once in the output array.',
        '',
        'Allowed tags:',
        tagList,
        '',
        'Exhibitions (JSON):',
        JSON.stringify(serialized),
    ].join('\n');
}

function buildVoiceGuidance(voicePool: VoicePool): string[] {
    const lines = [
        'Curatorial voice rules:',
        '- Exactly one concise sentence per language (~12 to 22 words).',
        '- Give a concrete, specific reason a Paris local should visit (medium, subject, artist angle, or venue feel).',
        '- Avoid press-release clichés: never use words like sweeping, luminous, must-see, unforgettable, groundbreaking, incontournable, bouleversant, or fascinant.',
    ];

    if (voicePool.en.length > 0) {
        lines.push('', 'Recent English editor notes (match this tone and brevity, do not copy facts):');
        for (const note of voicePool.en) lines.push(`- ${note}`);
    }
    if (voicePool.fr.length > 0) {
        lines.push('', 'Recent French editor notes (match this tone and brevity, do not copy facts):');
        for (const note of voicePool.fr) lines.push(`- ${note}`);
    }
    return lines;
}

export function buildStageBDraftPrompt(items: StageBDraftItem[], voicePool: VoicePool): string {
    const serialized = items.map(item => ({
        id: item.id,
        title: item.title,
        venue: item.venueName,
        rationale: item.aiRationale || '',
        description: formatSummary(item.leadText, item.description, DRAFT_SUMMARY_MAX_CHARS),
    }));

    return [
        'Write paired short editorial notes for each Paris exhibition below.',
        'IMPORTANT: Compose "draft_note_en" and "draft_note_fr" INDEPENDENTLY IN PARALLEL in the same call — do NOT translate English into French. Each must sound naturally written by a Paris art editor in that language.',
        ...buildVoiceGuidance(voicePool),
        '',
        'Include every input item exactly once with keys: "id", "draft_note_en", "draft_note_fr".',
        '',
        'Exhibitions (JSON):',
        JSON.stringify(serialized),
    ].join('\n');
}

export function buildNominationDraftPrompt(
    input: {
        title: string;
        venueName: string;
        leadText?: string | null;
        description?: string | null;
        nominations: Array<{ displayName: string; note: string }>;
    },
    voicePool: VoicePool
): string {
    const tips = input.nominations
        .map(n => `- ${n.displayName || 'Contributor'}: "${stripHtmlToText(n.note)}"`)
        .join('\n');
    const summary = formatSummary(input.leadText, input.description, DRAFT_SUMMARY_MAX_CHARS);

    return [
        'Write paired one-sentence editorial notes ("draft_note_en" and "draft_note_fr") for a Paris exhibition nominated by trusted contributors.',
        'Compose English and French independently in parallel so both read naturally (do NOT translate word-for-word).',
        'Distill the substance of the contributor comment(s) without naming the contributor in the note text.',
        ...buildVoiceGuidance(voicePool),
        '',
        `Title: ${input.title}`,
        `Venue: ${input.venueName}`,
        summary ? `Description: ${summary}` : 'Description: (none)',
        'Contributor tip(s):',
        tips || '- (no written comment; rely on exhibition description)',
    ].join('\n');
}

/**
 * Stage A: Bulk triage + 17-tag assignment (ai_rationale precedes ai_score in schema).
 */
export async function runStageATriage(options: TriagePrepOptions = {}): Promise<StageASummary> {
    const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY)?.trim() || '';
    if (!apiKey) {
        return { skippedReason: 'missing_api_key', totalFound: 0, succeeded: 0, failed: 0, abortedForQuota: false };
    }

    const targetDb = options.database ?? db;
    const logger = options.logger ?? console;
    const sleepFn = options.sleepFn ?? defaultSleep;
    const model = options.triageModel || process.env.GEMINI_TAG_MODEL || DEFAULT_GEMINI_MODEL;
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
    const todayIso = (options.now ?? new Date()).toISOString().slice(0, 10);

    let sql = `
        SELECT e.id, e.title, v.name AS venue_name, e.lead_text, e.description, e.tags, e.source_type
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        WHERE e.city = 'Paris'
          AND e.triage_status = 'new'
          AND (e.in_feed = 1 OR e.id LIKE 'manual-%')
          AND e.end_date >= ?
          AND (e.ai_score IS NULL OR e.tags IS NULL)
        ORDER BY e.start_date ASC
    `;
    const params: Array<string | number> = [todayIso];
    if (typeof options.limit === 'number' && options.limit > 0) {
        sql += ' LIMIT ?';
        params.push(options.limit);
    }

    const rows = targetDb.prepare(sql).all(...params) as StageARow[];
    if (rows.length === 0) {
        return { skippedReason: 'no_candidates', totalFound: 0, succeeded: 0, failed: 0, abortedForQuota: false };
    }

    const schema = {
        type: 'ARRAY',
        items: {
            type: 'OBJECT',
            properties: {
                id: { type: 'STRING' },
                tags: {
                    type: 'ARRAY',
                    items: { type: 'STRING', enum: [...EXHIBITION_TAGS] },
                },
                noise_flag: { type: 'BOOLEAN' },
                ai_rationale: { type: 'STRING' },
                ai_score: { type: 'INTEGER' },
            },
            propertyOrdering: ['id', 'tags', 'noise_flag', 'ai_rationale', 'ai_score'],
            required: ['id', 'tags', 'noise_flag', 'ai_rationale', 'ai_score'],
        },
    };

    const updateStmt = targetDb.prepare(`
        UPDATE exhibitions
        SET noise_flag = ?,
            ai_rationale = ?,
            ai_score = ?,
            tags = CASE WHEN tags IS NULL THEN ? ELSE tags END
        WHERE id = ?
    `);
    const saveBatch = targetDb.transaction(
        (entries: Array<{ id: string; noiseFlag: number; rationale: string | null; score: number; tagsJson: string }>) => {
            for (const entry of entries) {
                updateStmt.run(entry.noiseFlag, entry.rationale, entry.score, entry.tagsJson, entry.id);
            }
        }
    );

    let succeeded = 0;
    let failed = 0;
    let abortedForQuota = false;

    const batches: StageARow[][] = [];
    for (let i = 0; i < rows.length; i += batchSize) {
        batches.push(rows.slice(i, i + batchSize));
    }

    logger.log(`Stage A triage: scoring ${rows.length} Paris exhibition(s) in ${batches.length} batch(es) with ${model}...`);

    for (let b = 0; b < batches.length; b++) {
        const batch = batches[b];
        const requestedIds = new Set(batch.map(r => r.id));
        const prompt = buildStageATriagePrompt(batch.map(r => ({
            id: r.id,
            title: r.title,
            venueName: r.venue_name,
            leadText: r.lead_text,
            description: r.description,
            sourceType: r.source_type,
        })));

        try {
            const { text } = await callGeminiStructured(prompt, schema, {
                apiKey,
                model,
                fetchFn: options.fetchFn,
                sleepFn,
                temperature: 0,
            });
            const parsed = JSON.parse(text) as unknown;
            if (!Array.isArray(parsed)) {
                throw new Error(`Stage A response was not a JSON array: ${text.slice(0, 200)}`);
            }

            const entries: Array<{ id: string; noiseFlag: number; rationale: string | null; score: number; tagsJson: string }> = [];
            const seen = new Set<string>();
            for (const item of parsed) {
                if (!item || typeof item !== 'object') continue;
                const obj = item as Record<string, unknown>;
                const id = obj.id;
                if (typeof id !== 'string' || !requestedIds.has(id) || seen.has(id)) continue;
                seen.add(id);
                const tags: ExhibitionTag[] = validateTags(obj.tags);
                const noiseFlag = obj.noise_flag === true || obj.noise_flag === 1 ? 1 : 0;
                const rationale = typeof obj.ai_rationale === 'string' && obj.ai_rationale.trim()
                    ? obj.ai_rationale.trim().slice(0, 320)
                    : null;
                const score = clampScore(obj.ai_score);
                entries.push({ id, noiseFlag, rationale, score, tagsJson: JSON.stringify(tags) });
            }

            if (entries.length > 0) saveBatch(entries);
            succeeded += entries.length;
            failed += batch.length - entries.length;
            logger.log(`Stage A batch ${b + 1}/${batches.length}: ${entries.length}/${batch.length} triaged.`);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (err instanceof DailyQuotaError) {
                logger.error(`Stage A stopped — ${message}`);
                failed += rows.length - succeeded - failed;
                abortedForQuota = true;
                break;
            }
            failed += batch.length;
            logger.error(`Stage A batch ${b + 1}/${batches.length} failed: ${message}`);
        }

        if (b < batches.length - 1 && delayMs > 0) {
            await sleepFn(delayMs);
        }
    }

    return { totalFound: rows.length, succeeded, failed, abortedForQuota };
}

/**
 * Stage B: Shortlist parallel bilingual draft notes (never overwrites frozen ai_draft_note_*).
 */
export async function runStageBDrafts(options: TriagePrepOptions = {}): Promise<StageBSummary> {
    const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY)?.trim() || '';
    if (!apiKey) {
        return { skippedReason: 'missing_api_key', totalFound: 0, succeeded: 0, failed: 0, abortedForQuota: false };
    }

    const targetDb = options.database ?? db;
    const logger = options.logger ?? console;
    const sleepFn = options.sleepFn ?? defaultSleep;
    const model = options.draftModel || DEFAULT_DRAFT_MODEL;
    const shortlistSize = options.shortlistSize ?? DEFAULT_SHORTLIST_SIZE;
    const enableSearchGrounding = options.enableSearchGrounding ?? (process.env.ENABLE_SEARCH_GROUNDING === 'true');
    const draftBatchSize = enableSearchGrounding ? 1 : (options.draftBatchSize ?? DEFAULT_DRAFT_BATCH_SIZE);
    const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
    const todayIso = (options.now ?? new Date()).toISOString().slice(0, 10);

    const rows = targetDb.prepare(`
        SELECT e.id, e.title, v.name AS venue_name, e.lead_text, e.description, e.ai_score, e.ai_rationale
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        WHERE e.city = 'Paris'
          AND e.triage_status = 'new'
          AND COALESCE(e.noise_flag, 0) = 0
          AND e.ai_score IS NOT NULL
          AND e.end_date >= ?
          AND (e.ai_draft_note_en IS NULL OR e.ai_draft_note_fr IS NULL)
        ORDER BY e.ai_score DESC, e.start_date ASC
        LIMIT ?
    `).all(todayIso, shortlistSize) as StageBRow[];

    if (rows.length === 0) {
        return { skippedReason: 'no_candidates', totalFound: 0, succeeded: 0, failed: 0, abortedForQuota: false };
    }

    const voicePool = loadVoicePool(targetDb, 6);
    const schema = {
        type: 'ARRAY',
        items: {
            type: 'OBJECT',
            properties: {
                id: { type: 'STRING' },
                draft_note_en: { type: 'STRING' },
                draft_note_fr: { type: 'STRING' },
            },
            required: ['id', 'draft_note_en', 'draft_note_fr'],
        },
    };

    const updateStmt = targetDb.prepare(`
        UPDATE exhibitions
        SET ai_draft_note_en = COALESCE(ai_draft_note_en, ?),
            ai_draft_note_fr = COALESCE(ai_draft_note_fr, ?),
            ai_sources = CASE WHEN ? IS NOT NULL AND ai_sources IS NULL THEN ? ELSE ai_sources END
        WHERE id = ?
    `);
    const saveBatch = targetDb.transaction(
        (entries: Array<{ id: string; draftEn: string | null; draftFr: string | null; sourcesJson: string | null }>) => {
            for (const entry of entries) {
                updateStmt.run(entry.draftEn, entry.draftFr, entry.sourcesJson, entry.sourcesJson, entry.id);
            }
        }
    );

    const batches: StageBRow[][] = [];
    for (let i = 0; i < rows.length; i += draftBatchSize) {
        batches.push(rows.slice(i, i + draftBatchSize));
    }

    let succeeded = 0;
    let failed = 0;
    let abortedForQuota = false;

    logger.log(
        `Stage B drafts: drafting EN/FR notes for ${rows.length} shortlisted show(s) in ${batches.length} batch(es) ` +
        `with ${model}${enableSearchGrounding ? ' (search grounding ON)' : ''}...`
    );

    for (let b = 0; b < batches.length; b++) {
        const batch = batches[b];
        const requestedIds = new Set(batch.map(r => r.id));
        const prompt = buildStageBDraftPrompt(batch.map(r => ({
            id: r.id,
            title: r.title,
            venueName: r.venue_name,
            leadText: r.lead_text,
            description: r.description,
            aiRationale: r.ai_rationale,
        })), voicePool);

        try {
            const { text, sources } = await callGeminiStructured(prompt, schema, {
                apiKey,
                model,
                fetchFn: options.fetchFn,
                sleepFn,
                temperature: 0.3,
                enableGoogleSearch: enableSearchGrounding,
            });
            const parsed = JSON.parse(text) as unknown;
            if (!Array.isArray(parsed)) {
                throw new Error(`Stage B response was not a JSON array: ${text.slice(0, 200)}`);
            }

            const sourcesJson = enableSearchGrounding && sources.length > 0
                ? JSON.stringify(sources as GeminiSource[])
                : null;

            const entries: Array<{ id: string; draftEn: string | null; draftFr: string | null; sourcesJson: string | null }> = [];
            const seen = new Set<string>();
            for (const item of parsed) {
                if (!item || typeof item !== 'object') continue;
                const obj = item as Record<string, unknown>;
                const id = obj.id;
                if (typeof id !== 'string' || !requestedIds.has(id) || seen.has(id)) continue;
                seen.add(id);
                entries.push({
                    id,
                    draftEn: cleanDraftNote(obj.draft_note_en),
                    draftFr: cleanDraftNote(obj.draft_note_fr),
                    sourcesJson: batch.length === 1 ? sourcesJson : null,
                });
            }

            if (entries.length > 0) saveBatch(entries);
            succeeded += entries.length;
            failed += batch.length - entries.length;
            logger.log(`Stage B batch ${b + 1}/${batches.length}: ${entries.length}/${batch.length} drafted.`);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (err instanceof DailyQuotaError) {
                logger.error(`Stage B stopped — ${message}`);
                failed += rows.length - succeeded - failed;
                abortedForQuota = true;
                break;
            }
            failed += batch.length;
            logger.error(`Stage B batch ${b + 1}/${batches.length} failed: ${message}`);
        }

        if (b < batches.length - 1 && delayMs > 0) {
            await sleepFn(delayMs);
        }
    }

    return { totalFound: rows.length, succeeded, failed, abortedForQuota };
}

export async function draftNotesFromNominations(
    input: {
        title: string;
        venueName: string;
        leadText?: string | null;
        description?: string | null;
        nominations: Array<{ displayName: string; note: string }>;
    },
    options: Pick<TriagePrepOptions, 'apiKey' | 'draftModel' | 'fetchFn' | 'sleepFn' | 'database'> = {}
): Promise<{ draftEn: string; draftFr: string }> {
    const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY)?.trim() || '';
    if (!apiKey) {
        throw new Error('GEMINI_API_KEY is not configured');
    }

    const targetDb = options.database ?? db;
    const voicePool = loadVoicePool(targetDb, 6);
    const model = options.draftModel || DEFAULT_DRAFT_MODEL;
    const schema = {
        type: 'OBJECT',
        properties: {
            draft_note_en: { type: 'STRING' },
            draft_note_fr: { type: 'STRING' },
        },
        required: ['draft_note_en', 'draft_note_fr'],
    };

    const prompt = buildNominationDraftPrompt(input, voicePool);
    const { text } = await callGeminiStructured(prompt, schema, {
        apiKey,
        model,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
        temperature: 0.3,
    });

    const parsed = JSON.parse(text) as { draft_note_en?: unknown; draft_note_fr?: unknown };
    return {
        draftEn: cleanDraftNote(parsed.draft_note_en) || '',
        draftFr: cleanDraftNote(parsed.draft_note_fr) || '',
    };
}

let triagePrepInFlight: Promise<TriagePrepPassSummary | null> | null = null;

export async function runTriagePrepPass(options: TriagePrepOptions = {}): Promise<TriagePrepPassSummary> {
    const targetDb = options.database ?? db;
    const todayIso = (options.now ?? new Date()).toISOString().slice(0, 10);
    const resurfaced = resurfaceSnoozedExhibitions(targetDb, todayIso);
    const logger = options.logger ?? console;
    if (resurfaced > 0) {
        logger.log(`Resurfaced ${resurfaced} snoozed exhibition(s) back to 'new'.`);
    }

    const stageA = await runStageATriage(options);
    const stageB: StageBSummary = stageA.abortedForQuota
        ? { skippedReason: 'no_candidates', totalFound: 0, succeeded: 0, failed: 0, abortedForQuota: true }
        : await runStageBDrafts(options);

    return { resurfaced, stageA, stageB };
}

export function scheduleTriagePrepPass(options: TriagePrepOptions = {}): Promise<TriagePrepPassSummary | null> {
    const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY)?.trim() || '';
    if (!apiKey) {
        return Promise.resolve(null);
    }
    if (triagePrepInFlight) {
        return triagePrepInFlight;
    }

    const logger = options.logger ?? console;
    triagePrepInFlight = (async () => {
        try {
            return await runTriagePrepPass(options);
        } catch (err) {
            logger.error('Background triage prep failed:', err instanceof Error ? err.message : err);
            return null;
        } finally {
            triagePrepInFlight = null;
        }
    })();

    return triagePrepInFlight;
}
