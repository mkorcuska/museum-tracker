import { Exhibition, Venue, NormalizedVenue, NormalizedExhibition } from './types';
import * as fs from 'fs';
import db from './database'; // Notice: No curly braces!
import { join } from 'path';

const PARIS_API_URL = 'https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/que-faire-a-paris-/records';
const PARIS_CITY = 'Paris';

// Helper to load your venue list from the text file
function loadHighValueVenues(): string[] {
    try {
        const data = fs.readFileSync(join(process.cwd(), 'high-value-venues.txt'), 'utf-8');
        return data.split('\n').map(line => line.trim()).filter(l => l.length > 0);
    } catch (err) {
        console.error("Warning: Could not load high-value-venues.txt", err);
        return [];
    }
}

const dataDir = process.env.DATA_DIR || '.';
const CACHE_FILE = join(dataDir, 'exhibitions_cache.json');
const TAGS_FILE = join(dataDir, 'all_api_tags.json');
const REJECTED_FILE = join(dataDir, 'rejected_cache.json');

// Easily modifiable array of keywords to filter exhibitions
export const VALID_KEYWORDS = ["art", "expo", "peinture", "art contemporain", "beaux-arts", "photo", "exposition", "sculpture", "installation", "galerie"];

let isFetchingParis = false;

interface ParisCatalogRow {
    id: string;
    title: string;
    start_date: string;
    end_date: string;
    url: string | null;
    cover_url: string | null;
    is_free: number | null;
    city: string | null;
    updated_at: string | null;
    venue_id: string;
    venue_name: string;
    venue_city: string | null;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    user_priority: string | null;
    user_favorite: number | null;
}

function cacheMtimeMs(): number | null {
    if (!fs.existsSync(CACHE_FILE)) return null;
    return Math.trunc(fs.statSync(CACHE_FILE).mtimeMs);
}

function recordedCacheMtime(): number | null {
    const state = db.prepare(
        'SELECT cache_mtime_ms FROM sync_state WHERE city = ?'
    ).get(PARIS_CITY) as { cache_mtime_ms: number | null } | undefined;
    return state?.cache_mtime_ms ?? null;
}

function markParisSynced(mtimeMs: number) {
    db.prepare(`
        INSERT INTO sync_state (city, cache_mtime_ms, synced_at)
        VALUES (?, ?, ?)
        ON CONFLICT(city) DO UPDATE SET
            cache_mtime_ms = excluded.cache_mtime_ms,
            synced_at = excluded.synced_at
    `).run(PARIS_CITY, mtimeMs, new Date().toISOString());
}

function upsertParisCatalog(rawResults: any[]) {
    const highValueVenues = loadHighValueVenues();
    const clearFeed = db.prepare(`
        UPDATE exhibitions
        SET in_feed = 0
        WHERE city = ? AND id NOT LIKE 'manual-%'
    `);
    const insertExhibition = db.prepare(`
        INSERT INTO exhibitions (
            id, title, venue_id, start_date, end_date, url, cover_url, is_free, city, updated_at, in_feed
        ) VALUES (
            @id, @title, @venueId, @startDate, @endDate, @url, @coverUrl, @isFree, @city, @updatedAt, 1
        )
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            venue_id = excluded.venue_id,
            start_date = excluded.start_date,
            end_date = excluded.end_date,
            url = excluded.url,
            cover_url = excluded.cover_url,
            is_free = excluded.is_free,
            city = excluded.city,
            updated_at = excluded.updated_at,
            in_feed = 1
    `);

    const write = db.transaction(() => {
        clearFeed.run(PARIS_CITY);
        const venuesMap = new Map<string, Venue>();

        for (const record of rawResults) {
            const id = record.id?.toString();
            if (!id) continue;

            const venueName = record.address_name || record.lieu || "Unknown Venue";
            const venueData: NormalizedVenue = {
                name: venueName,
                city: record.city || record.address_city || PARIS_CITY,
                address: record.address_street || record.address,
                latitude: record.lat_lon?.lat || record.latitude,
                longitude: record.lat_lon?.lon || record.longitude
            };

            if (!venuesMap.has(venueName)) {
                const venue = new Venue(venueData, highValueVenues);
                venuesMap.set(venueName, venue);
                venue.save();
            }

            const venue = venuesMap.get(venueName)!;
            let bestUrl = record.access_link || record.url || record.contact_url || "";
            if (bestUrl && !bestUrl.startsWith('http')) bestUrl = 'https://' + bestUrl;

            insertExhibition.run({
                id,
                title: record.title || "Untitled",
                venueId: venue.id,
                startDate: new Date(record.date_start || record.start_date).toISOString(),
                endDate: new Date(record.date_end || record.end_date).toISOString(),
                url: bestUrl || null,
                coverUrl: record.cover_url || record.coverUrl || null,
                isFree: record.price_type === 'gratuit' || record.is_free === 1 ? 1 : 0,
                city: record.city || PARIS_CITY,
                updatedAt: record.updated_at ? new Date(record.updated_at).toISOString() : null
            });
        }
    });

    write();
}

