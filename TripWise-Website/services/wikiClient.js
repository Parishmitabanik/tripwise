const fs = require("fs");
const path = require("path");

// Small client for the Wikipedia and Wikidata APIs.
// - one request at a time, spaced out, to respect Wikimedia's API etiquette
// - every answer is cached on disk (data/wiki-cache.json), so each place is
//   looked up once and the site keeps working if the internet is slow

const CACHE_PATH = path.join(__dirname, "../data/wiki-cache.json");
const CACHE_VERSION = 1;
const FOUND_TTL = 30 * 24 * 60 * 60 * 1000;      // 30 days
const MISSING_TTL = 7 * 24 * 60 * 60 * 1000;     // 7 days
const MIN_INTERVAL = 150;                        // ms between requests
const TIMEOUT = 8000;                            // ms per request

const USER_AGENT = process.env.WIKI_USER_AGENT ||
    "TripWiseIndia/1.0 (final-year student project; set WIKI_USER_AGENT in .env with a contact email)";

let cache = readCache();
let saveTimer = null;
let queue = Promise.resolve();
let lastRequest = 0;

function readCache() {
    try {
        const data = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
        return data.version === CACHE_VERSION ? data : { version: CACHE_VERSION, entries: {} };
    } catch {
        return { version: CACHE_VERSION, entries: {} };
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
            fs.writeFileSync(CACHE_PATH, JSON.stringify(cache));
        } catch (error) {
            console.warn("[wiki] could not save cache:", error.message);
        }
    }, 2000);
}

function cacheGet(key) {
    const entry = cache.entries[key];
    if (!entry) return undefined;
    if (entry.expires && Date.now() > entry.expires) {
        delete cache.entries[key];
        return undefined;
    }
    return entry.value;
}

function cacheSet(key, value, found = true) {
    cache.entries[key] = { value, expires: Date.now() + (found ? FOUND_TTL : MISSING_TTL) };
    scheduleSave();
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function queuedFetch(url) {
    const task = queue.then(async () => {
        const wait = Math.max(0, MIN_INTERVAL - (Date.now() - lastRequest));
        if (wait) await sleep(wait);
        lastRequest = Date.now();

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT);
        try {
            return await fetch(url, {
                headers: { "User-Agent": USER_AGENT, "Api-User-Agent": USER_AGENT },
                signal: controller.signal
            });
        } finally {
            clearTimeout(timer);
        }
    });
    queue = task.catch(() => {});
    return task;
}

async function getJson(url) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const response = await queuedFetch(url);
        if (response.status === 429 || response.status === 503) {
            await sleep(2000 * (attempt + 1));
            continue;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
        return response.json();
    }
    throw new Error("Wikimedia is rate-limiting requests; try again shortly.");
}

function apiUrl(host, params) {
    const query = new URLSearchParams({ format: "json", formatversion: "2", ...params });
    return `https://${host}/w/api.php?${query}`;
}

function asPageList(pages) {
    if (Array.isArray(pages)) return pages;
    return Object.values(pages || {});
}

