import Database from 'better-sqlite3';
import { join } from 'path';

const dataDir = process.env.DATA_DIR || process.cwd();
const dbPath = join(dataDir, 'museums.db');

const db = new Database(dbPath);


// --- 1. INITIALIZATION ---
db.exec(`
    CREATE TABLE IF NOT EXISTS venues (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_high_value INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS exhibitions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        venue_id TEXT,
        start_date TEXT,
        end_date TEXT,
        priority TEXT,
        url TEXT,
        cover_url TEXT,
        is_free INTEGER,
        FOREIGN KEY (venue_id) REFERENCES venues(id)
    );

    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE NOT NULL,
        name TEXT,
        username TEXT UNIQUE,
        city TEXT,
        picture_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        wants_digest INTEGER DEFAULT 1,
        lang TEXT DEFAULT 'en' NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_tokens (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        expires_at DATETIME NOT NULL,
        used INTEGER DEFAULT 0,
        FOREIGN KEY (user_id) REFERENCES users(id)
    );

    

    CREATE TABLE IF NOT EXISTS user_preferences (
        user_id INTEGER NOT NULL,
        exhibition_id TEXT NOT NULL,
        status TEXT DEFAULT 'Interested',
        priority TEXT DEFAULT 'Nice to See',
        notes TEXT,
        PRIMARY KEY (user_id, exhibition_id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (exhibition_id) REFERENCES exhibitions(id)
    );

    CREATE TABLE IF NOT EXISTS user_favorite_venues (
        user_id INTEGER NOT NULL,
        venue_id TEXT NOT NULL,
        is_favorite INTEGER NOT NULL,
        PRIMARY KEY (user_id, venue_id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (venue_id) REFERENCES venues(id)
    );
`);

// Safely add columns to existing users table if they don't exist yet
try { db.exec("ALTER TABLE users ADD COLUMN name TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN city TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN picture_url TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN username TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("CREATE UNIQUE INDEX idx_users_username ON users(username);"); } catch (e) { /* Index already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN wants_digest INTEGER DEFAULT 1;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN lang TEXT DEFAULT 'en' NOT NULL;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';"); } catch (e) { /* Column already exists */ }

// Add new columns for Multi-city and Map support
try { db.exec("ALTER TABLE venues ADD COLUMN city TEXT DEFAULT 'Paris';"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN address TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN latitude REAL;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN longitude REAL;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN zipcode TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN venue_type TEXT DEFAULT 'institution';"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN tier INTEGER;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN city TEXT DEFAULT 'Paris';"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN updated_at TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN in_feed INTEGER DEFAULT 0;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN lead_text TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN description TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN tags TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN is_editor_pick INTEGER DEFAULT 0;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN editor_note TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN vernissage_start TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN vernissage_end TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN end_date_estimated INTEGER DEFAULT 0;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN source_type TEXT NOT NULL DEFAULT 'museum_api';"); } catch (e) { /* Column already exists */ }
let triageColumnAdded = false;
try {
    db.exec("ALTER TABLE exhibitions ADD COLUMN triage_status TEXT NOT NULL DEFAULT 'new';");
    triageColumnAdded = true;
} catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN snoozed_until TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN reviewed_at TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN reviewed_by_user_id INTEGER;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN noise_flag INTEGER NOT NULL DEFAULT 0;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN ai_score INTEGER;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN ai_rationale TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN ai_draft_note_en TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN ai_draft_note_fr TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN ai_sources TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN editorial_note_en TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN editorial_note_fr TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN pinned_at TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE user_preferences ADD COLUMN reaction TEXT;"); } catch (e) { /* Column already exists */ }

db.exec(`
    CREATE TABLE IF NOT EXISTS user_favorite_tags (
        user_id INTEGER NOT NULL,
        tag TEXT NOT NULL,
        PRIMARY KEY (user_id, tag),
        FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS sync_state (
        city TEXT PRIMARY KEY,
        cache_mtime_ms INTEGER,
        synced_at TEXT
    );

    CREATE TABLE IF NOT EXISTS show_nominations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        exhibition_id TEXT NOT NULL REFERENCES exhibitions(id),
        user_id INTEGER NOT NULL REFERENCES users(id),
        note TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        reviewed_at TEXT,
        UNIQUE(exhibition_id, user_id)
    );
`);

// Set default values for existing records if they are null
db.exec("UPDATE venues SET city = 'Paris' WHERE city IS NULL;");
db.exec("UPDATE venues SET venue_type = 'institution' WHERE venue_type IS NULL;");
db.exec("UPDATE exhibitions SET city = 'Paris' WHERE city IS NULL;");
db.exec("UPDATE exhibitions SET is_editor_pick = 0 WHERE is_editor_pick IS NULL;");
db.exec("UPDATE exhibitions SET end_date_estimated = 0 WHERE end_date_estimated IS NULL;");
db.exec("UPDATE exhibitions SET noise_flag = 0 WHERE noise_flag IS NULL;");
db.exec("UPDATE exhibitions SET source_type = 'museum_api' WHERE source_type IS NULL;");
db.exec("UPDATE exhibitions SET source_type = 'manual' WHERE id LIKE 'manual-%' AND (source_type IS NULL OR source_type = 'museum_api');");
db.exec("UPDATE exhibitions SET triage_status = 'new' WHERE triage_status IS NULL;");
// Seed admin role for owner account
db.exec("UPDATE users SET role = 'admin' WHERE LOWER(email) = 'mkorcuska@gmail.com' AND role = 'user';");
// Sync legacy editor picks to triage_status = 'pinned' and editorial_note_en
db.exec("UPDATE exhibitions SET triage_status = 'pinned', pinned_at = COALESCE(pinned_at, updated_at, datetime('now')) WHERE is_editor_pick = 1 AND triage_status != 'pinned';");
db.exec("UPDATE exhibitions SET editorial_note_en = editor_note WHERE editor_note IS NOT NULL AND TRIM(editor_note) != '' AND (editorial_note_en IS NULL OR TRIM(editorial_note_en) = '');");
// One-time initial queue cleanup so the first /admin/curation queue starts with upcoming/recent shows
if (triageColumnAdded) {
    db.exec("UPDATE exhibitions SET triage_status = 'approved' WHERE triage_status = 'new' AND is_editor_pick = 0 AND start_date < date('now', '-7 days');");
}
// Migrate legacy 'Attended' priority to 'Seen' (leaving 'Recommended' and 'Nice to See' untouched)
db.exec("UPDATE user_preferences SET priority = 'Seen' WHERE priority = 'Attended';");

export default db;
