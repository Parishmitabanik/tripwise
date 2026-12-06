const fs = require("fs");
const path = require("path");

// Loads each JSON dataset once and reloads it only when the file changes,
// instead of parsing 18,000+ attractions on every request.

const fileCache = new Map();
const indexCache = new WeakMap();

function loadList(filePath, key, required = true) {
    if (!filePath || !fs.existsSync(filePath)) {
        if (!required) return [];
        throw new Error(`Dataset not found: ${filePath || `(set ${key.toUpperCase()} path in .env)`}`);
    }

    const { mtimeMs } = fs.statSync(filePath);
    const cached = fileCache.get(filePath);

    if (cached && cached.mtimeMs === mtimeMs) {
        return cached.data;
    }

    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const data = Array.isArray(raw) ? raw : (raw[key] || []);

    fileCache.set(filePath, { mtimeMs, data });
    return data;
}

function accommodationsPath() {
    if (process.env.ACCOMMODATIONS_PATH) return process.env.ACCOMMODATIONS_PATH;
    if (!process.env.DATASET_PATH) return "";
    return path.join(path.dirname(process.env.DATASET_PATH), "accommodations_clean.json");
}

function getDestinations() {
    return loadList(process.env.DATASET_PATH, "destinations");
}

function getAttractions() {
    return loadList(process.env.ATTRACTIONS_PATH, "attractions");
}

function getAccommodations() {
    return loadList(accommodationsPath(), "accommodations", false);
}

// One cache per list, holding a separate index for each kind of lookup.
function indexFor(list, kind, build) {
    if (!indexCache.has(list)) indexCache.set(list, new Map());
    const indexes = indexCache.get(list);
    if (!indexes.has(kind)) indexes.set(kind, build(list));
    return indexes.get(kind);
}

function byId(list, idField) {
    return indexFor(list, `id:${idField}`, items => new Map(items.map(item => [String(item[idField]), item])));
}

function groupByDestination(list) {
    return indexFor(list, "byDestination", items => {
        const groups = new Map();
        for (const item of items) {
            const key = String(item.destination_id);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        }
        return groups;
    });
}

function getDestination(id) {
    return byId(getDestinations(), "destination_id").get(String(id)) || null;
}

function getAttraction(id) {
    return byId(getAttractions(), "attraction_id").get(String(id)) || null;
}

function getAttractionsFor(destinationId) {
    return groupByDestination(getAttractions()).get(String(destinationId)) || [];
}

function getAccommodationsFor(destinationId) {
    return groupByDestination(getAccommodations()).get(String(destinationId)) || [];
}

// Destination coordinates are stored as {latitude, longitude, ...} or null.
function destinationCoordinates(destination) {
    const c = destination && destination.coordinates;
    if (!c) return null;

    const lat = Number(c.latitude ?? c.lat);
    const lon = Number(c.longitude ?? c.lon ?? c.lng);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

    return { lat, lon };
}

module.exports = {
    getDestinations,
    getAttractions,
    getAccommodations,
    getDestination,
    getAttraction,
    getAttractionsFor,
    getAccommodationsFor,
    destinationCoordinates
};
