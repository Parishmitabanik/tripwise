const {
    fetchPages, geosearch, searchPages, commonsNearby, commonsSearch, wikidataLookup, remember
} = require("./wikiClient");
const { destinationCoordinates, getDestination } = require("./dataStore");

// Finds a real description for a destination or attraction on the internet
// (Wikipedia, with Wikidata as a fallback) and checks it is the right place.

const LICENSE = "CC BY-SA 4.0";
const inFlight = new Map();

function haversineKm(a, b) {
    const rad = d => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 +
        Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function cleanText(text) {
    return String(text || "")
        .replace(/\s*\([^()]*(?:listen|pronunciation|IPA|lit\.)[^()]*\)/gi, "")
        .replace(/\(\s*[;,]?\s*\)/g, "")
        .replace(/\s+([,.;])/g, "$1")
        .replace(/\s{2,}/g, " ")
        .trim();
}

function splitSentences(text) {
    return cleanText(text).split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/).filter(Boolean);
}

function firstSentences(text, count, maxChars) {
    const out = [];
    for (const sentence of splitSentences(text)) {
        if (out.length >= count) break;
        if (out.length && (out.join(" ").length + sentence.length) > maxChars) break;
        out.push(sentence);
    }
    let joined = out.join(" ");
    if (joined.length > maxChars) joined = joined.slice(0, maxChars - 1).replace(/\s+\S*$/, "") + "…";
    return joined;
}

function fromPage(page, source = "Wikipedia") {
    return {
        found: true,
        title: page.title,
        description: page.description,
        short: firstSentences(page.extract, 2, 260),
        extract: firstSentences(page.extract, 5, 1100),
        url: page.url,
        thumbnail: page.thumbnail,
        lat: page.lat,
        lon: page.lon,
        source,
        license: LICENSE
    };
}

function titleCandidates(destination) {
    const name = String(destination.name || "").trim();
    const state = String(destination.state || "").trim();
    const noBrackets = name.replace(/\s*\(.*?\)/g, "").trim();
    const inside = [...name.matchAll(/\((.*?)\)/g)].map(m => m[1].trim());
    const firstPart = noBrackets.split(/\s+and\s+|,/)[0].trim();

    return [...new Set([
        name,
        noBrackets,
        ...inside,
        `${noBrackets}, ${state}`,
        `${firstPart}, ${state}`,
        `${noBrackets}, India`,
        firstPart
    ].filter(Boolean))];
}

function isRightDestination(page, destination) {
    if (!page || page.missing || page.disambiguation || !page.extract) return false;

    const coords = destinationCoordinates(destination);
    if (coords && Number.isFinite(page.lat) && Number.isFinite(page.lon)) {
        return haversineKm(coords, { lat: page.lat, lon: page.lon }) <= 120;
    }

    const text = `${page.description} ${page.extract}`.toLowerCase();
    return text.includes("india") || text.includes(String(destination.state || "").toLowerCase());
}

async function lookupDestination(destination) {
    const candidates = titleCandidates(destination);
    const pages = await fetchPages(candidates);

    for (const title of candidates) {
        const page = pages.get(title);
        if (isRightDestination(page, destination)) return fromPage(page);
    }
    return { found: false };
}

function getDestinationInfo(destination) {
    const key = `d:${destination.destination_id}`;
    if (!inFlight.has(key)) {
        inFlight.set(key, lookupDestination(destination).finally(() => inFlight.delete(key)));
    }
    return inFlight.get(key);
}

function wikipediaTitle(tag) {
    const match = /^([a-z-]+):(.+)$/.exec(String(tag || "").trim());
    if (!match) return tag ? String(tag).trim() : null;
    return match[1] === "en" ? match[2].trim() : null;
}

