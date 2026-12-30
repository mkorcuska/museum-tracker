import { Router } from 'express';
import db from '../database';
import { loadDiscoverData, loadExhibitionDetail, loadSearchCatalog } from '../catalog';
import { formatArrondissement, presentDiscoverCard } from '../discoverPresenter';
import { isClosingSoon } from '../scoring';
import { isPriority, isSeenReaction, isUserChoice } from '../types';
import { translations } from '../translations';

const catalogRouter = Router();

function getMustSeeCount(userId?: number): number {
    if (!userId) return 0;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const row = db.prepare(`
        SELECT COUNT(*) as c
        FROM user_preferences up
        JOIN exhibitions e ON e.id = up.exhibition_id
        WHERE up.user_id = ?
          AND up.priority = 'Must See'
          AND e.end_date >= ?
    `).get(userId, todayStart.toISOString()) as { c: number } | undefined;
    return row?.c ?? 0;
}

catalogRouter.get('/', (req, res) => {
    const userId = req.session.userId;
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;
    const now = new Date();

    const data = loadDiscoverData(userId, now, lang);
    const presentedRows = data.rows.map(row => ({
        id: row.id,
        cards: row.cards.map(card => {
            const meta = data.metaById.get(card.exhibition.id);
            return presentDiscoverCard(
                card,
                row.id,
                lang,
                t,
                meta?.url || '',
                meta?.zipcode || null,
                now
            );
        }),
    }));

    const orderedRows = [
        ...presentedRows.filter(row => row.cards.length > 0),
        ...presentedRows.filter(row => row.cards.length === 0),
    ];

    res.render('index', {
        rows: orderedRows,
        mustSeeCount: data.mustSeeCount,
        activeTab: 'discover',
    });
});

catalogRouter.get('/search', (req, res) => {
    const userId = req.session.userId;
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;
    const now = new Date();

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const filter = typeof req.query.filter === 'string' ? req.query.filter.trim() : '';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim() : '';
    const venue = typeof req.query.venue === 'string' ? req.query.venue.trim() : '';
    const rawSort = typeof req.query.sort === 'string' ? req.query.sort : 'recommended';
    const sortMode = rawSort === 'closing_soonest' || rawSort === 'newest' || rawSort === 'az' ? rawSort : 'recommended';
    const browse = req.query.browse === '1';

    const catalog = loadSearchCatalog(userId, lang, t, now);

    res.render('search', {
        catalog,
        initialState: { q, filter, genre, venue, sortMode, browse },
        mustSeeCount: catalog.mustSeeCount,
        activeTab: 'search',
    });
});

catalogRouter.get('/api/exhibition/:id', (req, res) => {
    const userId = req.session.userId;
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;
    const detail = loadExhibitionDetail(req.params.id, userId, lang, t, new Date(), {
        includeCuratorFields: Boolean(res.locals.isCurator),
    });

    if (!detail) {
        return res.status(404).json({ error: 'Not found' });
    }

    res.json({
        ...detail,
        isAdmin: Boolean(res.locals.isAdmin),
        isCurator: Boolean(res.locals.isCurator),
        isLoggedIn: Boolean(userId),
    });
});

catalogRouter.get('/my-list', (req, res) => {
    const userId = req.session.userId;
    const lang = req.session.lang || 'en';
    const now = new Date();
    const data = loadDiscoverData(userId, now, lang);

    const decorate = (list: typeof data.mustSeeShows) =>
        list.map(exhibition => {
            const meta = data.metaById.get(exhibition.id);
            return {
                exhibition,
                url: meta?.url || '#',
                arrondissement: formatArrondissement(meta?.zipcode || null),
                isClosingSoon: isClosingSoon(exhibition, now, 21),
            };
        });

    res.render('my-list', {
        mustSee: userId ? decorate(data.mustSeeShows) : [],
        endedMustSee: userId ? decorate(data.endedMustSeeShows) : [],
        seen: userId ? decorate(data.seenShows) : [],
        mustSeeCount: data.mustSeeCount,
        activeTab: 'my-list',
    });
});

catalogRouter.get('/help', (req, res) => {
    res.render('help');
});

catalogRouter.post('/update-priority', (req, res) => {
    const { exhibitionId, priority, reaction } = req.body;
    const userId = req.session.userId;

    if (!userId) {
        return res.status(401).json({ success: false, requiresAuth: true });
    }
    if (!exhibitionId || !isPriority(priority)) {
        return res.status(400).json({ success: false });
    }

    const savedReaction = priority === 'Seen' && isSeenReaction(reaction) ? reaction : null;

    try {
        if (!isUserChoice(priority)) {
            db.prepare('DELETE FROM user_preferences WHERE user_id = ? AND exhibition_id = ?')
                .run(userId, exhibitionId);
        } else {
            db.prepare(`
                INSERT INTO user_preferences (user_id, exhibition_id, priority, reaction)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, exhibition_id) DO UPDATE SET
                    priority = excluded.priority,
                    reaction = excluded.reaction
            `).run(userId, exhibitionId, priority, savedReaction);
        }
        res.status(200).json({
            success: true,
            priority,
            reaction: savedReaction,
            mustSeeCount: getMustSeeCount(userId),
        });
    } catch (err) {
        console.error('Database error saving preference:', err);
        res.status(500).json({ success: false });
    }
});

catalogRouter.post('/toggle-favorite-venue', (req, res) => {
    const { venueId, isFavorite } = req.body;
    const userId = req.session.userId;

    if (!userId) {
        return res.status(401).json({ success: false, requiresAuth: true });
    }

    try {
        db.prepare(`
            INSERT INTO user_favorite_venues (user_id, venue_id, is_favorite)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id, venue_id) DO UPDATE SET is_favorite = excluded.is_favorite
        `).run(userId, venueId, isFavorite ? 1 : 0);

        const countRow = db.prepare(
            'SELECT COUNT(*) as c FROM user_favorite_venues WHERE user_id = ? AND is_favorite = 1'
        ).get(userId) as { c: number } | undefined;

        res.status(200).json({
            success: true,
            venueId,
            isFavorite: Boolean(isFavorite),
            favoriteVenueCount: countRow?.c ?? 0,
        });
    } catch (err) {
        console.error('Database error saving venue preference:', err);
        res.status(500).json({ success: false });
    }
});

export default catalogRouter;
