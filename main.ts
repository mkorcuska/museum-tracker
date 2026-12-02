// 1. ENVIRONMENT & CORE IMPORTS (Must be at the very top)
import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import connectSqlite3 from 'connect-sqlite3';
import crypto from 'crypto';
import { Resend } from 'resend';
import * as fs from 'fs';
import { join } from 'path';

// 2. LOCAL IMPORTS
import db from './database';
import { getParisExhibitions, VALID_KEYWORDS } from './fetchExhibitions';
import { getBerlinExhibitions, rebuildBerlinMapping } from './fetchBerlin';
import { generateMagicToken, isPriority, isUserChoice, PRIORITIES, Venue } from './types';
import { translations } from './translations';

// 3. TYPESCRIPT DECLARATIONS
declare module 'express-session' {
    interface SessionData {
        userId: number;
        userEmail: string;
        lang: 'en' | 'fr';
        city: 'paris' | 'berlin';
    }
}

// 4. INITIALIZATION
const app = express();
const SQLiteStore = connectSqlite3(session);
const resend = new Resend(process.env.RESEND_API_KEY);
const dataDir = process.env.DATA_DIR || '.';
const ACTIVE_CITIES = (process.env.ACTIVE_CITIES || 'paris,berlin').split(',').map(c => c.trim().toLowerCase());

// 5. APP CONFIGURATION & MIDDLEWARE
app.set('trust proxy', 1);
app.set('view engine', 'ejs');

// Body parsers (The "box cutters")
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public')); // Serve static assets like CSS and JS

// Session management
app.use(session({
    store: new SQLiteStore({
        db: 'sessions.db',
        dir: dataDir
    }) as any,
    secret: process.env.SESSION_SECRET || 'super-secret-key',
    resave: false,
    saveUninitialized: false,
    cookie: {
        secure: process.env.NODE_ENV === 'production',
        maxAge: 1000 * 60 * 60 * 24 * 30 // 30 days
    }
}));

// Global template variables (Available to all EJS files)
app.use((req, res, next) => {
    if (!req.session.lang) {
        // Detect the best match from the browser, default to 'en' if no match
        const detected = req.acceptsLanguages('en', 'fr');
        req.session.lang = (detected === 'fr') ? 'fr' : 'en';
    }
    // If no city is set, or if the set city is no longer active, default to the first active city.
    if (!req.session.city || !ACTIVE_CITIES.includes(req.session.city)) {
        req.session.city = (ACTIVE_CITIES[0] as 'paris' | 'berlin') || 'paris';
    }

    const lang = req.session.lang;
    const city = req.session.city;
    res.locals.lang = lang;
    res.locals.city = city;
    res.locals.activeCities = ACTIVE_CITIES;
    res.locals.priorities = PRIORITIES;
    res.locals.isAdmin = false; // Default to false
    res.locals.t = (key: string) => translations[lang][key] || key;

    if (req.session.userId) {
        // Verify user still exists (prevents ghost sessions if DB is reset)
        const user = db.prepare('SELECT email FROM users WHERE id = ?').get(req.session.userId) as { email: string } | undefined;
        if (user) {
            if ((req.session.userEmail || user.email) === 'mkorcuska@gmail.com') {
                res.locals.isAdmin = true;
            }
            res.locals.userId = req.session.userId;
            res.locals.userEmail = req.session.userEmail || user.email;
            next();
        } else {
            req.session.destroy(() => {
                res.clearCookie('connect.sid');
                res.redirect('/');
            });
            return; // Stop the request chain so the route handler doesn't run with an undefined session
        }
    } else {
        res.locals.userId = null;
        res.locals.userEmail = null;
        next();
    }
});

// ==========================================
// 6. ROUTES
// ==========================================

