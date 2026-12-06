const { getAttractionsFor, getAccommodationsFor, destinationCoordinates } = require("./dataStore");
const { geosearch, fetchPages } = require("./wikiClient");
const {
    getDestinationInfo, getAttractionInfo, getPlacePhoto, getAttractionInfos, fromPage, firstSentences, haversineKm, nameMatchScore
} = require("./placeInfoService");

// Builds a real day-by-day plan:
// 1. candidate places = this destination's OpenStreetMap attractions
//    + Wikipedia articles about landmarks near it (found online)
// 2. rank them (notable landmarks, your interests, distance)
// 3. split them into days by area (balanced k-means on coordinates)
// 4. order each day by nearest neighbour and give it clock times,
//    travel distances, a lunch break and a Google Maps route

const PACE = {
    relaxed: { stops: 3, dayEnd: 17 * 60 + 30 },
    balanced: { stops: 4, dayEnd: 18 * 60 + 30 },
    packed: { stops: 5, dayEnd: 19 * 60 + 30 }
};

const DAY_START = 9 * 60;
const LUNCH_AFTER = 12 * 60 + 45;
const ROAD_FACTOR = 1.35;      // straight-line km -> road km (approximation)
const AVG_SPEED_KMH = 22;      // typical Indian town traffic (approximation)
const OSM_RADIUS_KM = 30;

const BASE_SCORE = {
    heritage_site: 3, museum_or_gallery: 2.6, nature: 2.6, viewpoint: 2.2,
    attraction: 2.2, park_or_garden: 1.2, religious_site: 1.1, public_art: 0.4
};

const VISIT_MINUTES = {
    heritage_site: 90, museum_or_gallery: 90, nature: 105, viewpoint: 40,
    attraction: 60, park_or_garden: 50, religious_site: 45, public_art: 20
};

const CATEGORY_LABEL = {
    heritage_site: "Heritage site", museum_or_gallery: "Museum or gallery", nature: "Nature",
    viewpoint: "Viewpoint", attraction: "Attraction", park_or_garden: "Park or garden",
    religious_site: "Place of worship", public_art: "Public art"
};

// Online places: keep landmarks, drop villages, stations, schools and so on.
const INCLUDE = /temple|mandir|fort|palace|mahal|museum|gallery|beach|lake|falls|waterfall|park|garden|monument|memorial|church|cathedral|basilica|mosque|masjid|dargah|gurudwara|gurdwara|monastery|gompa|stupa|tomb|mausoleum|cave|sanctuary|national park|zoo|dam|hill|peak|viewpoint|island|ghat|bazaar|market|bridge|lighthouse|heritage|archaeolog|ruins|statue|shrine|tower|gate|step ?well|baoli|reservoir|valley|glacier|aquarium|planetarium|haveli|observatory|tourist attraction|botanical|wildlife|backwater|waterfront|promenade/i;
const EXCLUDE_ANYWHERE = /railway station|metro station|bus (station|stand|terminal)|airport|school|college|university|institute|hospital|constituency|police|bank\b|company|hotel|cinema|stadium|election|newspaper|film\b|political party|organisation|organization/i;
const EXCLUDE_START = /^(village|town|city|census town|neighbourhood|neighborhood|suburb|locality|area|mandal|tehsil|taluk|district|municipality|ward|panchayat|river|road|street|residential)/i;

const ONLINE_CATEGORY = [
    [/museum|gallery|planetarium|aquarium/i, "museum_or_gallery"],
    [/fort|palace|mahal|tomb|mausoleum|monument|memorial|ruins|archaeolog|heritage|step ?well|baoli|haveli|gate|tower|observatory|stupa/i, "heritage_site"],
    [/temple|mandir|church|cathedral|basilica|mosque|masjid|dargah|gurudwara|gurdwara|monastery|gompa|shrine/i, "religious_site"],
    [/beach|waterfall|falls|lake|national park|sanctuary|forest|cave|hill|peak|valley|glacier|island|dam|reservoir|zoo|backwater|wildlife/i, "nature"],
    [/view ?point|sunset point|sunrise point/i, "viewpoint"],
    [/garden|park/i, "park_or_garden"]
];

