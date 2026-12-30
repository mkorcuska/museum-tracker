import { Router } from 'express';
import db from '../database';
import { formatArrondissement, formatDateRange } from '../discoverPresenter';
import {
    draftNotesFromNominations,
    resurfaceSnoozedExhibitions,
    runTriagePrepPass,
} from '../triagePrep';
import { isUserRole, normalizeUserRole, UserRole } from '../types';

const curationRouter = Router();

export interface CurationSource {
    title: string;
    url: string;
}

export interface CurationNominationEntry {
    id: number;
    userId: number;
    displayName: string;
    note: string;
    createdAt: string;
}

export interface CurationQueueRow {
    id: string;
    title: string;
    venueName: string;
    arrondissement: string | null;
    coverUrl: string | null;
    dateRangeText: string;
    startDate: string;
    endDate: string;
    sourceType: string;
    triageStatus: string;
    noiseFlag: boolean;
    aiScore: number | null;
    aiRationale: string | null;
    aiSources: CurationSource[];
    noteEn: string;
    noteFr: string;
    hasAiDraft: boolean;
    pinnedAt: string | null;
    nominations: CurationNominationEntry[];
}

export interface CurationQueueData {
    activePinCount: number;
    nominationsLane: CurationQueueRow[];
    shortlistLane: CurationQueueRow[];
    noiseLane: CurationQueueRow[];
    pinnedLane: CurationQueueRow[];
}

export interface CurationUserRow {
    id: number;
    email: string;
    name: string;
    role: UserRole;
    lang: string;
    createdAt: string | null;
}

interface RawCurationExpoRow {
    id: string;
    title: string;
    venue_name: string;
    zipcode: string | null;
    cover_url: string | null;
    start_date: string;
    end_date: string;
    source_type: string | null;
    triage_status: string | null;
    noise_flag: number | null;
    ai_score: number | null;
    ai_rationale: string | null;
    ai_draft_note_en: string | null;
    ai_draft_note_fr: string | null;
    ai_sources: string | null;
    editorial_note_en: string | null;
    editorial_note_fr: string | null;
    editor_note: string | null;
    pinned_at: string | null;
}

interface RawNominationJoinRow extends RawCurationExpoRow {
    nom_id: number;
    nom_user_id: number;
    nom_user_name: string | null;
    nom_note: string | null;
    nom_created_at: string;
}

function parseSources(raw: string | null): CurationSource[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        const out: CurationSource[] = [];
        for (const item of parsed) {
            if (!item || typeof item !== 'object') continue;
            const url = (item as { url?: unknown }).url;
            if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) continue;
            const title = (item as { title?: unknown }).title;
            out.push({
                title: typeof title === 'string' && title.trim() ? title.trim() : url.trim(),
                url: url.trim(),
            });
        }
        return out;
    } catch {
        return [];
    }
}

function mapQueueRow(
    row: RawCurationExpoRow,
    lang: 'en' | 'fr',
    nominations: CurationNominationEntry[] = []
): CurationQueueRow {
    const start = new Date(row.start_date);
    const end = new Date(row.end_date);
    const noteEn = (row.editorial_note_en || row.ai_draft_note_en || row.editor_note || '').trim();
    const noteFr = (row.editorial_note_fr || row.ai_draft_note_fr || '').trim();
    const hasAiDraft = Boolean(
        (row.ai_draft_note_en && row.ai_draft_note_en.trim()) ||
        (row.ai_draft_note_fr && row.ai_draft_note_fr.trim())
    );

    return {
        id: row.id,
        title: row.title,
        venueName: row.venue_name,
        arrondissement: formatArrondissement(row.zipcode),
        coverUrl: row.cover_url || null,
        dateRangeText: formatDateRange(start, end, lang),
        startDate: row.start_date,
        endDate: row.end_date,
        sourceType: row.source_type || 'museum_api',
        triageStatus: row.triage_status || 'new',
        noiseFlag: row.noise_flag === 1,
        aiScore: typeof row.ai_score === 'number' ? row.ai_score : null,
        aiRationale: row.ai_rationale || null,
        aiSources: parseSources(row.ai_sources),
        noteEn,
        noteFr,
        hasAiDraft,
        pinnedAt: row.pinned_at || null,
        nominations,
    };
}

