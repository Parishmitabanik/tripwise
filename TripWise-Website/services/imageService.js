
const fs = require("fs");
const path = require("path");

const CACHE_PATH = path.join(__dirname, "../data/image-cache.json");
const CACHE_VERSION = 4;

const imageRequestsInProgress = new Map();

let requestQueue = Promise.resolve();
let lastRequestTime = 0;

const REQUEST_INTERVAL = 1500;
const RATE_LIMIT_COOLDOWN = 15 * 60 * 1000;
const NEGATIVE_CACHE_DURATION = 24 * 60 * 60 * 1000;

function readCache() {
    try {
        return JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
    } catch {
        return {};
    }
}

function saveCache(cache) {
    fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
}

function cleanMetadata(value) {
    if (!value) return "";

    return String(value.value || "")
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeText(value) {
    return String(value || "")
        .toLowerCase()
        .replace(/^file:/, "")
        .replace(/\.[a-z0-9]{2,5}$/i, "")
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

const GENERIC_WORDS = new Set([
    "india", "the", "and", "near", "place",
    "temple", "church", "mosque", "masjid",
    "park", "lake", "dam", "falls", "fall",
    "waterfall", "beach", "hill", "hills",
    "mountain", "mountains", "view", "point",
    "museum", "garden", "fort", "palace",
    "cave", "caves", "sanctuary", "national",
    "state", "district", "assam", "tower",
    "watch", "viewpoint", "religious", "site",
    "cathedral", "chapel", "shrine", "monastery"
]);

function getDistinctiveWords(name) {
    return normalizeText(name)
        .split(" ")
        .filter(word =>
            word.length > 2 && !GENERIC_WORDS.has(word)
        );
}

function calculateTitleRelevance(title, searchName) {
    const normalizedTitle = normalizeText(title);
    const normalizedName = normalizeText(searchName);

    if (
        normalizedName &&
        normalizedTitle.includes(normalizedName)
    ) {
        return 1;
    }

    const requestedWords = getDistinctiveWords(searchName);
    const titleWords = new Set(normalizedTitle.split(" "));

    if (requestedWords.length === 0) return 0;

    const matchedWords = requestedWords.filter(word =>
        titleWords.has(word)
    );

    return matchedWords.length / requestedWords.length;
}

// Identify the actual religious building type from the attraction.
function getReligiousType(destination) {
    const value = normalizeText([
        destination.name,
        destination.category,
        destination.raw_category
    ].join(" "));

    if (/\b(mosque|masjid)\b/.test(value)) return "mosque";
    if (/\b(church|cathedral|chapel)\b/.test(value)) return "church";
    if (/\b(temple|mandir|shrine)\b/.test(value)) return "temple";
    if (/\b(monastery|gompa)\b/.test(value)) return "monastery";

    return "";
}

// Reject obviously contradictory religious photographs.
function hasCategoryConflict(title, religiousType) {
    if (!religiousType) return false;

    const value = normalizeText(title);

    const categoryWords = {
        mosque: /\b(temple|mandir|church|cathedral|chapel|monastery|gompa)\b/,
        church: /\b(temple|mandir|mosque|masjid|monastery|gompa)\b/,
        temple: /\b(mosque|masjid|church|cathedral|chapel|monastery|gompa)\b/,
        monastery: /\b(mosque|masjid|church|cathedral|chapel|temple|mandir)\b/
    };

    return categoryWords[religiousType]?.test(value) || false;
}

// Queue requests to avoid sending many requests simultaneously.
function queuedFetch(url) {
    const task = requestQueue.then(async () => {
        const elapsed = Date.now() - lastRequestTime;
        const waitTime = Math.max(0, REQUEST_INTERVAL - elapsed);

        if (waitTime > 0) {
            await new Promise(resolve => setTimeout(resolve, waitTime));
        }

        lastRequestTime = Date.now();

        return fetch(url, {
            headers: {
                "User-Agent":
                    "TripWiseTravelProject/4.0 (student project)"
            }
        });
    });

    requestQueue = task.catch(() => {});
    return task;
}

async function performImageSearch(destination, cache, id) {
    const name =
        destination.name ||
        destination.attraction_name ||
        "";

    const state = destination.state || "";
    const destinationName = destination.destination_name || "";
    const religiousType = getReligiousType(destination);

    if (!name.trim()) {
        return { found: false };
    }

    const searchTerm = [
        `"${name}"`,
        religiousType || "",
        destinationName,
        state,
        "India"
    ].filter(Boolean).join(" ");

    const params = new URLSearchParams({
        action: "query",
        format: "json",
        generator: "search",
        gsrsearch: searchTerm,
        gsrnamespace: "6",
        gsrlimit: "15",
        prop: "imageinfo",
        iiprop: "url|extmetadata",
        iiurlwidth: "1000",
        iiextmetadatafilter:
            "Artist|Credit|LicenseShortName|LicenseUrl|ObjectName"
    });

    const url =
        `https://commons.wikimedia.org/w/api.php?${params}`;

    const response = await queuedFetch(url);

    if (response.status === 429) {
        const result = {
            found: false,
            rateLimited: true,
            retryAfter: Date.now() + RATE_LIMIT_COOLDOWN,
            cacheVersion: CACHE_VERSION
        };

        cache[id] = result;
        saveCache(cache);

        console.warn(
            `Wikimedia rate limit reached. Pausing searches for ${name}.`
        );

        return result;
    }

    if (!response.ok) {
        throw new Error(`Wikimedia API error: ${response.status}`);
    }

    const data = await response.json();
    const pages = Object.values(data.query?.pages || {});

    const candidates = pages
        .filter(page => {
            const info = page.imageinfo?.[0];

            return info?.thumburl && info?.descriptionurl;
        })
        .map(page => {
            const info = page.imageinfo[0];
            const metadata = info.extmetadata || {};

            const searchableTitle = [
                page.title,
                cleanMetadata(metadata.ObjectName)
            ].join(" ");

            return {
                page,
                relevance: calculateTitleRelevance(
                    searchableTitle,
                    name
                ),
                categoryConflict: hasCategoryConflict(
                    searchableTitle,
                    religiousType
                )
            };
        })
        .filter(item =>
            item.relevance >= 0.5 &&
            !item.categoryConflict
        )
        .sort((a, b) => b.relevance - a.relevance);

    if (candidates.length === 0) {
        const result = {
            found: false,
            cacheVersion: CACHE_VERSION,
            expiresAt: Date.now() + NEGATIVE_CACHE_DURATION
        };

        cache[id] = result;
        saveCache(cache);

        return result;
    }

    const imagePage = candidates[0].page;
    const info = imagePage.imageinfo[0];
    const metadata = info.extmetadata || {};

    const result = {
        found: true,
        cacheVersion: CACHE_VERSION,
        title: imagePage.title,
        imageUrl: info.thumburl,
        sourceUrl: info.descriptionurl,
        artist: cleanMetadata(metadata.Artist),
        credit: cleanMetadata(metadata.Credit),
        license: cleanMetadata(metadata.LicenseShortName),
        licenseUrl: cleanMetadata(metadata.LicenseUrl)
    };

    cache[id] = result;
    saveCache(cache);

    return result;
}

async function searchDestinationImage(destination) {
    const cache = readCache();
    const id = String(destination.destination_id);

    const name =
        destination.name ||
        destination.attraction_name ||
        "";

    if (!name.trim()) {
        return { found: false };
    }

    const cached = cache[id];

    if (cached && cached.cacheVersion === CACHE_VERSION) {
        if (cached.found) return cached;

        if (
            cached.retryAfter &&
            Date.now() < cached.retryAfter
        ) {
            return cached;
        }

        if (
            cached.expiresAt &&
            Date.now() < cached.expiresAt
        ) {
            return cached;
        }
    }

    if (imageRequestsInProgress.has(id)) {
        return imageRequestsInProgress.get(id);
    }

    const request = performImageSearch(destination, cache, id)
        .finally(() => {
            imageRequestsInProgress.delete(id);
        });

    imageRequestsInProgress.set(id, request);

    return request;
}

module.exports = {
    searchDestinationImage
};
