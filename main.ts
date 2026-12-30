// 1. ENVIRONMENT & CORE IMPORTS (Must be at the very top)
import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import session from 'express-session';
import connectSqlite3 from 'connect-sqlite3';

// 2. LOCAL IMPORTS
import db from './database';
import { scheduleUntaggedParisTagging } from './backfillTags';
import { runTriagePrepPass, scheduleTriagePrepPass } from './triagePrep';
import { getBerlinExhibitions } from './fetchBerlin';
import { getParisExhibitions } from './fetchExhibitions';
import { PRIORITIES, UserRole, canNominateRole, isAdminRole, isCuratorRole, normalizeUserRole } from './types';
import { translations } from './translations';
import { ACTIVE_CITIES, dataDir } from './config';
import adminRouter from './routes/admin';
import authRouter from './routes/auth';
import catalogRouter from './routes/catalog';
import curationRouter from './routes/curation';
import profileRouter from './routes/profile';

// 3. TYPESCRIPT DECLARATIONS
declare module 'express-session' {
    interface SessionData {
        userId: number;
        userEmail: string;
        lang: 'en' | 'fr';
        langChosenExplicitly?: boolean;
        city: 'paris' | 'berlin';
    }
}

// 4. INITIALIZATION
const app = express();
const SQLiteStore = connectSqlite3(session);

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
    res.locals.userRole = 'user' as UserRole;
    res.locals.isAdmin = false; // Default to false
    res.locals.isCurator = false;
    res.locals.canNominate = false;
    res.locals.t = (key: string) => translations[lang][key] || key;

    if (req.session.userId) {
        // Verify user still exists (prevents ghost sessions if DB is reset)
        const user = db.prepare('SELECT email, role, lang FROM users WHERE id = ?').get(req.session.userId) as { email: string; role: string | null; lang: string | null } | undefined;
        if (user) {
            const role = normalizeUserRole(user.role);
            res.locals.userRole = role;
            res.locals.isAdmin = isAdminRole(role);
            res.locals.isCurator = isCuratorRole(role);
            res.locals.canNominate = canNominateRole(role);

            if (user.lang === 'en' || user.lang === 'fr') {
                req.session.lang = user.lang;
                res.locals.lang = user.lang;
                res.locals.t = (key: string) => translations[user.lang as 'en' | 'fr'][key] || key;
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

// Secret-protected endpoint for scheduled Render/external triage prep triggers
function hasValidCronSecret(req: express.Request, expected: string): boolean {
    const authHeader = req.get('authorization') || '';
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    const provided = (req.get('x-cron-secret') || bearer).trim();
    if (!provided) return false;
    const a = Buffer.from(provided, 'utf-8');
    const b = Buffer.from(expected, 'utf-8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

app.post('/api/cron/triage-prep', async (req, res) => {
    const expected = process.env.CRON_SECRET?.trim() || '';
    if (!expected) {
        return res.status(503).json({ success: false, error: 'CRON_SECRET not configured' });
    }
    if (!hasValidCronSecret(req, expected)) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    try {
        const result = await runTriagePrepPass();
        return res.json({ success: true, ...result });
    } catch (err) {
        console.error('Cron triage prep failed:', err);
        return res.status(500).json({ success: false, error: 'Triage prep failed' });
    }
});

app.use(catalogRouter);
app.use(authRouter);
app.use(profileRouter);
app.use('/admin/curation', curationRouter);
app.use('/admin', adminRouter);

// ==========================================
// SERVER STARTUP
// ==========================================
const PORT = Number(process.env.PORT) || 3000;
const CATALOG_REFRESH_CHECK_MS = 6 * 60 * 60 * 1000; // Check every 6 hours; syncCityIfNeeded fetches only after 24h

async function syncCatalogsAndTag(label: string): Promise<void> {
    try {
        const syncPromises = [];
        if (ACTIVE_CITIES.includes('paris')) {
            syncPromises.push(
                getParisExhibitions().then(d => console.log(`${label} sync complete. Found ${d.length} Paris exhibitions.`))
            );
        }
        if (ACTIVE_CITIES.includes('berlin')) {
            syncPromises.push(
                getBerlinExhibitions().then(d => console.log(`${label} sync complete. Found ${d.length} Berlin exhibitions.`))
            );
        }

        await Promise.all(syncPromises);
        if (ACTIVE_CITIES.includes('paris')) {
            void scheduleUntaggedParisTagging().then(() => scheduleTriagePrepPass());
        }
    } catch (err) {
        console.error(`⚠️ ${label} background sync failed. Running with cached/DB data if available.`, err);
    }
}

app.listen(PORT, '0.0.0.0', (err?: Error) => {
    if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EADDRINUSE') {
            console.error(`❌ Port ${PORT} is already in use. Stop the existing server first (e.g. kill $(lsof -ti :${PORT})).`);
        } else {
            console.error(`❌ Failed to start server on port ${PORT}:`, err);
        }
        process.exit(1);
    }

    console.log(`🚀 Server ready on port ${PORT}`);

    console.log("Checking for initial data sync in background...");
    // Delay the initial sync slightly so Render's port scanner can connect first
    setTimeout(() => {
        void syncCatalogsAndTag('Initial');
    }, 1000);

    // Periodically check so long-running instances refresh after 24h and auto-tag new shows
    setInterval(() => {
        void syncCatalogsAndTag('Scheduled');
    }, CATALOG_REFRESH_CHECK_MS).unref();
});