export function loadCurationQueueData(
    targetDb: Pick<typeof db, 'prepare'> = db,
    now: Date = new Date(),
    lang: 'en' | 'fr' = 'en'
): CurationQueueData {
    const todayIso = now.toISOString().slice(0, 10);
    resurfaceSnoozedExhibitions(targetDb, todayIso);

    const nomRows = targetDb.prepare(`
        SELECT
            e.id, e.title, v.name AS venue_name, v.zipcode, e.cover_url,
            e.start_date, e.end_date, e.source_type, e.triage_status,
            e.noise_flag, e.ai_score, e.ai_rationale,
            e.ai_draft_note_en, e.ai_draft_note_fr, e.ai_sources,
            e.editorial_note_en, e.editorial_note_fr, e.editor_note, e.pinned_at,
            sn.id AS nom_id,
            sn.user_id AS nom_user_id,
            u.name AS nom_user_name,
            sn.note AS nom_note,
            sn.created_at AS nom_created_at
        FROM show_nominations sn
        JOIN exhibitions e ON e.id = sn.exhibition_id
        JOIN venues v ON v.id = e.venue_id
        JOIN users u ON u.id = sn.user_id
        WHERE sn.status = 'pending'
        ORDER BY sn.created_at ASC
    `).all() as RawNominationJoinRow[];

    const nomMap = new Map<string, { row: RawCurationExpoRow; nominations: CurationNominationEntry[] }>();
    for (const r of nomRows) {
        const displayName = typeof r.nom_user_name === 'string' && r.nom_user_name.trim()
            ? r.nom_user_name.trim()
            : 'Contributor';
        const entry: CurationNominationEntry = {
            id: r.nom_id,
            userId: r.nom_user_id,
            displayName,
            note: typeof r.nom_note === 'string' ? r.nom_note.trim() : '',
            createdAt: r.nom_created_at,
        };
        const existing = nomMap.get(r.id);
        if (existing) {
            existing.nominations.push(entry);
        } else {
            nomMap.set(r.id, { row: r, nominations: [entry] });
        }
    }

    const nominationsLane = Array.from(nomMap.values()).map(item =>
        mapQueueRow(item.row, lang, item.nominations)
    );
    const nomIds = new Set(nomMap.keys());

    const shortlistRows = targetDb.prepare(`
        SELECT
            e.id, e.title, v.name AS venue_name, v.zipcode, e.cover_url,
            e.start_date, e.end_date, e.source_type, e.triage_status,
            e.noise_flag, e.ai_score, e.ai_rationale,
            e.ai_draft_note_en, e.ai_draft_note_fr, e.ai_sources,
            e.editorial_note_en, e.editorial_note_fr, e.editor_note, e.pinned_at
        FROM exhibitions e
        JOIN venues v ON v.id = e.venue_id
        WHERE e.city = 'Paris'
          AND e.triage_status = 'new'
          AND (e.in_feed = 1 OR e.id LIKE 'manual-%')
          AND e.end_date >= ?
          AND COALESCE(e.noise_flag, 0) = 0
          AND (e.ai_score IS NULL OR e.ai_score >= 40)
        ORDER BY CASE WHEN e.ai_score IS NULL THEN 1 ELSE 0 END, e.ai_score DESC, e.start_date ASC
        LIMIT 80
    `).all(todayIso) as RawCurationExpoRow[];

    const shortlistLane = shortlistRows
        .filter(r => !nomIds.has(r.id))
        .slice(0, 60)
        .map(r => mapQueueRow(r, lang));

    const noiseRows = targetDb.prepare(`
        SELECT
            e.id, e.title, v.name AS venue_name, v.zipcode, e.cover_url,
            e.start_date, e.end_date, e.source_type, e.triage_status,
            e.noise_flag, e.ai_score, e.ai_rationale,
            e.ai_draft_note_en, e.ai_draft_note_fr, e.ai_sources,
            e.editorial_note_en, e.editorial_note_fr, e.editor_note, e.pinned_at
        FROM exhibitions e
        JOIN venues v ON v.id = e.venue_id
        WHERE e.city = 'Paris'
          AND e.triage_status = 'new'
          AND (e.in_feed = 1 OR e.id LIKE 'manual-%')
          AND e.end_date >= ?
          AND (COALESCE(e.noise_flag, 0) = 1 OR e.ai_score < 40)
        ORDER BY COALESCE(e.noise_flag, 0) ASC, e.ai_score DESC, e.start_date ASC
        LIMIT 80
    `).all(todayIso) as RawCurationExpoRow[];

    const noiseLane = noiseRows
        .filter(r => !nomIds.has(r.id))
        .slice(0, 60)
        .map(r => mapQueueRow(r, lang));

    const pinnedRows = targetDb.prepare(`
        SELECT
            e.id, e.title, v.name AS venue_name, v.zipcode, e.cover_url,
            e.start_date, e.end_date, e.source_type, e.triage_status,
            e.noise_flag, e.ai_score, e.ai_rationale,
            e.ai_draft_note_en, e.ai_draft_note_fr, e.ai_sources,
            e.editorial_note_en, e.editorial_note_fr, e.editor_note, e.pinned_at
        FROM exhibitions e
        JOIN venues v ON v.id = e.venue_id
        WHERE e.city = 'Paris'
          AND e.triage_status = 'pinned'
          AND e.end_date >= ?
        ORDER BY e.pinned_at DESC, e.start_date ASC
    `).all(todayIso) as RawCurationExpoRow[];

    const pinnedLane = pinnedRows.map(r => mapQueueRow(r, lang));

    return {
        activePinCount: pinnedLane.length,
        nominationsLane,
        shortlistLane,
        noiseLane,
        pinnedLane,
    };
}

