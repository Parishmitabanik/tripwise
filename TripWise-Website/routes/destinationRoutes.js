
const express = require("express");
const { getDestinations, getAttractionsFor } = require("../services/dataStore");

const router = express.Router();

function asArray(value) {
    if (Array.isArray(value)) return value;

    if (typeof value === "string") {
        return value.split(",").map(item => item.trim()).filter(Boolean);
    }

    return [];
}

function getTypes(destination) {
    return asArray(destination.types);
}

function getActivities(destination) {
    return asArray(destination.activities);
}

function normalize(value) {
    return String(value || "").trim().toLowerCase();
}

// Compare two destinations using their types and activities.
function calculateSimilarity(first, second) {
    const firstTypes = new Set(getTypes(first).map(normalize));
    const secondTypes = new Set(getTypes(second).map(normalize));

    const firstActivities = new Set(getActivities(first).map(normalize));
    const secondActivities = new Set(getActivities(second).map(normalize));

    let score = 0;

    firstTypes.forEach(type => {
        if (type && secondTypes.has(type)) score += 2;
    });

    firstActivities.forEach(activity => {
        if (activity && secondActivities.has(activity)) score += 1;
    });

    return score;
}

// Get similar destinations from all Indian states.
function getSimilarDestinations(currentDestination, allDestinations) {
    return allDestinations
        .filter(destination =>
            String(destination.destination_id) !==
            String(currentDestination.destination_id)
        )
        .map(destination => ({
            destination,
            similarityScore: calculateSimilarity(
                currentDestination,
                destination
            )
        }))
        .filter(item => item.similarityScore > 0)
        .sort((a, b) =>
            b.similarityScore - a.similarityScore
        )
        .slice(0, 3)
        .map(item => item.destination);
}

// Explore destinations
router.get("/", (req, res) => {
    try {
        const allDestinations = getDestinations();

        const search = normalize(req.query.search);
        const selectedType = req.query.type || "";
        const selectedBudget = req.query.budget || "";

        const types = [
            ...new Set(allDestinations.flatMap(getTypes))
        ].filter(Boolean).sort();

        const matchingState = search
            ? [...new Set(
                allDestinations
                    .map(destination => normalize(destination.state))
                    .filter(Boolean)
            )].find(state => state === search)
            : null;

        const destinations = allDestinations.filter(destination => {
            const destinationState = normalize(destination.state);

            let matchesSearch;

            if (matchingState) {
                matchesSearch = destinationState === matchingState;
            } else {
                const searchableText = [
                    destination.name,
                    destination.state,
                    destination.region_type,
                    destination.why_popular,
                    ...getTypes(destination),
                    ...getActivities(destination)
                ].join(" ").toLowerCase();

                matchesSearch =
                    !search || searchableText.includes(search);
            }

            const matchesType =
                !selectedType ||
                getTypes(destination).includes(selectedType);

            const matchesBudget =
                !selectedBudget ||
                normalize(destination.price_level) ===
                normalize(selectedBudget);

            return matchesSearch && matchesType && matchesBudget;
        });

        res.render("destinations/index", {
            destinations,
            types,
            search,
            selectedType,
            selectedBudget
        });

    } catch (error) {
        console.error("Destination loading error:", error);
        res.status(500).send(
            "Unable to load destinations. Check your dataset paths."
        );
    }
});

// Individual destination details and similar destinations
router.get("/:id", (req, res) => {
    try {
        const destinations = getDestinations();

        const destination = destinations.find(item =>
            String(item.destination_id) === String(req.params.id)
        );

        if (!destination) {
            return res.status(404).send("Destination not found.");
        }

        const attractions = getAttractionsFor(destination.destination_id);

        const similarDestinations = getSimilarDestinations(
            destination,
            destinations
        );

        res.render("destinations/show", {
            destination,
            attractions,
            similarDestinations
        });

    } catch (error) {
        console.error("Destination details error:", error);
        res.status(500).send(
            "Unable to load destination details."
        );
    }
});

module.exports = router;
