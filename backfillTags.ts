import 'dotenv/config';
import db from './database';
import { hydrateParisCatalogFromCache } from './fetchExhibitions';
import { EXHIBITION_TAGS, ExhibitionTag, stripHtmlToText, validateTags } from './tags';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_BATCH_SIZE = 20;
export const DEFAULT_DELAY_MS = 4500;
const SINGLE_SUMMARY_MAX_CHARS = 500;
const BATCH_SUMMARY_MAX_CHARS = 350;
const MAX_RETRIES = 4;
const MAX_RETRY_DELAY_MS = 65_000;

export interface TaggingInput {
    title: string;
    venueName: string;
    leadText?: string | null;
    description?: string | null;
}

export interface BatchTaggingInput extends TaggingInput {
    id: string;
}

export interface GeminiTagOptions {
    apiKey: string;
    model?: string;
    fetchFn?: typeof fetch;
    retryBaseDelayMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
    temperature?: number;
    enableGoogleSearch?: boolean;
}

export interface GeminiSource {
    title: string;
    url: string;
}

export interface GeminiGenerateResult {
    text: string;
    sources: GeminiSource[];
}

interface ExhibitionToTagRow {
    id: string;
    title: string;
    venue_name: string;
    lead_text: string | null;
    description: string | null;
}

export class DailyQuotaError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DailyQuotaError';
    }
}

class RetryableHttpError extends Error {
    constructor(message: string, readonly retryDelayMs?: number) {
        super(message);
        this.name = 'RetryableHttpError';
    }
}

function formatSummary(leadText: string | null | undefined, description: string | null | undefined, maxChars: number): string {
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

export function buildTaggingPrompt(exhibition: TaggingInput): string {
    const summary = formatSummary(exhibition.leadText, exhibition.description, SINGLE_SUMMARY_MAX_CHARS);
    const tagList = EXHIBITION_TAGS.map(tag => `- ${tag}`).join('\n');

    return [
        'Classify this Paris exhibition using the exact tag taxonomy below.',
        'Return a JSON array of 1 to 3 tags from this exact list. If none fit, return [].',
        '',
        'Allowed tags:',
        tagList,
        '',
        `Title: ${exhibition.title}`,
        `Venue: ${exhibition.venueName}`,
        summary ? `Description: ${summary}` : 'Description: (none)',
    ].join('\n');
}

export function buildBatchTaggingPrompt(exhibitions: BatchTaggingInput[]): string {
    const tagList = EXHIBITION_TAGS.map(tag => `- ${tag}`).join('\n');
    const items = exhibitions.map(exhibition => ({
        id: exhibition.id,
        title: exhibition.title,
        venue: exhibition.venueName,
        description: formatSummary(exhibition.leadText, exhibition.description, BATCH_SUMMARY_MAX_CHARS),
    }));

    return [
        'Classify each Paris exhibition below using the exact tag taxonomy.',
        'For each item, return an object with its exact "id" and "tags": a JSON array of 1 to 3 tags from the allowed list. If none fit an item, return "tags": [].',
        'Include every input item exactly once in the output array.',
        '',
        'Allowed tags:',
        tagList,
        '',
        'Exhibitions (JSON):',
        JSON.stringify(items),
    ].join('\n');
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function extractCandidateText(payload: unknown): string {
    if (!payload || typeof payload !== 'object') return '';
    const candidates = (payload as { candidates?: unknown }).candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    const content = (candidates[0] as { content?: unknown })?.content;
    if (!content || typeof content !== 'object') return '';
    const parts = (content as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) return '';

    return parts
        .map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : ''))
        .join('');
}

function isDailyQuotaError(detail: string): boolean {
    return /PerDay|GenerateRequestsPerDay/i.test(detail);
}

function parseRetryDelayMs(detail: string, retryAfterHeader: string | null): number | undefined {
    const jsonMatch = detail.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
    if (jsonMatch) {
        const seconds = Number.parseFloat(jsonMatch[1]);
        if (Number.isFinite(seconds) && seconds >= 0) {
            return Math.min(Math.ceil(seconds * 1000) + 1000, MAX_RETRY_DELAY_MS);
        }
    }

    if (retryAfterHeader) {
        const headerSeconds = Number.parseFloat(retryAfterHeader.trim());
        if (Number.isFinite(headerSeconds) && headerSeconds >= 0) {
            return Math.min(Math.ceil(headerSeconds * 1000) + 1000, MAX_RETRY_DELAY_MS);
        }
    }

    return undefined;
}

