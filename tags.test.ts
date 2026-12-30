import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
    tagExhibitionBatchWithGemini,
    tagExhibitionWithGemini,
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
