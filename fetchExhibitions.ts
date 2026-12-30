import { NormalizedVenue, NormalizedExhibition } from './types';
import { CatalogRecord, CitySource, loadCityExhibitions, syncCityIfNeeded, upsertCatalog } from './catalog';
import * as fs from 'fs';
import { join } from 'path';

const PARIS_API_URL = 'https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/que-faire-a-paris-/records';
const PARIS_CITY = 'Paris';

const dataDir = process.env.DATA_DIR || '.';
const CACHE_FILE = join(dataDir, 'exhibitions_cache.json');
const TAGS_FILE = join(dataDir, 'all_api_tags.json');
const REJECTED_FILE = join(dataDir, 'rejected_cache.json');

// Active inclusion tags/keywords shown in /admin and used as the baseline taxonomy
export const VALID_KEYWORDS = [
    'Expo',
    'Art contemporain',
    'Peinture',
    'Photo',
    'Street-art',
    'exposition',
    'galerie',
    'sculpture',
    'photographie',
    'beaux-arts',
    'rétrospective',
    'installation',
];

const INCLUDE_QFAP_TAGS = new Set(['Expo', 'Art contemporain', 'Peinture', 'Photo', 'Street-art']);
const EXCLUDE_QFAP_TAGS_WHEN_NO_EXPO = new Set([
    'Concert',
    'Théâtre',
    'Nuit',
    'Sport',
    'Humour',
    'Cirque',
    'Brocante',
    'Spectacle musical',
    'Danse',
    'Ecrans',
    'Atelier',
    'Conférence',
    'Balade urbaine',
]);