function formatGeminiErrorDetail(detail: string): string {
    const trimmed = detail.trim();
    if (!trimmed) return '';
    try {
        const parsed = JSON.parse(trimmed) as { error?: { message?: string; status?: string; details?: unknown } };
        if (parsed.error?.message) {
            const extras = parsed.error.details ? ` | details: ${JSON.stringify(parsed.error.details)}` : '';
            return `${parsed.error.message}${extras}`;
        }
    } catch {
        // Fall through to raw body
    }
    return trimmed;
}

function extractGroundingSources(payload: unknown): GeminiSource[] {
    if (!payload || typeof payload !== 'object') return [];
    const candidates = (payload as { candidates?: unknown }).candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) return [];
    const grounding = (candidates[0] as { groundingMetadata?: unknown })?.groundingMetadata;
    if (!grounding || typeof grounding !== 'object') return [];
    const chunks = (grounding as { groundingChunks?: unknown }).groundingChunks;
    if (!Array.isArray(chunks)) return [];

    const seen = new Set<string>();
    const sources: GeminiSource[] = [];
    for (const chunk of chunks) {
        if (!chunk || typeof chunk !== 'object') continue;
        const web = (chunk as { web?: unknown }).web;
        if (!web || typeof web !== 'object') continue;
        const uri = (web as { uri?: unknown }).uri;
        if (typeof uri !== 'string' || !/^https?:\/\//i.test(uri.trim())) continue;
        const cleanUrl = uri.trim();
        if (seen.has(cleanUrl)) continue;
        seen.add(cleanUrl);
        const rawTitle = (web as { title?: unknown }).title;
        const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : cleanUrl;
        sources.push({ title, url: cleanUrl });
    }
    return sources;
}

export async function callGeminiStructured(
    prompt: string,
    responseSchema: Record<string, unknown>,
    options: GeminiTagOptions
): Promise<GeminiGenerateResult> {
    const model = options.model || process.env.GEMINI_TAG_MODEL || DEFAULT_GEMINI_MODEL;
    const fetchFn = options.fetchFn || fetch;
    const retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    const sleepFn = options.sleepFn || defaultSleep;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const requestBody: Record<string, unknown> = {
        contents: [
            {
                role: 'user',
                parts: [{ text: prompt }],
            },
        ],
        generationConfig: {
            temperature: options.temperature ?? 0,
            responseMimeType: 'application/json',
            responseSchema,
        },
    };

    if (options.enableGoogleSearch) {
        requestBody.tools = [{ google_search: {} }];
    }

    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await fetchFn(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': options.apiKey,
                },
                body: JSON.stringify(requestBody),
            });

            if (response.status === 429) {
                const detail = await response.text().catch(() => '');
                const formatted = formatGeminiErrorDetail(detail);
                if (isDailyQuotaError(detail)) {
                    throw new DailyQuotaError(`Gemini API HTTP 429 (daily quota exceeded): ${formatted}`);
                }
                const retryDelayMs = parseRetryDelayMs(detail, response.headers.get('retry-after'));
                throw new RetryableHttpError(`Gemini API HTTP 429${formatted ? `: ${formatted}` : ''}`, retryDelayMs);
            }

            if (response.status >= 500) {
                const detail = await response.text().catch(() => '');
                const formatted = formatGeminiErrorDetail(detail);
                throw new RetryableHttpError(`Gemini API HTTP ${response.status}${formatted ? `: ${formatted}` : ''}`);
            }

            if (!response.ok) {
                const detail = await response.text().catch(() => '');
                const formatted = formatGeminiErrorDetail(detail);
                throw new Error(`Gemini API HTTP ${response.status}${formatted ? `: ${formatted}` : ''}`);
            }

            const payload: unknown = await response.json();
            return {
                text: extractCandidateText(payload),
                sources: extractGroundingSources(payload),
            };
        } catch (err) {
            if (err instanceof DailyQuotaError) throw err;
            lastError = err instanceof Error ? err : new Error(String(err));
            const shouldRetry = attempt < MAX_RETRIES && err instanceof RetryableHttpError;
            if (!shouldRetry) throw lastError;
            const delayMs = err.retryDelayMs ?? (retryBaseDelayMs * Math.pow(2, attempt - 1));
            await sleepFn(delayMs);
        }
    }

    throw lastError || new Error('Gemini request failed.');
}

