import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
    EXHIBITION_TAGS,
    TAG_GROUPS,
    isExhibitionTag,
    parseStoredTags,
    stripHtmlToText,
    tagTranslationKey,
    validateTags,
} from './tags';
import { translations } from './translations';
import {
    DailyQuotaError,
    buildBatchTaggingPrompt,
    buildTaggingPrompt,
    scheduleUntaggedParisTagging,
    tagExhibitionBatchWithGemini,
    tagExhibitionWithGemini,
    tagUntaggedParisExhibitions,
} from './backfillTags';

describe('Exhibition tag taxonomy', () => {
    it('defines exactly 17 unique canonical tags matching the 3 groups', () => {
        assert.equal(EXHIBITION_TAGS.length, 17);
        assert.equal(new Set(EXHIBITION_TAGS).size, 17);

        const groupedTags = TAG_GROUPS.flatMap(g => [...g.tags]);
        assert.equal(groupedTags.length, 17);
        assert.equal(new Set(groupedTags).size, 17);
        assert.deepEqual(groupedTags, [...EXHIBITION_TAGS]);
    });

    it('has EN and FR translations for every tag and tag group', () => {
        for (const group of TAG_GROUPS) {
            assert.ok(translations.en[group.translationKey], `Missing en translation for ${group.translationKey}`);
            assert.ok(translations.fr[group.translationKey], `Missing fr translation for ${group.translationKey}`);
        }
        for (const tag of EXHIBITION_TAGS) {
            const key = tagTranslationKey(tag);
            assert.ok(translations.en[key], `Missing en translation for ${key}`);
            assert.ok(translations.fr[key], `Missing fr translation for ${key}`);
            assert.equal(isExhibitionTag(tag), true);
        }
        assert.equal(isExhibitionTag('Street & Urban Art'), false);
    });
});

describe('validateTags and parseStoredTags', () => {
    it('keeps 1 to 3 valid canonical tags', () => {
        assert.deepEqual(validateTags(['Photography', 'History & Society']), ['Photography', 'History & Society']);
        assert.deepEqual(validateTags('["Modern Art"]'), ['Modern Art']);
        assert.deepEqual(validateTags([]), []);
    });

    it('trims, drops unknown/non-string items, deduplicates, and caps at 3', () => {
        const input = [
            ' Photography ',
            'Made Up Tag',
            42,
            'Photography',
            'Modern Art',
            'Abstract',
            'Contemporary',
        ];
        assert.deepEqual(validateTags(input), ['Photography', 'Modern Art', 'Abstract']);
    });

    it('returns [] for null, undefined, empty, or malformed stored values', () => {
        assert.deepEqual(parseStoredTags(null), []);
        assert.deepEqual(parseStoredTags(undefined), []);
        assert.deepEqual(parseStoredTags(''), []);
        assert.deepEqual(parseStoredTags('{not json'), []);
        assert.deepEqual(parseStoredTags('{"tag":"Photography"}'), []);
    });
});

describe('stripHtmlToText', () => {
    it('strips HTML tags, decodes entities, and normalizes whitespace', () => {
        const html = '<h3>L&rsquo;art &amp; la mati&egrave;re</h3><p>Exposition &laquo;Moderne&raquo;<br/>au mus&eacute;e&#160;d&#39;Orsay.</p>';
        assert.equal(stripHtmlToText(html), 'L’art & la matière Exposition «Moderne» au musée d\'Orsay.');
        assert.equal(stripHtmlToText(null), '');
    });
});

