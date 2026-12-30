import { Router } from 'express';
import db from '../database';
import { loadDiscoverData, loadPreferencesData } from '../catalog';
import { formatArrondissement } from '../discoverPresenter';
import { isClosingSoon } from '../scoring';
import { isExhibitionTag } from '../tags';
import { translations } from '../translations';

const profileRouter = Router();

profileRouter.get('/api/preferences', (req, res) => {
    const userId = req.session.userId;
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;
    const prefs = loadPreferencesData(userId, lang, t);
    res.json({
        ...prefs,
        isLoggedIn: Boolean(userId),
    });
});

profileRouter.post('/api/preferences/tag', (req, res) => {
    const userId = req.session.userId;
    if (!userId) {
        return res.status(401).json({ success: false, requiresAuth: true });
    }

    const { tag, selected } = req.body;
    if (!isExhibitionTag(tag)) {
        return res.status(400).json({ success: false, error: 'Invalid tag' });
    }

    const isSelected = selected === true || selected === 1 || selected === 'true';

    try {
        if (isSelected) {
            db.prepare('INSERT OR IGNORE INTO user_favorite_tags (user_id, tag) VALUES (?, ?)')
                .run(userId, tag);
        } else {
            db.prepare('DELETE FROM user_favorite_tags WHERE user_id = ? AND tag = ?')
                .run(userId, tag);
        }

        const countRow = db.prepare(
            'SELECT COUNT(*) as c FROM user_favorite_tags WHERE user_id = ?'
        ).get(userId) as { c: number } | undefined;

        res.json({
            success: true,
            tag,
            selected: isSelected,
            favoriteTagCount: countRow?.c ?? 0,
        });
    } catch (err) {
        console.error('Database error saving favorite tag:', err);
        res.status(500).json({ success: false });
    }
});

profileRouter.get('/profile', (req, res) => {
    const userId = req.session.userId;
    if (!userId) return res.redirect('/login');

    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const prefs = loadPreferencesData(userId, lang, t);

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const countRow = db.prepare(`
        SELECT COUNT(*) as c
        FROM user_preferences up
        JOIN exhibitions e ON e.id = up.exhibition_id
        WHERE up.user_id = ?
          AND up.priority = 'Must See'
          AND e.end_date >= ?
    `).get(userId, todayStart.toISOString()) as { c: number } | undefined;

    res.render('profile', {
        user,
        prefs,
        mustSeeCount: countRow?.c ?? 0,
        activeTab: 'profile',
        isPublic: false,
        host: req.get('host'),
        protocol: req.protocol,
    });
});

profileRouter.get('/u/:username', (req, res) => {
    const username = req.params.username;
    const profileUser = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as { id: number } | undefined;

    if (!profileUser) return res.status(404).send('Profile not found');

    const now = new Date();
    const data = loadDiscoverData(profileUser.id, now);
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

    res.render('profile', {
        user: profileUser,
        mustSee: decorate(data.mustSeeShows),
        seen: decorate(data.seenShows),
        mustSeeCount: data.mustSeeCount,
        activeTab: 'profile',
        isPublic: true,
    });
});

profileRouter.get('/profile/edit', (req, res) => {
    const userId = req.session.userId;
    if (!userId) return res.redirect('/login');

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    res.render('edit-profile', { user });
});

profileRouter.post('/profile/edit', (req, res) => {
    const userId = req.session.userId;
    if (!userId) return res.redirect('/login');

    let { name, username, city, picture_url, wants_digest } = req.body;

    // Sanitize username (lowercase, letters, numbers, and hyphens only)
    let formattedUsername = username ? username.toLowerCase().replace(/[^a-z0-9-]/g, '') : null;

    // Prevent collision if two users try to claim the exact same handle
    if (formattedUsername) {
        const existing = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(formattedUsername, userId) as { id: number } | undefined;
        if (existing) formattedUsername = formattedUsername + Math.floor(Math.random() * 1000);
    }

    const wantsDigestInt = wants_digest === 'on' ? 1 : 0;

    db.prepare('UPDATE users SET name = ?, username = ?, city = ?, picture_url = ?, wants_digest = ? WHERE id = ?')
        .run(name || null, formattedUsername || null, city || 'Paris', picture_url || null, wantsDigestInt, userId);

    res.redirect('/profile');
});

export default profileRouter;
