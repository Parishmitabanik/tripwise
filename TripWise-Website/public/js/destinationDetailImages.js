
document.addEventListener("DOMContentLoaded", () => {

    function createPlaceholder(text = "IMAGE UNAVAILABLE") {
        const placeholder = document.createElement("div");
        placeholder.className = "attraction-image-placeholder";
        placeholder.textContent = text;
        return placeholder;
    }

    function parseArray(value) {
        try {
            const parsed = JSON.parse(value || "[]");
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    // Choose the most appropriate local image.
    function getLocalFallback(category = "", name = "") {
        const value = `${category} ${name}`
            .toLowerCase()
            .replace(/[_-]/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        // Check specific religious categories first.
        if (/mosque|masjid/.test(value)) return "mosque.jpg";
        if (/church|cathedral|chapel/.test(value)) return "church.jpg";
        if (/(monastery|gompa|buddhist)/.test(value)) return "monastery.jpg";
        if (/(temple|mandir|shrine)/.test(value)) return "temple.jpg";

        if (/waterfall|water fall/.test(value)) return "waterfall.jpg";
        if (/wildlife|sanctuary|national park|safari|zoo/.test(value)) return "wildlife.jpg";
        if (/forest|woodland/.test(value)) return "forest.jpg";
        if (/mountain|hill|peak|trek/.test(value)) return "mountain.jpg";
        if (/beach|coast|island/.test(value)) return "beach.jpg";
        if (/lake|reservoir/.test(value)) return "lake.jpg";
        if (/museum|gallery/.test(value)) return "museum.jpg";
        if (/historical|heritage|fort|palace|monument/.test(value)) return "historical.jpg";
        if (/viewpoint|watch tower|watchtower|observation/.test(value)) return "viewpoint.jpg";
        if (/garden|botanical/.test(value)) return "garden.jpg";

        return "default.jpg";
    }

    function getDestinationFallback(name, state, types, activities) {
        const categoryText = [
            name,
            state,
            ...types,
            ...activities
        ].join(" ");

        return getLocalFallback(categoryText, "");
    }

    function addAttribution(container, imageData) {
        if (imageData.sourceUrl) {
            const attribution = document.createElement("a");

            attribution.href = imageData.sourceUrl;
            attribution.target = "_blank";
            attribution.rel = "noopener noreferrer";
            attribution.className = "detail-image-attribution";

            const credit = [];

            if (imageData.artist) credit.push(imageData.artist);
            if (imageData.license) credit.push(imageData.license);

            attribution.textContent = credit.length
                ? `Photo: ${credit.join(" · ")}`
                : "Image source: Wikimedia Commons";

            container.appendChild(attribution);

        } else if (imageData.representative) {
            const label = document.createElement("span");
            label.className = "detail-image-attribution";
            label.textContent = "Representative image";
            container.appendChild(label);
        }
    }

    // Display an image and report whether it loaded successfully.
    function displayImage(container, imageData, altText) {
        return new Promise(resolve => {
            const image = document.createElement("img");

            image.className = "detail-loaded-image";
            image.alt = altText;
            image.loading = "lazy";

            image.onload = () => {
                addAttribution(container, imageData);
                resolve(true);
            };

            image.onerror = () => {
                console.warn("Image failed to load:", imageData.imageUrl);
                resolve(false);
            };

            container.replaceChildren(image);
            image.src = imageData.imageUrl;
        });
    }

    // Local fallback images never require an external API.
    async function displayLocalFallback(container, filename, altText) {
        console.log(`[TripWise] Local fallback selected: ${filename} for ${altText}`);

        const localImage = {
            found: true,
            imageUrl: `/images/fallbacks/${filename}?v=2`,
            representative: true
        };

        const displayed = await displayImage(
            container,
            localImage,
            `${altText} - representative image`
        );

        if (displayed) return;

        if (filename !== "default.jpg") {
            console.warn("Trying default fallback for:", altText);

            const defaultDisplayed = await displayImage(
                container,
                {
                    found: true,
                    imageUrl: "/images/fallbacks/default.jpg?v=2",
                    representative: true
                },
                `${altText} - representative image`
            );

            if (defaultDisplayed) return;
        }

        container.replaceChildren(createPlaceholder());
    }

    async function loadImage(container, endpoint, altText, options = {}) {
        const {
            fallbackFilename = "default.jpg",
            existingUrl = ""
        } = options;

        // First try an existing dataset image, if supplied.
        if (existingUrl) {
            const existingDisplayed = await displayImage(
                container,
                {
                    found: true,
                    imageUrl: existingUrl
                },
                altText
            );

            if (existingDisplayed) {
                console.log(`[TripWise] Dataset image loaded for ${altText}`);
                return;
            }
        }

        // Next try the server-side Wikimedia image.
        try {
            const response = await fetch(endpoint);

            if (!response.ok) {
                throw new Error(`Image API returned ${response.status}`);
            }

            const imageData = await response.json();

            if (imageData.found && imageData.imageUrl) {
                const displayed = await displayImage(
                    container,
                    imageData,
                    altText
                );

                if (displayed) {
                    console.log(`[TripWise] Wikimedia image loaded for ${altText}`);
                    return;
                }
            }

        } catch (error) {
            console.warn(
                `[TripWise] Wikimedia unavailable for ${altText}:`,
                error.message
            );
        }

        // Use local image if Wikimedia has no suitable result.
        await displayLocalFallback(
            container,
            fallbackFilename,
            altText
        );
    }

    // ---------------- DESTINATION IMAGES ----------------

    document.querySelectorAll("[data-destination-image-id]").forEach(container => {
        const id = container.dataset.destinationImageId;
        const name = container.dataset.destinationName || "Destination";
        const state = container.dataset.destinationState || "India";

        const types = parseArray(container.dataset.destinationTypes);
        const activities = parseArray(container.dataset.destinationActivities);

        const fallbackFilename = getDestinationFallback(
            name,
            state,
            types,
            activities
        );

        loadImage(
            container,
            `/api/images/destination/${encodeURIComponent(id)}`,
            `${name}, ${state}`,
            { fallbackFilename }
        );
    });

    // ---------------- SIMILAR DESTINATION IMAGES ----------------
    // "You might also like" cards: same photo lookup as the main image (local photo,
    // then Wikipedia, then a representative fallback), loaded when the cards come into view.

    function loadSimilarImage(container) {
        if (container.dataset.imageState) return;
        container.dataset.imageState = "loading";

        const id = container.dataset.similarDestinationId;
        const name = container.dataset.destinationName ||
            container.closest(".similar-destination-card")?.querySelector("h3")?.textContent?.trim() ||
            "Destination";
        const state = container.dataset.destinationState || "India";
        const fallbackFilename = getDestinationFallback(
            name,
            state,
            parseArray(container.dataset.destinationTypes),
            parseArray(container.dataset.destinationActivities)
        );

        loadImage(
            container,
            `/api/images/destination/${encodeURIComponent(id)}`,
            `${name}, ${state}`,
            { fallbackFilename }
        ).finally(() => {
            container.dataset.imageState = "done";
        });
    }

    const similarContainers = document.querySelectorAll("[data-similar-destination-id]");

    if ("IntersectionObserver" in window) {
        const similarObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    similarObserver.unobserve(entry.target);
                    loadSimilarImage(entry.target);
                }
            });
        }, { rootMargin: "400px 0px" });

        similarContainers.forEach(container => similarObserver.observe(container));
    } else {
        similarContainers.forEach(loadSimilarImage);
    }

    // ---------------- ATTRACTION IMAGES ----------------
    // Photos are looked up online (Wikipedia, then Wikimedia Commons), so they are
    // loaded only when a card scrolls into view instead of all 150+ at once.

    function loadAttractionImage(container) {
        if (container.dataset.imageState) return;
        container.dataset.imageState = "loading";

        const id = container.dataset.attractionImageId;
        const card = container.closest(".attraction-card");
        const headingName = card?.querySelector("h3")?.textContent?.trim() || "";
        const name = container.dataset.attractionName || headingName || "Attraction";
        const category = container.dataset.attractionCategory || "";

        loadImage(
            container,
            `/api/images/attraction/${encodeURIComponent(id)}`,
            name,
            {
                fallbackFilename: getLocalFallback(category, name),
                existingUrl: container.dataset.existingImage || ""
            }
        ).finally(() => {
            container.dataset.imageState = "done";
        });
    }

    const attractionRows = document.querySelectorAll(".attractions-row");

    attractionRows.forEach(row => {
        const containers = row.querySelectorAll("[data-attraction-image-id]");

        if (!("IntersectionObserver" in window)) {
            containers.forEach(loadAttractionImage);
            return;
        }

        // Watch the row itself so cards just off to the right start loading early.
        const observer = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    observer.unobserve(entry.target);
                    loadAttractionImage(entry.target);
                }
            });
        }, { root: row, rootMargin: "0px 400px 0px 0px" });

        containers.forEach(container => observer.observe(container));

        // Arrow buttons scroll by roughly two cards.
        const section = row.closest(".attractions-section");
        const arrows = section ? section.querySelectorAll(".attractions-arrow") : [];

        function updateArrows() {
            const max = row.scrollWidth - row.clientWidth - 2;
            arrows.forEach(button => {
                const direction = Number(button.dataset.scroll);
                button.disabled = direction < 0 ? row.scrollLeft <= 2 : row.scrollLeft >= max;
            });
        }

        arrows.forEach(button => {
            button.addEventListener("click", () => {
                const card = row.querySelector(".attraction-card");
                const step = card ? (card.getBoundingClientRect().width + 20) * 2 : row.clientWidth * 0.8;
                row.scrollBy({ left: Number(button.dataset.scroll) * step, behavior: "smooth" });
            });
        });

        row.addEventListener("scroll", updateArrows, { passive: true });
        window.addEventListener("resize", updateArrows);
        updateArrows();
    });

    // Attraction images outside a scrolling row (if any) load straight away.
    document.querySelectorAll("[data-attraction-image-id]").forEach(container => {
        if (!container.closest(".attractions-row")) loadAttractionImage(container);
    });

});