async function callGeminiGenerateContent(
    prompt: string,
    responseSchema: Record<string, unknown>,
    options: GeminiTagOptions
): Promise<string> {
    const result = await callGeminiStructured(prompt, responseSchema, options);
    return result.text;
}

export async function tagExhibitionWithGemini(
    exhibition: TaggingInput,
    options: GeminiTagOptions
): Promise<ExhibitionTag[]> {
    const schema = {
        type: 'ARRAY',
        items: {
            type: 'STRING',
            enum: [...EXHIBITION_TAGS],
        },
    };
    const rawText = await callGeminiGenerateContent(buildTaggingPrompt(exhibition), schema, options);
    return validateTags(rawText);
}

/**
 * Tags a batch of exhibitions in a single Gemini request.
 * Only IDs present in `exhibitions` are included in the returned Map.
 * Any requested ID omitted by the model is absent from the Map so it stays NULL for retry.
 */
export async function tagExhibitionBatchWithGemini(
    exhibitions: BatchTaggingInput[],
    options: GeminiTagOptions
): Promise<Map<string, ExhibitionTag[]>> {
    const result = new Map<string, ExhibitionTag[]>();
    if (exhibitions.length === 0) return result;

    const schema = {
        type: 'ARRAY',
        items: {
            type: 'OBJECT',
            properties: {
                id: { type: 'STRING' },
                tags: {
                    type: 'ARRAY',
                    items: {
                        type: 'STRING',
                        enum: [...EXHIBITION_TAGS],
                    },
                },
            },
            required: ['id', 'tags'],
        },
    };

    const rawText = await callGeminiGenerateContent(buildBatchTaggingPrompt(exhibitions), schema, options);
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        throw new Error(`Gemini batch response was not valid JSON: ${rawText.slice(0, 300)}`);
    }

    if (!Array.isArray(parsed)) {
        throw new Error(`Gemini batch response was not a JSON array: ${rawText.slice(0, 300)}`);
    }

    const requestedIds = new Set(exhibitions.map(e => e.id));
    for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const id = (entry as { id?: unknown }).id;
        const tags = (entry as { tags?: unknown }).tags;
        if (typeof id !== 'string' || !requestedIds.has(id) || result.has(id)) continue;
        result.set(id, validateTags(tags));
    }

    return result;
}

interface CliOptions {
    limit: number | null;
    dryRun: boolean;
    concurrency: number;
    batchSize: number;
    delayMs: number;
    includeInactive: boolean;
    hydrateCache: boolean;
    help: boolean;
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
    const next = Number.parseInt(raw || '', 10);
    if (!Number.isFinite(next) || next <= 0) {
        throw new Error(`${flag} must be a positive integer.`);
    }
    return next;
}

function parseArgs(argv: string[]): CliOptions {
    const options: CliOptions = {
        limit: null,
        dryRun: false,
        concurrency: 5,
        batchSize: DEFAULT_BATCH_SIZE,
        delayMs: DEFAULT_DELAY_MS,
        includeInactive: false,
        hydrateCache: false,
        help: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') {
            options.help = true;
        } else if (arg === '--dry-run') {
            options.dryRun = true;
        } else if (arg === '--include-inactive') {
            options.includeInactive = true;
        } else if (arg === '--hydrate-cache') {
            options.hydrateCache = true;
        } else if (arg === '--limit') {
            options.limit = parsePositiveInt(argv[++i], '--limit');
        } else if (arg === '--concurrency') {
            options.concurrency = parsePositiveInt(argv[++i], '--concurrency');
        } else if (arg === '--batch-size') {
            options.batchSize = parsePositiveInt(argv[++i], '--batch-size');
        } else if (arg === '--delay-ms') {
            const next = Number.parseInt(argv[++i] || '', 10);
            if (!Number.isFinite(next) || next < 0) {
                throw new Error('--delay-ms must be a non-negative integer.');
            }
            options.delayMs = next;
        } else {
            throw new Error(`Unknown flag: ${arg}. Pass --help for usage.`);
        }
    }

    return options;
}