async function fetchParisFromApi(): Promise<any[]> {
    console.log("🔄 Fetching fresh data...");

    let allResults: any[] = [];
    let offset = 0;
    const limit = 100;
    let hasMore = true;
    const allUniqueTags = new Set<string>();
    const allRejected: any[] = [];

    while (hasMore) {
        // Fetch broadly without strict 'refine' to catch poorly tagged exhibitions,
        // but filter out past events to avoid hitting the API's 10,000 record pagination limit.
        const today = new Date().toISOString().split('T')[0];
        const query = encodeURIComponent(`date_end >= "${today}"`);
        const response = await fetch(`${PARIS_API_URL}?limit=${limit}&offset=${offset}&where=${query}`);

        if (!response.ok) {
            console.error(`API Error: ${response.status}`);
            break;
        }

        const data = await response.json();

        if (data.results && data.results.length > 0) {
            data.results.forEach((r: any) => {
                const tags = (r.qfap_tags || "").split(';');
                tags.forEach((t: string) => {
                    if (t.trim()) allUniqueTags.add(t.trim());
                });
            });

            const expos: any[] = [];
            data.results.forEach((r: any) => {
                const tags = (r.qfap_tags || "").toLowerCase();
                const title = (r.title || "").toLowerCase();
                if (VALID_KEYWORDS.some(kw => tags.includes(kw) || title.includes(kw))) {
                    expos.push(r);
                } else {
                    allRejected.push(r);
                }
            });
            allResults = allResults.concat(expos);
            offset += limit;
        } else {
            hasMore = false;
        }
    }

    fs.writeFileSync(CACHE_FILE, JSON.stringify(allResults, null, 2));
    fs.writeFileSync(TAGS_FILE, JSON.stringify(Array.from(allUniqueTags).sort(), null, 2));
    fs.writeFileSync(REJECTED_FILE, JSON.stringify(allRejected, null, 2));
    return allResults;
}

export async function syncParisIfNeeded(): Promise<void> {
    const mtime = cacheMtimeMs();
    if (mtime !== null) {
        const ageInHours = (Date.now() - mtime) / (1000 * 60 * 60);
        if (ageInHours < 24) {
            if (recordedCacheMtime() === mtime) {
                console.log("📦 Paris catalog is current; skipping sync.");
                return;
            }

            const rawResults = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
            if (Array.isArray(rawResults) && rawResults.length > 0) {
                console.log("📦 Upserting Paris catalog from local cache...");
                upsertParisCatalog(rawResults);
                markParisSynced(mtime);
                return;
            }
        } else {
            console.log("🕰️ Cache is older than 24 hours. Refreshing...");
        }
    }

    if (isFetchingParis) {
        console.log("⏳ Paris data fetch already in progress, reading the database as it stands.");
        return;
    }

    isFetchingParis = true;
    try {
        const rawResults = await fetchParisFromApi();
        upsertParisCatalog(rawResults);
        const writtenMtime = cacheMtimeMs();
        if (writtenMtime !== null) markParisSynced(writtenMtime);
    } finally {
        isFetchingParis = false;
    }
}

