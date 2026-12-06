
const express = require("express");
const { getDestinations, getDestination } = require("../services/dataStore");
const { planTrip } = require("../services/itineraryPlanner");

const router = express.Router();

// Display itinerary planner.
router.get("/", (req, res) => {
    try {
        const destinations = getDestinations();

        const requestedId = String(req.query.destination_id || "");

        const selectedDestination = requestedId
            ? destinations.find(
                d => String(d.destination_id) === requestedId
            ) || null
            : null;

        res.render("itinerary/index", {
            destinations,
            selectedDestination
        });

    } catch (error) {
        console.error("Error loading itinerary page:", error);
        res.status(500).send("Unable to load itinerary page.");
    }
});

// Generate itinerary (uses the offline dataset + live Wikipedia data).
router.post("/generate", async (req, res) => {
    try {
        const destinationId = String(req.body.destination_id || "");
        const numberOfDays = Number(req.body.days);
        const budget = String(req.body.budget || "Not specified");
        const pace = ["relaxed", "balanced", "packed"].includes(req.body.pace) ? req.body.pace : "balanced";

        const preferredActivities = (Array.isArray(req.body.activities)
            ? req.body.activities
            : req.body.activities ? [req.body.activities] : [])
            .map(String).slice(0, 15);

        if (!destinationId) {
            return res.status(400).json({ success: false, message: "Please select a destination." });
        }

        if (!Number.isInteger(numberOfDays) || numberOfDays < 1 || numberOfDays > 7) {
            return res.status(400).json({ success: false, message: "Trip duration must be between 1 and 7 days." });
        }

        const destination = getDestination(destinationId);

        if (!destination) {
            return res.status(404).json({ success: false, message: "Destination not found." });
        }

        const plan = await planTrip({
            destination,
            days: numberOfDays,
            activities: preferredActivities,
            budget,
            pace
        });

        res.json(plan);

    } catch (error) {
        console.error("Itinerary generation error:", error);

        res.status(error.status || 500).json({
            success: false,
            message: error.status ? error.message : "Unable to generate itinerary."
        });
    }
});

module.exports = router;