function articleUrl(title) {
    return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

function normalizePage(page) {
    const coordinates = Array.isArray(page.coordinates) ? page.coordinates[0] : null;
    const pageProps = page.pageprops || {};

    return {
        title: page.title,
        missing: Boolean(page.missing || page.invalid),
        disambiguation: Object.prototype.hasOwnProperty.call(pageProps, "disambiguation"),
        extract: String(page.extract || "").trim(),
        description: String(page.description || "").trim(),
        thumbnail: page.thumbnail && page.thumbnail.source ? page.thumbnail.source : null,
        lat: coordinates ? Number(coordinates.lat) : null,
        lon: coordinates ? Number(coordinates.lon) : null,
        url: page.fullurl || articleUrl(page.title)
    };
}

// Look up English Wikipedia pages by title (redirects followed).
// Returns Map(requestedTitle -> page | null).
async function fetchPages(titles) {
    const result = new Map();
    const pending = [];

    for (const title of [...new Set(titles.filter(Boolean))]) {
        const cached = cacheGet(`page:${title}`);
        if (cached !== undefined) result.set(title, cached);
        else pending.push(title);
    }

    for (let i = 0; i < pending.length; i += 20) {
        const batch = pending.slice(i, i + 20);
        const data = await getJson(apiUrl("en.wikipedia.org", {
            action: "query",
            titles: batch.join("|"),
            redirects: "1",
            prop: "extracts|description|pageimages|coordinates|pageprops|info",
            exintro: "1",
            explaintext: "1",
            exlimit: "20",
            piprop: "thumbnail",
            pithumbsize: "800",
            pilimit: "20",
            colimit: "max",
            ppprop: "disambiguation",
            inprop: "url"
        }));

        const query = data.query || {};
        const rename = new Map();
        for (const step of [...(query.normalized || []), ...(query.redirects || [])]) {
            rename.set(step.from, step.to);
        }
        const pages = new Map(asPageList(query.pages).map(p => [p.title, normalizePage(p)]));

        for (const title of batch) {
            let finalTitle = title;
            for (let hops = 0; hops < 3 && rename.has(finalTitle); hops++) finalTitle = rename.get(finalTitle);
            const page = pages.get(finalTitle) || null;
            const usable = page && !page.missing ? page : null;
            result.set(title, usable);
            cacheSet(`page:${title}`, usable, Boolean(usable));
        }
    }

    return result;
}

// Wikipedia articles near a point (radius in metres, max 10 000; limit max 500).
async function geosearch(lat, lon, radius = 10000, limit = 60) {
    const key = `geo:${lat.toFixed(3)},${lon.toFixed(3)},${radius},${limit}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;

    const data = await getJson(apiUrl("en.wikipedia.org", {
        action: "query",
        list: "geosearch",
        gscoord: `${lat}|${lon}`,
        gsradius: String(Math.min(10000, radius)),
        gslimit: String(limit),
        gsprimary: "primary"
    }));

    const items = ((data.query && data.query.geosearch) || []).map(item => ({
        title: item.title,
        lat: Number(item.lat),
        lon: Number(item.lon),
        dist: Number(item.dist)
    }));

    cacheSet(key, items, items.length > 0);
    return items;
}

// Wikidata IDs (Q123) -> { title: English Wikipedia title | null, description }
async function wikidataLookup(ids) {
    const result = new Map();
    const pending = [];

    for (const id of [...new Set(ids.filter(id => /^Q\d+$/.test(id)))]) {
        const cached = cacheGet(`wd:${id}`);
        if (cached !== undefined) result.set(id, cached);
        else pending.push(id);
    }

    for (let i = 0; i < pending.length; i += 50) {
        const batch = pending.slice(i, i + 50);
        const data = await getJson(apiUrl("www.wikidata.org", {
            action: "wbgetentities",
            ids: batch.join("|"),
            props: "sitelinks|descriptions",
            sitefilter: "enwiki",
            languages: "en"
        }));

        for (const id of batch) {
            const entity = (data.entities || {})[id] || {};
            const value = {
                title: entity.sitelinks && entity.sitelinks.enwiki ? entity.sitelinks.enwiki.title : null,
                description: entity.descriptions && entity.descriptions.en ? entity.descriptions.en.value : ""
            };
            result.set(id, value);
            cacheSet(`wd:${id}`, value, Boolean(value.title || value.description));
        }
    }

    return result;
}

// English Wikipedia full-text search, returning full pages in ranking order.
async function searchPages(text, limit = 5) {
    const key = `search:${text.toLowerCase()}|${limit}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;

    const data = await getJson(apiUrl("en.wikipedia.org", {
        action: "query",
        generator: "search",
        gsrsearch: text,
        gsrlimit: String(limit),
        gsrnamespace: "0",
        prop: "extracts|description|pageimages|coordinates|pageprops|info",
        exintro: "1",
        explaintext: "1",
        exlimit: "20",
        piprop: "thumbnail",
        pithumbsize: "800",
        pilimit: "20",
        colimit: "max",
        ppprop: "disambiguation",
        inprop: "url"
    }));

    const pages = asPageList(data.query && data.query.pages)
        .sort((a, b) => (a.index || 0) - (b.index || 0))
        .map(normalizePage)
        .filter(page => !page.missing);

    cacheSet(key, pages, pages.length > 0);
    return pages;
}

function stripHtml(html) {
    return String(html || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeCommonsFile(page) {
    const info = Array.isArray(page.imageinfo) ? page.imageinfo[0] : null;
    if (!info) return null;
    const meta = info.extmetadata || {};
    const coordinates = Array.isArray(page.coordinates) ? page.coordinates[0] : null;

    return {
        title: page.title,
        mime: info.mime || "",
        width: Number(info.width) || 0,
        height: Number(info.height) || 0,
        url: info.thumburl || info.url,
        pageUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`,
        artist: stripHtml(meta.Artist && meta.Artist.value).slice(0, 80),
        license: stripHtml(meta.LicenseShortName && meta.LicenseShortName.value),
        lat: coordinates ? Number(coordinates.lat) : null,
        lon: coordinates ? Number(coordinates.lon) : null
    };
}

const COMMONS_FILE_PROPS = {
    prop: "imageinfo|coordinates",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: "800",
    iiextmetadatafilter: "Artist|LicenseShortName",
    colimit: "max"
};

// Photos on Wikimedia Commons taken near a point (radius in metres).
async function commonsNearby(lat, lon, radius = 300, limit = 50) {
    const key = `commons-geo:${lat.toFixed(4)},${lon.toFixed(4)},${radius},${limit}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;

    const data = await getJson(apiUrl("commons.wikimedia.org", {
        action: "query",
        generator: "geosearch",
        ggscoord: `${lat}|${lon}`,
        ggsradius: String(Math.min(10000, radius)),
        ggslimit: String(limit),
        ggsnamespace: "6",
        ...COMMONS_FILE_PROPS
    }));

    const files = asPageList(data.query && data.query.pages).map(normalizeCommonsFile).filter(Boolean);
    cacheSet(key, files, files.length > 0);
    return files;
}

// Wikimedia Commons file search by text (for places whose photos have no location).
async function commonsSearch(text, limit = 20) {
    const key = `commons-search:${text.toLowerCase()}|${limit}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;

    const data = await getJson(apiUrl("commons.wikimedia.org", {
        action: "query",
        generator: "search",
        gsrsearch: `${text} filetype:bitmap`,
        gsrlimit: String(limit),
        gsrnamespace: "6",
        ...COMMONS_FILE_PROPS
    }));

    const files = asPageList(data.query && data.query.pages)
        .sort((a, b) => (a.index || 0) - (b.index || 0))
        .map(normalizeCommonsFile)
        .filter(Boolean);
    cacheSet(key, files, files.length > 0);
    return files;
}

// Cache any computed result under a key (used for final per-place answers).
async function remember(key, produce, isFound = value => Boolean(value)) {
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;
    const value = await produce();
    cacheSet(key, value, isFound(value));
    return value;
}

module.exports = {
    fetchPages,
    geosearch,
    searchPages,
    commonsNearby,
    commonsSearch,
    wikidataLookup,
    articleUrl,
    remember
};
