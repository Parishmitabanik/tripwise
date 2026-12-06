// Fills place descriptions from the internet (via /api/info) into any element with
//   data-info-destination="<destination_id>"  or  data-info-attraction="<attraction_id>"
// Optional: data-info-length="long" for the full paragraph,
//           data-missing="text to show when nothing is found".
// Works for cards added later by JavaScript too, and loads only when a card scrolls into view.
(() => {
    const SELECTOR = "[data-info-destination],[data-info-attraction]";
    const requests = new Map();

    function getInfo(kind, id) {
        const key = `${kind}:${id}`;
        if (!requests.has(key)) {
            requests.set(key, fetch(`/api/info/${kind}/${encodeURIComponent(id)}`)
                .then(response => (response.ok ? response.json() : { found: false }))
                .catch(() => ({ found: false })));
        }
        return requests.get(key);
    }

    function safeUrl(value) {
        try {
            const url = new URL(value);
            return url.protocol === "https:" ? url.href : null;
        } catch {
            return null;
        }
    }

    async function fill(element) {
        if (element.dataset.infoState) return;
        element.dataset.infoState = "loading";
        element.classList.add("place-info", "place-info-loading");

        const kind = element.dataset.infoDestination !== undefined ? "destination" : "attraction";
        const id = element.dataset.infoDestination ?? element.dataset.infoAttraction;
        const info = await getInfo(kind, id);

        element.classList.remove("place-info-loading");

        if (!info || !info.found) {
            element.dataset.infoState = "missing";
            if (element.dataset.missing) element.textContent = element.dataset.missing;
            return;
        }

        const text = element.dataset.infoLength === "long" ? (info.extract || info.short) : (info.short || info.extract);
        const body = document.createElement("span");
        body.textContent = text;

        const parts = [body];
        const link = safeUrl(info.url);
        if (link) {
            const source = document.createElement("a");
            source.className = "place-info-source";
            source.href = link;
            source.target = "_blank";
            source.rel = "noopener noreferrer";
            source.textContent = `${info.source || "Source"} ↗`;
            parts.push(document.createTextNode(" "), source);
        }

        element.replaceChildren(...parts);
        element.dataset.infoState = "loaded";
    }

    const observer = "IntersectionObserver" in window
        ? new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    observer.unobserve(entry.target);
                    fill(entry.target);
                }
            });
        }, { rootMargin: "300px" })
        : null;

    function watch(element) {
        if (element.dataset.infoWatched) return;
        element.dataset.infoWatched = "1";
        if (observer) observer.observe(element);
        else fill(element);
    }

    function scan(node) {
        if (!node || node.nodeType !== 1) return;
        if (node.matches(SELECTOR)) watch(node);
        node.querySelectorAll(SELECTOR).forEach(watch);
    }

    new MutationObserver(mutations => {
        mutations.forEach(mutation => mutation.addedNodes.forEach(scan));
    }).observe(document.documentElement, { childList: true, subtree: true });

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => scan(document.body));
    } else {
        scan(document.body);
    }

    window.TripWiseInfo = { getInfo, fill };
})();