function loadUsersForAdmin(
    targetDb: Pick<typeof db, 'prepare'>,
    query: string = ''
): CurationUserRow[] {
    const trimmed = query.trim();
    const pattern = `%${trimmed.toLowerCase()}%`;
    const rows = (trimmed
        ? targetDb.prepare(`
            SELECT id, email, name, role, lang, created_at
            FROM users
            WHERE LOWER(email) LIKE ? OR LOWER(COALESCE(name, '')) LIKE ?
            ORDER BY CASE role
                WHEN 'admin' THEN 1
                WHEN 'co_curator' THEN 2
                WHEN 'contributor' THEN 3
                ELSE 4
            END, LOWER(email) ASC
            LIMIT 100
        `).all(pattern, pattern)
        : targetDb.prepare(`
            SELECT id, email, name, role, lang, created_at
            FROM users
            ORDER BY CASE role
                WHEN 'admin' THEN 1
                WHEN 'co_curator' THEN 2
                WHEN 'contributor' THEN 3
                ELSE 4
            END, LOWER(email) ASC
            LIMIT 100
        `).all()) as Array<{
        id: number;
        email: string;
        name: string | null;
        role: string | null;
        lang: string | null;
        created_at: string | null;
    }>;

    return rows.map(r => ({
        id: r.id,
        email: r.email,
        name: r.name || '',
        role: normalizeUserRole(r.role),
        lang: r.lang === 'fr' ? 'fr' : 'en',
        createdAt: r.created_at || null,
    }));
}

