import { NormalizedVenue, NormalizedExhibition } from './types';
import { CatalogRecord, CitySource, loadCityExhibitions, syncCityIfNeeded } from './catalog';
import * as fs from 'fs';
import { join } from 'path';

const PARIS_API_URL = 'https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/que-faire-a-paris-/records';
const PARIS_CITY = 'Paris';

const dataDir = process.env.DATA_DIR || '.';
const CACHE_FILE = join(dataDir, 'exhibitions_cache.json');
const TAGS_FILE = join(dataDir, 'all_api_tags.json');
const REJECTED_FILE = join(dataDir, 'rejected_cache.json');

// Easily modifiable array of keywords to filter exhibitions
export const VALID_KEYWORDS = ["art", "expo", "peinture", "art contemporain", "beaux-arts", "photo", "exposition", "sculpture", "installation", "galerie"];

function normalizeParisRecord(record: any): CatalogRecord | null {
    const id = record.id?.toString();
    if (!id) return null;

    const venueName = record.address_name || record.lieu || "Unknown Venue";
    const venue: NormalizedVenue = {
        name: venueName,
        city: record.city || record.address_city || PARIS_CITY,
        address: record.address_street || record.address,
        latitude: record.lat_lon?.lat || record.latitude,
        longitude: record.lat_lon?.lon || record.longitude
    };

    let bestUrl = record.access_link || record.url || record.contact_url || "";
    if (bestUrl && !bestUrl.startsWith('http')) bestUrl = 'https://' + bestUrl;

    const exhibition: NormalizedExhibition = {
        id,
        title: record.title || "Untitled",
        startDate: new Date(record.date_start || record.start_date),
        endDate: new Date(record.date_end || record.end_date),
        url: bestUrl,
        coverUrl: record.cover_url || record.coverUrl,
        isFree: record.price_type === 'gratuit' || record.is_free === 1,
        updatedAt: record.updated_at ? new Date(record.updated_at) : undefined,
        city: record.city || PARIS_CITY
    };

    return { exhibition, venue };
}

function readParisCache(): CatalogRecord[] {
    if (!fs.existsSync(CACHE_FILE)) return [];
    const rawResults = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    if (!Array.isArray(rawResults)) return [];
    return rawResults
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

export async function getParisExhibitions(userId?: number) {
    await syncCityIfNeeded(parisSource);
    return loadCityExhibitions(PARIS_CITY, userId);
}
