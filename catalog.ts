import { Exhibition, Venue, NormalizedVenue, NormalizedExhibition } from './types';
import * as fs from 'fs';
import db from './database';
import { join } from 'path';

export type CatalogCity = 'Paris' | 'Berlin';

export interface CatalogRecord {
    exhibition: NormalizedExhibition;
    venue: NormalizedVenue;
}

export interface CitySource {
    city: CatalogCity;
    cachePath: string;
    readCache(): CatalogRecord[];
    fetch(): Promise<CatalogRecord[]>;
}

function loadHighValueVenues(): string[] {
    try {
        const data = fs.readFileSync(join(process.cwd(), 'high-value-venues.txt'), 'utf-8');
        return data.split('\n').map(line => line.trim()).filter(l => l.length > 0);
    } catch (err) {
        console.error("Warning: Could not load high-value-venues.txt", err);
        return [];
    }
}

const inFlight = new Map<CatalogCity, boolean>();

function cacheMtimeMs(cachePath: string): number | null {
    if (!fs.existsSync(cachePath)) return null;
    return Math.trunc(fs.statSync(cachePath).mtimeMs);
}

function recordedCacheMtime(city: CatalogCity): number | null {
    const state = db.prepare(
        'SELECT cache_mtime_ms FROM sync_state WHERE city = ?'
    ).get(city) as { cache_mtime_ms: number | null } | undefined;
    return state?.cache_mtime_ms ?? null;
}

function markSynced(city: CatalogCity, mtimeMs: number) {
    db.prepare(`
        INSERT INTO sync_state (city, cache_mtime_ms, synced_at)
        VALUES (?, ?, ?)
        ON CONFLICT(city) DO UPDATE SET
            cache_mtime_ms = excluded.cache_mtime_ms,
            synced_at = excluded.synced_at
    `).run(city, mtimeMs, new Date().toISOString());
}

function toIso(value: Date | string): string {
    const date = value instanceof Date ? value : new Date(value);
    return date.toISOString();
}

export function upsertCatalog(city: CatalogCity, records: CatalogRecord[]) {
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
        clearFeed.run(city);
        const venuesMap = new Map<string, Venue>();

        for (const record of records) {
            const id = record.exhibition.id?.toString();
            if (!id) continue;

            const venueData = record.venue;
            const venueName = venueData.name || "Unknown Venue";
            if (!venuesMap.has(venueName)) {
                const venue = new Venue({ ...venueData, name: venueName, city: venueData.city || city }, highValueVenues);
                venuesMap.set(venueName, venue);
                venue.save();
            }

            const venue = venuesMap.get(venueName)!;
            const updatedAt = record.exhibition.updatedAt;
            insertExhibition.run({
                id,
                title: record.exhibition.title || "Untitled",
                venueId: venue.id,
                startDate: toIso(record.exhibition.startDate),
                endDate: toIso(record.exhibition.endDate),
                url: record.exhibition.url || null,
                coverUrl: record.exhibition.coverUrl || null,
                isFree: record.exhibition.isFree ? 1 : 0,
                city: record.exhibition.city || city,
                updatedAt: updatedAt ? toIso(updatedAt) : null
            });
        }
    });

    write();
}

export async function syncCityIfNeeded(source: CitySource): Promise<void> {
    const mtime = cacheMtimeMs(source.cachePath);
    if (mtime !== null) {
        const ageInHours = (Date.now() - mtime) / (1000 * 60 * 60);
        if (ageInHours < 24) {
            if (recordedCacheMtime(source.city) === mtime) {
                console.log(`📦 ${source.city} catalog is current; skipping sync.`);
                return;
            }

            const records = source.readCache();
            if (records.length > 0) {
                console.log(`📦 Upserting ${source.city} catalog from local cache...`);
                upsertCatalog(source.city, records);
                markSynced(source.city, mtime);
                return;
            }
        } else {
            console.log(`🕰️ ${source.city} cache is older than 24 hours. Refreshing...`);
        }
    }

    if (inFlight.get(source.city)) {
        console.log(`⏳ ${source.city} data fetch already in progress, reading the database as it stands.`);
        return;
    }

    inFlight.set(source.city, true);
    try {
        const records = await source.fetch();
        upsertCatalog(source.city, records);
        const writtenMtime = cacheMtimeMs(source.cachePath);
        if (writtenMtime !== null) markSynced(source.city, writtenMtime);
    } finally {
        inFlight.set(source.city, false);
    }
}

interface CatalogRow {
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

export function loadCityExhibitions(city: CatalogCity, userId?: number): Exhibition[] {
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
    `).all(userId ?? null, userId ?? null, city) as CatalogRow[];

    const exhibitions = rows.map(row => {
        const venueData: NormalizedVenue = {
            name: row.venue_name,
            city: row.venue_city || city,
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
            city: row.city || city
        };

        return new Exhibition(expoData, venue, row.user_priority || undefined);
    });

    exhibitions.sort((a, b) => {
        const rankDiff = rankExhibition(a) - rankExhibition(b);
        if (rankDiff !== 0) return rankDiff;
        return a.endDate.getTime() - b.endDate.getTime();
    });

    console.log(`✅ Successfully mapped ${exhibitions.length} ${city} exhibitions.`);
    const newExhibitionsCount = exhibitions.filter(e => e.isNew).length;
    console.log(`🎉 Found ${newExhibitionsCount} new exhibitions this week!`);
    const closingExhibitionsCount = exhibitions.filter(e => e.isClosingSoon).length;
    console.log(`🎉 Found ${closingExhibitionsCount} exhibitions closing soon!`);

    return exhibitions;
}
