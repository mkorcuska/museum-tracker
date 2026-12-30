import { Exhibition, Venue, NormalizedVenue, NormalizedExhibition, VenueType, isSeenReaction, normalizeForMatch, resolveEditorialNote } from './types';
import { isExhibitionTag, parseStoredTags, stripHtmlToText, TAG_GROUPS } from './tags';
import type { ExhibitionTag } from './tags';
import {
    DiscoverRow,
    ScoringExhibition,
    UserInteractionSignal,
    UserTasteProfile,
    buildAffinityMap,
    buildDiscoverRows,
    isClosingSoon,
    scoreExhibition,
} from './scoring';
import {
    CardPill,
    formatArrondissement,
    formatDateRange,
    formatReceptionLine,
    getSearchRowPillLocalized,
    pickPlaceholderGradient,
} from './discoverPresenter';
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
            id, title, venue_id, start_date, end_date, url, cover_url, is_free, city, updated_at, in_feed, lead_text, description
        ) VALUES (
            @id, @title, @venueId, @startDate, @endDate, @url, @coverUrl, @isFree, @city, @updatedAt, 1, @leadText, @description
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
            in_feed = 1,
            lead_text = excluded.lead_text,
            description = excluded.description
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
                updatedAt: updatedAt ? toIso(updatedAt) : null,
                leadText: record.exhibition.leadText || null,
                description: record.exhibition.description || null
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
    lead_text: string | null;
    description: string | null;
    tags: string | null;
    is_editor_pick: number | null;
    editor_note: string | null;
    triage_status?: string | null;
    editorial_note_en?: string | null;
    editorial_note_fr?: string | null;
    pinned_at?: string | null;
    vernissage_start: string | null;
    vernissage_end: string | null;
    end_date_estimated: number | null;
    venue_id: string;
    venue_name: string;
    venue_city: string | null;
    address: string | null;
    zipcode: string | null;
    latitude: number | null;
    longitude: number | null;
    venue_type: string | null;
    tier: number | null;
    user_priority: string | null;
    user_reaction: string | null;
    user_favorite: number | null;
}

