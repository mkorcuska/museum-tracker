import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import db from './database';
import {
    canNominateRole,
    isAdminRole,
    isCuratorRole,
    isTriageStatus,
    normalizeUserRole,
    resolveEditorialNote,
} from './types';
import { translations } from './translations';
import { loadDiscoverData, loadExhibitionDetail, loadSearchCatalog } from './catalog';
import adminRouter from './routes/admin';
import curationRouter, { loadCurationQueueData } from './routes/curation';
import { loadVoicePool } from './triagePrep';

const tEn = (k: string) => translations.en[k] || k;
const tFr = (k: string) => translations.fr[k] || k;

function invokeCurateRoute(body: Record<string, unknown>, locals: Record<string, unknown>, session: Record<string, unknown> = {}) {
    const layer = (adminRouter as any).stack.find(
        (l: any) => l.route && l.route.path === '/curate' && l.route.methods.post
    );
    assert.ok(layer, 'POST /curate handler should exist on adminRouter');
    const handler = layer.route.stack[0].handle;

    let statusCode = 200;
    let jsonBody: any = null;
    const req = { body, session };
    const res = {
        locals,
        status(code: number) {
            statusCode = code;
            return this;
        },
        json(payload: any) {
            jsonBody = payload;
            return this;
        },
    };
    handler(req, res, () => {});
    return { statusCode, jsonBody };
}

describe('Roles and bilingual editorial helpers', () => {
    it('normalizes user roles and enforces permission predicates', () => {
        assert.equal(normalizeUserRole('admin'), 'admin');
        assert.equal(normalizeUserRole('co_curator'), 'co_curator');
        assert.equal(normalizeUserRole('contributor'), 'contributor');
        assert.equal(normalizeUserRole('user'), 'user');
        assert.equal(normalizeUserRole('bogus'), 'user');
        assert.equal(normalizeUserRole(null), 'user');

        assert.equal(isAdminRole('admin'), true);
        assert.equal(isAdminRole('co_curator'), false);

        assert.equal(isCuratorRole('admin'), true);
        assert.equal(isCuratorRole('co_curator'), true);
        assert.equal(isCuratorRole('contributor'), false);
        assert.equal(isCuratorRole('user'), false);

        assert.equal(canNominateRole('admin'), true);
        assert.equal(canNominateRole('co_curator'), true);
        assert.equal(canNominateRole('contributor'), true);
        assert.equal(canNominateRole('user'), false);

        assert.equal(isTriageStatus('pinned'), true);
        assert.equal(isTriageStatus('snoozed'), true);
        assert.equal(isTriageStatus('unknown'), false);
    });

    it('resolves editorial notes with preferred language and cross-language fallback', () => {
        assert.equal(resolveEditorialNote('EN note', 'FR note', 'Legacy', 'en'), 'EN note');
        assert.equal(resolveEditorialNote('EN note', 'FR note', 'Legacy', 'fr'), 'FR note');
        assert.equal(resolveEditorialNote('EN only', '  ', null, 'fr'), 'EN only');
        assert.equal(resolveEditorialNote('', 'FR only', null, 'en'), 'FR only');
        assert.equal(resolveEditorialNote('', '', 'Legacy only', 'fr'), 'Legacy only');
        assert.equal(resolveEditorialNote(' ', null, '', 'en'), null);
    });

    it('defines updated EN and FR labels for rows, pills, and card actions', () => {
        assert.equal(translations.en.action_must_see, 'List');
        assert.equal(translations.en.action_on_list, 'On List');
        assert.equal(translations.en.action_ignore, 'Ignore');

        assert.equal(translations.fr.row_closing_soon, 'Derniers jours');
        assert.equal(translations.fr.row_under_the_radar, 'Pépites cachées');
        assert.equal(translations.fr.pill_under_the_radar, 'Pépite');
        assert.equal(translations.fr.row_major_shows, 'Grandes expos');
        assert.equal(translations.fr.row_new_and_opening, 'Nouveautés');
        assert.equal(translations.fr.row_at_the_galleries, 'En galerie');
        assert.equal(translations.fr.action_must_see, 'Liste');
        assert.equal(translations.fr.action_on_list, 'Liste');
        assert.equal(translations.fr.action_seen, 'Vu');
        assert.equal(translations.fr.action_ignore, 'Ignorer');
    });
});