function printHelp(): void {
    console.log([
        'Usage: npm run backfill-tags -- [options]',
        '',
        'Tags untagged Paris exhibitions (WHERE tags IS NULL) using Gemini Flash.',
        '',
        'Environment:',
        '  GEMINI_API_KEY       Required Google Gemini API key',
        `  GEMINI_TAG_MODEL     Optional model override (default: ${DEFAULT_GEMINI_MODEL})`,
        '',
        'Options:',
        `  --batch-size <N>     Exhibitions per Gemini request (default: ${DEFAULT_BATCH_SIZE}; use 1 for single-item mode)`,
        `  --delay-ms <N>       Delay in ms between batches (default: ${DEFAULT_DELAY_MS})`,
        '  --limit <N>          Process at most N untagged exhibitions',
        '  --dry-run            Call Gemini and print tags without writing to SQLite',
        '  --concurrency <N>    Max concurrent requests in --batch-size 1 mode (default: 5)',
        '  --include-inactive   Include rows where in_feed = 0',
        '  --hydrate-cache      Sync local exhibitions_cache.json into SQLite first',
        '  --help, -h           Show this help message',
    ].join('\n'));
}

function printDistribution(
    succeeded: number,
    failed: number,
    emptyCount: number,
    frequency: Map<ExhibitionTag, number>
): void {
    console.log('');
    console.log(`Done. Succeeded: ${succeeded}, Failed/omitted (left NULL for retry): ${failed}, Empty []: ${emptyCount}`);
    console.log('Tag frequency distribution:');
    for (const tag of EXHIBITION_TAGS) {
        const count = frequency.get(tag) ?? 0;
        const note = tag === 'Conceptual' ? '  (review distribution per docs/DESIGN.md §14)' : '';
        console.log(`  ${tag.padEnd(28)} ${String(count).padStart(4)}${note}`);
    }
}

export interface TagUntaggedOptions {
    apiKey?: string;
    model?: string;
    batchSize?: number;
    delayMs?: number;
    concurrency?: number;
    limit?: number | null;
    dryRun?: boolean;
    includeInactive?: boolean;
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
    database?: Pick<typeof db, 'prepare' | 'transaction'>;
    logger?: Pick<Console, 'log' | 'error'>;
}

export interface TaggingRunSummary {
    skippedReason?: 'missing_api_key' | 'no_untagged';
    totalFound: number;
    succeeded: number;
    failed: number;
    emptyCount: number;
    abortedForQuota: boolean;
    frequency: Map<ExhibitionTag, number>;
}

const MAX_CHAINED_BACKGROUND_PASSES = 3;
let backgroundTaggingPromise: Promise<TaggingRunSummary | null> | null = null;
let backgroundTaggingRerunRequested = false;

