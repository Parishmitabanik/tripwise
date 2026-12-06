const express = require("express");
const { getDestination, getAttraction } = require("../services/dataStore");
const { getDestinationInfo, getAttractionInfo } = require("../services/placeInfoService");

const router = express.Router();

// GET /api/info/destination/:id  -> description of a destination from Wikipedia
router.get("/destination/:id", async (req, res) => {
    try {
        const destination = getDestination(req.params.id);
        if (!destination) return res.status(404).json({ found: false, error: "Destination not found" });

        const info = await getDestinationInfo(destination);
        res.set("Cache-Control", "public, max-age=86400");
        return res.json(info);
    } catch (error) {
        console.error("[info] destination:", error.message);
        return res.status(502).json({ found: false, error: "Description service unavailable" });
    }
});

// GET /api/info/attraction/:id  -> description of an attraction (Wikipedia/Wikidata)
router.get("/attraction/:id", async (req, res) => {
    try {
        const attraction = getAttraction(req.params.id);
        if (!attraction) return res.status(404).json({ found: false, error: "Attraction not found" });

        const info = await getAttractionInfo(attraction);
        res.set("Cache-Control", "public, max-age=86400");
        return res.json(info);
    } catch (error) {
        console.error("[info] attraction:", error.message);
        return res.status(502).json({ found: false, error: "Description service unavailable" });
    }
});

module.exports = router;
