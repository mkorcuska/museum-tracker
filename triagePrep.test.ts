import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
    draftNotesFromNominations,
    loadVoicePool,
    resurfaceSnoozedExhibitions,
    runStageATriage,
    runStageBDrafts,
} from './triagePrep';

function createPrepTestDb(): Database.Database {
    const testDb = new Database(':memory:');
    testDb.exec(`
        CREATE TABLE venues (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            zipcode TEXT
        );
        CREATE TABLE exhibitions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            venue_id TEXT NOT NULL,
            start_date TEXT,
            end_date TEXT,
            city TEXT,
            in_feed INTEGER DEFAULT 1,
            source_type TEXT DEFAULT 'museum_api',
            triage_status TEXT DEFAULT 'new',
            snoozed_until TEXT,
            noise_flag INTEGER DEFAULT 0,
            ai_score INTEGER,
            ai_rationale TEXT,
            ai_draft_note_en TEXT,
            ai_draft_note_fr TEXT,
            ai_sources TEXT,
            editorial_note_en TEXT,
            editorial_note_fr TEXT,
            editor_note TEXT,
            pinned_at TEXT,
            lead_text TEXT,
            description TEXT,
            tags TEXT,
            FOREIGN KEY (venue_id) REFERENCES venues(id)
        );
        INSERT INTO venues (id, name, zipcode) VALUES ('v1', 'Fondation HCB', '75003');
    `);
    return testDb;
}

const silentLogger = { log: () => {}, error: () => {} };