function rankExhibition(expo: Exhibition): number {
    if (!expo.isActive) {
        return expo.priority === 'Seen' ? 8 : 9;
    }
    if (expo.priority === 'Seen') return 7;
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
            e.lead_text, e.description, e.tags, e.is_editor_pick, e.editor_note,
            e.vernissage_start, e.vernissage_end, e.end_date_estimated,
            e.venue_id,
            v.name as venue_name, v.city as venue_city, v.address, v.zipcode,
            v.latitude, v.longitude, v.venue_type, v.tier,
            up.priority as user_priority,
            up.reaction as user_reaction,
            fv.is_favorite as user_favorite
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        LEFT JOIN user_preferences up ON up.exhibition_id = e.id AND up.user_id = ?
        LEFT JOIN user_favorite_venues fv ON fv.venue_id = v.id AND fv.user_id = ?
        WHERE e.city = ?
          AND (
            e.in_feed = 1
            OR e.id LIKE 'manual-%'
            OR up.priority IN ('Seen', 'Must See')
          )
    `).all(userId ?? null, userId ?? null, city) as CatalogRow[];

    const exhibitions = rows.map(row => {
        const venueType: VenueType = row.venue_type === 'gallery' || row.venue_type === 'independent'
            ? row.venue_type
            : 'institution';
        const tier: 1 | 2 | null = row.tier === 1 || row.tier === 2 ? row.tier : null;

        const venueData: NormalizedVenue = {
            name: row.venue_name,
            city: row.venue_city || city,
            address: row.address || undefined,
            zipcode: row.zipcode || undefined,
            latitude: row.latitude ?? undefined,
            longitude: row.longitude ?? undefined,
            venueType,
            tier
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
            city: row.city || city,
            leadText: row.lead_text || undefined,
            description: row.description || undefined,
            tags: parseStoredTags(row.tags),
            isEditorPick: row.is_editor_pick === 1,
            editorNote: row.editor_note || undefined,
            vernissageStart: row.vernissage_start ? new Date(row.vernissage_start) : undefined,
            vernissageEnd: row.vernissage_end ? new Date(row.vernissage_end) : undefined,
            endDateEstimated: row.end_date_estimated === 1
        };

        const userReaction = isSeenReaction(row.user_reaction) ? row.user_reaction : undefined;
        return new Exhibition(expoData, venue, row.user_priority || undefined, userReaction);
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

export interface ExhibitionMeta {
    url: string;
    zipcode: string | null;
    isFree: boolean;
}

export interface DiscoverData {
    rows: DiscoverRow[];
    exhibitions: ScoringExhibition[];
    hiddenIds: Set<string>;
    profile: UserTasteProfile;
    metaById: Map<string, ExhibitionMeta>;
    mustSeeCount: number;
    seenShows: ScoringExhibition[];
    mustSeeShows: ScoringExhibition[];
    endedMustSeeShows: ScoringExhibition[];
}

function isVenueHighValue(venueName: string, highValueList: string[]): boolean {
    const normalizedVenue = normalizeForMatch(venueName);
    return highValueList.some(v => {
        const needle = normalizeForMatch(v);
        return needle.length > 0 && normalizedVenue.includes(needle);
    });
}

/**
 * Loads Paris exhibitions, separates editorial high-value venues from explicit user
 * favorites, constructs the UserTasteProfile, and returns the 5 Discover carousels.
 */
export function loadDiscoverData(
    userId?: number,
    now: Date = new Date(),
    lang: 'en' | 'fr' = 'en'
): DiscoverData {
    const highValueVenues = loadHighValueVenues();

    const rows = db.prepare(`
        SELECT
            e.id, e.title, e.start_date, e.end_date, e.url, e.cover_url, e.is_free, e.city, e.updated_at,
            e.lead_text, e.description, e.tags, e.is_editor_pick, e.editor_note,
            e.triage_status, e.editorial_note_en, e.editorial_note_fr, e.pinned_at,
            e.vernissage_start, e.vernissage_end, e.end_date_estimated,
            e.venue_id,
            v.name as venue_name, v.city as venue_city, v.address, v.zipcode,
            v.latitude, v.longitude, v.venue_type, v.tier,
            up.priority as user_priority,
            up.reaction as user_reaction,
            fv.is_favorite as user_favorite
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        LEFT JOIN user_preferences up ON up.exhibition_id = e.id AND up.user_id = ?
        LEFT JOIN user_favorite_venues fv ON fv.venue_id = v.id AND fv.user_id = ?
        WHERE e.city = 'Paris'
          AND (
            e.in_feed = 1
            OR e.id LIKE 'manual-%'
            OR up.priority IN ('Seen', 'Must See')
          )
    `).all(userId ?? null, userId ?? null) as CatalogRow[];

    const metaById = new Map<string, ExhibitionMeta>();
    const hiddenIds = new Set<string>();
    const exhibitions: ScoringExhibition[] = rows.map(row => {
        const venueType: VenueType = row.venue_type === 'gallery' || row.venue_type === 'independent'
            ? row.venue_type
            : 'institution';
        const tier: 1 | 2 | null = row.tier === 1 || row.tier === 2 ? row.tier : null;
        const userReaction = isSeenReaction(row.user_reaction) ? row.user_reaction : undefined;
        const isPinned = row.triage_status === 'pinned' || row.is_editor_pick === 1;
        const localizedNote = isPinned
            ? resolveEditorialNote(row.editorial_note_en, row.editorial_note_fr, row.editor_note, lang)
            : null;
        if (row.triage_status === 'hidden') {
            hiddenIds.add(row.id);
        }

        metaById.set(row.id, {
            url: row.url || '',
            zipcode: row.zipcode || null,
            isFree: row.is_free === 1,
        });

        return {
            id: row.id,
            title: row.title,
            venueId: row.venue_id,
            venueName: row.venue_name,
            isHighValueVenue: isVenueHighValue(row.venue_name, highValueVenues),
            venueType,
            tier,
            startDate: new Date(row.start_date),
            endDate: new Date(row.end_date),
            coverUrl: row.cover_url || undefined,
            tags: parseStoredTags(row.tags),
            isEditorPick: isPinned,
            editorNote: localizedNote || undefined,
            vernissageStart: row.vernissage_start ? new Date(row.vernissage_start) : undefined,
            vernissageEnd: row.vernissage_end ? new Date(row.vernissage_end) : undefined,
            endDateEstimated: row.end_date_estimated === 1,
            userPriority: row.user_priority || undefined,
            userReaction,
        };
    });

    const favoriteVenueIds: string[] = [];
    const favoriteTags: ExhibitionTag[] = [];
    const interactions: UserInteractionSignal[] = [];

    if (userId) {
        const favVenueRows = db.prepare(
            'SELECT venue_id FROM user_favorite_venues WHERE user_id = ? AND is_favorite = 1'
        ).all(userId) as Array<{ venue_id: string }>;
        for (const r of favVenueRows) favoriteVenueIds.push(r.venue_id);

        const favTagRows = db.prepare(
            'SELECT tag FROM user_favorite_tags WHERE user_id = ?'
        ).all(userId) as Array<{ tag: string }>;
        for (const r of favTagRows) {
            if (isExhibitionTag(r.tag)) favoriteTags.push(r.tag);
        }

        const prefRows = db.prepare(`
            SELECT up.exhibition_id, up.priority, up.reaction, e.venue_id, e.tags
            FROM user_preferences up
            JOIN exhibitions e ON e.id = up.exhibition_id
            WHERE up.user_id = ? AND up.priority IN ('Must See', 'Seen', 'Ignore')
        `).all(userId) as Array<{
            exhibition_id: string;
            priority: 'Must See' | 'Seen' | 'Ignore';
            reaction: string | null;
            venue_id: string;
            tags: string | null;
        }>;

        for (const p of prefRows) {
            interactions.push({
                exhibitionId: p.exhibition_id,
                venueId: p.venue_id,
                tags: parseStoredTags(p.tags),
                priority: p.priority,
                reaction: isSeenReaction(p.reaction) ? p.reaction : undefined,
            });
        }
    }

    const profile: UserTasteProfile = {
        userId: userId ?? null,
        favoriteVenueIds,
        favoriteTags,
        interactions,
    };

    const visibleForDiscover = exhibitions.filter(e => !hiddenIds.has(e.id));
    const discoverRows = buildDiscoverRows(visibleForDiscover, profile, { now });
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);

    const mustSeeShows = exhibitions
        .filter(e => e.userPriority === 'Must See' && e.endDate >= todayStart)
        .sort((a, b) => a.endDate.getTime() - b.endDate.getTime());
    const endedMustSeeShows = exhibitions
        .filter(e => e.userPriority === 'Must See' && e.endDate < todayStart)
        .sort((a, b) => b.endDate.getTime() - a.endDate.getTime());
    const seenShows = exhibitions
        .filter(e => e.userPriority === 'Seen')
        .sort((a, b) => b.endDate.getTime() - a.endDate.getTime());

    return {
        rows: discoverRows,
        exhibitions,
        hiddenIds,
        profile,
        metaById,
        mustSeeCount: mustSeeShows.length,
        seenShows,
        mustSeeShows,
        endedMustSeeShows,
    };
}

export interface ExhibitionDetailData {
    id: string;
    title: string;
    venueId: string;
    venueName: string;
    isFavoriteVenue: boolean;
    address: string | null;
    zipcode: string | null;
    arrondissement: string | null;
    directionsUrl: string;
    officialUrl: string;
    coverUrl: string | null;
    placeholderGradient: string;
    isFree: boolean;
    isHighValueVenue: boolean;
    venueType: VenueType;
    tier: 1 | 2 | null;
    startDateIso: string;
    endDateIso: string;
    dateRangeText: string;
    isClosingSoon: boolean;
    closingText: string | null;
    isEditorPick: boolean;
    editorNote: string | null;
    editorialNoteEn?: string | null;
    editorialNoteFr?: string | null;
    receptionLine: string | null;
    tags: Array<{ id: ExhibitionTag; label: string }>;
    description: string;
    userPriority: string;
    userReaction: string | null;
    endDateEstimated: boolean;
}

function mergeCleanDescription(leadText: string | null, description: string | null): string {
    const cleanLead = stripHtmlToText(leadText);
    const cleanDesc = stripHtmlToText(description);
    if (!cleanLead) return cleanDesc;
    if (!cleanDesc) return cleanLead;
    const prefix = cleanLead.toLowerCase().slice(0, 40);
    if (cleanDesc.toLowerCase().startsWith(prefix)) return cleanDesc;
    return `${cleanLead} ${cleanDesc}`;
}

export function loadExhibitionDetail(
    exhibitionId: string,
    userId: number | undefined,
    lang: 'en' | 'fr',
    t: (key: string) => string,
    now: Date = new Date(),
    options?: { includeCuratorFields?: boolean }
): ExhibitionDetailData | null {
    const row = db.prepare(`
        SELECT
            e.id, e.title, e.start_date, e.end_date, e.url, e.cover_url, e.is_free, e.city,
            e.lead_text, e.description, e.tags, e.is_editor_pick, e.editor_note,
            e.triage_status, e.editorial_note_en, e.editorial_note_fr, e.pinned_at,
            e.vernissage_start, e.vernissage_end, e.end_date_estimated,
            e.venue_id,
            v.name as venue_name, v.city as venue_city, v.address, v.zipcode,
            v.latitude, v.longitude, v.venue_type, v.tier,
            up.priority as user_priority,
            up.reaction as user_reaction,
            fv.is_favorite as user_favorite
        FROM exhibitions e
        JOIN venues v ON e.venue_id = v.id
        LEFT JOIN user_preferences up ON up.exhibition_id = e.id AND up.user_id = ?
        LEFT JOIN user_favorite_venues fv ON fv.venue_id = v.id AND fv.user_id = ?
        WHERE e.id = ?
    `).get(userId ?? null, userId ?? null, exhibitionId) as CatalogRow | undefined;

    if (!row) return null;

    const highValueVenues = loadHighValueVenues();
    const venueType: VenueType = row.venue_type === 'gallery' || row.venue_type === 'independent'
        ? row.venue_type
        : 'institution';
    const tier: 1 | 2 | null = row.tier === 1 || row.tier === 2 ? row.tier : null;
    const startDate = new Date(row.start_date);
    const endDate = new Date(row.end_date);
    const vernissageStart = row.vernissage_start ? new Date(row.vernissage_start) : undefined;
    const vernissageEnd = row.vernissage_end ? new Date(row.vernissage_end) : undefined;
    const endDateEstimated = row.end_date_estimated === 1;
    const tags = parseStoredTags(row.tags);
    const isPinned = row.triage_status === 'pinned' || row.is_editor_pick === 1;
    const publicEditorNote = isPinned
        ? resolveEditorialNote(row.editorial_note_en, row.editorial_note_fr, row.editor_note, lang)
        : null;

    const scoringStub: ScoringExhibition = {
        id: row.id,
        title: row.title,
        venueId: row.venue_id,
        venueName: row.venue_name,
        isHighValueVenue: isVenueHighValue(row.venue_name, highValueVenues),
        venueType,
        tier,
        startDate,
        endDate,
        coverUrl: row.cover_url || undefined,
        tags,
        isEditorPick: isPinned,
        editorNote: publicEditorNote || undefined,
        vernissageStart,
        vernissageEnd,
        endDateEstimated,
        userPriority: row.user_priority || undefined,
        userReaction: isSeenReaction(row.user_reaction) ? row.user_reaction : undefined,
    };

    const closing = startDate <= now && isClosingSoon(scoringStub, now, 21);
    let closingText: string | null = null;
    if (closing) {
        const endDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
        const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const days = Math.max(0, Math.round((endDay.getTime() - nowDay.getTime()) / (1000 * 60 * 60 * 24)));
        closingText = days <= 0
            ? t('badge_closing_today')
            : days === 1
                ? t('badge_closing_tomorrow')
                : t('badge_closing_in_days').replace('{n}', String(days));
    }

    const mapsQuery = row.latitude && row.longitude
        ? `${row.latitude},${row.longitude}`
        : [row.venue_name, row.address, row.zipcode, row.venue_city || 'Paris'].filter(Boolean).join(', ');
    const directionsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery)}`;

    const detail: ExhibitionDetailData = {
        id: row.id,
        title: row.title,
        venueId: row.venue_id,
        venueName: row.venue_name,
        isFavoriteVenue: row.user_favorite === 1,
        address: row.address || null,
        zipcode: row.zipcode || null,
        arrondissement: formatArrondissement(row.zipcode),
        directionsUrl,
        officialUrl: row.url || '',
        coverUrl: row.cover_url || null,
        placeholderGradient: pickPlaceholderGradient(row.id),
        isFree: row.is_free === 1,
        isHighValueVenue: scoringStub.isHighValueVenue,
        venueType,
        tier,
        startDateIso: startDate.toISOString(),
        endDateIso: endDate.toISOString(),
        dateRangeText: formatDateRange(startDate, endDate, lang),
        isClosingSoon: closing,
        closingText,
        isEditorPick: isPinned,
        editorNote: publicEditorNote,
        receptionLine: vernissageStart ? formatReceptionLine(vernissageStart, vernissageEnd, lang, t) : null,
        tags: tags.map(tag => ({ id: tag, label: t(`tag_${tag}`) })),
        description: mergeCleanDescription(row.lead_text, row.description),
        userPriority: row.user_priority || 'Unprioritized',
        userReaction: isSeenReaction(row.user_reaction) ? row.user_reaction : null,
        endDateEstimated,
    };

    if (options?.includeCuratorFields) {
        detail.editorialNoteEn = row.editorial_note_en || row.editor_note || null;
        detail.editorialNoteFr = row.editorial_note_fr || null;
    }

    return detail;
}

