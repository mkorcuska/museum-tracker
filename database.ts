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

// Add new columns for Multi-city and Map support
try { db.exec("ALTER TABLE venues ADD COLUMN city TEXT DEFAULT 'Paris';"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN address TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN latitude REAL;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE venues ADD COLUMN longitude REAL;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN city TEXT DEFAULT 'Paris';"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN updated_at TEXT;"); } catch (e) { /* Column already exists */ }
try { db.exec("ALTER TABLE exhibitions ADD COLUMN in_feed INTEGER DEFAULT 0;"); } catch (e) { /* Column already exists */ }

db.exec(`
    CREATE TABLE IF NOT EXISTS sync_state (
        city TEXT PRIMARY KEY,
        cache_mtime_ms INTEGER,
        synced_at TEXT
    );
`);

// Set default cities for existing records if they are null
db.exec("UPDATE venues SET city = 'Paris' WHERE city IS NULL;");
db.exec("UPDATE exhibitions SET city = 'Paris' WHERE city IS NULL;");

// --- 2. THE GETTER ---
export async function getAllEventsFromDB() {
    // We are commenting out the sync for 5 minutes just to get you running
    // await syncExhibitionsIfNeeded(); 

    return db.prepare(`
        SELECT e.*, v.name as venueName 
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        ORDER BY 
            CASE WHEN e.priority = 'Must See' THEN 1 ELSE 2 END,
  e.start_date ASC
    `).all();
}

// --- 3. EXPORT DB ---
export default db;
