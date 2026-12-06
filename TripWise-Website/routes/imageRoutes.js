
const express = require("express");
const fs = require("fs");
const path = require("path");

const { getDestination, getAttraction } = require("../services/dataStore");
const { getDestinationInfo, getAttractionInfo } = require("../services/placeInfoService");

const router = express.Router();

// Wait at most this long for Wikipedia before using a local fallback photo.
const ONLINE_IMAGE_TIMEOUT = 6000;
// Attraction photos may need a few lookups (Wikipedia, then Wikimedia Commons).
const ATTRACTION_IMAGE_TIMEOUT = 15000;

function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
        promise.catch(() => null),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), ms); })
    ]).finally(() => clearTimeout(timer));
}

function onlineImageResponse(info) {
    return {
        found: true,
        imageUrl: info.thumbnail,
        representative: false,
        sourceUrl: info.url || "",
        artist: "",
        license: "via Wikipedia"
    };
}

const FALLBACK_DIRECTORY = path.join(
    __dirname,
    "../public/images/fallbacks"
);

function getFallbackImage(filename) {
    const fullPath = path.join(FALLBACK_DIRECTORY, filename);

    if (!fs.existsSync(fullPath)) {
        console.warn(`Fallback image missing: ${filename}`);
        return "/images/fallbacks/default.jpg";
    }

    return `/images/fallbacks/${filename}`;
}

// Select a specific local photograph based on attraction name/category.
function getAttractionFallback(category, name = "") {
    const value = `${category || ""} ${name || ""}`
        .toLowerCase()
        .replace(/[_-]/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    // IMPORTANT: Check specific religious places BEFORE generic religious.
    if (/\b(mosque|masjid)\b/.test(value)) {
        return "mosque.jpg";
    }

    if (/\b(church|cathedral|chapel)\b/.test(value)) {
        return "church.jpg";
    }

    if (/\b(monastery|gompa|buddhist monastery)\b/.test(value)) {
        return "monastery.jpg";
    }

    if (/\b(temple|mandir|shrine)\b/.test(value)) {
        return "temple.jpg";
    }

    // Generic religious category only when the exact type is unknown.
    if (/\breligious\b/.test(value)) {
        return "religious.jpg";
    }

    if (/waterfall|water fall/.test(value)) {
        return "waterfall.jpg";
    }

    if (/wildlife|sanctuary|national park|safari|zoo/.test(value)) {
        return "wildlife.jpg";
    }

    if (/forest|woodland|nature reserve/.test(value)) {
        return "forest.jpg";
    }

    if (/mountain|hill|peak|trek/.test(value)) {
        return "mountain.jpg";
    }

    if (/beach|coast|island/.test(value)) {
        return "beach.jpg";
    }

    if (/lake|reservoir|waterbody/.test(value)) {
        return "lake.jpg";
    }

    if (/museum|gallery/.test(value)) {
        return "museum.jpg";
    }

    if (/historical|heritage|fort|palace|monument/.test(value)) {
        return "historical.jpg";
    }

    if (/viewpoint|watch tower|watchtower|observation|view point/.test(value)) {
        return "viewpoint.jpg";
    }

    if (/garden|botanical/.test(value)) {
        return "garden.jpg";
    }

    return "default.jpg";
}

function getDestinationFallback(destination) {
    const types = Array.isArray(destination.types)
        ? destination.types.join(" ")
        : String(destination.types || "");

    const activities = Array.isArray(destination.activities)
        ? destination.activities.join(" ")
        : String(destination.activities || "");

    return getAttractionFallback(
        `${destination.region_type || ""} ${types}`,
        activities
    );
}

function imageResponse(imageUrl, representative = true) {
    return {
        found: true,
        imageUrl,
        representative,
        sourceUrl: "",
        artist: "",
        license: ""
    };
}

// Destination photographs
router.get("/destination/:id", async (req, res) => {
    try {
        const destination = getDestination(req.params.id);

        if (!destination) {
            return res.status(404).json({
                found: false,
                error: "Destination not found"
            });
        }

        const localDestinationImage = path.join(
            __dirname,
            "../public/images/destinations",
            `${destination.destination_id}.jpg`
        );

        if (fs.existsSync(localDestinationImage)) {
            return res.json(imageResponse(
                `/images/destinations/${destination.destination_id}.jpg`,
                false
            ));
        }

        const info = await withTimeout(getDestinationInfo(destination), ONLINE_IMAGE_TIMEOUT);
        if (info && info.found && info.thumbnail) {
            return res.json(onlineImageResponse(info));
        }

        const filename = getDestinationFallback(destination);

        return res.json(imageResponse(
            getFallbackImage(filename),
            true
        ));

    } catch (error) {
        console.error("Destination image error:", error);

        return res.status(500).json({
            found: false,
            error: "Unable to retrieve destination image"
        });
    }
});

// Attraction photographs
router.get("/attraction/:id", async (req, res) => {
    try {
        const attraction = getAttraction(req.params.id);

        if (!attraction) {
            return res.status(404).json({
                found: false,
                error: "Attraction not found"
            });
        }

        const localAttractionImage = path.join(
            __dirname,
            "../public/images/attractions",
            `${attraction.attraction_id}.jpg`
        );

        if (fs.existsSync(localAttractionImage)) {
            return res.json(imageResponse(
                `/images/attractions/${attraction.attraction_id}.jpg`,
                false
            ));
        }

        // Real photo from Wikipedia or Wikimedia Commons, matched by name and location.
        const info = await withTimeout(getAttractionInfo(attraction), ATTRACTION_IMAGE_TIMEOUT);
        if (info && info.image && info.image.url) {
            return res.json({
                found: true,
                imageUrl: info.image.url,
                representative: false,
                sourceUrl: info.image.pageUrl || "",
                artist: info.image.artist || "",
                license: info.image.license || "",
                source: info.image.source || ""
            });
        }

        const filename = getAttractionFallback(
            `${attraction.category || ""} ${attraction.raw_category || ""}`,
            attraction.name
        );

        return res.json(imageResponse(
            getFallbackImage(filename),
            true
        ));

    } catch (error) {
        console.error("Attraction image error:", error);

        return res.status(500).json({
            found: false,
            error: "Unable to retrieve attraction image"
        });
    }
});

module.exports = router;