export interface SearchCatalogItem {
    id: string;
    title: string;
    venueId: string;
    venueName: string;
    arrondissement: string | null;
    venueType: VenueType;
    tier: 1 | 2 | null;
    isHighValueVenue: boolean;
    isEditorPick: boolean;
    isFree: boolean;
    coverUrl: string | null;
    placeholderGradient: string;
    tags: ExhibitionTag[];
    tagLabels: string[];
    startMs: number;
    endMs: number;
    dateText: string;
    isOpen: boolean;
    isUpcoming: boolean;
    isNew: boolean;
    isClosingSoon: boolean;
    endDateEstimated: boolean;
    pill: CardPill | null;
    recommendedScore: number;
    userPriority: string;
    userReaction: string | null;
    searchText: string;
}

export interface SearchCatalogData {
    items: SearchCatalogItem[];
    tagGroups: Array<{
        id: string;
        label: string;
        tags: Array<{ id: ExhibitionTag; label: string; count: number }>;
    }>;
    venues: Array<{ id: string; name: string; count: number }>;
    activeTotal: number;
    mustSeeCount: number;
}

export function loadSearchCatalog(
    userId: number | undefined,
    lang: 'en' | 'fr',
    t: (key: string) => string,
    now: Date = new Date()
): SearchCatalogData {
    const discoverData = loadDiscoverData(userId, now, lang);
    const affinity = buildAffinityMap(discoverData.profile);
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const fourteenDaysAgoMs = now.getTime() - 14 * 24 * 60 * 60 * 1000;
    const fiveDaysAheadMs = now.getTime() + 5 * 24 * 60 * 60 * 1000;

    const tagCounts = new Map<ExhibitionTag, number>();
    const venueCounts = new Map<string, { id: string; name: string; count: number }>();
    const items: SearchCatalogItem[] = [];
    let activeTotal = 0;

    for (const expo of discoverData.exhibitions) {
        if (expo.endDate < todayStart) continue;
        if (discoverData.hiddenIds.has(expo.id)) continue;
        const meta = discoverData.metaById.get(expo.id);
        const isOpen = expo.startDate <= now;
        const isUpcoming = expo.startDate > now;
        const isNew = expo.startDate.getTime() >= fourteenDaysAgoMs && expo.startDate.getTime() <= fiveDaysAheadMs;
        const closing = isOpen && isClosingSoon(expo, now, 21);
        const endShort = expo.endDate.toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-US', {
            day: 'numeric',
            month: 'short',
        });
        const tagLabels = expo.tags.map(tag => t(`tag_${tag}`));

        const isVisibleDefault = expo.userPriority !== 'Ignore' && expo.userPriority !== 'Seen';
        if (isVisibleDefault) {
            activeTotal++;
            for (const tag of expo.tags) {
                tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
            }
            const existingVenue = venueCounts.get(expo.venueId);
            if (existingVenue) existingVenue.count++;
            else venueCounts.set(expo.venueId, { id: expo.venueId, name: expo.venueName, count: 1 });
        }

        items.push({
            id: expo.id,
            title: expo.title,
            venueId: expo.venueId,
            venueName: expo.venueName,
            arrondissement: formatArrondissement(meta?.zipcode || null),
            venueType: expo.venueType,
            tier: expo.tier,
            isHighValueVenue: expo.isHighValueVenue,
            isEditorPick: expo.isEditorPick,
            isFree: Boolean(meta?.isFree),
            coverUrl: expo.coverUrl || null,
            placeholderGradient: pickPlaceholderGradient(expo.id),
            tags: expo.tags,
            tagLabels,
            startMs: expo.startDate.getTime(),
            endMs: expo.endDate.getTime(),
            dateText: t('date_through').replace('{date}', endShort),
            isOpen,
            isUpcoming,
            isNew,
            isClosingSoon: closing,
            endDateEstimated: expo.endDateEstimated,
            pill: getSearchRowPillLocalized(expo, now, lang, t),
            recommendedScore: scoreExhibition(expo, affinity, 'search_recommended', now),
            userPriority: expo.userPriority || 'Unprioritized',
            userReaction: expo.userReaction || null,
            searchText: normalizeForMatch(`${expo.title} ${expo.venueName} ${expo.tags.join(' ')} ${tagLabels.join(' ')}`),
        });
    }

    const tagGroups = TAG_GROUPS.map(group => ({
        id: group.id,
        label: t(group.translationKey),
        tags: group.tags.map(tag => ({
            id: tag,
            label: t(`tag_${tag}`),
            count: tagCounts.get(tag) ?? 0,
        })),
    }));

    const venues = Array.from(venueCounts.values()).sort((a, b) => a.name.localeCompare(b.name));

    return {
        items,
        tagGroups,
        venues,
        activeTotal,
        mustSeeCount: discoverData.mustSeeCount,
    };
}

