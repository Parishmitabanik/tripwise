document.addEventListener("DOMContentLoaded", async () => {
    const form = document.getElementById("recommendationForm");

    const stateSelect = document.getElementById("stateSelect");
    const typesContainer = document.getElementById("typesContainer");
    const activitiesContainer = document.getElementById("activitiesContainer");
    const budgetContainer = document.getElementById("budgetContainer");

    const message = document.getElementById("formMessage");
    const recommendButton = document.getElementById("recommendButton");

    const resultsSection = document.getElementById("resultsSection");
    const resultsContainer = document.getElementById("resultsContainer");
    const resultsDescription = document.getElementById("resultsDescription");

    const tryAgainButton = document.getElementById("tryAgainButton");

    function showMessage(text) {
        message.textContent = text;
    }

    function createOptions(container, values, groupName, inputType = "checkbox") {
        container.replaceChildren();

        values.forEach((value, index) => {
            const label = document.createElement("label");
            label.className = "preference-option";

            const input = document.createElement("input");
            input.type = inputType;
            input.name = groupName;
            input.value = value;

            if (inputType === "radio" && index === 0) {
                input.checked = true;
            }

            const span = document.createElement("span");
            span.textContent = value;

            label.append(input, span);
            container.appendChild(label);
        });
    }

    function createStateOptions(states) {
        stateSelect.replaceChildren();

        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Select a state";
        placeholder.selected = true;
        placeholder.disabled = true;

        stateSelect.appendChild(placeholder);

        states.forEach(state => {
            const option = document.createElement("option");
            option.value = state;
            option.textContent = state;

            stateSelect.appendChild(option);
        });
    }

    function selectedValues(groupName) {
        return Array.from(
            document.querySelectorAll(`input[name="${groupName}"]:checked`)
        ).map(input => input.value);
    }

    function addDetail(card, heading, values) {
        if (!Array.isArray(values) || values.length === 0) {
            return;
        }

        const section = document.createElement("div");
        section.className = "result-detail";

        const title = document.createElement("strong");
        title.textContent = heading;

        const tags = document.createElement("div");
        tags.className = "result-tags";

        values.forEach(value => {
            const tag = document.createElement("span");
            tag.textContent = value;
            tags.appendChild(tag);
        });

        section.append(title, tags);
        card.appendChild(section);
    }

    function createImageFallback() {
        const fallback = document.createElement("div");
        fallback.className = "result-image-placeholder";
        fallback.textContent = "Explore India";

        return fallback;
    }

    async function loadDestinationImage(destinationId, imageContainer, destinationName) {
        try {
            const response = await fetch(
                `/api/images/destination/${encodeURIComponent(destinationId)}`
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
            image.alt = `Photograph of ${destinationName}`;
            image.loading = "lazy";

            image.addEventListener("error", () => {
                imageContainer.replaceChildren(createImageFallback());
            });

            imageContainer.replaceChildren(image);

            // Wikimedia image attribution
            if (imageData.sourceUrl) {
                const attribution = document.createElement("a");

                attribution.className = "image-attribution";
                attribution.href = imageData.sourceUrl;
                attribution.target = "_blank";
                attribution.rel = "noopener noreferrer";

                const creditParts = [];

                if (imageData.artist) {
                    creditParts.push(imageData.artist);
                }

                if (imageData.license) {
                    creditParts.push(imageData.license);
                }

                attribution.textContent = creditParts.length
                    ? `Photo: ${creditParts.join(" · ")}`
                    : "Image source: Wikimedia Commons";

                imageContainer.appendChild(attribution);
            }

        } catch (error) {
            console.error(
                `Image loading failed for ${destinationName}:`,
                error
            );

            imageContainer.replaceChildren(createImageFallback());
        }
    }

    async function renderRecommendations(recommendations, recId = null) {
        resultsContainer.replaceChildren();

        if (!recommendations || recommendations.length === 0) {
            const emptyMessage = document.createElement("p");
            emptyMessage.textContent =
                "No matching destinations were found. Try changing your preferences.";

            resultsContainer.appendChild(emptyMessage);
            resultsSection.hidden = false;
            resultsSection.scrollIntoView({ behavior: "smooth" });

            return;
        }

        recommendations.forEach(destination => {
            const card = document.createElement("article");
            card.className = "result-card result-card-rich";

            // Image container
            const imageContainer = document.createElement("div");
            imageContainer.className = "result-image-container";
            imageContainer.appendChild(createImageFallback());

            // Destination information
            const content = document.createElement("div");
            content.className = "result-card-content";

            const name = document.createElement("h3");
            name.textContent = destination.destination;

            const state = document.createElement("p");
            state.className = "result-state";
            state.textContent = destination.state || "India";

            const score = document.createElement("span");
            score.className = "result-score";
            score.textContent =
                `Match score: ${Number(destination.score).toFixed(3)}`;

            // Live rating learned from clicks (filled by feedback.js)
            const rating = document.createElement("span");
            rating.className = "result-rating";
            rating.dataset.ratingDestination = destination.destination_id;

            content.append(name, state, score, rating);

            // Why the bandit picked this card
            if (Array.isArray(destination.why) && destination.why.length) {
                const why = document.createElement("p");
                why.className = "result-why";
                why.textContent = `Why: ${destination.why.join(" · ")}`;
                content.appendChild(why);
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

            const budget = document.createElement("p");
            budget.className = "result-budget";
            budget.textContent =
                `Price level: ${destination.price_level || "Not specified"}`;

            content.appendChild(budget);

            // Description from Wikipedia (filled by placeInfo.js)
            const about = document.createElement("p");
            about.className = "result-description";
            about.dataset.infoDestination = destination.destination_id;
            about.dataset.missing = "";
            about.textContent = "Fetching a description…";
            content.appendChild(about);

            // Build an itinerary for this destination
            const planLink = document.createElement("a");
            planLink.className = "explore-destination-link";
            planLink.href = `/itinerary?destination_id=${encodeURIComponent(destination.destination_id)}` +
                (recId ? `&rec=${encodeURIComponent(recId)}` : "");
            planLink.textContent = "Build itinerary →";
            content.appendChild(planLink);

            // Destination detail page
            const exploreLink = document.createElement("a");
            exploreLink.className = "explore-destination-link";

            // ?rec= tells the bandit which recommendation list this click came from.
            exploreLink.href =
                `/destinations/${encodeURIComponent(destination.destination_id)}` +
                (recId ? `?rec=${encodeURIComponent(recId)}` : "");

            exploreLink.textContent = "Explore Destination →";

            content.appendChild(exploreLink);

            card.append(imageContainer, content);
            resultsContainer.appendChild(card);

            // Load destination image
            loadDestinationImage(
                destination.destination_id,
                imageContainer,
                destination.destination
            );
        });

        resultsSection.hidden = false;
        resultsSection.scrollIntoView({ behavior: "smooth" });
    }

    // Load available preferences from Python API
    try {
        const response = await fetch("/api/preferences");

        if (!response.ok) {
            throw new Error("Could not load preference options.");
        }

        const preferences = await response.json();

        createStateOptions(preferences.states || []);

        createOptions(
            typesContainer,
            preferences.types || [],
            "types"
        );

        createOptions(
            activitiesContainer,
            preferences.activities || [],
            "activities"
        );

        createOptions(
            budgetContainer,
            preferences.budgets || [],
            "budget",
            "radio"
        );

        recommendButton.disabled = false;

    } catch (error) {
        console.error(error);

        stateSelect.innerHTML =
            '<option value="">Unable to load states</option>';

        showMessage(
            "Unable to load preferences. Please check that the recommendation service is running."
        );
    }

    // Submit user preferences
    form.addEventListener("submit", async event => {
        event.preventDefault();

        const state = stateSelect.value;
        const types = selectedValues("types");
        const activities = selectedValues("activities");
        const budget = selectedValues("budget")[0];

        const top_k = Number(
            document.getElementById("topK").value
        );

        if (!state) {
            showMessage("Please select an Indian state.");
            stateSelect.focus();
            return;
        }

        if (types.length === 0) {
            showMessage("Please select at least one destination type.");
            return;
        }

        if (activities.length === 0) {
            showMessage("Please select at least one activity.");
            return;
        }

        if (!budget) {
            showMessage("Please select your travel budget.");
            return;
        }

        showMessage("Finding destinations in " + state + "...");

        recommendButton.disabled = true;

        const buttonText = recommendButton.querySelector("span");
        buttonText.textContent = "Finding destinations...";

        try {
            const response = await fetch("/api/recommendations", {
                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({
                    state,
                    types,
                    activities,
                    budget,
                    top_k
                })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.message || "Recommendation request failed."
                );
            }

            await renderRecommendations(data.recommendations || [], data.rec_id || null);

            resultsDescription.textContent =
                `${data.recommendation_count} destinations recommended from ` +
                `${data.total_destinations_in_state} destinations in ${data.selected_state}.`;

            showMessage("");

        } catch (error) {
            console.error(error);

            showMessage(
                error.message || "Something went wrong. Please try again."
            );

        } finally {
            recommendButton.disabled = false;
            buttonText.textContent = "Find My Destinations";
        }
    });

    // Change preferences
    tryAgainButton.addEventListener("click", () => {
        resultsSection.hidden = true;

        document.querySelector(".recommendation-heading").scrollIntoView({
            behavior: "smooth"
        });
    });
});