const ACTIVITY_PATTERNS = {
    "Cultural experiences": /temple|mandir|church|mosque|masjid|dargah|gurudwara|gurdwara|monastery|religious|heritage|palace|fort|cultural/i,
    "Museum visits": /museum|gallery/i,
    "Sightseeing": /fort|palace|monument|heritage|viewpoint|attraction|tower|gate|memorial|tomb|lake|beach|statue/i,
    "Photography": /viewpoint|view point|lake|falls|waterfall|beach|fort|palace|garden|peak|sunset|sunrise/i,
    "Hiking": /peak|hill|trek|trail|viewpoint|falls|forest|cave/i,
    "Camping": /forest|lake|nature|camp|reserve|valley/i,
    "Safari": /national park|sanctuary|wildlife|zoo|tiger|reserve|safari/i,
    "Swimming": /beach|lake/i,
    "Surfing": /beach/i,
    "Diving": /beach|island|reef|marine/i,
    "Shopping": /bazaar|market|emporium|haat/i,
    "Food tours": /bazaar|market|food/i,
    "Spa": /hot spring|spa|ayurved/i,
    "Skiing": /ski|snow|slope/i,
    "Nightlife": /promenade|beach|market/i
};

const GENERIC_NAME = /^(sri |shri |shree |new |old )?(hanuman|shiv|shiva|sai baba|ganesh|ganesha|ganapati|durga|kali|ram|rama|krishna|jain|buddha|devi|mata)?\s*(temple|mandir|masjid|mosque|church|park|garden|statue|gurudwara|gurdwara|chapel|shrine|dargah|playground|dda park|mazar|idgah)$/i;

