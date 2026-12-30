import { Router } from 'express';
import crypto from 'crypto';
import * as fs from 'fs';
import { join } from 'path';
import db from '../database';
import { scheduleUntaggedParisTagging } from '../backfillTags';
import { getBerlinExhibitions, rebuildBerlinMapping } from '../fetchBerlin';
import { getParisExhibitions, VALID_KEYWORDS } from '../fetchExhibitions';
import { Venue, resolveEditorialNote } from '../types';
import { translations } from '../translations';
import { ACTIVE_CITIES, dataDir } from '../config';

const adminRouter = Router();

// Curator-accessible endpoint (admin + co_curator)
adminRouter.post('/curate', (req, res) => {
    if (!res.locals.isCurator) {
        return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const { exhibitionId, isEditorPick, editorNote, editorialNoteEn, editorialNoteFr } = req.body;
    if (typeof exhibitionId !== 'string' || !exhibitionId.trim()) {
        return res.status(400).json({ success: false, error: 'Missing exhibitionId' });
    }

    const exists = db.prepare('SELECT id, triage_status, pinned_at FROM exhibitions WHERE id = ?').get(exhibitionId.trim()) as
        { id: string; triage_status: string | null; pinned_at: string | null } | undefined;
    if (!exists) {
        return res.status(404).json({ success: false, error: 'Exhibition not found' });
    }

    const cleanNote = (val: unknown): string | null =>
        typeof val === 'string' && val.trim().length > 0 ? val.trim().slice(0, 240) : null;

    const hasBilingual = typeof editorialNoteEn === 'string' || typeof editorialNoteFr === 'string';
    const noteEn = hasBilingual ? cleanNote(editorialNoteEn) : cleanNote(editorNote);
    const noteFr = hasBilingual ? cleanNote(editorialNoteFr) : null;
    const legacyNote = noteEn || noteFr || null;

    const pinned = isEditorPick === true || isEditorPick === 1 || isEditorPick === 'true' || isEditorPick === 'on';
    const nowIso = new Date().toISOString();
    const nextTriageStatus = pinned
        ? 'pinned'
        : exists.triage_status === 'pinned'
            ? 'approved'
            : (exists.triage_status || 'approved');
    const nextPinnedAt = pinned ? (exists.pinned_at || nowIso) : exists.pinned_at;

    db.prepare(`
        UPDATE exhibitions
        SET is_editor_pick = ?,
            editor_note = ?,
            editorial_note_en = ?,
            editorial_note_fr = ?,
            triage_status = ?,
            pinned_at = ?,
            reviewed_at = ?,
            reviewed_by_user_id = ?
        WHERE id = ?
    `).run(
        pinned ? 1 : 0,
        legacyNote,
        noteEn,
        noteFr,
        nextTriageStatus,
        nextPinnedAt,
        nowIso,
        req.session.userId ?? null,
        exists.id
    );

    const lang: 'en' | 'fr' = req.session.lang === 'fr' ? 'fr' : 'en';
    res.json({
        success: true,
        exhibitionId: exists.id,
        isEditorPick: pinned,
        triageStatus: nextTriageStatus,
        editorNote: resolveEditorialNote(noteEn, noteFr, null, lang),
        editorialNoteEn: noteEn,
        editorialNoteFr: noteFr,
    });
});

adminRouter.use((req, res, next) => {
    if (res.locals.isAdmin) {
        return next();
    }
    res.status(403).send('Access Denied. You do not have permission to view this page.');
});

adminRouter.get('/', (req, res) => {
    const tagsPath = join(dataDir, 'all_api_tags.json');
    const rejectedPath = join(dataDir, 'rejected_cache.json');
    const cachePath = join(dataDir, 'exhibitions_cache.json');

    const tags = fs.existsSync(tagsPath) ? JSON.parse(fs.readFileSync(tagsPath, 'utf-8')) : [];
    const rejected = fs.existsSync(rejectedPath) ? JSON.parse(fs.readFileSync(rejectedPath, 'utf-8')) : [];

    let lastRefresh = 'Never';
    if (fs.existsSync(cachePath)) {
        const stats = fs.statSync(cachePath);
        lastRefresh = stats.mtime.toLocaleString();
    }

    res.render('admin', { tags, rejected, validKeywords: VALID_KEYWORDS, lastRefresh });
});

adminRouter.get('/raw-data', (req, res) => {
    const cachePath = join(dataDir, 'exhibitions_cache.json');
    if (fs.existsSync(cachePath)) {
        res.header("Content-Type", "application/json");
        res.send(fs.readFileSync(cachePath, 'utf-8'));
    } else {
        res.status(404).send('Cache file not found. Please force a refresh.');
    }
});

adminRouter.get('/add', (req, res) => {
    res.render('add-exhibition', { error: null });
});

adminRouter.post('/add', (req, res) => {
    const { title, venueName, startDate, endDate, url, coverUrl, isFree } = req.body;

    if (!title || !venueName || !startDate || !endDate) {
        return res.status(400).render('add-exhibition', { error: 'Title, Venue, Start Date, and End Date are required.' });
    }

    try {
        // 1. Handle Venue - this will create it if it doesn't exist.
        // We pass an empty array for highValueVenues as it's not available here.
        // The user can favorite the venue in the UI later.
        const venue = new Venue({ name: venueName, city: 'Paris' }, []);
        venue.save();

        // 2. Create Exhibition
        const exhibitionId = `manual-${crypto.randomUUID()}`;
        const isFreeInt = isFree === 'on' ? 1 : 0;

        db.prepare(`
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, url, cover_url, is_free, city, updated_at, in_feed, source_type, triage_status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'manual', 'new')
        `).run(exhibitionId, title, venue.id, startDate, endDate, url || null, coverUrl || null, isFreeInt, 'Paris', new Date().toISOString());

        console.log(`Manually added exhibition: ${title} (ID: ${exhibitionId})`);
        void scheduleUntaggedParisTagging();

        res.redirect('/');
    } catch (err) {
        console.error("Error adding manual exhibition:", err);
        res.status(500).render('add-exhibition', { error: 'An error occurred while saving the exhibition.' });
    }
});

adminRouter.get('/edit/:id', (req, res) => {
    const exhibitionId = req.params.id;

    // Security check: only allow editing of manual entries
    if (!exhibitionId.startsWith('manual-')) {
        return res.status(403).send('Editing is only allowed for manually added exhibitions.');
    }

    const exhibitionData = db.prepare(`
        SELECT 
            e.id, e.title, e.start_date, e.end_date, e.url, e.cover_url, e.is_free,
            v.name as venueName
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        WHERE e.id = ?
    `).get(exhibitionId) as any;

    if (!exhibitionData) {
        return res.status(404).send('Exhibition not found.');
    }

    // The EJS template expects Date objects, so we convert the strings
    const exhibition = {
        ...exhibitionData,
        startDate: new Date(exhibitionData.start_date),
        endDate: new Date(exhibitionData.end_date),
    };

    res.render('edit-exhibition', { exhibition, error: null });
});

adminRouter.post('/edit/:id', (req, res) => {
    const exhibitionId = req.params.id;
    const { title, venueName, startDate, endDate, url, coverUrl, isFree } = req.body;

    if (!exhibitionId.startsWith('manual-')) {
        return res.status(403).send('Editing is only allowed for manually added exhibitions.');
    }

    if (!title || !venueName || !startDate || !endDate) {
        // This is a simplified error handling. A more advanced version would re-render the form with user's entered values.
        return res.status(400).redirect(`/admin/edit/${exhibitionId}?error=true`);
    }

    try {
        const venue = new Venue({ name: venueName, city: 'Paris' }, []);
        venue.save();
        const isFreeInt = isFree === 'on' ? 1 : 0;

        db.prepare(`
            UPDATE exhibitions
            SET title = ?, venue_id = ?, start_date = ?, end_date = ?, url = ?, cover_url = ?, is_free = ?, city = ?, in_feed = 1
            WHERE id = ?
        `).run(title, venue.id, startDate, endDate, url || null, coverUrl || null, isFreeInt, 'Paris', exhibitionId);

        res.redirect('/');
    } catch (err) {
        console.error("Error updating manual exhibition:", err);
        res.status(500).send('An error occurred while updating the exhibition.');
    }
});

adminRouter.post('/refresh', async (req, res) => {
    const syncPromises = [];
    if (ACTIVE_CITIES.includes('paris')) {
        const parisCachePath = join(dataDir, 'exhibitions_cache.json');
        if (fs.existsSync(parisCachePath)) fs.unlinkSync(parisCachePath);
        syncPromises.push(getParisExhibitions());
    }
    if (ACTIVE_CITIES.includes('berlin')) {
        const berlinCachePath = join(dataDir, 'berlin_cache.json');
        if (fs.existsSync(berlinCachePath)) fs.unlinkSync(berlinCachePath);
        syncPromises.push(getBerlinExhibitions());
    }

    await Promise.all(syncPromises);
    if (ACTIVE_CITIES.includes('paris')) {
        void scheduleUntaggedParisTagging();
    }
    res.redirect('/admin');
});

adminRouter.post('/rebuild-berlin', async (req, res) => {
    try {
        await rebuildBerlinMapping();
        // Force the app to re-map the newly processed cache into the database logic
        await getBerlinExhibitions();
        res.redirect('/admin');
    } catch (err) {
        console.error("Error rebuilding Berlin cache:", err);
        res.status(500).send('An error occurred while rebuilding the cache.');
    }
});

adminRouter.get('/test-digest', async (req, res) => {
    const userId = req.session.userId;
    if (!userId) return res.status(401).send("Not logged in");

    const user = db.prepare('SELECT lang, city, wants_digest FROM users WHERE id = ?').get(userId) as { lang: 'en' | 'fr', city: string, wants_digest: 0 | 1 };
    if (!user) return res.status(404).send("User not found.");

    if (user.wants_digest === 0) {
        return res.send("<h3>This user has opted out of digests. No email would be sent.</h3><p><a href='/profile/edit'>Change preference</a></p>");
    }

    const t = (key: string) => translations[user.lang][key] || key;

    // Grab all exhibitions customized for this specific user
    let exhibitions: any[] = [];
    if ((user.city || 'paris').toLowerCase() === 'berlin' && ACTIVE_CITIES.includes('berlin')) {
        exhibitions = await getBerlinExhibitions(userId);
    } else if (ACTIVE_CITIES.includes('paris')) {
        exhibitions = await getParisExhibitions(userId);
    }

    // 1. New this week from favorite venues
    const newFavorites = exhibitions.filter(e =>
        e.isNew && e.venue.isHighValue && e.priority !== 'Ignore' && e.priority !== 'Seen'
    );

    // 2. Closing soon (Favorite OR Must See)
    const closingSoon = exhibitions.filter(e =>
        e.isClosingSoon && (e.venue.isHighValue || e.priority === 'Must See') &&
        e.priority !== 'Ignore' && e.priority !== 'Seen' &&
        !newFavorites.some(nf => nf.id === e.id)
    );

    const seenIds = new Set([...newFavorites, ...closingSoon].map(e => e.id));

    // 3. Must see (not already listed above)
    const mustSee = exhibitions.filter(e =>
        e.priority === 'Must See' && !seenIds.has(e.id) && e.priority !== 'Ignore' && e.priority !== 'Seen'
    );

    // Bail out if there is absolutely nothing to show
    if (newFavorites.length === 0 && closingSoon.length === 0 && mustSee.length === 0) {
        return res.send("<h3>Digest would be empty. No email would be sent to this user.</h3>");
    }

    // Generate HTML
    const buttonStyle = "background-color: #f6f8fa; color: #24292e; border: 1px solid rgba(27, 31, 35, 0.15); padding: 8px 16px; font-size: 14px; font-weight: 500; text-decoration: none; border-radius: 6px; display: inline-block; margin: 4px;";
    let html = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 40px auto; padding: 30px; border: 1px solid #eaeaea; border-radius: 8px; color: #333; line-height: 1.5;">`;
    html += `<div style="text-align: center; margin-bottom: 25px;">`;
    html += `<img src="${req.protocol}://${req.get('host')}/SeeSomeArtLogo.png" alt="SeeSome.art" style="max-height: 40px; margin-bottom: 15px;" />`;
    html += `<h2 style="font-weight: 400; font-size: 20px; margin: 0; color: #111;">${t('digest_title')}</h2>`;
    html += `</div><hr style="border: 0; border-top: 1px solid #eaeaea; margin-bottom: 30px;" />`;

    html += `<h3 style="color: #111; font-weight: 600; font-size: 13px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 15px; margin-top: 0;">${t('digest_new_favorites')}</h3>`;
    if (newFavorites.length > 0) {
        newFavorites.forEach(e => html += `<p style="margin: 0 0 10px 0;"><b>${e.title}</b> at ${e.venue.name}</p>`);
    } else {
        html += `<p style="color: #666;">${t('digest_no_new_favorites')}</p>`;
    }
    html += `<div style="margin-top: 10px;"><a href="/?filter=new" style="${buttonStyle}">${t('digest_see_all_new')}</a></div>`;

    html += `<h3 style="color: #111; font-weight: 600; font-size: 13px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 15px; margin-top: 30px;">${t('digest_closing_soon')}</h3>`;
    if (closingSoon.length > 0) {
        closingSoon.forEach(e => html += `<p style="margin: 0 0 10px 0;"><b>${e.title}</b> at ${e.venue.name} <span style="color: #666; font-size: 0.9em;">(Closes ${e.endDate.toLocaleDateString(user.lang)})</span></p>`);
    } else {
        html += `<p style="color: #666;">${t('digest_nothing_closing')}</p>`;
    }
    html += `<div style="margin-top: 10px;"><a href="/?filter=closing" style="${buttonStyle}">${t('digest_go_to_closing_soon')}</a></div>`;

    html += `<h3 style="color: #111; font-weight: 600; font-size: 13px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 15px; margin-top: 30px;">${t('digest_must_see')}</h3>`;
    if (mustSee.length > 0) {
        mustSee.forEach(e => html += `<p style="margin: 0 0 10px 0;"><b>${e.title}</b> at ${e.venue.name}</p>`);
        html += `<p style="font-size: 0.9em; font-style: italic; color: #555;">${t('digest_must_see_reminder')}</p>`;
    } else {
        html += `<p style="color: #666;">${t('digest_all_caught_up')}</p>`;
    }
    html += `<div style="margin-top: 10px;"><a href="/profile" style="${buttonStyle}">${t('digest_go_to_must_see')}</a></div>`;

    const unsubscribeLink = `${req.protocol}://${req.get('host')}/profile/edit`;
    html += `<div style="margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee; font-size: 12px; color: #999; text-align: center;">${t('digest_receiving_because')} <a href="${unsubscribeLink}" style="color: #999; text-decoration: underline;">${t('digest_unsubscribe')}</a></div></div>`;

    res.send(html);
});

export default adminRouter;