// --- Home Page ---
app.get('/', async (req, res) => {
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

app.get('/help', (req, res) => {
    res.render('help');
});

// --- Admin Routes (Protected) ---
const adminRouter = express.Router();

// Middleware to protect all admin routes
adminRouter.use((req, res, next) => {
    if (res.locals.isAdmin) {
        return next();
    }
    // If not admin, send a forbidden error or redirect.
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
            INSERT INTO exhibitions (id, title, venue_id, start_date, end_date, url, cover_url, is_free, city, updated_at, in_feed)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(exhibitionId, title, venue.id, startDate, endDate, url || null, coverUrl || null, isFreeInt, 'Paris', new Date().toISOString());

        console.log(`Manually added exhibition: ${title} (ID: ${exhibitionId})`);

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
        e.isNew && e.venue.isHighValue && e.priority !== 'Ignore' && e.priority !== 'Attended'
    );

    // 2. Closing soon (Favorite OR Must See)
    const closingSoon = exhibitions.filter(e => 
        e.isClosingSoon && (e.venue.isHighValue || e.priority === 'Must See') && 
        e.priority !== 'Ignore' && e.priority !== 'Attended' &&
        !newFavorites.some(nf => nf.id === e.id)
    );

    const seenIds = new Set([...newFavorites, ...closingSoon].map(e => e.id));

    // 3. Must see (not already listed above)
    const mustSee = exhibitions.filter(e => 
        e.priority === 'Must See' && !seenIds.has(e.id) && e.priority !== 'Ignore' && e.priority !== 'Attended'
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

app.use('/admin', adminRouter);
// --- Authentication ---
app.get('/login', (req, res) => {
    res.render('login');
});

app.get('/set-lang/:lang', (req, res) => {
    const lang = req.params.lang;
    if (lang === 'en' || lang === 'fr') {
        req.session.lang = lang;
        // If user is logged in, update their preference in the DB as well
        if (req.session.userId) {
            db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(lang, req.session.userId);
        }
    }
    res.redirect(req.get('Referrer') || '/');
});

app.get('/set-city/:city', (req, res) => {
    const city = req.params.city;
    if (city === 'paris' || city === 'berlin') {
        req.session.city = city;
        // If user is logged in, update their preference in the DB as well
        if (req.session.userId) {
            db.prepare('UPDATE users SET city = ? WHERE id = ?').run(city, req.session.userId);
        }
    }
    res.redirect(req.get('Referrer') || '/');
});

app.post('/login', async (req, res) => {
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;

    const { email } = req.body;
    if (!email) return res.status(400).send(t('email_required'));

    const token = generateMagicToken(email);

    const protocol = req.protocol;
    const magicLink = `${protocol}://${req.get('host')}/verify?token=${token}`;

    try {
        const { data, error } = await resend.emails.send({
            from: process.env.EMAIL_FROM || 'onboarding@resend.dev',
            to: email,
            subject: t('email_subject'),
            html: `
                <div style="font-family: Helvetica, Arial, sans-serif; max-width: 500px; margin: 40px auto; padding: 30px; border: 1px solid #e1e4e8; border-radius: 8px; text-align: center; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
                    <h2 style="color: #24292e; margin-top: 0;">${t('email_welcome')}</h2>
                    <p style="color: #586069; font-size: 16px; line-height: 1.5;">${t('email_click_link')}</p>
                    <div style="margin: 30px 0;">
                        <a href="${magicLink}" style="background-color: #0366d6; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-size: 16px; font-weight: 500; display: inline-block;">
                            ${t('email_log_in_now')}
                        </a>
                    </div>
                </div>
            `
        });

        if (error) {
            console.error("Resend specific error:", error);
            return res.status(500).send("Resend rejected the email.");
        }

        console.log("Resend Success! ID:", data?.id);
        res.send(`
            <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
                <h2>${t('magic_link_sent')}</h2>
                <p>${t('check_inbox')}</p>
                <p style="color: #6a737d; font-size: 14px;">${t('redirect_msg')}</p>
            </div>
            <script>
                // Listen for the login success signal from the new tab
                window.addEventListener('storage', (e) => {
                    if (e.key === 'museum_login_sync') window.location.href = '/';
                });
            </script>
        `);
    } catch (error) {
        console.error("System level error:", error);
        return res.status(500).send("The server failed to reach Resend.");
    }
});

app.get('/verify', (req, res) => {
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;

    const rawToken = req.query.token as string;
    const cleanToken = rawToken ? rawToken.trim() : '';

    const tokenRecord = db.prepare(`
        SELECT a.user_id, u.email 
        FROM auth_tokens a
        JOIN users u ON a.user_id = u.id
        WHERE a.token = ? AND a.expires_at > datetime('now') AND a.used = 0
    `).get(cleanToken) as { user_id: number, email: string } | undefined;

    if (!tokenRecord) {
        return res.status(400).send(t('invalid_link'));
    }

    req.session.userId = tokenRecord.user_id;
    req.session.userEmail = tokenRecord.email;
    db.prepare('UPDATE auth_tokens SET used = 1 WHERE token = ?').run(cleanToken);

    // Also save the user's current language preference to the database
    db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(req.session.lang, tokenRecord.user_id);

    res.send(`
        <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
            <h2>${t('login_success')}</h2>
            <p>${t('close_window')}</p>
            <p><a href="/" style="color: #0366d6;">${t('continue_in_tab')}</a></p>
        </div>
        <script>
            // Send the signal to the original tab
            localStorage.setItem('museum_login_sync', Date.now().toString());
            // Attempt to automatically close this new tab (works in most browsers when opened via email link)
            setTimeout(() => { window.close(); }, 2000);
        </script>
    `);
});

app.get('/profile', async (req, res) => {
    const userId = req.session.userId;
    if (!userId) return res.redirect('/login');

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    
    // Fetch all exhibitions to easily grab the user's specific lists
    const fetchPromises = [];
    if (ACTIVE_CITIES.includes('paris')) fetchPromises.push(getParisExhibitions(userId));
    if (ACTIVE_CITIES.includes('berlin')) fetchPromises.push(getBerlinExhibitions(userId));
    
    const allExhibitions = (await Promise.all(fetchPromises)).flat();

    const attended = allExhibitions.filter(e => e.priority === 'Attended');
    const mustSee = allExhibitions.filter(e => e.priority === 'Must See');

    res.render('profile', { 
        user, 
        attended, 
        mustSee, 
        isPublic: false,
        host: req.get('host'),
        protocol: req.protocol
    });
});

app.get('/u/:username', async (req, res) => {
    const username = req.params.username;
    const profileUser = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as any;
    
    if (!profileUser) return res.status(404).send('Profile not found');

    const fetchPromises = [];
    if (ACTIVE_CITIES.includes('paris')) fetchPromises.push(getParisExhibitions(profileUser.id));
    if (ACTIVE_CITIES.includes('berlin')) fetchPromises.push(getBerlinExhibitions(profileUser.id));
    
    const allExhibitions = (await Promise.all(fetchPromises)).flat();

    const attended = allExhibitions.filter(e => e.priority === 'Attended');
    const mustSee = allExhibitions.filter(e => e.priority === 'Must See');

    // We reuse the profile view, but pass a flag indicating it's the public version
    res.render('profile', { user: profileUser, attended, mustSee, isPublic: true });
});

app.get('/profile/edit', (req, res) => {
    const userId = req.session.userId;
    if (!userId) return res.redirect('/login');

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    res.render('edit-profile', { user });
});

app.post('/profile/edit', (req, res) => {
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

app.get('/logout', (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            console.error("Error destroying session:", err);
            return res.status(500).send("Could not log out.");
        }
        res.clearCookie('connect.sid');
        res.redirect('/');
    });
});

// --- API Endpoints ---
app.post('/update-priority', (req, res) => {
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

app.post('/toggle-favorite-venue', (req, res) => {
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

// ==========================================
// 7. SERVER STARTUP
// ==========================================
const PORT = Number(process.env.PORT) || 3000;

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Server ready on port ${PORT}`);

    console.log("Checking for initial data sync in background...");
    // Delay the initial sync slightly so Render's port scanner can connect first
    setTimeout(async () => {
        try {
            const syncPromises = [];
            if (ACTIVE_CITIES.includes('paris')) syncPromises.push(getParisExhibitions().then(d => console.log(`Initial sync complete. Found ${d.length} Paris exhibitions.`)));
            if (ACTIVE_CITIES.includes('berlin')) syncPromises.push(getBerlinExhibitions().then(d => console.log(`Initial sync complete. Found ${d.length} Berlin exhibitions.`)));
            
            await Promise.all(syncPromises);
        } catch (err) {
            console.error("⚠️ Background sync failed. Running with cached/DB data if available.", err);
        }
    }, 1000);
});
