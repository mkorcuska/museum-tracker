export const dataDir = process.env.DATA_DIR || '.';
export const ACTIVE_CITIES = (process.env.ACTIVE_CITIES || 'paris,berlin')
    .split(',')
    .map(c => c.trim().toLowerCase());
