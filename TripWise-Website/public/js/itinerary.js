
document.addEventListener("DOMContentLoaded", async () => {

    // =========================================
    // ELEMENTS
    // =========================================

    const discoveryPanel = document.getElementById("discoveryPanel");
    const discoveryForm = document.getElementById("discoveryForm");
    const stateSelect = document.getElementById("stateSelect");
    const activitiesContainer = document.getElementById("activitiesContainer");

    const discoveryMessage = document.getElementById("discoveryMessage");
    const findButton = document.getElementById("findDestinationsButton");

    const destinationResults = document.getElementById("destinationResults");
    const destinationCards = document.getElementById("destinationCards");
    const resultsDescription = document.getElementById("destinationResultsDescription");

    const buildPanel = document.getElementById("buildItineraryPanel");
    const selectedDestinationName = document.getElementById("selectedDestinationName");
    const selectedDestinationState = document.getElementById("selectedDestinationState");

    const generateButton = document.getElementById("generateButton");
    const itineraryMessage = document.getElementById("itineraryMessage");

    const itineraryResults = document.getElementById("itineraryResults");
    const daysContainer = document.getElementById("itineraryDays");

    // =========================================
    // PRESELECTED DESTINATION
    // =========================================

    let selectedDestination = null;

    // Id of the recommendation list the current destination came from (for the bandit).
    let currentRecId = new URLSearchParams(window.location.search).get("rec");

    const preselectedElement = document.getElementById(
        "preselectedDestination"
    );

    if (preselectedElement) {
        const destinationId = preselectedElement.dataset.destinationId;

        if (destinationId) {
            let activities = [];
            try {
                activities = JSON.parse(preselectedElement.dataset.destinationActivities || "[]");
            } catch {
                activities = [];
            }

            selectedDestination = {
                destination_id: destinationId,
                destination: preselectedElement.dataset.destinationName,
                state: preselectedElement.dataset.destinationState,
                activities
            };
        }
    }

    // =========================================
    // HELPER FUNCTIONS
    // =========================================

    function showMessage(element, text) {
        element.textContent = text || "";
    }

    function getSelectedActivities() {
        return Array.from(
            document.querySelectorAll(
                '#activitiesContainer input[name="activities"]:checked'
            )
        ).map(input => input.value);
    }

    function getBuildActivities() {
        return Array.from(
            document.querySelectorAll('#buildActivities input:checked')
        ).map(input => input.value);
    }

    // Show the chosen destination, its online description and interest options.
    function openBuilder(destination) {
        selectedDestination = destination;

        selectedDestinationName.textContent =
            destination.destination || "Selected destination";
        selectedDestinationState.textContent = destination.state || "India";

        const about = document.getElementById("selectedDestinationAbout");
        const description = document.createElement("p");
        description.dataset.infoDestination = destination.destination_id;
        description.dataset.infoLength = "long";
        description.dataset.missing = "";
        description.textContent = "Fetching a description…";
        about.replaceChildren(description);

        const chosenBefore = getSelectedActivities();
        const options = [...new Set([
            ...(destination.activities || []),
            ...chosenBefore
        ])].filter(Boolean);

        const container = document.getElementById("buildActivities");
        container.replaceChildren();

        options.forEach(activity => {
            const label = document.createElement("label");
            label.className = "activity-option";

            const input = document.createElement("input");
            input.type = "checkbox";
            input.value = activity;
            input.checked = chosenBefore.includes(activity);

            const span = document.createElement("span");
            span.textContent = activity;

            label.append(input, span);
            container.appendChild(label);
        });

        if (options.length === 0) {
            addText(container, "p", "field-note", "No activity list for this destination; the planner will pick its best-known sights.");
        }

        discoveryPanel.hidden = true;
        buildPanel.hidden = false;
        itineraryResults.hidden = true;
        showMessage(itineraryMessage, "");

        buildPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function addText(parent, tag, className, value) {
        const element = document.createElement(tag);

        if (className) {
            element.className = className;
        }

        element.textContent = value ?? "";
        parent.appendChild(element);

        return element;
    }

    function createImageFallback() {
        const fallback = document.createElement("div");
        fallback.className = "result-image-placeholder";
        fallback.textContent = "Explore India";

        return fallback;
    }

    function addDetail(card, heading, values) {
        if (!Array.isArray(values) || values.length === 0) {
            return;
        }

        const section = document.createElement("div");
        section.className = "result-detail";

        addText(section, "strong", "", heading);

        const tags = document.createElement("div");
        tags.className = "result-tags";

        values.forEach(value => {
            addText(tags, "span", "", value);
        });

        section.appendChild(tags);
        card.appendChild(section);
    }

    // =========================================
    // LOAD STATES AND ACTIVITIES
    // =========================================

    function createStateOptions(states) {
        stateSelect.replaceChildren();

        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Select a state";
        placeholder.disabled = true;
        placeholder.selected = true;

        stateSelect.appendChild(placeholder);

        states.forEach(state => {
            const option = document.createElement("option");
            option.value = state;
            option.textContent = state;

            stateSelect.appendChild(option);
        });
    }

    function createActivityOptions(activities) {
        activitiesContainer.replaceChildren();

        activities.forEach(activity => {
            const label = document.createElement("label");
            label.className = "activity-option";

            const input = document.createElement("input");
            input.type = "checkbox";
            input.name = "activities";
            input.value = activity;

            const span = document.createElement("span");
            span.textContent = activity;

            label.append(input, span);
            activitiesContainer.appendChild(label);
        });

        if (activities.length === 0) {
            addText(
                activitiesContainer,
                "p",
                "",
                "No activities are currently available."
            );
        }
    }

    try {
        const response = await fetch("/api/preferences");

        if (!response.ok) {
            throw new Error("Could not load preferences.");
        }

        const preferences = await response.json();

        createStateOptions(preferences.states || []);
        createActivityOptions(preferences.activities || []);

        findButton.disabled = false;

    } catch (error) {
        console.error("Preference loading error:", error);

        stateSelect.replaceChildren();

        addText(
            stateSelect,
            "option",
            "",
            "Unable to load states"
        );

        showMessage(
            discoveryMessage,
            "Unable to load preferences. Please check that the recommendation service is running."
        );
    }

    // =========================================
    // OPEN BUILDER IF DESTINATION WAS PRESELECTED
    // =========================================

    if (selectedDestination) {
        destinationResults.hidden = true;
        openBuilder(selectedDestination);
    }

    // =========================================
    // LOAD DESTINATION IMAGES
    // =========================================

    async function loadDestinationImage(destination, imageContainer) {
        try {
            const response = await fetch(
                `/api/images/destination/${encodeURIComponent(destination.destination_id)}`
            );

            if (!response.ok) {
                throw new Error("Image unavailable");
            }

            const imageData = await response.json();

            if (!imageData.found || !imageData.imageUrl) {
                imageContainer.replaceChildren(createImageFallback());
                return;
            }

            const image = document.createElement("img");

            image.className = "result-image";
            image.src = imageData.imageUrl;
            image.alt = `Photograph of ${destination.destination}`;
            image.loading = "lazy";

            image.addEventListener("error", () => {
                imageContainer.replaceChildren(createImageFallback());
            });

            imageContainer.replaceChildren(image);

            if (imageData.sourceUrl) {
                const attribution = document.createElement("a");

                attribution.className = "image-attribution";
                attribution.href = imageData.sourceUrl;
                attribution.target = "_blank";
                attribution.rel = "noopener noreferrer";

                const credit = [];

                if (imageData.artist) credit.push(imageData.artist);
                if (imageData.license) credit.push(imageData.license);

                attribution.textContent = credit.length
                    ? `Photo: ${credit.join(" · ")}`
                    : "Image source: Wikimedia Commons";

                imageContainer.appendChild(attribution);
            }

        } catch (error) {
            console.error(
                `Image loading failed for ${destination.destination}:`,
                error
            );

            imageContainer.replaceChildren(createImageFallback());
        }
    }

    // =========================================
    // RENDER DESTINATION CARDS
    // =========================================

    function renderDestinationCards(recommendations, recId = null) {
        destinationCards.replaceChildren();

        if (!recommendations || recommendations.length === 0) {
            addText(
                destinationCards,
                "p",
                "empty-day",
                "No matching destinations were found. Try different activities or another state."
            );

            destinationResults.hidden = false;
            return;
        }

        recommendations.forEach(destination => {

            const card = document.createElement("article");
            card.className = "result-card result-card-rich";

            // Image
            const imageContainer = document.createElement("div");
            imageContainer.className = "result-image-container";
            imageContainer.appendChild(createImageFallback());

            // Content
            const content = document.createElement("div");
            content.className = "result-card-content";

            addText(
                content,
                "h3",
                "",
                destination.destination || "Unknown destination"
            );

            addText(
                content,
                "p",
                "result-state",
                destination.state || "India"
            );

            const score = Number(destination.score);

            addText(
                content,
                "span",
                "result-score",
                `Match score: ${Number.isFinite(score) ? score.toFixed(3) : "N/A"}`
            );

            // Live rating learned from clicks (filled by feedback.js)
            const rating = document.createElement("span");
            rating.className = "result-rating";
            rating.dataset.ratingDestination = destination.destination_id;
            content.appendChild(rating);

            if (Array.isArray(destination.why) && destination.why.length) {
                addText(content, "p", "result-why", `Why: ${destination.why.join(" · ")}`);
            }

            addDetail(
                content,
                "Destination types matched",
                destination.matched_types
            );

            addDetail(
                content,
                "Activities matched",
                destination.matched_activities
            );

            addText(
                content,
                "p",
                "result-budget",
                `Price level: ${destination.price_level || "Not specified"}`
            );

            // Description from Wikipedia (filled by placeInfo.js)
            const about = document.createElement("p");
            about.className = "result-description";
            about.dataset.infoDestination = destination.destination_id;
            about.dataset.missing = "";
            about.textContent = "Fetching a description…";
            content.appendChild(about);

            // Plan a trip to this destination
            const planButton = document.createElement("button");
            planButton.type = "button";
            planButton.className = "plan-here-button";
            planButton.textContent = "Plan a trip here →";
            planButton.addEventListener("click", () => {
                // Choosing a destination is a click (reward) for the bandit.
                currentRecId = recId;
                window.TripWiseFeedback?.send("click", destination.destination_id, { recId });
                openBuilder({
                    destination_id: destination.destination_id,
                    destination: destination.destination,
                    state: destination.state,
                    activities: [
                        ...(destination.activities || []),
                        ...(destination.matched_activities || [])
                    ]
                });
            });
            content.appendChild(planButton);

            // Explore destination detail page
            const exploreLink = document.createElement("a");

            exploreLink.className = "explore-destination-link";
            exploreLink.textContent = "Explore Destination →";

            exploreLink.href =
                `/destinations/${encodeURIComponent(destination.destination_id)}` +
                (recId ? `?rec=${encodeURIComponent(recId)}` : "");

            content.appendChild(exploreLink);

            card.append(imageContainer, content);
            destinationCards.appendChild(card);

            loadDestinationImage(destination, imageContainer);
        });

        destinationResults.hidden = false;
    }

    // =========================================
    // STAGE 1: FIND DESTINATIONS
    // =========================================

    discoveryForm.addEventListener("submit", async event => {
        event.preventDefault();

        const state = stateSelect.value;
        const activities = getSelectedActivities();

        if (!state) {
            showMessage(discoveryMessage, "Please select a state.");
            return;
        }

        if (activities.length === 0) {
            showMessage(
                discoveryMessage,
                "Please select at least one preferred activity."
            );
            return;
        }

        showMessage(
            discoveryMessage,
            `Finding destinations in ${state}...`
        );

        findButton.disabled = true;
        findButton.textContent = "Finding destinations...";

        destinationResults.hidden = true;
        buildPanel.hidden = true;
        itineraryResults.hidden = true;

        selectedDestination = null;

        try {
            const response = await fetch("/api/recommendations", {
                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({
                    state,
                    types: [],
                    activities,
                    budget: "Mid-range",
                    top_k: 5
                })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.message ||
                    data.detail ||
                    "Unable to find destinations."
                );
            }

            renderDestinationCards(data.recommendations || [], data.rec_id || null);

            resultsDescription.textContent =
                `${data.recommendation_count} destinations recommended from ` +
                `${data.total_destinations_in_state} destinations in ${data.selected_state}.`;

            showMessage(discoveryMessage, "");

            destinationResults.scrollIntoView({
                behavior: "smooth",
                block: "start"
            });

        } catch (error) {
            console.error("Destination recommendation error:", error);

            showMessage(
                discoveryMessage,
                error.message || "Something went wrong. Please try again."
            );

        } finally {
            findButton.disabled = false;
            findButton.textContent = "Find My Destinations →";
        }
    });

    // =========================================
    // RENDER GENERATED ITINERARY
    // =========================================

    function safeHttpsUrl(value) {
        try {
            const url = new URL(value);
            return url.protocol === "https:" ? url.href : null;
        } catch {
            return null;
        }
    }

    function addLink(parent, href, text) {
        const url = safeHttpsUrl(href);
        if (!url) return null;
        const link = document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = text;
        parent.appendChild(link);
        return link;
    }

    function mapLink(latitude, longitude) {
        const lat = Number(latitude), lon = Number(longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        return `https://www.google.com/maps?q=${lat},${lon}`;
    }

    function renderVisit(dayCard, item, index) {
        const place = document.createElement("div");
        place.className = "itinerary-place";

        const time = document.createElement("div");
        time.className = "place-time";
        addText(time, "strong", "", item.start);
        addText(time, "span", "", item.end);
        place.appendChild(time);

        const information = document.createElement("div");
        information.className = "place-information";

        if (item.travel_km != null) {
            addText(information, "p", "place-travel",
                `${index === 0 ? "From the town centre" : "Travel"}: about ${item.travel_km} km · ${item.travel_minutes} min`);
        }

        addText(information, "h4", "", item.name || "Unnamed place");
        addText(information, "p", "place-category",
            `${item.category || "Attraction"} · about ${item.visit_minutes} min here`);

        if (item.image && safeHttpsUrl(item.image)) {
            const image = document.createElement("img");
            image.className = "place-image";
            image.src = item.image;
            image.alt = item.name || "";
            image.loading = "lazy";
            let credit = null;
            image.addEventListener("error", () => { image.remove(); credit?.remove(); });
            information.appendChild(image);

            // Wikimedia Commons photos need the photographer and licence shown.
            if (item.image_credit) {
                const link = safeHttpsUrl(item.image_source_url);
                credit = document.createElement(link ? "a" : "p");
                credit.className = "place-image-credit";
                credit.textContent = `Photo: ${item.image_credit}`;
                if (link) {
                    credit.href = link;
                    credit.target = "_blank";
                    credit.rel = "noopener noreferrer";
                }
                information.appendChild(credit);
            }
        }

        if (item.description) {
            addText(information, "p", "place-description", item.description);
        }

        if (Array.isArray(item.matched_activities) && item.matched_activities.length) {
            addText(information, "p", "place-match", `Good for: ${item.matched_activities.join(", ")}`);
        }

        if (item.opening_hours) {
            addText(information, "p", "place-fee", `Opening hours (OpenStreetMap): ${item.opening_hours}`);
        }

        if (item.fee) {
            addText(information, "p", "place-fee", `Recorded fee: ${item.fee}`);
        }

        const links = document.createElement("div");
        links.className = "place-links";
        addLink(links, mapLink(item.latitude, item.longitude), "View on map ↗");
        if (item.description_url) addLink(links, item.description_url, `${item.description_source || "Read more"} ↗`);
        if (item.source_url && item.source_url !== item.description_url) addLink(links, item.source_url, "Source ↗");

        information.appendChild(links);
        place.appendChild(information);
        dayCard.appendChild(place);
    }

    function renderItinerary(data) {
        daysContainer.replaceChildren();

        const destination = data.destination || {};

        document.getElementById("generatedDestination").textContent =
            `${destination.name || "Your destination"}, ${destination.state || "India"}`;

        const summaryParts = [
            `${data.days} ${data.days === 1 ? "day" : "days"}`,
            `${data.total_attractions_planned ?? 0} places planned`,
            `${data.pace || "balanced"} pace`
        ];
        if (data.places_found_online) {
            summaryParts.push(`${data.places_found_online} found online`);
        }
        document.getElementById("generatedSummary").textContent = summaryParts.join(" · ");

        // Destination overview from the internet
        if (destination.description) {
            const overview = document.createElement("article");
            overview.className = "itinerary-overview";

            if (destination.image && safeHttpsUrl(destination.image)) {
                const image = document.createElement("img");
                image.src = destination.image;
                image.alt = destination.name || "";
                image.addEventListener("error", () => image.remove());
                overview.appendChild(image);
            }

            const text = document.createElement("div");
            addText(text, "h3", "", `About ${destination.name}`);
            addText(text, "p", "", destination.description);
            if (destination.description_url) {
                addLink(text, destination.description_url, `${destination.description_source} ↗`);
            }
            overview.appendChild(text);
            daysContainer.appendChild(overview);
        }

        const itinerary = Array.isArray(data.itinerary) ? data.itinerary : [];

        itinerary.forEach(day => {
            const items = Array.isArray(day.items) ? day.items : [];
            const visits = items.filter(item => item.type === "visit");

            const dayCard = document.createElement("article");
            dayCard.className = "itinerary-day-card";

            const heading = document.createElement("div");
            heading.className = "itinerary-day-heading";

            addText(heading, "span", "day-number", `DAY ${day.day}`);
            addText(heading, "h3", "", day.title || `${visits.length} places planned`);

            if (visits.length) {
                addText(heading, "p", "day-meta",
                    `${visits.length} places · ${day.starts} to ${day.finishes} · about ${day.total_travel_km} km of travel`);
            }

            if (day.route_url) {
                const route = addLink(heading, day.route_url, "Open this day's route in Google Maps ↗");
                if (route) route.className = "day-route-link";
            }

            dayCard.appendChild(heading);

            if (items.length === 0) {
                addText(dayCard, "p", "empty-day", day.message ||
                    "Insufficient attraction information is available to prepare a reliable plan for this day.");
            }

            let visitIndex = 0;
            items.forEach(item => {
                if (item.type === "break") {
                    addText(dayCard, "p", "itinerary-break", `${item.start} to ${item.end} · ${item.label}`);
                } else {
                    renderVisit(dayCard, item, visitIndex++);
                }
            });

            daysContainer.appendChild(dayCard);
        });

        if (itinerary.length === 0) {
            addText(daysContainer, "p", "empty-day", "No day-wise information could be generated.");
        }

        // Extra places
        if (Array.isArray(data.more_if_time_permits) && data.more_if_time_permits.length) {
            const extra = document.createElement("article");
            extra.className = "itinerary-extra";
            addText(extra, "h3", "", "If you have more time");
            const list = document.createElement("ul");
            data.more_if_time_permits.forEach(place => {
                const li = document.createElement("li");
                addText(li, "strong", "", place.name);
                addText(li, "span", "", ` · ${place.category}${place.description ? ` · ${place.description}` : ""} `);
                addLink(li, mapLink(place.latitude, place.longitude), "map ↗");
                list.appendChild(li);
            });
            extra.appendChild(list);
            daysContainer.appendChild(extra);
        }

        // Nearby stays
        if (Array.isArray(data.stays) && data.stays.length) {
            const stays = document.createElement("article");
            stays.className = "itinerary-extra";
            addText(stays, "h3", "", "Places to stay near day 1");
            const list = document.createElement("ul");
            data.stays.forEach(stay => {
                const li = document.createElement("li");
                addText(li, "strong", "", stay.name);
                addText(li, "span", "", ` · ${stay.type} · ${stay.distance_km} km away `);
                addLink(li, stay.source_url, "OpenStreetMap ↗");
                list.appendChild(li);
            });
            stays.appendChild(list);
            addText(stays, "p", "field-note", "Mapped on OpenStreetMap; not verified or bookable listings.");
            daysContainer.appendChild(stays);
        }

        document.getElementById("itineraryDisclaimer").textContent =
            (Array.isArray(data.notes) ? data.notes : []).join(" ") ||
            "This is a suggested plan. Check timings before travelling.";

        itineraryResults.hidden = false;

        itineraryResults.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    }

    // =========================================
    // STAGE 2: BUILD ITINERARY
    // =========================================

    generateButton.addEventListener("click", async () => {

        if (!selectedDestination) {
            showMessage(
                itineraryMessage,
                "Please select a destination first."
            );
            return;
        }

        const requestData = {
            destination_id: selectedDestination.destination_id,
            days: Number(document.getElementById("days").value),
            budget: document.getElementById("budget").value,
            pace: document.getElementById("pace").value,
            activities: getBuildActivities()
        };

        showMessage(
            itineraryMessage,
            "Building your itinerary: finding places online and planning routes. This can take up to 20 seconds the first time..."
        );

        generateButton.disabled = true;
        generateButton.textContent = "Building your itinerary...";

        itineraryResults.hidden = true;

        try {
            const response = await fetch("/api/itinerary/generate", {
                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify(requestData)
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.message ||
                    data.detail ||
                    "Unable to generate itinerary."
                );
            }

            renderItinerary(data);

            showMessage(itineraryMessage, "");

        } catch (error) {
            console.error("Itinerary generation error:", error);

            showMessage(
                itineraryMessage,
                error.message || "Unable to generate itinerary."
            );

        } finally {
            generateButton.disabled = false;
            generateButton.textContent = "Build My Itinerary →";
        }
    });

    // =========================================
    // CHANGE SELECTED DESTINATION
    // =========================================

    document.getElementById("changeDestinationButton")
        .addEventListener("click", () => {

            buildPanel.hidden = true;
            itineraryResults.hidden = true;
            destinationResults.hidden = true;

            selectedDestination = null;

            discoveryPanel.hidden = false;

            discoveryPanel.scrollIntoView({
                behavior: "smooth",
                block: "start"
            });
        });

    // =========================================
    // START ANOTHER TRIP
    // =========================================

    document.getElementById("planAgainButton")
        .addEventListener("click", () => {

            selectedDestination = null;

            discoveryForm.reset();

            discoveryPanel.hidden = false;
            destinationResults.hidden = true;
            buildPanel.hidden = true;
            itineraryResults.hidden = true;

            showMessage(discoveryMessage, "");
            showMessage(itineraryMessage, "");

            document.querySelector(".itinerary-intro").scrollIntoView({
                behavior: "smooth"
            });
        });

});