export interface PreferenceVenueItem {
    id: string;
    name: string;
    arrondissement: string | null;
    activeCount: number;
    isFavorite: boolean;
    isCurated: boolean;
}

export interface PreferencesData {
    curatedVenues: PreferenceVenueItem[];
    allVenues: PreferenceVenueItem[];
    tagGroups: Array<{
        id: string;
        label: string;
        tags: Array<{ id: ExhibitionTag; label: string; isSelected: boolean }>;
    }>;
    favoriteVenueIds: string[];
    favoriteTags: ExhibitionTag[];
}

export function loadPreferencesData(
    userId: number | undefined,
    lang: 'en' | 'fr',
    t: (key: string) => string
): PreferencesData {
    const highValueVenues = loadHighValueVenues();

    const rows = db.prepare(`
        SELECT
            v.id,
            v.name,
            v.zipcode,
            COALESCE(fv.is_favorite, 0) AS is_favorite,
            COUNT(CASE WHEN e.in_feed = 1 OR e.id LIKE 'manual-%' THEN 1 END) AS active_count
        FROM venues v
        LEFT JOIN exhibitions e ON e.venue_id = v.id AND e.city = 'Paris'
        LEFT JOIN user_favorite_venues fv ON fv.venue_id = v.id AND fv.user_id = ?
        WHERE v.city = 'Paris'
           OR v.id IN (SELECT venue_id FROM exhibitions WHERE city = 'Paris')
        GROUP BY v.id
        HAVING active_count > 0 OR is_favorite = 1
    `).all(userId ?? null) as Array<{
        id: string;
        name: string;
        zipcode: string | null;
        is_favorite: number;
        active_count: number;
    }>;

    const allVenues: PreferenceVenueItem[] = rows.map(row => {
        const cleanName = row.name.replace(/\s+/g, ' ').trim();
        return {
            id: row.id,
            name: cleanName,
            arrondissement: formatArrondissement(row.zipcode),
            activeCount: row.active_count,
            isFavorite: row.is_favorite === 1,
            isCurated: isVenueHighValue(cleanName, highValueVenues),
        };
    });

    const curatedVenues = allVenues
        .filter(v => v.isCurated && v.activeCount > 0)
        .sort((a, b) => {
            if (b.activeCount !== a.activeCount) return b.activeCount - a.activeCount;
            return a.name.localeCompare(b.name);
        });

    allVenues.sort((a, b) => a.name.localeCompare(b.name));

    const favoriteVenueIds = allVenues.filter(v => v.isFavorite).map(v => v.id);

    const favoriteTags: ExhibitionTag[] = [];
    if (userId) {
        const tagRows = db.prepare(
            'SELECT tag FROM user_favorite_tags WHERE user_id = ?'
        ).all(userId) as Array<{ tag: string }>;
        for (const r of tagRows) {
            if (isExhibitionTag(r.tag)) favoriteTags.push(r.tag);
        }
    }
    const favoriteTagSet = new Set<ExhibitionTag>(favoriteTags);

    const tagGroups = TAG_GROUPS.map(group => ({
        id: group.id,
        label: t(group.translationKey),
        tags: group.tags.map(tag => ({
            id: tag,
            label: t(`tag_${tag}`),
            isSelected: favoriteTagSet.has(tag),
        })),
    }));

    return {
        curatedVenues,
        allVenues,
        tagGroups,
        favoriteVenueIds,
        favoriteTags,
    };
}