describe('Chunk 1 schema, visibility boundaries, and curate permissions', () => {
    it('adds all required columns and show_nominations table with TEXT exhibition_id', () => {
        const userCols = (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map(c => c.name);
        assert.ok(userCols.includes('role'));
        assert.ok(userCols.includes('lang'));
        assert.ok(userCols.includes('name'));
        assert.ok(userCols.includes('picture_url'));

        const expoCols = (db.prepare('PRAGMA table_info(exhibitions)').all() as Array<{ name: string }>).map(c => c.name);
        for (const col of [
            'source_type',
            'triage_status',
            'snoozed_until',
            'reviewed_at',
            'reviewed_by_user_id',
            'noise_flag',
            'ai_score',
            'ai_rationale',
            'ai_draft_note_en',
            'ai_draft_note_fr',
            'ai_sources',
            'editorial_note_en',
            'editorial_note_fr',
            'pinned_at',
        ]) {
            assert.ok(expoCols.includes(col), `Missing exhibitions column: ${col}`);
        }

        const nomCols = db.prepare('PRAGMA table_info(show_nominations)').all() as Array<{ name: string; type: string }>;
        const expoIdCol = nomCols.find(c => c.name === 'exhibition_id');
        assert.ok(expoIdCol, 'Missing show_nominations.exhibition_id');
        assert.equal(expoIdCol.type.toUpperCase(), 'TEXT');
    });

    it('enforces public visibility boundaries, bilingual fallback, and hidden exclusion', () => {
        const now = new Date('2026-12-30T12:00:00Z');
        const venueId = '__test_chunk1_venue__';
        const pinnedId = 'manual-__test_chunk1_pinned__';
        const hiddenId = 'manual-__test_chunk1_hidden__';
        const draftOnlyId = 'manual-__test_chunk1_draft__';

        try {
            db.prepare("INSERT INTO venues (id, name, city, venue_type) VALUES (?, 'Test Museum', 'Paris', 'institution')")
                .run(venueId);
            const insertExpo = db.prepare(`
                INSERT INTO exhibitions (
                    id, title, venue_id, start_date, end_date, city, in_feed,
                    is_editor_pick, editor_note, triage_status,
                    ai_score, ai_rationale, ai_draft_note_en, ai_draft_note_fr, ai_sources,
                    editorial_note_en, editorial_note_fr, reviewed_by_user_id
                ) VALUES (?, ?, ?, '2026-12-01T00:00:00Z', '2027-03-01T00:00:00Z', 'Paris', 1,
                    ?, ?, ?,
                    92, 'Secret rationale', 'Frozen EN draft', 'Frozen FR draft', '[{"title":"Src","url":"https://x.test"}]',
                    ?, ?, 1)
            `);
            insertExpo.run(pinnedId, 'Pinned Test Show', venueId, 1, 'Legacy note', 'pinned', 'Human EN note', 'Note FR humaine');
            insertExpo.run(hiddenId, 'Hidden Test Show', venueId, 0, null, 'hidden', 'Should stay hidden', null);
            insertExpo.run(draftOnlyId, 'Unpinned Draft Show', venueId, 0, null, 'new', 'Unpublished EN', 'Unpublished FR');

            // Public detail response must NEVER leak ai_* columns or reviewed_by_user_id
            const pubEn = loadExhibitionDetail(pinnedId, undefined, 'en', tEn, now);
            assert.ok(pubEn);
            assert.equal(pubEn.editorNote, 'Human EN note');
            assert.equal('editorialNoteEn' in pubEn, false);
            assert.equal('editorialNoteFr' in pubEn, false);
            for (const key of Object.keys(pubEn)) {
                assert.equal(key.startsWith('ai'), false, `Unexpected leaked key: ${key}`);
                assert.notEqual(key, 'reviewed_by_user_id');
            }

            const pubFr = loadExhibitionDetail(pinnedId, undefined, 'fr', tFr, now);
            assert.equal(pubFr?.editorNote, 'Note FR humaine');

            // Curator detail includes raw EN/FR fields for editing
            const curDetail = loadExhibitionDetail(pinnedId, undefined, 'en', tEn, now, { includeCuratorFields: true });
            assert.equal(curDetail?.editorialNoteEn, 'Human EN note');
            assert.equal(curDetail?.editorialNoteFr, 'Note FR humaine');

            // Unpinned show hides editorial notes publicly
            const unpinnedPub = loadExhibitionDetail(draftOnlyId, undefined, 'en', tEn, now);
            assert.equal(unpinnedPub?.isEditorPick, false);
            assert.equal(unpinnedPub?.editorNote, null);

            // Hidden show is excluded from Discover rows and Search catalog
            const discover = loadDiscoverData(undefined, now, 'fr');
            assert.ok(discover.hiddenIds.has(hiddenId));
            const allDiscoverIds = discover.rows.flatMap(r => r.cards.map(c => c.exhibition.id));
            assert.equal(allDiscoverIds.includes(hiddenId), false);
            const radarCard = discover.rows
                .find(r => r.id === 'under_the_radar')
                ?.cards.find(c => c.exhibition.id === pinnedId);
            assert.equal(radarCard?.exhibition.editorNote, 'Note FR humaine');

            const search = loadSearchCatalog(undefined, 'en', tEn, now);
            assert.equal(search.items.some(item => item.id === hiddenId), false);

            // POST /admin/curate blocks unprivileged user, allows co_curator, and preserves ai_draft_note_*
            const forbidden = invokeCurateRoute(
                { exhibitionId: draftOnlyId, isEditorPick: true, editorialNoteEn: 'Nope' },
                { isCurator: false, isAdmin: false }
            );
            assert.equal(forbidden.statusCode, 403);

            const allowed = invokeCurateRoute(
                {
                    exhibitionId: draftOnlyId,
                    isEditorPick: true,
                    editorialNoteEn: 'Edited EN note',
                    editorialNoteFr: 'Note FR éditée',
                },
                { isCurator: true, isAdmin: false },
                { userId: null, lang: 'fr' }
            );
            assert.equal(allowed.statusCode, 200);
            assert.equal(allowed.jsonBody.isEditorPick, true);
            assert.equal(allowed.jsonBody.triageStatus, 'pinned');
            assert.equal(allowed.jsonBody.editorNote, 'Note FR éditée');

            const stored = db.prepare(
                'SELECT triage_status, ai_draft_note_en, ai_draft_note_fr, editorial_note_en, editorial_note_fr FROM exhibitions WHERE id = ?'
            ).get(draftOnlyId) as {
                triage_status: string;
                ai_draft_note_en: string;
                ai_draft_note_fr: string;
                editorial_note_en: string;
                editorial_note_fr: string;
            };
            assert.equal(stored.triage_status, 'pinned');
            assert.equal(stored.ai_draft_note_en, 'Frozen EN draft');
            assert.equal(stored.ai_draft_note_fr, 'Frozen FR draft');
            assert.equal(stored.editorial_note_en, 'Edited EN note');
            assert.equal(stored.editorial_note_fr, 'Note FR éditée');
        } finally {
            db.prepare('DELETE FROM exhibitions WHERE id IN (?, ?, ?)').run(pinnedId, hiddenId, draftOnlyId);
            db.prepare('DELETE FROM venues WHERE id = ?').run(venueId);
        }
    });
});

function invokeCurationMiddleware(path: string, locals: Record<string, unknown>) {
    const mw = (curationRouter as any).stack.find((l: any) => !l.route).handle;
    let statusCode = 200;
    let calledNext = false;
    let payload: any = null;
    const req = { path, accepts: (t: string) => (t === 'json' ? 'json' : false) };
    const res = {
        locals,
        status(code: number) { statusCode = code; return this; },
        json(body: any) { payload = body; return this; },
        send(body: any) { payload = body; return this; },
    };
    mw(req, res, () => { calledNext = true; });
    return { statusCode, calledNext, payload };
}

function invokeCurationRoute(
    method: 'get' | 'post',
    path: string,
    opts: { body?: Record<string, unknown>; params?: Record<string, string>; query?: Record<string, string>; locals?: Record<string, unknown>; session?: Record<string, unknown> }
) {
    const layer = (curationRouter as any).stack.find(
        (l: any) => l.route && l.route.path === path && l.route.methods[method]
    );
    assert.ok(layer, `${method.toUpperCase()} ${path} handler should exist on curationRouter`);
    const handler = layer.route.stack[0].handle;

    let statusCode = 200;
    let jsonBody: any = null;
    const req = {
        body: opts.body || {},
        params: opts.params || {},
        query: opts.query || {},
        session: opts.session || {},
    };
    const res = {
        locals: opts.locals || {},
        status(code: number) { statusCode = code; return this; },
        json(payload: any) { jsonBody = payload; return this; },
    };
    handler(req, res, () => {});
    return { statusCode, jsonBody };
}

describe('Chunk 3 /admin/curation queue, grouped nominations, and role gates', () => {
    it('blocks user/contributor from /admin/curation and blocks co_curator from Users & Roles', () => {
        const userBlocked = invokeCurationMiddleware('/action', { isCurator: false, isAdmin: false });
        assert.equal(userBlocked.statusCode, 403);
        assert.equal(userBlocked.calledNext, false);

        const curatorAllowed = invokeCurationMiddleware('/action', { isCurator: true, isAdmin: false });
        assert.equal(curatorAllowed.calledNext, true);

        const coCuratorUsers = invokeCurationRoute('post', '/users/:id', {
            params: { id: '1' },
            body: { role: 'contributor', displayName: 'Test' },
            locals: { isCurator: true, isAdmin: false },
        });
        assert.equal(coCuratorUsers.statusCode, 403);
    });

    it('groups multiple nominations into one Lane 1 row, accepts both on Pin, preserves AI draft, and feeds voice pool', () => {
        const venueId = '__test_chunk3_venue__';
        const expoId = 'manual-__test_chunk3_expo__';
        const email1 = '__test_chunk3_u1@example.test';
        const email2 = '__test_chunk3_u2@example.test';

        try {
            db.prepare("INSERT INTO venues (id, name, city, venue_type, zipcode) VALUES (?, 'Galerie Test', 'Paris', 'gallery', '75003')")
                .run(venueId);
            const u1 = Number(db.prepare("INSERT INTO users (email, name, role, lang) VALUES (?, 'Claire', 'contributor', 'fr')").run(email1).lastInsertRowid);
            const u2 = Number(db.prepare("INSERT INTO users (email, name, role, lang) VALUES (?, 'Marc', 'contributor', 'en')").run(email2).lastInsertRowid);

            db.prepare(`
                INSERT INTO exhibitions (
                    id, title, venue_id, start_date, end_date, city, in_feed,
                    triage_status, ai_draft_note_en, ai_draft_note_fr, ai_score
                ) VALUES (?, 'Grouped Nom Show', ?, '2026-12-01T00:00:00Z', '2027-05-01T00:00:00Z', 'Paris', 1,
                    'new', 'Original AI EN', 'Original AI FR', 82)
            `).run(expoId, venueId);

            db.prepare(`
                INSERT INTO show_nominations (exhibition_id, user_id, note, status, created_at)
                VALUES (?, ?, 'Worth the detour', 'pending', '2026-12-28T10:00:00Z'),
                       (?, ?, 'Superbe lumière', 'pending', '2026-12-29T10:00:00Z')
            `).run(expoId, u1, expoId, u2);

            const queue = loadCurationQueueData(db, new Date('2026-12-30T12:00:00Z'), 'en');
            const lane1Match = queue.nominationsLane.filter(item => item.id === expoId);
            assert.equal(lane1Match.length, 1);
            assert.equal(lane1Match[0].nominations.length, 2);
            assert.equal(queue.shortlistLane.some(item => item.id === expoId), false);

            // Pin via /admin/curation/action as co_curator with edited EN/FR notes
            const pinRes = invokeCurationRoute('post', '/action', {
                body: {
                    exhibitionId: expoId,
                    action: 'pin',
                    editorialNoteEn: 'Edited EN chunk3 voice note.',
                    editorialNoteFr: 'Note FR éditée pour le chunk3.',
                },
                locals: { isCurator: true, isAdmin: false },
                session: { userId: u1 },
            });
            assert.equal(pinRes.statusCode, 200);
            assert.equal(pinRes.jsonBody.triageStatus, 'pinned');

            const nomStatuses = (db.prepare('SELECT status FROM show_nominations WHERE exhibition_id = ?').all(expoId) as Array<{ status: string }>).map(r => r.status);
            assert.deepEqual(nomStatuses, ['accepted', 'accepted']);

            const stored = db.prepare('SELECT ai_draft_note_en, ai_draft_note_fr FROM exhibitions WHERE id = ?').get(expoId) as any;
            assert.equal(stored.ai_draft_note_en, 'Original AI EN');
            assert.equal(stored.ai_draft_note_fr, 'Original AI FR');

            const voicePool = loadVoicePool(db, 6);
            assert.ok(voicePool.en.includes('Edited EN chunk3 voice note.'));
            assert.ok(voicePool.fr.includes('Note FR éditée pour le chunk3.'));

            // Admin can update user role & name, and cannot demote self
            const promoteRes = invokeCurationRoute('post', '/users/:id', {
                params: { id: String(u1) },
                body: { role: 'co_curator', displayName: 'Claire M.' },
                locals: { isCurator: true, isAdmin: true },
                session: { userId: u2 },
            });
            assert.equal(promoteRes.statusCode, 200);
            assert.equal(promoteRes.jsonBody.user.role, 'co_curator');
            assert.equal(promoteRes.jsonBody.user.name, 'Claire M.');

            const selfDemote = invokeCurationRoute('post', '/users/:id', {
                params: { id: String(u2) },
                body: { role: 'user', displayName: 'Marc' },
                locals: { isCurator: true, isAdmin: true },
                session: { userId: u2 },
            });
            assert.equal(selfDemote.statusCode, 400);
        } finally {
            db.prepare('DELETE FROM show_nominations WHERE exhibition_id = ?').run(expoId);
            db.prepare('DELETE FROM exhibitions WHERE id = ?').run(expoId);
            db.prepare('DELETE FROM venues WHERE id = ?').run(venueId);
            db.prepare('DELETE FROM users WHERE email IN (?, ?)').run(email1, email2);
        }
    });
});