const INCLUDE_TITLE_RE = /\b(expositions?|expos?|galeries?|sculptures?|peintures?|photographies?|beaux-arts|r[eé]trospectives?|vernissages?|installations?)\b/i;
const EXPLICIT_EXPO_TITLE_RE = /\b(expositions?|expos?|r[eé]trospectives?|vernissages?)\b/i;
const VENUE_ATELIER_PHRASES_RE = /\b(atelier\s+des\s+lumi[eè]res|grand\s+atelier|d['’]atelier)\b/gi;
const EXCLUDE_TITLE_RE = /\b(stages?|workshops?|visites?\s+(guid[eé]es?|dessin[eé]es?|cont[eé]es?|flash|famille|nocturnes?|dans[eé]es?|gustatives?|anim[eé]es?|musicales?|adultes?|tout-petits|en\s+famille)|baby\s+visites?|visites?[- ]conf[eé]rences?|archi-visite|nocturnes?\s+exceptionnelles?|conf[eé]rences?|tables?\s+rondes?|concerts?|r[eé]citals?|projections?|cin[eé]-clubs?|avant-premi[eè]res?|balades?|randonn[eé]es?|boxe|yoga|fitness|sport|part(y|ies)|dj\s*set|stand[- ]?up|humour|brocantes?|vide-greniers?|march[eé]s?\s+de\s+no[eë]l|march[eé]s?\s+des\s+cr[eé]at|lectures?|rencontres?\s+avec|entretiens?\s+avec|d[eé]dicaces?|auditions?|formations?|cours\s+de|initiations?|master\s*classe?s?|tournois?|boum)\b/i;
const VISITE_PREFIX_RE = /^visites?\b/i;
const SPECTACLE_PREFIX_RE = /^spectacle\s*:/i;
const SOIREE_RE = /\bsoir[eé]es?\b/i;
const PERFORMANCE_OR_VERNISSAGE_RE = /\b(performances?|vernissages?)\b/i;

export function isParisExhibition(record: any): boolean {
    const tags = (typeof record?.qfap_tags === 'string' ? record.qfap_tags : '')
        .split(';')
        .map((t: string) => t.trim())
        .filter(Boolean);
    const title = typeof record?.title === 'string' ? record.title.trim() : '';

    const hasExpoTag = tags.includes('Expo');
    const hasVisualTag = tags.some((t: string) => INCLUDE_QFAP_TAGS.has(t));
    const hasTitleMatch = INCLUDE_TITLE_RE.test(title);

    if (!hasVisualTag && !hasTitleMatch) return false;
    if (SPECTACLE_PREFIX_RE.test(title)) return false;
    if (VISITE_PREFIX_RE.test(title)) return false;
    if (EXCLUDE_TITLE_RE.test(title)) return false;

    const titleWithoutVenueAtelier = title.replace(VENUE_ATELIER_PHRASES_RE, '');
    if (/\bateliers?\b/i.test(titleWithoutVenueAtelier)) return false;

    if (SOIREE_RE.test(title) && !PERFORMANCE_OR_VERNISSAGE_RE.test(title)) return false;

    if (!hasExpoTag && !EXPLICIT_EXPO_TITLE_RE.test(title)) {
        if (tags.some((t: string) => EXCLUDE_QFAP_TAGS_WHEN_NO_EXPO.has(t))) return false;
    }

    return true;
}

export function sanitizeUrl(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    let cleaned = raw.trim();
    if (!cleaned) return '';

    // Collapse malformed repeated protocols such as "https://https://example.com"
    cleaned = cleaned.replace(/^(?:https?:\/\/)+/i, match =>
        /https:\/\//i.test(match) ? 'https://' : 'http://'
    );

    if (/^(mailto|tel|javascript):/i.test(cleaned)) return '';
    if (!/^https?:\/\//i.test(cleaned)) {
        cleaned = `https://${cleaned}`;
    }

    try {
        const parsed = new URL(cleaned);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        return parsed.href;
    } catch {
        return '';
    }
}

export function isQfapListingUrl(url: string): boolean {
    if (!url) return false;
    return /^https?:\/\/(www\.)?(paris\.fr\/evenements(\/|$)|quefaire\.paris\.fr(\/|$))/i.test(url);
}

export function selectBestParisUrl(record: any): string {
    const preferredCandidates = [record?.contact_url, record?.access_link, record?.address_url]
        .map(sanitizeUrl)
        .filter(Boolean);

    const nonQfap = preferredCandidates.find(url => !isQfapListingUrl(url));
    if (nonQfap) return nonQfap;

    const fallback = sanitizeUrl(record?.url);
    if (fallback) return fallback;

    return preferredCandidates[0] || '';
}

function normalizeParisRecord(record: any): CatalogRecord | null {
    const id = record.id?.toString();
    if (!id) return null;

    const venueName = record.address_name || record.lieu || "Unknown Venue";
    const venue: NormalizedVenue = {
        name: venueName,
        city: record.city || record.address_city || PARIS_CITY,
        address: record.address_street || record.address,
        zipcode: record.address_zipcode || undefined,
        latitude: record.lat_lon?.lat || record.latitude,
        longitude: record.lat_lon?.lon || record.longitude
    };

    const bestUrl = selectBestParisUrl(record);

    const exhibition: NormalizedExhibition = {
        id,
        title: record.title || "Untitled",
        startDate: new Date(record.date_start || record.start_date),
        endDate: new Date(record.date_end || record.end_date),
        url: bestUrl,
        coverUrl: record.cover_url || record.coverUrl,
        isFree: record.price_type === 'gratuit' || record.is_free === 1,
        updatedAt: record.updated_at ? new Date(record.updated_at) : undefined,
        city: record.city || PARIS_CITY,
        leadText: record.lead_text || undefined,
        description: record.description || undefined
    };

    return { exhibition, venue };
}

function readParisCache(): CatalogRecord[] {
    if (!fs.existsSync(CACHE_FILE)) return [];
    const rawResults = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    if (!Array.isArray(rawResults)) return [];
    return rawResults
        .filter(isParisExhibition)
        .map(normalizeParisRecord)
        .filter((record): record is CatalogRecord => record !== null);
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
                if (isParisExhibition(r)) {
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

const parisSource: CitySource = {
    city: PARIS_CITY,
    cachePath: CACHE_FILE,
    readCache: readParisCache,
    fetch: async () => {
        const rawResults = await fetchParisFromApi();
        return rawResults
            .map(normalizeParisRecord)
            .filter((record): record is CatalogRecord => record !== null);
    }
};

export function hydrateParisCatalogFromCache(): number {
    const records = readParisCache();
    if (records.length > 0) {
        upsertCatalog(PARIS_CITY, records);
    }
    return records.length;
}

export async function getParisExhibitions(userId?: number) {
    await syncCityIfNeeded(parisSource);
    return loadCityExhibitions(PARIS_CITY, userId);
}