describe('Gemini tagging helpers', () => {
    it('builds a concise prompt containing the exact instruction and 17 tags', () => {
        const prompt = buildTaggingPrompt({
            title: 'Henri Cartier-Bresson',
            venueName: 'Fondation HCB',
            leadText: 'Rétrospective photographique.',
            description: '<p>Une grande exposition &agrave; Paris.</p>',
        });

        assert.ok(prompt.includes('Return a JSON array of 1 to 3 tags from this exact list. If none fit, return [].'));
        assert.ok(prompt.includes('Title: Henri Cartier-Bresson'));
        assert.ok(prompt.includes('Venue: Fondation HCB'));
        assert.ok(prompt.includes('Rétrospective photographique.'));
        for (const tag of EXHIBITION_TAGS) {
            assert.ok(prompt.includes(`- ${tag}`), `Prompt missing tag ${tag}`);
        }
    });

    it('filters unknown tags returned by Gemini and sends expected headers/schema', async () => {
        let capturedUrl = '';
        let capturedHeaders: Record<string, string> = {};
        let capturedBody: Record<string, any> = {};

        const mockFetch: typeof fetch = async (input, init) => {
            capturedUrl = String(input);
            capturedHeaders = init?.headers as Record<string, string>;
            capturedBody = JSON.parse(String(init?.body));
            return new Response(
                JSON.stringify({
                    candidates: [
                        {
                            content: {
                                parts: [{ text: '["Photography", "Unknown Tag", "Modern Art", "Contemporary", "Abstract"]' }],
                            },
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const tags = await tagExhibitionWithGemini(
            { title: 'Test Show', venueName: 'Jeu de Paume' },
            { apiKey: 'test-key', model: 'gemini-3.5-flash-lite', fetchFn: mockFetch, retryBaseDelayMs: 1 }
        );

        assert.deepEqual(tags, ['Photography', 'Modern Art', 'Contemporary']);
        assert.ok(capturedUrl.includes('models/gemini-3.5-flash-lite:generateContent'));
        assert.equal(capturedHeaders['x-goog-api-key'], 'test-key');
        assert.equal(capturedBody.generationConfig.responseMimeType, 'application/json');
        assert.equal(capturedBody.generationConfig.responseSchema.items.enum.length, 17);
    });

    it('retries on HTTP 429 and succeeds on a later attempt', async () => {
        let attempts = 0;
        const mockFetch: typeof fetch = async () => {
            attempts++;
            if (attempts === 1) {
                return new Response('Rate limited', { status: 429 });
            }
            return new Response(
                JSON.stringify({
                    candidates: [{ content: { parts: [{ text: '["Sculpture & Installation"]' }] } }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const tags = await tagExhibitionWithGemini(
            { title: 'Bronze Works', venueName: 'Musée Rodin' },
            { apiKey: 'test-key', fetchFn: mockFetch, retryBaseDelayMs: 1 }
        );

        assert.equal(attempts, 2);
        assert.deepEqual(tags, ['Sculpture & Installation']);
    });

    it('builds a batch prompt containing all IDs and the 17-tag taxonomy', () => {
        const prompt = buildBatchTaggingPrompt([
            { id: '101', title: 'Show One', venueName: 'Louvre', description: '<p>Old Masters</p>' },
            { id: '102', title: 'Show Two', venueName: 'MEP', leadText: 'Street photos' },
        ]);

        assert.ok(prompt.includes('"id":"101"'));
        assert.ok(prompt.includes('"id":"102"'));
        for (const tag of EXHIBITION_TAGS) {
            assert.ok(prompt.includes(`- ${tag}`), `Batch prompt missing tag ${tag}`);
        }
    });

    it('maps batch results by id, filters unknown tags, drops hallucinated ids, and omits missing ids', async () => {
        let capturedSchema: Record<string, any> = {};
        const mockFetch: typeof fetch = async (_input, init) => {
            const body = JSON.parse(String(init?.body));
            capturedSchema = body.generationConfig.responseSchema;
            return new Response(
                JSON.stringify({
                    candidates: [
                        {
                            content: {
                                parts: [
                                    {
                                        text: JSON.stringify([
                                            { id: '101', tags: ['Classical & Old Masters', 'Fake Tag'] },
                                            { id: '999', tags: ['Contemporary'] },
                                        ]),
                                    },
                                ],
                            },
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const result = await tagExhibitionBatchWithGemini(
            [
                { id: '101', title: 'Show One', venueName: 'Louvre' },
                { id: '102', title: 'Show Two', venueName: 'MEP' },
            ],
            { apiKey: 'test-key', fetchFn: mockFetch }
        );

        assert.equal(capturedSchema.type, 'ARRAY');
        assert.equal(capturedSchema.items.type, 'OBJECT');
        assert.deepEqual(result.get('101'), ['Classical & Old Masters']);
        assert.equal(result.has('102'), false);
        assert.equal(result.has('999'), false);
    });

    it('waits using parsed retryDelay on RPM 429 errors', async () => {
        const delays: number[] = [];
        let attempts = 0;
        const mockFetch: typeof fetch = async () => {
            attempts++;
            if (attempts === 1) {
                return new Response(
                    JSON.stringify({
                        error: {
                            code: 429,
                            message: 'Rate limit exceeded',
                            details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12s' }],
                        },
                    }),
                    { status: 429, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    candidates: [{ content: { parts: [{ text: '["Photography"]' }] } }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const tags = await tagExhibitionWithGemini(
            { title: 'Photo Show', venueName: 'Jeu de Paume' },
            {
                apiKey: 'test-key',
                fetchFn: mockFetch,
                sleepFn: async ms => { delays.push(ms); },
            }
        );

        assert.equal(attempts, 2);
        assert.deepEqual(delays, [13_000]);
        assert.deepEqual(tags, ['Photography']);
    });

    it('fails fast with DailyQuotaError on PerDay 429 errors without retrying', async () => {
        let attempts = 0;
        const mockFetch: typeof fetch = async () => {
            attempts++;
            return new Response(
                JSON.stringify({
                    error: {
                        code: 429,
                        message: 'You exceeded your current quota',
                        details: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
                    },
                }),
                { status: 429, headers: { 'Content-Type': 'application/json' } }
            );
        };

        await assert.rejects(
            () => tagExhibitionWithGemini(
                { title: 'Photo Show', venueName: 'Jeu de Paume' },
                {
                    apiKey: 'test-key',
                    fetchFn: mockFetch,
                    sleepFn: async () => { throw new Error('Should not sleep on daily quota error'); },
                }
            ),
            DailyQuotaError
        );
        assert.equal(attempts, 1);
    });
});

function createTagTestDb(): Database.Database {
    const testDb = new Database(':memory:');
    testDb.exec(`
        CREATE TABLE venues (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL
        );
        CREATE TABLE exhibitions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            venue_id TEXT NOT NULL,
            start_date TEXT,
            end_date TEXT,
            city TEXT,
            in_feed INTEGER DEFAULT 0,
            lead_text TEXT,
            description TEXT,
            tags TEXT,
            FOREIGN KEY (venue_id) REFERENCES venues(id)
        );
        INSERT INTO venues (id, name) VALUES ('v-paris', 'Musée d''Orsay'), ('v-berlin', 'Hamburger Bahnhof');
    `);
    return testDb;
}

const silentLogger = {
    log: () => {},
    error: () => {},
};

describe('Automatic background tagging', () => {
    it('skips quietly when API key is missing and does not call fetch', async () => {
        const testDb = createTagTestDb();
        testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, in_feed, tags)
            VALUES ('p1', 'Show 1', 'v-paris', '2026-01-01', '2026-06-01', 'Paris', 1, NULL)
        `).run();

        let fetchCalled = false;
        const summary = await tagUntaggedParisExhibitions({
            apiKey: '',
            database: testDb,
            logger: silentLogger,
            fetchFn: async () => {
                fetchCalled = true;
                throw new Error('fetch should not be called');
            },
        });

        assert.equal(summary.skippedReason, 'missing_api_key');
        assert.equal(fetchCalled, false);
        const row = testDb.prepare('SELECT tags FROM exhibitions WHERE id = ?').get('p1') as { tags: string | null };
        assert.equal(row.tags, null);
        testDb.close();
    });

    it('tags only active and manual untagged Paris rows and leaves others untouched', async () => {
        const testDb = createTagTestDb();
        const insert = testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, in_feed, tags)
            VALUES (?, ?, ?, '2026-01-01', ?, ?, ?, ?)
        `);
        insert.run('active-untagged', 'Photo Retrospective', 'v-paris', '2026-05-01', 'Paris', 1, null);
        insert.run('manual-untagged', 'Manual Gallery Show', 'v-paris', '2026-05-15', 'Paris', 0, null);
        insert.run('active-tagged', 'Already Tagged', 'v-paris', '2026-06-01', 'Paris', 1, '["Painting"]');
        insert.run('inactive-untagged', 'Old Feed Show', 'v-paris', '2026-04-01', 'Paris', 0, null);
        insert.run('berlin-untagged', 'Berlin Show', 'v-berlin', '2026-06-01', 'Berlin', 1, null);

        const requestedIds: string[] = [];
        const mockFetch: typeof fetch = async (_input, init) => {
            const body = JSON.parse(String(init?.body));
            const prompt: string = body.contents[0].parts[0].text;
            const jsonText = prompt.split('Exhibitions (JSON):\n')[1];
            const items = JSON.parse(jsonText) as Array<{ id: string }>;
            const ids = items.map(item => item.id);
            requestedIds.push(...ids);

            const payload = ids.map(id => ({
                id,
                tags: id === 'manual-untagged' ? ['Contemporary', 'Sculpture & Installation'] : ['Photography'],
            }));
            return new Response(
                JSON.stringify({
                    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const summary = await tagUntaggedParisExhibitions({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            batchSize: 20,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
        });

        assert.equal(summary.totalFound, 2);
        assert.equal(summary.succeeded, 2);
        assert.equal(summary.failed, 0);
        assert.deepEqual(requestedIds.sort(), ['active-untagged', 'manual-untagged']);

        const getTags = (id: string) =>
            (testDb.prepare('SELECT tags FROM exhibitions WHERE id = ?').get(id) as { tags: string | null }).tags;
        assert.equal(getTags('active-untagged'), '["Photography"]');
        assert.equal(getTags('manual-untagged'), '["Contemporary","Sculpture & Installation"]');
        assert.equal(getTags('active-tagged'), '["Painting"]');
        assert.equal(getTags('inactive-untagged'), null);
        assert.equal(getTags('berlin-untagged'), null);
        testDb.close();
    });

    it('coalesces concurrent scheduleUntaggedParisTagging calls and runs one follow-up pass', async () => {
        const testDb = createTagTestDb();
        testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, in_feed, tags)
            VALUES ('first', 'First Show', 'v-paris', '2026-01-01', '2026-06-01', 'Paris', 1, NULL)
        `).run();

        let callCount = 0;
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });

        const mockFetch: typeof fetch = async (_input, init) => {
            callCount++;
            if (callCount === 1) {
                await firstGate;
            }
            const body = JSON.parse(String(init?.body));
            const prompt: string = body.contents[0].parts[0].text;
            const jsonText = prompt.split('Exhibitions (JSON):\n')[1];
            const items = JSON.parse(jsonText) as Array<{ id: string }>;
            const payload = items.map(item => ({ id: item.id, tags: ['Modern Art'] }));
            return new Response(
                JSON.stringify({
                    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const p1 = scheduleUntaggedParisTagging({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
        });

        // Insert a second show mid-flight and schedule again
        testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, in_feed, tags)
            VALUES ('second', 'Second Show', 'v-paris', '2026-01-01', '2026-06-01', 'Paris', 1, NULL)
        `).run();

        const p2 = scheduleUntaggedParisTagging({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
        });

        assert.equal(p1, p2);
        releaseFirst();
        await p1;

        assert.equal(callCount, 2);
        const getTags = (id: string) =>
            (testDb.prepare('SELECT tags FROM exhibitions WHERE id = ?').get(id) as { tags: string | null }).tags;
        assert.equal(getTags('first'), '["Modern Art"]');
        assert.equal(getTags('second'), '["Modern Art"]');
        testDb.close();
    });

    it('skips follow-up pass when the first pass stops on daily quota', async () => {
        const testDb = createTagTestDb();
        testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, in_feed, tags)
            VALUES ('q1', 'Quota Show', 'v-paris', '2026-01-01', '2026-06-01', 'Paris', 1, NULL)
        `).run();

        let callCount = 0;
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });

        const mockFetch: typeof fetch = async () => {
            callCount++;
            if (callCount === 1) {
                await firstGate;
            }
            return new Response(
                JSON.stringify({
                    error: {
                        code: 429,
                        message: 'Daily quota exceeded',
                        details: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
                    },
                }),
                { status: 429, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const p1 = scheduleUntaggedParisTagging({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
        });
        const p2 = scheduleUntaggedParisTagging({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
        });

        assert.equal(p1, p2);
        releaseFirst();
        const summary = await p1;

        assert.equal(callCount, 1);
        assert.equal(summary?.abortedForQuota, true);
        testDb.close();
    });
});
