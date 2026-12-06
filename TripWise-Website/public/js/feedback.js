// TripWise online learning: sends clicks to the bandit model and shows live ratings.
//
//   TripWiseFeedback.send("click", destinationId, { recId })   user opened / chose a destination
//
// Any element with data-rating-destination="<id>" is filled with the live rating
// ("★ 4.1 · 23 clicks"). Ratings for all such elements are fetched in one request.
(() => {
    const cache = new Map();          // id -> popularity object
    const waiting = new Map();        // id -> [elements]
    let timer = null;

    async function send(event, destinationId, { recId = null } = {}) {
        try {
            const response = await fetch("/api/events", {
                method: "POST",
                keepalive: true,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    event,
                    destination_id: Number(destinationId),
                    rec_id: recId || null
                })
            });
            if (!response.ok) return null;
            const data = await response.json();
            if (data && data.destination_id != null) {
                cache.set(String(data.destination_id), data);
                refresh(String(data.destination_id));
            }
            return data;
        } catch {
            return null;            // learning must never break the page
        }
    }

    function stars(rating) {
        return `★ ${Number(rating).toFixed(1)}`;
    }

    function label(pop) {
        const parts = [stars(pop.rating)];
        if (pop.clicks > 0) parts.push(`${pop.clicks} click${pop.clicks === 1 ? "" : "s"}`);
        else parts.push("new");
        return parts.join(" · ");
    }

    function paint(element, pop) {
        if (!pop) return;
        element.textContent = label(pop);
        element.classList.add("tw-rating");
        element.title =
            `TripWise rating learned from clicks: ${pop.clicks} clicks, ` +
            `shown ${pop.impressions} times in recommendations. ` +
            `Started at ${Number(pop.dataset_rating).toFixed(1)} from the dataset.`;
    }

    function refresh(id) {
        document.querySelectorAll(`[data-rating-destination="${CSS.escape(id)}"]`)
            .forEach(element => paint(element, cache.get(id)));
    }

    async function flush() {
        timer = null;
        const ids = [...waiting.keys()];
        if (!ids.length) return;
        const elements = new Map(waiting);
        waiting.clear();

        try {
            const response = await fetch(`/api/popularity?ids=${ids.map(encodeURIComponent).join(",")}`);
            const data = response.ok ? await response.json() : null;
            const found = (data && data.popularity) || {};
            for (const id of ids) {
                if (found[id]) cache.set(id, found[id]);
                (elements.get(id) || []).forEach(element => paint(element, found[id]));
            }
        } catch {
            // recommender offline: leave ratings blank
        }
    }

    function watch(element) {
        if (element.dataset.ratingWatched) return;
        element.dataset.ratingWatched = "1";
        const id = String(element.dataset.ratingDestination);
        if (cache.has(id)) return paint(element, cache.get(id));
        if (!waiting.has(id)) waiting.set(id, []);
        waiting.get(id).push(element);
        if (!timer) timer = setTimeout(flush, 30);
    }

    async function popularity(id) {
        const key = String(id);
        if (cache.has(key)) return cache.get(key);
        try {
            const response = await fetch(`/api/popularity?ids=${encodeURIComponent(key)}`);
            const data = response.ok ? await response.json() : null;
            const pop = data && data.popularity ? data.popularity[key] : null;
            if (pop) cache.set(key, pop);
            return pop;
        } catch {
            return null;
        }
    }

    function scan(node) {
        if (!node || node.nodeType !== 1) return;
        if (node.matches("[data-rating-destination]")) watch(node);
        node.querySelectorAll("[data-rating-destination]").forEach(watch);
    }

    new MutationObserver(mutations => {
        mutations.forEach(mutation => mutation.addedNodes.forEach(scan));
    }).observe(document.documentElement, { childList: true, subtree: true });

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => scan(document.body));
    } else {
        scan(document.body);
    }

    window.TripWiseFeedback = { send, popularity, label, stars };
})();
