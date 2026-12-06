// "Picked for you" row (Home and Destinations pages).
// The bandit ranks all destinations for this visitor using only their click history and
// live popularity, so the row changes as they open places. Clicking a card is a reward:
// the link carries ?rec=<list id>, and the destination page reports the click.
document.addEventListener("DOMContentLoaded", () => {
    const section = document.getElementById("forYou");
    const row = document.getElementById("forYouRow");
    const note = document.getElementById("forYouNote");
    const refresh = document.getElementById("forYouRefresh");
    if (!section || !row) return;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    async function loadPhoto(container, destinationId, name) {
        try {
            const response = await fetch(`/api/images/destination/${encodeURIComponent(destinationId)}`);
            const image = response.ok ? await response.json() : null;
            if (!image || !image.found || !image.imageUrl) return;
            const img = document.createElement("img");
            img.src = image.imageUrl;
            img.alt = name;
            img.loading = "lazy";
            img.addEventListener("error", () => img.remove());
            container.prepend(img);
        } catch {
            // keep the plain placeholder
        }
    }

    function card(item, recId) {
        const link = el("a", "for-you-card");
        link.href = `/destinations/${encodeURIComponent(item.destination_id)}?rec=${encodeURIComponent(recId)}`;

        const photo = el("div", "for-you-photo");
        photo.append(el("span", "for-you-photo-label", (item.types && item.types[0]) || "Explore"));
        loadPhoto(photo, item.destination_id, item.destination);

        const body = el("div", "for-you-body");
        body.append(el("p", "for-you-state", item.state || "India"));
        body.append(el("h3", "", item.destination));

        const rating = el("p", "destination-rating");
        rating.dataset.ratingDestination = item.destination_id;     // live rating via feedback.js
        body.append(rating);

        if (Array.isArray(item.why) && item.why.length) {
            body.append(el("p", "for-you-why", item.why.join(" · ")));
        }

        link.append(photo, body);
        return link;
    }

    async function load() {
        refresh.disabled = true;
        try {
            const response = await fetch("/api/for-you", { method: "POST" });
            if (!response.ok) throw new Error("service unavailable");
            const data = await response.json();
            const items = data.recommendations || [];
            if (!items.length) throw new Error("no items");

            note.textContent = data.personalised
                ? "Based on the destinations you've opened. It changes as you explore."
                : "Popular with travellers right now. Open a few destinations and this row learns your taste.";
            row.replaceChildren(...items.map(item => card(item, data.rec_id)));
            section.hidden = false;
        } catch {
            section.hidden = true;      // recommender offline: the rest of the page still works
        } finally {
            refresh.disabled = false;
        }
    }

    refresh.addEventListener("click", load);
    load();
});