// Batch lookup for many attractions at once (used by the itinerary planner).
// Returns Map(attraction_id -> info).
async function getAttractionInfos(attractions) {
    const result = new Map();
    const titleFor = new Map();

    const needWikidata = [];
    for (const a of attractions) {
        if (a.description) {
            result.set(a.attraction_id, {
                found: true,
                short: firstSentences(a.description, 2, 260),
                extract: cleanText(a.description),
                url: a.source_url || null,
                source: "OpenStreetMap",
                license: "ODbL"
            });
            continue;
        }
        const title = wikipediaTitle(a.wikipedia);
        if (title) titleFor.set(a.attraction_id, title);
        else if (a.wikidata) needWikidata.push(a);
    }

    const wikidata = needWikidata.length
        ? await wikidataLookup(needWikidata.map(a => String(a.wikidata).trim()))
        : new Map();

    for (const a of needWikidata) {
        const entry = wikidata.get(String(a.wikidata).trim());
        if (entry && entry.title) titleFor.set(a.attraction_id, entry.title);
        else if (entry && entry.description) {
            const text = entry.description.charAt(0).toUpperCase() + entry.description.slice(1) + ".";
            result.set(a.attraction_id, {
                found: true, short: text, extract: text,
                url: `https://www.wikidata.org/wiki/${encodeURIComponent(String(a.wikidata).trim())}`,
                source: "Wikidata", license: "CC0"
            });
        }
    }

    const pages = titleFor.size ? await fetchPages([...titleFor.values()]) : new Map();
    for (const [id, title] of titleFor) {
        const page = pages.get(title);
        if (page && page.extract && !page.disambiguation) result.set(id, fromPage(page));
    }

    for (const a of attractions) {
        if (!result.has(a.attraction_id)) result.set(a.attraction_id, { found: false });
    }
    return result;
}

// ---------------------------------------------------------------------------
// Name matching. Most attractions in the dataset have no Wikipedia link, so we
// match them by name and location. Spellings vary a lot ("Dashashvamedh Ghat",
// "Dasaswamedh Ghat", "Dashashwamedh Ghat"), so names are normalised first.

const STOPWORDS = new Set(["the", "of", "and", "sri", "shri", "shree", "dr", "st", "ji", "a", "an", "at", "in", "near"]);
const SYNONYMS = {
    mandir: "temple", mandira: "temple", devalaya: "temple", devasthanam: "temple", kovil: "temple", koil: "temple",
    masjid: "mosque", gurudwara: "gurdwara", gurdvara: "gurdwara", qila: "fort", kila: "fort", killa: "fort",
    waterfalls: "falls", waterfall: "falls", caves: "cave", gardens: "garden", lakes: "lake",
    centre: "center", sahib: "sahib"
};
const GENERIC = new Set([
    "temple", "mosque", "church", "gurdwara", "ghat", "park", "garden", "lake", "fort", "palace", "museum",
    "hill", "hills", "point", "viewpoint", "view", "falls", "beach", "tomb", "gate", "market", "bridge",
    "memorial", "hall", "tank", "kund", "cave", "dam", "zoo", "sanctuary", "national", "monastery", "gompa",
    "stupa", "cathedral", "chapel", "basilica", "dargah", "maqbara", "mausoleum", "statue", "tower", "square",
    "island", "river", "lighthouse", "library", "gallery", "center", "house", "shrine", "ashram", "math",
    "reserve", "forest", "wildlife", "botanical", "lookout", "peak", "road", "street", "art", "public",
    "old", "new", "big", "small", "india", "city", "town", "complex", "site", "area", "sahib"
]);

function translit(word) {
    return word
        .replace(/w/g, "v")
        .replace(/sch/g, "s")
        .replace(/sh/g, "s")
        .replace(/aa/g, "a").replace(/ee/g, "i").replace(/oo/g, "u")
        .replace(/([a-z])\1+/g, "$1");
}

function nameTokens(text) {
    return String(text || "")
        .normalize("NFKD").replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/\([^)]*\)/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .split(" ")
        .filter(word => word && !STOPWORDS.has(word))
        .map(word => SYNONYMS[word] || word)
        .map(word => (GENERIC.has(word) ? word : translit(word)));
}

function levenshteinRatio(a, b) {
    if (a === b) return 1;
    if (!a.length || !b.length) return 0;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prev = cur;
    }
    return 1 - prev[b.length] / Math.max(a.length, b.length);
}

const sameWord = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && levenshteinRatio(a, b) >= 0.8);