function rankExhibition(expo: Exhibition): number {
    if (!expo.isActive) {
        return expo.priority === 'Attended' ? 8 : 9;
    }
    if (expo.priority === 'Attended') return 7;
    if (expo.isNew && expo.venue.isHighValue) return 1;
    if (expo.priority === 'Must See' && expo.isClosingSoon) return 2;
    if (expo.priority === 'Recommended' && expo.isClosingSoon) return 3;
    if (expo.priority === 'Must See') return 4;
    if (expo.priority === 'Recommended') return 5;
    if (expo.priority === 'Nice to See') return 6;
    if (expo.priority === 'Unprioritized') return 7;
    return 10;
}

export function loadParisExhibitions(userId?: number): Exhibition[] {
    const highValueVenues = loadHighValueVenues();
    const rows = db.prepare(`
        SELECT
            e.id, e.title, e.start_date, e.end_date, e.url, e.cover_url, e.is_free, e.city, e.updated_at,
            e.venue_id,
            v.name as venue_name, v.city as venue_city, v.address, v.latitude, v.longitude,
            up.priority as user_priority,
            fv.is_favorite as user_favorite
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        LEFT JOIN user_preferences up ON up.exhibition_id = e.id AND up.user_id = ?
        LEFT JOIN user_favorite_venues fv ON fv.venue_id = v.id AND fv.user_id = ?
        WHERE e.city = ?
          AND (
            e.in_feed = 1
            OR e.id LIKE 'manual-%'
            OR up.priority IN ('Attended', 'Must See')
          )
    `).all(userId ?? null, userId ?? null, PARIS_CITY) as ParisCatalogRow[];

    const exhibitions = rows.map(row => {
        const venueData: NormalizedVenue = {
            name: row.venue_name,
            city: row.venue_city || PARIS_CITY,
            address: row.address || undefined,
            latitude: row.latitude ?? undefined,
            longitude: row.longitude ?? undefined
        };
        const venue = new Venue(venueData, highValueVenues);
        venue.id = row.venue_id;
        if (row.user_favorite !== null && row.user_favorite !== undefined) {
            venue.isHighValue = row.user_favorite === 1;
        }

        const expoData: NormalizedExhibition = {
            id: row.id,
            title: row.title,
            startDate: new Date(row.start_date),
            endDate: new Date(row.end_date),
            url: row.url || "",
            coverUrl: row.cover_url || undefined,
            isFree: row.is_free === 1,
            updatedAt: row.updated_at ? new Date(row.updated_at) : undefined,
            city: row.city || PARIS_CITY
        };

        return new Exhibition(expoData, venue, row.user_priority || undefined);
    });

    exhibitions.sort((a, b) => {
        const rankDiff = rankExhibition(a) - rankExhibition(b);
        if (rankDiff !== 0) return rankDiff;
        return a.endDate.getTime() - b.endDate.getTime();
    });

    console.log(`✅ Successfully mapped ${exhibitions.length} exhibitions.`);
    const newExhibitionsCount = exhibitions.filter(e => e.isNew).length;
    console.log(`🎉 Found ${newExhibitionsCount} new exhibitions this week!`);
    const closingExhibitionsCount = exhibitions.filter(e => e.isClosingSoon).length;
    console.log(`🎉 Found ${closingExhibitionsCount} exhibitions closing soon!`);

    return exhibitions;
}

export async function getParisExhibitions(userId?: number): Promise<Exhibition[]> {
    await syncParisIfNeeded();
    return loadParisExhibitions(userId);
}