export async function tagUntaggedParisExhibitions(
    options: TagUntaggedOptions = {}
): Promise<TaggingRunSummary> {
    const frequency = new Map<ExhibitionTag, number>(EXHIBITION_TAGS.map(tag => [tag, 0]));
    const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY)?.trim() || '';
    if (!apiKey) {
        return {
            skippedReason: 'missing_api_key',
            totalFound: 0,
            succeeded: 0,
            failed: 0,
            emptyCount: 0,
            abortedForQuota: false,
            frequency,
        };
    }

    const targetDb = options.database ?? db;
    const logger = options.logger ?? console;
    const sleepFn = options.sleepFn ?? defaultSleep;
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
    const concurrency = options.concurrency ?? 5;
    const dryRun = options.dryRun ?? false;
    const includeInactive = options.includeInactive ?? false;
    const limit = options.limit ?? null;
    const model = options.model || process.env.GEMINI_TAG_MODEL || DEFAULT_GEMINI_MODEL;

    const whereClauses = ["e.city = 'Paris'", 'e.tags IS NULL'];
    if (!includeInactive) {
        whereClauses.push("(e.in_feed = 1 OR e.id LIKE 'manual-%')");
    }

    let sql = `
        SELECT e.id, e.title, v.name AS venue_name, e.lead_text, e.description
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY e.in_feed DESC, e.end_date ASC
    `;

    const params: number[] = [];
    if (limit !== null) {
        sql += ' LIMIT ?';
        params.push(limit);
    }

    const rows = targetDb.prepare(sql).all(...params) as ExhibitionToTagRow[];
    if (rows.length === 0) {
        return {
            skippedReason: 'no_untagged',
            totalFound: 0,
            succeeded: 0,
            failed: 0,
            emptyCount: 0,
            abortedForQuota: false,
            frequency,
        };
    }

    const updateStmt = targetDb.prepare('UPDATE exhibitions SET tags = ? WHERE id = ?');
    const saveBatch = targetDb.transaction((entries: Array<[string, ExhibitionTag[]]>) => {
        for (const [id, tags] of entries) {
            updateStmt.run(JSON.stringify(tags), id);
        }
    });

    let emptyCount = 0;
    let succeeded = 0;
    let failed = 0;
    let abortedForQuota = false;

    const recordTags = (tags: ExhibitionTag[]) => {
        if (tags.length === 0) {
            emptyCount++;
        } else {
            for (const tag of tags) {
                frequency.set(tag, (frequency.get(tag) ?? 0) + 1);
            }
        }
        succeeded++;
    };

    if (batchSize > 1) {
        const batches: ExhibitionToTagRow[][] = [];
        for (let i = 0; i < rows.length; i += batchSize) {
            batches.push(rows.slice(i, i + batchSize));
        }
        logger.log(
            `Tagging ${rows.length} Paris exhibition(s) in ${batches.length} batch(es) of up to ${batchSize} ` +
            `with ${model} (delay: ${delayMs}ms${dryRun ? ', dry-run' : ''})...`
        );

        for (let b = 0; b < batches.length; b++) {
            const batch = batches[b];
            const input: BatchTaggingInput[] = batch.map(row => ({
                id: row.id,
                title: row.title,
                venueName: row.venue_name,
                leadText: row.lead_text,
                description: row.description,
            }));

            try {
                const tagMap = await tagExhibitionBatchWithGemini(input, {
                    apiKey,
                    model,
                    fetchFn: options.fetchFn,
                    sleepFn,
                });
                const matchedEntries: Array<[string, ExhibitionTag[]]> = [];
                for (const row of batch) {
                    const tags = tagMap.get(row.id);
                    if (tags === undefined) {
                        failed++;
                        logger.error(`  OMITTED ${row.id} (${row.title}) — left NULL for retry`);
                        continue;
                    }
                    matchedEntries.push([row.id, tags]);
                    recordTags(tags);
                }

                if (!dryRun && matchedEntries.length > 0) {
                    saveBatch(matchedEntries);
                }

                const omitted = batch.length - matchedEntries.length;
                logger.log(
                    `Batch ${b + 1}/${batches.length}: ${matchedEntries.length}/${batch.length} tagged` +
                    (omitted > 0 ? ` (${omitted} omitted)` : '')
                );
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                if (err instanceof DailyQuotaError) {
                    logger.error(`Batch ${b + 1}/${batches.length} stopped — ${message}`);
                    failed += rows.length - succeeded - failed;
                    abortedForQuota = true;
                    break;
                }
                failed += batch.length;
                logger.error(`Batch ${b + 1}/${batches.length} FAILED (${batch.length} left NULL for retry): ${message}`);
            }

            if (b < batches.length - 1 && delayMs > 0) {
                await sleepFn(delayMs);
            }
        }
    } else {
        logger.log(`Tagging ${rows.length} Paris exhibition(s) with ${model} (single-item mode, concurrency: ${concurrency}${dryRun ? ', dry-run' : ''})...`);
        let nextIndex = 0;

        async function worker(): Promise<void> {
            while (nextIndex < rows.length && !abortedForQuota) {
                const idx = nextIndex++;
                const row = rows[idx];
                try {
                    const tags = await tagExhibitionWithGemini(
                        {
                            title: row.title,
                            venueName: row.venue_name,
                            leadText: row.lead_text,
                            description: row.description,
                        },
                        { apiKey, model, fetchFn: options.fetchFn, sleepFn }
                    );

                    if (!dryRun) {
                        updateStmt.run(JSON.stringify(tags), row.id);
                    }

                    recordTags(tags);
                    logger.log(`[${idx + 1}/${rows.length}] ${row.title} (${row.venue_name}) -> ${JSON.stringify(tags)}`);
                } catch (err) {
                    const message = err instanceof Error ? err.message : String(err);
                    if (err instanceof DailyQuotaError) {
                        abortedForQuota = true;
                        logger.error(`[${idx + 1}/${rows.length}] Stopped — ${message}`);
                        return;
                    }
                    failed++;
                    logger.error(`[${idx + 1}/${rows.length}] FAILED ${row.id} (${row.title}): ${message}`);
                }
            }
        }

        const workerCount = Math.min(concurrency, rows.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        if (abortedForQuota) {
            failed = rows.length - succeeded;
        }
    }

    return {
        totalFound: rows.length,
        succeeded,
        failed,
        emptyCount,
        abortedForQuota,
        frequency,
    };
}