function computeSnoozeDate(startDateIso: string, now: Date, explicitDays?: unknown): string {
    const msPerDay = 24 * 60 * 60 * 1000;
    const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const parsedDays = typeof explicitDays === 'number' ? explicitDays : Number.parseInt(String(explicitDays ?? ''), 10);
    if (Number.isFinite(parsedDays) && parsedDays >= 1 && parsedDays <= 180) {
        return new Date(todayMs + parsedDays * msPerDay).toISOString().slice(0, 10);
    }

    const startMs = Date.parse(startDateIso);
    if (Number.isFinite(startMs) && startMs - todayMs > 14 * msPerDay) {
        return new Date(startMs - 14 * msPerDay).toISOString().slice(0, 10);
    }
    return new Date(todayMs + 14 * msPerDay).toISOString().slice(0, 10);
}

function countActivePins(targetDb: Pick<typeof db, 'prepare'>, now: Date): number {
    const todayIso = now.toISOString().slice(0, 10);
    const row = targetDb.prepare(`
        SELECT COUNT(*) AS c
        FROM exhibitions
        WHERE city = 'Paris'
          AND triage_status = 'pinned'
          AND end_date >= ?
    `).get(todayIso) as { c: number } | undefined;
    return row?.c ?? 0;
}

// Require curator role (admin or co_curator) for all /admin/curation routes
curationRouter.use((req, res, next) => {
    if (res.locals.isCurator) {
        return next();
    }
    const wantsJson = req.path !== '/' || Boolean(req.accepts('json') && !req.accepts('html'));
    if (wantsJson) {
        return res.status(403).json({ success: false, error: 'Access denied' });
    }
    return res.status(403).send('Access Denied. Curator role required.');
});