describe('Snooze resurfacing & collective voice pool', () => {
    it('resurfaces due snoozed exhibitions and leaves future snoozes untouched', () => {
        const testDb = createPrepTestDb();
        const ins = testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, triage_status, snoozed_until)
            VALUES (?, ?, 'v1', '2027-01-01', '2027-06-01', 'Paris', 'snoozed', ?)
        `);
        ins.run('due-today', 'Due Today', '2026-12-30');
        ins.run('due-past', 'Due Past', '2026-12-20');
        ins.run('future', 'Future Snooze', '2027-01-15');

        const changed = resurfaceSnoozedExhibitions(testDb, '2026-12-30');
        assert.equal(changed, 2);

        const row = (id: string) =>
            testDb.prepare('SELECT triage_status, snoozed_until FROM exhibitions WHERE id = ?').get(id) as {
                triage_status: string;
                snoozed_until: string | null;
            };
        assert.deepEqual(row('due-today'), { triage_status: 'new', snoozed_until: null });
        assert.deepEqual(row('due-past'), { triage_status: 'new', snoozed_until: null });
        assert.deepEqual(row('future'), { triage_status: 'snoozed', snoozed_until: '2027-01-15' });
        testDb.close();
    });

    it('loads up to 6 recent human-edited pinned notes per language and excludes untouched AI drafts', () => {
        const testDb = createPrepTestDb();
        const ins = testDb.prepare(`
            INSERT INTO exhibitions (
                id, title, venue_id, start_date, end_date, city, triage_status,
                ai_draft_note_en, ai_draft_note_fr, editorial_note_en, editorial_note_fr, pinned_at
            ) VALUES (?, ?, 'v1', '2026-12-01', '2027-05-01', 'Paris', ?, ?, ?, ?, ?, ?)
        `);
        // Untouched AI draft -> MUST be excluded from voice pool
        ins.run('echo', 'Echo', 'pinned', 'Same EN', 'Same FR', 'Same EN', 'Same FR', '2026-12-30T10:00:00Z');
        // Approved (not pinned) -> excluded
        ins.run('unpinned', 'Unpinned', 'approved', 'Draft', 'Brouillon', 'Edited EN', 'FR édité', '2026-12-30T09:00:00Z');
        // 7 human-edited pinned notes -> newest 6 returned
        for (let i = 1; i <= 7; i++) {
            ins.run(
                `human-${i}`,
                `Human ${i}`,
                'pinned',
                `AI EN ${i}`,
                `AI FR ${i}`,
                `Human EN ${i}`,
                `Human FR ${i}`,
                `2026-12-2${i}T10:00:00Z`
            );
        }

        const pool = loadVoicePool(testDb, 6);
        assert.equal(pool.en.length, 6);
        assert.equal(pool.fr.length, 6);
        assert.equal(pool.en[0], 'Human EN 7');
        assert.equal(pool.en.includes('Same EN'), false);
        assert.equal(pool.en.includes('Edited EN'), false);
        assert.equal(pool.en.includes('Human EN 1'), false);
        assert.equal(pool.fr[0], 'Human FR 7');
        assert.equal(pool.fr.includes('Same FR'), false);
        testDb.close();
    });
});

describe('Two-stage Gemini prep pass', () => {
    it('Stage A puts ai_rationale before ai_score in schema, clamps score, and preserves existing tags', async () => {
        const testDb = createPrepTestDb();
        testDb.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, city, triage_status, tags)
            VALUES ('s1', 'Rare Photo Show', 'v1', '2027-01-05', '2027-05-01', 'Paris', 'new', NULL),
                   ('s2', 'Guided Tour', 'v1', '2027-01-06', '2027-05-01', 'Paris', 'new', '["History & Society"]')
        `).run();

        let capturedOrdering: string[] = [];
        const mockFetch: typeof fetch = async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            capturedOrdering = body.generationConfig.responseSchema.items.propertyOrdering;
            const payload = [
                {
                    id: 's1',
                    tags: ['Photography', 'InvalidTag'],
                    noise_flag: false,
                    ai_rationale: 'Intimate retrospective of unseen silver prints.',
                    ai_score: 142, // should clamp to 100
                },
                {
                    id: 's2',
                    tags: ['Contemporary'], // should NOT overwrite existing tags
                    noise_flag: true,
                    ai_rationale: 'This is a guided tour, not an exhibition.',
                    ai_score: -10, // should clamp to 0
                },
            ];
            return new Response(
                JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const summary = await runStageATriage({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
            now: new Date('2026-12-30T12:00:00Z'),
        });

        assert.equal(summary.succeeded, 2);
        assert.ok(capturedOrdering.indexOf('ai_rationale') < capturedOrdering.indexOf('ai_score'));

        const s1 = testDb.prepare('SELECT tags, noise_flag, ai_rationale, ai_score FROM exhibitions WHERE id = ?').get('s1') as any;
        assert.equal(s1.tags, '["Photography"]');
        assert.equal(s1.noise_flag, 0);
        assert.equal(s1.ai_score, 100);
        assert.equal(s1.ai_rationale, 'Intimate retrospective of unseen silver prints.');

        const s2 = testDb.prepare('SELECT tags, noise_flag, ai_score FROM exhibitions WHERE id = ?').get('s2') as any;
        assert.equal(s2.tags, '["History & Society"]');
        assert.equal(s2.noise_flag, 1);
        assert.equal(s2.ai_score, 0);
        testDb.close();
    });

    it('Stage B writes parallel EN/FR drafts with voice pool, grounding sources, and never overwrites frozen drafts', async () => {
        const testDb = createPrepTestDb();
        testDb.prepare(`
            INSERT INTO exhibitions (
                id, title, venue_id, start_date, end_date, city, triage_status,
                noise_flag, ai_score, ai_rationale, ai_draft_note_en, ai_draft_note_fr,
                editorial_note_en, pinned_at
            ) VALUES
                ('voice1', 'Voice Sample', 'v1', '2026-12-01', '2027-05-01', 'Paris', 'pinned', 0, 90, 'r', 'Old AI', 'Ancien IA', 'Sharp concrete EN voice.', '2026-12-29T10:00:00Z'),
                ('cand1', 'Shortlist Show', 'v1', '2027-01-05', '2027-05-01', 'Paris', 'new', 0, 88, 'Unseen 1970s Paris street photos.', NULL, NULL, NULL, NULL),
                ('frozen1', 'Already Drafted', 'v1', '2027-01-05', '2027-05-01', 'Paris', 'new', 0, 95, 'Already done.', 'Frozen EN', 'Frozen FR', NULL, NULL)
        `).run();

        let capturedPrompt = '';
        let sentTools: unknown;
        const mockFetch: typeof fetch = async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            capturedPrompt = body.contents[0].parts[0].text;
            sentTools = body.tools;
            return new Response(
                JSON.stringify({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify([{
                                    id: 'cand1',
                                    draft_note_en: 'Rare 1970s contact sheets from eastern Paris.',
                                    draft_note_fr: 'Planches-contacts inédites des années 1970 dans l’est parisien.',
                                }]),
                            }],
                        },
                        groundingMetadata: {
                            groundingChunks: [
                                { web: { uri: 'https://henricartierbresson.org/expo', title: 'Fondation HCB' } },
                            ],
                        },
                    }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const summary = await runStageBDrafts({
            apiKey: 'test-key',
            database: testDb,
            logger: silentLogger,
            enableSearchGrounding: true,
            delayMs: 0,
            fetchFn: mockFetch,
            sleepFn: async () => {},
            now: new Date('2026-12-30T12:00:00Z'),
        });

        assert.equal(summary.totalFound, 1);
        assert.equal(summary.succeeded, 1);
        assert.deepEqual(sentTools, [{ google_search: {} }]);
        assert.ok(capturedPrompt.includes('Sharp concrete EN voice.'));

        const cand1 = testDb.prepare('SELECT ai_draft_note_en, ai_draft_note_fr, ai_sources FROM exhibitions WHERE id = ?').get('cand1') as any;
        assert.equal(cand1.ai_draft_note_en, 'Rare 1970s contact sheets from eastern Paris.');
        assert.equal(cand1.ai_draft_note_fr, 'Planches-contacts inédites des années 1970 dans l’est parisien.');
        assert.deepEqual(JSON.parse(cand1.ai_sources), [{ title: 'Fondation HCB', url: 'https://henricartierbresson.org/expo' }]);

        const frozen = testDb.prepare('SELECT ai_draft_note_en, ai_draft_note_fr FROM exhibitions WHERE id = ?').get('frozen1') as any;
        assert.equal(frozen.ai_draft_note_en, 'Frozen EN');
        assert.equal(frozen.ai_draft_note_fr, 'Frozen FR');
        testDb.close();
    });

    it('drafts paired EN/FR notes from contributor nominations', async () => {
        const testDb = createPrepTestDb();
        let capturedPrompt = '';
        const mockFetch: typeof fetch = async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            capturedPrompt = body.contents[0].parts[0].text;
            return new Response(
                JSON.stringify({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify({
                                    draft_note_en: 'Quiet bronze casts tucked inside a Marais courtyard.',
                                    draft_note_fr: 'Des bronzes discrets cachés au fond d’une cour du Marais.',
                                }),
                            }],
                        },
                    }],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        };

        const drafts = await draftNotesFromNominations(
            {
                title: 'Bronze Forms',
                venueName: 'Galerie Cour',
                nominations: [{ displayName: 'Claire', note: 'Loved the quiet courtyard setting.' }],
            },
            { apiKey: 'test-key', database: testDb, fetchFn: mockFetch, sleepFn: async () => {} }
        );

        assert.ok(capturedPrompt.includes('Loved the quiet courtyard setting.'));
        assert.equal(drafts.draftEn, 'Quiet bronze casts tucked inside a Marais courtyard.');
        assert.equal(drafts.draftFr, 'Des bronzes discrets cachés au fond d’une cour du Marais.');
        testDb.close();
    });
});