export function scheduleUntaggedParisTagging(
    options: TagUntaggedOptions = {}
): Promise<TaggingRunSummary | null> {
    const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY)?.trim() || '';
    if (!apiKey) {
        return Promise.resolve(null);
    }

    if (backgroundTaggingPromise) {
        backgroundTaggingRerunRequested = true;
        return backgroundTaggingPromise;
    }

    const logger = options.logger ?? console;
    backgroundTaggingPromise = (async () => {
        let lastSummary: TaggingRunSummary | null = null;
        try {
            for (let pass = 0; pass < MAX_CHAINED_BACKGROUND_PASSES; pass++) {
                backgroundTaggingRerunRequested = false;
                const summary = await tagUntaggedParisExhibitions(options);
                lastSummary = summary;

                if (summary.totalFound > 0) {
                    const suffix = summary.abortedForQuota
                        ? ' (stopped early: daily quota reached)'
                        : summary.failed > 0
                            ? ` (${summary.failed} left NULL for retry)`
                            : '';
                    logger.log(`Auto-tagged ${summary.succeeded}/${summary.totalFound} Paris exhibition(s)${suffix}.`);
                }

                if (!backgroundTaggingRerunRequested || summary.abortedForQuota) {
                    break;
                }
            }
            return lastSummary;
        } catch (err) {
            logger.error('Background tagging failed:', err instanceof Error ? err.message : err);
            return null;
        } finally {
            backgroundTaggingPromise = null;
            backgroundTaggingRerunRequested = false;
        }
    })();

    return backgroundTaggingPromise;
}

async function runCli(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
        printHelp();
        return;
    }

    if (options.hydrateCache) {
        const count = hydrateParisCatalogFromCache();
        console.log(`Hydrated ${count} Paris records from local exhibitions_cache.json.`);
    }

    const summary = await tagUntaggedParisExhibitions({
        limit: options.limit,
        dryRun: options.dryRun,
        concurrency: options.concurrency,
        batchSize: options.batchSize,
        delayMs: options.delayMs,
        includeInactive: options.includeInactive,
    });

    if (summary.skippedReason === 'missing_api_key') {
        console.error('Missing GEMINI_API_KEY in environment (.env). Set GEMINI_API_KEY and re-run.');
        process.exitCode = 1;
        return;
    }

    if (summary.skippedReason === 'no_untagged') {
        console.log('No untagged Paris exhibitions found (WHERE tags IS NULL).');
        return;
    }

    printDistribution(summary.succeeded, summary.failed, summary.emptyCount, summary.frequency);
    if (summary.failed > 0 || summary.abortedForQuota) {
        process.exitCode = 1;
    }
}

if (require.main === module) {
    runCli().catch(err => {
        console.error('Backfill failed:', err instanceof Error ? err.message : err);
        process.exitCode = 1;
    });
}