curationRouter.get('/', (req, res) => {
    const lang: 'en' | 'fr' = req.session.lang === 'fr' ? 'fr' : 'en';
    const queue = loadCurationQueueData(db, new Date(), lang);
    const users = res.locals.isAdmin ? loadUsersForAdmin(db) : [];
    const activeTab = req.query.tab === 'users' && res.locals.isAdmin ? 'users' : 'queue';

    res.render('curation', {
        queue,
        users,
        initialTab: activeTab,
        hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
});

curationRouter.post('/action', (req, res) => {
    const { exhibitionId, action, editorialNoteEn, editorialNoteFr, snoozeDays } = req.body ?? {};
    if (typeof exhibitionId !== 'string' || !exhibitionId.trim()) {
        return res.status(400).json({ success: false, error: 'Missing exhibitionId' });
    }
    if (!['pin', 'ok', 'hide', 'snooze', 'unpin'].includes(String(action))) {
        return res.status(400).json({ success: false, error: 'Invalid action' });
    }

    const existing = db.prepare(
        'SELECT id, start_date, pinned_at FROM exhibitions WHERE id = ?'
    ).get(exhibitionId.trim()) as { id: string; start_date: string; pinned_at: string | null } | undefined;
    if (!existing) {
        return res.status(404).json({ success: false, error: 'Exhibition not found' });
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const reviewerId = req.session.userId ?? null;
    const cleanNote = (v: unknown): string | null =>
        typeof v === 'string' && v.trim() ? v.trim().slice(0, 240) : null;

    let nextTriageStatus = 'approved';
    let snoozedUntil: string | null = null;

    const applyAction = db.transaction(() => {
        if (action === 'pin') {
            nextTriageStatus = 'pinned';
            const noteEn = cleanNote(editorialNoteEn);
            const noteFr = cleanNote(editorialNoteFr);
            const legacyNote = noteEn || noteFr || null;
            const pinnedAt = existing.pinned_at || nowIso;

            // Leave ai_draft_note_en / ai_draft_note_fr intact for anti-echo voice learning
            db.prepare(`
                UPDATE exhibitions
                SET triage_status = 'pinned',
                    is_editor_pick = 1,
                    editorial_note_en = ?,
                    editorial_note_fr = ?,
                    editor_note = ?,
                    snoozed_until = NULL,
                    pinned_at = ?,
                    reviewed_at = ?,
                    reviewed_by_user_id = ?
                WHERE id = ?
            `).run(noteEn, noteFr, legacyNote, pinnedAt, nowIso, reviewerId, existing.id);

            db.prepare(`
                UPDATE show_nominations
                SET status = 'accepted', reviewed_at = ?
                WHERE exhibition_id = ? AND status = 'pending'
            `).run(nowIso, existing.id);
        } else if (action === 'ok' || action === 'unpin') {
            nextTriageStatus = 'approved';
            db.prepare(`
                UPDATE exhibitions
                SET triage_status = 'approved',
                    is_editor_pick = 0,
                    snoozed_until = NULL,
                    reviewed_at = ?,
                    reviewed_by_user_id = ?
                WHERE id = ?
            `).run(nowIso, reviewerId, existing.id);

            if (action === 'ok') {
                db.prepare(`
                    UPDATE show_nominations
                    SET status = 'dismissed', reviewed_at = ?
                    WHERE exhibition_id = ? AND status = 'pending'
                `).run(nowIso, existing.id);
            }
        } else if (action === 'hide') {
            nextTriageStatus = 'hidden';
            db.prepare(`
                UPDATE exhibitions
                SET triage_status = 'hidden',
                    is_editor_pick = 0,
                    snoozed_until = NULL,
                    reviewed_at = ?,
                    reviewed_by_user_id = ?
                WHERE id = ?
            `).run(nowIso, reviewerId, existing.id);

            db.prepare(`
                UPDATE show_nominations
                SET status = 'dismissed', reviewed_at = ?
                WHERE exhibition_id = ? AND status = 'pending'
            `).run(nowIso, existing.id);
        } else if (action === 'snooze') {
            nextTriageStatus = 'snoozed';
            snoozedUntil = computeSnoozeDate(existing.start_date, now, snoozeDays);
            db.prepare(`
                UPDATE exhibitions
                SET triage_status = 'snoozed',
                    snoozed_until = ?,
                    reviewed_at = ?,
                    reviewed_by_user_id = ?
                WHERE id = ?
            `).run(snoozedUntil, nowIso, reviewerId, existing.id);
        }
    });

    applyAction();

    res.json({
        success: true,
        exhibitionId: existing.id,
        triageStatus: nextTriageStatus,
        snoozedUntil,
        activePinCount: countActivePins(db, now),
    });
});

curationRouter.post('/bulk-ok', (req, res) => {
    const rawIds = req.body?.exhibitionIds;
    if (!Array.isArray(rawIds)) {
        return res.status(400).json({ success: false, error: 'exhibitionIds must be an array' });
    }
    const ids = [...new Set(rawIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim()))]
        .slice(0, 200);
    if (ids.length === 0) {
        return res.json({ success: true, updatedCount: 0 });
    }

    const nowIso = new Date().toISOString();
    const reviewerId = req.session.userId ?? null;
    const updateExpo = db.prepare(`
        UPDATE exhibitions
        SET triage_status = 'approved',
            is_editor_pick = 0,
            snoozed_until = NULL,
            reviewed_at = ?,
            reviewed_by_user_id = ?
        WHERE id = ? AND triage_status = 'new'
    `);
    const dismissNom = db.prepare(`
        UPDATE show_nominations
        SET status = 'dismissed', reviewed_at = ?
        WHERE exhibition_id = ? AND status = 'pending'
    `);

    let updatedCount = 0;
    const run = db.transaction(() => {
        for (const id of ids) {
            const info = updateExpo.run(nowIso, reviewerId, id);
            if (info.changes > 0) {
                updatedCount += info.changes;
                dismissNom.run(nowIso, id);
            }
        }
    });
    run();

    res.json({ success: true, updatedCount });
});

curationRouter.post('/draft-nomination', async (req, res) => {
    const exhibitionId = typeof req.body?.exhibitionId === 'string' ? req.body.exhibitionId.trim() : '';
    if (!exhibitionId) {
        return res.status(400).json({ success: false, error: 'Missing exhibitionId' });
    }
    if (!process.env.GEMINI_API_KEY?.trim()) {
        return res.status(503).json({ success: false, error: 'GEMINI_API_KEY is not configured' });
    }

    const expo = db.prepare(`
        SELECT e.title, v.name AS venue_name, e.lead_text, e.description
        FROM exhibitions e
        JOIN venues v ON v.id = e.venue_id
        WHERE e.id = ?
    `).get(exhibitionId) as {
        title: string;
        venue_name: string;
        lead_text: string | null;
        description: string | null;
    } | undefined;
    if (!expo) {
        return res.status(404).json({ success: false, error: 'Exhibition not found' });
    }

    const nomRows = db.prepare(`
        SELECT COALESCE(NULLIF(TRIM(u.name), ''), 'Contributor') AS display_name,
               COALESCE(sn.note, '') AS note
        FROM show_nominations sn
        JOIN users u ON u.id = sn.user_id
        WHERE sn.exhibition_id = ? AND sn.status = 'pending'
        ORDER BY sn.created_at ASC
    `).all(exhibitionId) as Array<{ display_name: string; note: string }>;

    try {
        const drafts = await draftNotesFromNominations({
            title: expo.title,
            venueName: expo.venue_name,
            leadText: expo.lead_text,
            description: expo.description,
            nominations: nomRows.map(r => ({ displayName: r.display_name, note: r.note })),
        });
        res.json({ success: true, ...drafts });
    } catch (err) {
        console.error('Failed to draft notes from nomination:', err);
        res.status(502).json({ success: false, error: 'Could not generate draft notes right now.' });
    }
});

curationRouter.post('/run-prep', async (_req, res) => {
    if (!process.env.GEMINI_API_KEY?.trim()) {
        return res.status(503).json({ success: false, error: 'GEMINI_API_KEY is not configured' });
    }
    try {
        const result = await runTriagePrepPass();
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('Manual triage prep failed:', err);
        res.status(500).json({ success: false, error: 'Prep pass failed.' });
    }
});

// Admin-only Users & Roles endpoints
curationRouter.get('/users', (req, res) => {
    if (!res.locals.isAdmin) {
        return res.status(403).json({ success: false, error: 'Admin only' });
    }
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const users = loadUsersForAdmin(db, q);
    res.json({ success: true, users });
});

curationRouter.post('/users/:id', (req, res) => {
    if (!res.locals.isAdmin) {
        return res.status(403).json({ success: false, error: 'Admin only' });
    }
    const userId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(userId) || userId <= 0) {
        return res.status(400).json({ success: false, error: 'Invalid user ID' });
    }

    const { role, displayName } = req.body ?? {};
    if (!isUserRole(role)) {
        return res.status(400).json({ success: false, error: 'Invalid role' });
    }

    const target = db.prepare('SELECT id, email, role, lang, created_at FROM users WHERE id = ?').get(userId) as
        { id: number; email: string; role: string | null; lang: string | null; created_at: string | null } | undefined;
    if (!target) {
        return res.status(404).json({ success: false, error: 'User not found' });
    }

    // Prevent an admin from accidentally locking themselves out
    if (req.session.userId === userId && role !== 'admin') {
        return res.status(400).json({ success: false, error: 'Cannot remove your own admin role' });
    }

    const cleanName = typeof displayName === 'string' ? displayName.trim().slice(0, 80) : '';
    db.prepare('UPDATE users SET role = ?, name = ? WHERE id = ?').run(role, cleanName || null, userId);

    res.json({
        success: true,
        user: {
            id: target.id,
            email: target.email,
            name: cleanName,
            role,
            lang: target.lang === 'fr' ? 'fr' : 'en',
            createdAt: target.created_at || null,
        },
    });
});

export default curationRouter;