// Does `title` (a Wikipedia article or Commons file name) refer to the place `name`?
// Returns a score from 0 to 1 (0 = no match).
function nameMatchScore(name, title) {
    const a = nameTokens(name);
    const b = nameTokens(String(title).replace(/^File:/i, "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/,.*$/, ""));
    if (!a.length || !b.length) return 0;

    const whole = levenshteinRatio(a.join(" "), b.join(" "));
    if (whole >= 0.88) return whole;

    const distinctA = a.filter(w => !GENERIC.has(w) && !/^\d+$/.test(w));
    const distinctB = b.filter(w => !GENERIC.has(w) && !/^\d+$/.test(w));
    if (!distinctA.length || !distinctB.length) return 0;

    // Both names say what kind of place it is -> the kinds must agree (Kedar Temple is not Kedar Ghat).
    const kindA = a.filter(w => GENERIC.has(w));
    const kindB = b.filter(w => GENERIC.has(w));
    if (kindA.length && kindB.length && !kindA.some(w => kindB.includes(w))) return 0;
    // "Agra Fort" is not the city article "Agra"; "Rajendra Prasad Ghat" is not the person.
    if (kindA.length && !kindB.length) return 0;

    const inB = distinctA.filter(w => distinctB.some(x => sameWord(w, x))).length;
    const inA = distinctB.filter(w => distinctA.some(x => sameWord(w, x))).length;
    if (inA < distinctB.length) return 0;                    // title has words the name lacks
    if (inB / distinctA.length < 0.66) return 0;             // name has too many words the title lacks
    return 0.7 + 0.2 * (inB / distinctA.length);
}

// Commons file names are free text ("Darbhanga Ghat at sunrise, Varanasi 2019.jpg"),
// so for photos it is enough that every distinctive word of the place name appears.
function photoMatchScore(name, fileTitle) {
    const a = nameTokens(name);
    const b = nameTokens(String(fileTitle).replace(/^File:/i, "").replace(/\.[a-z0-9]{2,4}$/i, ""));
    const distinct = a.filter(w => !GENERIC.has(w) && !/^\d+$/.test(w) && w.length >= 3);
    if (!distinct.length) return 0;
    if (!distinct.every(w => b.some(x => sameWord(w, x)))) return 0;

    const kind = a.filter(w => GENERIC.has(w));
    const fileKind = b.filter(w => GENERIC.has(w));
    // A one-word name ("Kedar Temple") needs the kind of place in the file name too.
    if (kind.length && !kind.some(w => fileKind.includes(w)) && distinct.length < 2) return 0;
    return 0.6 + 0.1 * Math.min(distinct.length, 4);
}

function attractionPoint(attraction) {
    const lat = Number(attraction.latitude);
    const lon = Number(attraction.longitude);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

const GOOD_PHOTO = file =>
    file && /image\/(jpeg|png|webp)/.test(file.mime) && file.url &&
    (!file.width || file.width >= 400) &&
    !/(map|logo|plan|diagram|flag|seal|emblem|locator|signature|coat of arms|icon)/i.test(file.title);

function commonsImage(file) {
    return {
        url: file.url,
        pageUrl: file.pageUrl,
        artist: file.artist,
        license: file.license || "See Wikimedia Commons",
        source: "Wikimedia Commons"
    };
}

async function findCommonsPhoto(attraction, destination) {
    const point = attractionPoint(attraction);

    if (point) {
        const nearby = (await commonsNearby(point.lat, point.lon, 400, 50)).filter(GOOD_PHOTO);
        const best = nearby
            .map(file => ({
                file,
                score: photoMatchScore(attraction.name, file.title),
                dist: Number.isFinite(file.lat) ? haversineKm(point, file) : 1
            }))
            .filter(x => x.score > 0)
            .sort((x, y) => y.score - x.score || x.dist - y.dist)[0];
        if (best) return commonsImage(best.file);
    }

    // Photos without a location: search by name and destination, then check the file name.
    const where = destination ? destination.name.replace(/\s*\(.*?\)/g, "") : (attraction.destination_name || "");
    const found = (await commonsSearch(`${attraction.name} ${where}`.trim(), 15)).filter(GOOD_PHOTO);
    const best = found.find(file => {
        if (!photoMatchScore(attraction.name, file.title)) return false;
        if (point && Number.isFinite(file.lat)) return haversineKm(point, file) <= 3;
        return true;
    });
    return best ? commonsImage(best) : null;
}

async function findWikipediaPage(attraction, destination) {
    const point = attractionPoint(attraction);
    const centre = destination ? destinationCoordinates(destination) : null;
    let candidates = [];

    // 1. Articles that are physically close (one lookup covers the whole destination).
    if (point) {
        const nearCentre = centre && haversineKm(point, centre) <= 9;
        const origin = nearCentre ? centre : point;
        const radius = nearCentre ? 10000 : 2500;
        const nearby = await geosearch(origin.lat, origin.lon, radius, nearCentre ? 500 : 100);
        candidates = nearby
            .filter(item => haversineKm(point, item) <= 2)
            .map(item => ({ title: item.title, score: nameMatchScore(attraction.name, item.title) }))
            .filter(x => x.score > 0)
            .sort((x, y) => y.score - x.score);
    }
    if (candidates.length) {
        const pages = await fetchPages([candidates[0].title]);
        const page = pages.get(candidates[0].title);
        if (page && page.extract && !page.disambiguation) return page;
    }

    // 2. Full-text search, for places whose article has no coordinates (e.g. "Ganga Aarti").
    const distinct = nameTokens(attraction.name).filter(w => !GENERIC.has(w));
    if (!distinct.length) return null;

    const where = destination ? destination.name.replace(/\s*\(.*?\)/g, "") : (attraction.destination_name || "");
    const results = await searchPages(`${attraction.name} ${where}`.trim(), 5);
    for (const page of results) {
        if (!page.extract || page.disambiguation) continue;
        if (!nameMatchScore(attraction.name, page.title)) continue;
        if (Number.isFinite(page.lat) && point) {
            if (haversineKm(point, page) <= 5) return page;
            continue;
        }
        const text = `${page.description} ${page.extract}`.toLowerCase();
        if (where && text.includes(where.toLowerCase())) return page;
    }
    return null;
}

function wikipediaImage(page) {
    return page && page.thumbnail ? {
        url: page.thumbnail,
        pageUrl: page.url,
        artist: "",
        license: "via Wikipedia",
        source: "Wikipedia"
    } : null;
}

// Full lookup for one attraction: description + real photo, cached for 30 days.
async function lookupAttraction(attraction) {
    const destination = getDestination(attraction.destination_id);
    let info = (await getAttractionInfos([attraction])).get(attraction.attraction_id) || { found: false };

    if (!info.found || info.source === "Wikidata") {
        try {
            const page = await findWikipediaPage(attraction, destination);
            if (page) info = fromPage(page);
        } catch (error) {
            console.warn(`[info] Wikipedia match failed for ${attraction.name}:`, error.message);
        }
    }

    let image = info.thumbnail ? wikipediaImage(info) : null;
    if (!image) {
        try {
            image = await findCommonsPhoto(attraction, destination);
        } catch (error) {
            console.warn(`[info] Commons photo lookup failed for ${attraction.name}:`, error.message);
        }
    }

    return { ...info, image: image || null };
}

async function getAttractionInfo(attraction) {
    const key = `a:${attraction.attraction_id}`;
    if (!inFlight.has(key)) {
        inFlight.set(key, remember(
            `attraction:v2:${attraction.attraction_id}`,
            () => lookupAttraction(attraction),
            value => Boolean(value && (value.found || value.image))
        ).finally(() => inFlight.delete(key)));
    }
    return inFlight.get(key);
}

// Photo for any named place at a point (used for itinerary stops found on Wikipedia).
function getPlacePhoto(name, lat, lon, destination) {
    const key = `photo:v1:${String(name).toLowerCase()}|${Number(lat).toFixed(4)}|${Number(lon).toFixed(4)}`;
    if (!inFlight.has(key)) {
        const place = { name, latitude: lat, longitude: lon, destination_name: destination ? destination.name : "" };
        inFlight.set(key, remember(key, () => findCommonsPhoto(place, destination))
            .catch(() => null)
            .finally(() => inFlight.delete(key)));
    }
    return inFlight.get(key);
}

module.exports = {
    getDestinationInfo,
    getAttractionInfo,
    getPlacePhoto,
    getAttractionInfos,
    fromPage,
    firstSentences,
    haversineKm,
    nameMatchScore,
    photoMatchScore
};
