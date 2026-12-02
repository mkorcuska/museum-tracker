import { Router } from 'express';
import db from '../database';
import { getBerlinExhibitions } from '../fetchBerlin';
import { getParisExhibitions } from '../fetchExhibitions';
import { isPriority, isUserChoice } from '../types';
import { ACTIVE_CITIES } from '../config';

const catalogRouter = Router();

catalogRouter.get('/', async (req, res) => {
    const userId = req.session.userId;
    const city = req.session.city || 'paris';

    let exhibitions: any[] = [];
    if (city === 'berlin' && ACTIVE_CITIES.includes('berlin')) {
        exhibitions = await getBerlinExhibitions(userId);
    } else if (city === 'paris' && ACTIVE_CITIES.includes('paris')) {
        exhibitions = await getParisExhibitions(userId);
    }
    const { filter } = req.query;

    if (filter === 'new') {
        exhibitions = exhibitions.filter(e => e.isNew);
    }

    res.render('index', { exhibitions, filter });
});

catalogRouter.get('/help', (req, res) => {
    res.render('help');
});

catalogRouter.post('/update-priority', (req, res) => {
    const { exhibitionId, priority } = req.body;
    const userId = req.session.userId;

    if (!userId) return res.status(401).send("You must be logged in to save tags.");
    if (!exhibitionId || !isPriority(priority)) {
        return res.status(400).send({ success: false });
    }

    try {
        if (!isUserChoice(priority)) {
            db.prepare('DELETE FROM user_preferences WHERE user_id = ? AND exhibition_id = ?')
                .run(userId, exhibitionId);
            console.log(`✅ User ${userId} cleared priority for exhibition ${exhibitionId}`);
        } else {
            db.prepare(`
                INSERT INTO user_preferences (user_id, exhibition_id, priority)
                VALUES (?, ?, ?)
                ON CONFLICT(user_id, exhibition_id) DO UPDATE SET priority = excluded.priority
            `).run(userId, exhibitionId, priority);
            console.log(`✅ User ${userId} marked exhibition ${exhibitionId} as ${priority}`);
        }
        res.status(200).send({ success: true });
    } catch (err) {
        console.error("Database error saving preference:", err);
        res.status(500).send({ success: false });
    }
});

catalogRouter.post('/toggle-favorite-venue', (req, res) => {
    const { venueId, isFavorite } = req.body;
    const userId = req.session.userId;

    if (!userId) return res.status(401).send("You must be logged in to favorite venues.");

    try {
        db.prepare(`
            INSERT INTO user_favorite_venues (user_id, venue_id, is_favorite)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id, venue_id) DO UPDATE SET is_favorite = excluded.is_favorite
        `).run(userId, venueId, isFavorite ? 1 : 0);

        console.log(`✅ User ${userId} marked venue ${venueId} favorite status: ${isFavorite}`);
        res.status(200).send({ success: true });
    } catch (err) {
        console.error("Database error saving venue preference:", err);
        res.status(500).send({ success: false });
    }
});

export default catalogRouter;