function normalizeName(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function tokens(name) {
    return new Set(normalizeName(name).split(" ").filter(w => w.length > 2 &&
        !["the", "and", "temple", "fort", "park", "lake", "beach", "sri", "shri", "india"].includes(w)));
}

function tokenOverlap(a, b) {
    const A = tokens(a), B = tokens(b);
    if (!A.size || !B.size) return 0;
    let shared = 0;
    for (const t of A) if (B.has(t)) shared++;
    return shared / Math.min(A.size, B.size);
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
}

function minutesToClock(minutes) {
    const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
    const hh = ((h + 11) % 12) + 1;
    return `${hh}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function matchedActivities(text, activities) {
    return activities.filter(a => ACTIVITY_PATTERNS[a] && ACTIVITY_PATTERNS[a].test(text));
}

async function withTimeout(promise, ms, fallback) {
    let timer;
    try {
        return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })]);
    } finally {
        clearTimeout(timer);
    }
}

// ---------- candidates ----------

function osmCandidates(destination, center) {
    return getAttractionsFor(destination.destination_id)
        .filter(a => a.name && Number.isFinite(Number(a.latitude)) && Number.isFinite(Number(a.longitude)))
        .map(a => {
            const point = { lat: Number(a.latitude), lon: Number(a.longitude) };
            return {
                key: `osm:${a.attraction_id}`,
                attraction: a,
                name: a.name.trim(),
                category: BASE_SCORE[a.category] !== undefined ? a.category : "attraction",
                rawCategory: a.raw_category || "",
                lat: point.lat,
                lon: point.lon,
                distanceKm: haversineKm(center, point),
                openingHours: a.opening_hours || null,
                fee: a.fee || null,
                sourceUrl: a.source_url || null,
                hasWiki: Boolean(a.wikipedia || a.wikidata),
                duplicateFlag: (a.review_flags || []).includes("possible_duplicate_same_name_within_100m"),
                info: null
            };
        })
        .filter(c => c.distanceKm <= OSM_RADIUS_KM && !GENERIC_NAME.test(c.name) && normalizeName(c.name).length >= 4);
}

async function onlineCandidates(center) {
    const nearby = await geosearch(center.lat, center.lon, 10000, 60);
    if (!nearby.length) return [];

    const pages = await fetchPages(nearby.map(n => n.title));
    const out = [];

    for (const item of nearby) {
        const page = pages.get(item.title);
        if (!page || page.disambiguation || !page.extract) continue;

        const label = `${page.title} ${page.description}`;
        if (!INCLUDE.test(label) || EXCLUDE_ANYWHERE.test(label) || EXCLUDE_START.test(page.description)) continue;

        const rule = ONLINE_CATEGORY.find(([pattern]) => pattern.test(label));
        out.push({
            key: `wiki:${page.title}`,
            attraction: null,
            name: page.title.replace(/\s*\(.*?\)$/, ""),
            category: rule ? rule[1] : "attraction",
            rawCategory: page.description,
            lat: item.lat,
            lon: item.lon,
            distanceKm: item.dist / 1000,
            openingHours: null,
            fee: null,
            sourceUrl: page.url,
            hasWiki: true,
            duplicateFlag: false,
            info: fromPage(page)
        });
    }
    return out;
}

function mergeCandidates(osm, online) {
    const merged = [...osm];
    for (const web of online) {
        // Same place only if the names really match ("Krishna Bazaar" is not "Krishna Temple").
        const twin = merged.find(c => c.attraction &&
            haversineKm(c, web) <= 2 && nameMatchScore(c.name, web.name) > 0);
        if (twin) {
            twin.hasWiki = true;
            twin.info = twin.info && twin.info.found ? twin.info : web.info;
        } else {
            merged.push(web);
        }
    }
    return merged;
}

function scoreCandidate(c, activities) {
    const text = `${c.name} ${c.rawCategory} ${c.category} ${c.info && c.info.description ? c.info.description : ""}`;
    const matches = matchedActivities(text, activities);
    let score = BASE_SCORE[c.category] ?? 1;
    if (c.hasWiki) score += 2.5;
    if (c.info && c.info.found && (c.info.extract || "").length > 300) score += 1;
    score += Math.min(2.4, 1.2 * matches.length);
    score -= 0.07 * c.distanceKm;
    if (c.duplicateFlag) score -= 0.8;
    c.matches = matches;
    c.score = score;
    return c;
}

function selectStops(candidates, count) {
    const chosen = [];
    const maxReligious = Math.max(1, Math.ceil(count * 0.4));
    let religious = 0;

    for (const c of [...candidates].sort((a, b) => b.score - a.score)) {
        if (chosen.length >= count) break;
        if (chosen.some(x => normalizeName(x.name) === normalizeName(c.name) ||
            (haversineKm(x, c) < 0.15 && tokenOverlap(x.name, c.name) >= 0.5) ||
            (haversineKm(x, c) < 1 && (nameMatchScore(x.name, c.name) > 0 || nameMatchScore(c.name, x.name) > 0)))) continue;
        if (c.category === "religious_site") {
            if (religious >= maxReligious) continue;
            religious++;
        }
        chosen.push(c);
    }
    return chosen;
}

// ---------- days ----------

// Balanced k-means: groups nearby places into the same day, about equal sizes.
function splitIntoDays(stops, days, center) {
    if (days <= 1 || stops.length <= 1) return [stops];
    const k = Math.min(days, stops.length);
    const capacity = Math.ceil(stops.length / k);

    const seeds = [stops.reduce((best, s) => haversineKm(s, center) < haversineKm(best, center) ? s : best)];
    while (seeds.length < k) {
        seeds.push(stops.reduce((best, s) => {
            const d = Math.min(...seeds.map(c => haversineKm(c, s)));
            return d > best.d ? { s, d } : best;
        }, { s: null, d: -1 }).s);
    }
    let centroids = seeds.map(s => ({ lat: s.lat, lon: s.lon }));
    let groups = [];

    for (let iteration = 0; iteration < 12; iteration++) {
        groups = centroids.map(() => []);
        const order = stops.map(s => {
            const d = centroids.map(c => haversineKm(c, s));
            const sorted = [...d].sort((a, b) => a - b);
            return { s, d, margin: (sorted[1] ?? sorted[0]) - sorted[0] };
        }).sort((a, b) => b.margin - a.margin);

        for (const { s, d } of order) {
            const ranked = d.map((dist, i) => [dist, i]).sort((a, b) => a[0] - b[0]);
            const pick = ranked.find(([, i]) => groups[i].length < capacity) || ranked[0];
            groups[pick[1]].push(s);
        }
        centroids = groups.map((g, i) => g.length
            ? { lat: g.reduce((t, s) => t + s.lat, 0) / g.length, lon: g.reduce((t, s) => t + s.lon, 0) / g.length }
            : centroids[i]);
    }

    return groups
        .filter(g => g.length)
        .sort((a, b) => haversineKm(centroids[groups.indexOf(a)], center) - haversineKm(centroids[groups.indexOf(b)], center));
}

function nearestNeighbourOrder(stops, start) {
    const remaining = [...stops];
    const ordered = [];
    let position = start;
    while (remaining.length) {
        let best = 0;
        remaining.forEach((s, i) => { if (haversineKm(position, s) < haversineKm(position, remaining[best])) best = i; });
        const next = remaining.splice(best, 1)[0];
        ordered.push(next);
        position = next;
    }
    return ordered;
}

function travel(from, to) {
    const km = haversineKm(from, to) * ROAD_FACTOR;
    return { km: Math.round(km * 10) / 10, minutes: Math.max(5, Math.round(km / AVG_SPEED_KMH * 60 / 5) * 5) };
}

function scheduleDay(stops, start, pace) {
    const items = [];
    const extra = [];
    let clock = DAY_START;
    let position = start;
    let lunch = false;
    let visits = 0;

    for (const stop of stops) {
        const leg = travel(position, stop);
        if (!lunch && clock + leg.minutes >= LUNCH_AFTER && visits > 0) {
            items.push({ type: "break", label: "Lunch break", start: minutesToClock(clock), end: minutesToClock(clock + 60) });
            clock += 60;
            lunch = true;
        }
        const duration = VISIT_MINUTES[stop.category] ?? 60;
        const arrive = clock + leg.minutes;
        if (arrive + duration > pace.dayEnd && visits >= 2) {
            extra.push(stop);
            continue;
        }
        items.push({ type: "visit", stop, leg, start: minutesToClock(arrive), end: minutesToClock(arrive + duration), duration });
        clock = arrive + duration;
        position = stop;
        visits++;
    }
    return { items, extra, finish: minutesToClock(clock) };
}

function mapsRoute(points) {
    if (!points.length) return null;
    const fmt = p => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
    const params = new URLSearchParams({
        api: "1",
        origin: fmt(points[0]),
        destination: fmt(points[points.length - 1]),
        travelmode: "driving"
    });
    const middle = points.slice(1, -1).slice(0, 9);
    if (middle.length) params.set("waypoints", middle.map(fmt).join("|"));
    return `https://www.google.com/maps/dir/?${params}`;
}

function stopToJson(item, activities) {
    const s = item.stop;
    const a = s.attraction || {};
    const info = s.info && s.info.found ? s.info : null;
    const photo = s.info && s.info.image ? s.info.image : null;
    return {
        type: "visit",
        start: item.start,
        end: item.end,
        visit_minutes: item.duration,
        travel_km: item.leg.km,
        travel_minutes: item.leg.minutes,
        name: s.name,
        category: CATEGORY_LABEL[s.category] || "Attraction",
        description: info ? info.short : null,
        description_source: info ? info.source : null,
        description_url: info ? info.url : null,
        image: photo ? photo.url : (info ? info.thumbnail || null : null),
        image_credit: photo && photo.source === "Wikimedia Commons"
            ? [photo.artist, photo.license].filter(Boolean).join(" · ") || "Wikimedia Commons"
            : null,
        image_source_url: photo ? photo.pageUrl || null : null,
        matched_activities: s.matches || [],
        latitude: s.lat,
        longitude: s.lon,
        distance_from_centre_km: Math.round(s.distanceKm * 10) / 10,
        opening_hours: s.openingHours,
        fee: s.fee,
        source: s.attraction ? "OpenStreetMap" : "Wikipedia",
        source_url: s.sourceUrl,
        attraction_id: a.attraction_id || null
    };
}

// ---------- main ----------

async function planTrip({ destination, days, activities = [], budget = "Not specified", pace = "balanced" }) {
    const paceRules = PACE[pace] || PACE.balanced;
    const notes = [];
    let usedInternet = true;

    const info = await withTimeout(getDestinationInfo(destination).catch(() => ({ found: false })), 9000, { found: false });

    let center = destinationCoordinates(destination);
    if (!center && info.found && Number.isFinite(info.lat)) center = { lat: info.lat, lon: info.lon };
    if (!center) {
        const local = getAttractionsFor(destination.destination_id);
        const lats = local.map(a => Number(a.latitude)).filter(Number.isFinite);
        const lons = local.map(a => Number(a.longitude)).filter(Number.isFinite);
        if (lats.length) center = { lat: median(lats), lon: median(lons) };
    }
    if (!center) {
        const error = new Error(`We could not find where ${destination.name} is, either in the dataset or online, so a route cannot be planned yet.`);
        error.status = 422;
        throw error;
    }

    let candidates = osmCandidates(destination, center).map(c => scoreCandidate(c, activities));

    let online = [];
    try {
        online = await withTimeout(onlineCandidates(center), 15000, []);
    } catch (error) {
        usedInternet = false;
        notes.push("Could not reach Wikipedia, so this plan uses only the offline dataset.");
    }

    // Fetch descriptions for the strongest offline candidates that link to Wikipedia/Wikidata.
    const topOffline = [...candidates].sort((a, b) => b.score - a.score).slice(0, 80);
    try {
        const infos = await withTimeout(
            getAttractionInfos(topOffline.filter(c => c.hasWiki || c.attraction.description).map(c => c.attraction)),
            15000, new Map());
        for (const c of topOffline) {
            const found = infos.get(c.attraction.attraction_id);
            if (found && found.found) c.info = found;
        }
    } catch (error) {
        usedInternet = false;
    }

    candidates = mergeCandidates(candidates, online).map(c => scoreCandidate(c, activities));

    if (!candidates.length) {
        const error = new Error(`We couldn't find enough named places around ${destination.name}, offline or online, to plan a trip.`);
        error.status = 404;
        throw error;
    }

    const wanted = days * (paceRules.stops + 1);
    const chosen = selectStops(candidates, wanted);

    // Look up real descriptions and photos for the chosen dataset places
    // (matched by name and location on Wikipedia / Wikimedia Commons).
    if (usedInternet) {
        const lookups = chosen
            .filter(c => !(c.info && (c.info.thumbnail || c.info.image)))
            .map(c => {
                if (c.attraction) {
                    return getAttractionInfo(c.attraction)
                        .then(found => {
                            if (found && found.found) c.info = found;
                            else if (found && found.image) c.info = { ...(c.info || {}), image: found.image };
                        })
                        .catch(() => {});
                }
                // Landmark found on Wikipedia without a lead photo -> look for one on Commons.
                return getPlacePhoto(c.name, c.lat, c.lon, destination)
                    .then(photo => { if (photo) c.info = { ...(c.info || {}), image: photo }; });
            });
        await withTimeout(Promise.all(lookups), 12000, null);
    }
    const groups = splitIntoDays(chosen, days, center);

    const plan = [];
    const leftovers = [];
    for (let d = 0; d < days; d++) {
        const group = groups[d] || [];
        if (!group.length) {
            plan.push({ day: d + 1, title: `Day ${d + 1}: free day`, items: [], route_url: null,
                message: "Not enough distinct places were found for another full day. Use it to revisit a favourite or rest." });
            continue;
        }
        const ordered = nearestNeighbourOrder(group, center);
        const kept = ordered.slice(0, paceRules.stops);
        leftovers.push(...ordered.slice(paceRules.stops));
        const day = scheduleDay(kept, center, paceRules);
        leftovers.push(...day.extra);

        const visits = day.items.filter(i => i.type === "visit");
        const areaName = visits[0] ? visits[0].stop.name : destination.name;
        plan.push({
            day: d + 1,
            title: `Day ${d + 1}: around ${areaName}`,
            starts: "9:00 AM",
            finishes: day.finish,
            total_travel_km: Math.round(visits.reduce((t, v) => t + v.leg.km, 0) * 10) / 10,
            route_url: mapsRoute(visits.map(v => v.stop)),
            items: day.items.map(item => item.type === "visit" ? stopToJson(item, activities) : item)
        });
    }

    const firstVisit = plan.flatMap(d => d.items).find(i => i.type === "visit");
    const anchor = firstVisit ? { lat: firstVisit.latitude, lon: firstVisit.longitude } : center;
    const stays = getAccommodationsFor(destination.destination_id)
        .filter(s => s.name && Number.isFinite(Number(s.latitude)))
        .map(s => ({
            name: s.name,
            type: String(s.accommodation_type || "stay").replace(/_/g, " "),
            distance_km: Math.round(haversineKm(anchor, { lat: Number(s.latitude), lon: Number(s.longitude) }) * 10) / 10,
            source_url: s.source_url || null
        }))
        .sort((a, b) => a.distance_km - b.distance_km)
        .slice(0, 3);

    const visitCount = plan.reduce((t, d) => t + d.items.filter(i => i.type === "visit").length, 0);
    const fromWikipedia = plan.flatMap(d => d.items).filter(i => i.type === "visit" && i.source === "Wikipedia").length;

    notes.push("Times and travel are estimates: straight-line distance × 1.35 at about 22 km/h. Check the Google Maps route for real travel times.");
    notes.push("Opening hours are shown only where OpenStreetMap records them. Confirm timings and entry fees before you go.");
    if (budget && budget !== "Not specified") {
        notes.push(`Budget (${budget}) is noted, but entry fees and costs are not available for most places, so it does not change the plan yet.`);
    }

    return {
        success: true,
        destination: {
            id: destination.destination_id,
            name: destination.name,
            state: destination.state,
            description: info.found ? info.extract : destination.why_popular || null,
            description_source: info.found ? "Wikipedia" : "TripWise dataset",
            description_url: info.found ? info.url : null,
            image: info.found ? info.thumbnail : null
        },
        days,
        pace,
        budget,
        preferred_activities: activities,
        total_candidates: candidates.length,
        total_attractions_planned: visitCount,
        places_found_online: fromWikipedia,
        used_internet: usedInternet,
        itinerary: plan,
        more_if_time_permits: leftovers.slice(0, 6).map(s => ({
            name: s.name,
            category: CATEGORY_LABEL[s.category] || "Attraction",
            description: s.info && s.info.found ? s.info.short : null,
            latitude: s.lat,
            longitude: s.lon
        })),
        stays,
        notes
    };
}

module.exports = { planTrip, firstSentences };
