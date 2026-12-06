// "How TripWise learns" page: live view of the Contextual Thompson Sampling model.
document.addEventListener("DOMContentLoaded", () => {
    const SERIES = "#1f7a57";      // learned values (validated palette)
    const GRID = "#e6e8e3";
    const INK = "#24342d";
    const MUTED = "#6c756e";
    const SVG_NS = "http://www.w3.org/2000/svg";

    const FEATURE_NAMES = {
        bias: "Baseline",
        type_match: "Matches chosen destination types",
        activity_match: "Matches chosen activities",
        budget_match: "Matches budget",
        popularity: "Popularity (learned from clicks)",
        history_affinity: "Fits this user's past clicks",
        similar_to_last: "Similar to last destination opened",
        seen_before: "User opened it before"
    };

    const statusEl = document.getElementById("banditStatus");
    const tooltip = document.getElementById("chartTooltip");
    const select = document.getElementById("whatIfDestination");
    const clicks = document.getElementById("whatIfClicks");
    const skips = document.getElementById("whatIfSkips");

    let stats = null;
    let popularity = {};

    // ---------- helpers ----------

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function svg(tag, attrs = {}) {
        const node = document.createElementNS(SVG_NS, tag);
        Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
        return node;
    }

    function stars(value) {
        return `★ ${Number(value).toFixed(2)}`;
    }

    function showTip(event, valueText, labelText) {
        tooltip.replaceChildren(el("strong", "", valueText), el("span", "", labelText));
        tooltip.hidden = false;
        const pad = 14;
        const box = tooltip.getBoundingClientRect();
        let x = event.clientX + pad;
        let y = event.clientY - box.height - pad;
        if (x + box.width > window.innerWidth - 8) x = event.clientX - box.width - pad;
        if (y < 8) y = event.clientY + pad;
        tooltip.style.left = `${x}px`;
        tooltip.style.top = `${y}px`;
    }

    function hideTip() {
        tooltip.hidden = true;
    }

    // ---------- stat tiles ----------

    function renderStats() {
        const t = stats.totals || {};
        const tiles = [
            ["Recommendations shown", t.impressions],
            ["Clicks", t.clicks],
            ["Click-through rate", t.impressions ? `${(100 * (stats.positive_rewards || 0) / t.impressions).toFixed(1)}%` : "–"],
            ["Skips (shown above a click)", t.skips],
            ["Model updates", stats.model_updates],
            ["Visitors learned about", stats.users]
        ];
        const row = document.getElementById("statRow");
        row.replaceChildren(...tiles.map(([label, value]) => {
            const tile = el("div", "stat-tile");
            const shown = typeof value === "string" ? value : Number(value || 0).toLocaleString("en-IN");
            tile.append(el("span", "stat-label", label), el("strong", "stat-value", shown));
            return tile;
        }));
    }

    // ---------- what-if rating calculator ----------

    function ratingFor(pop, extraClicks, extraSkips) {
        const s = stats.settings;
        const alpha = pop.alpha + extraClicks;
        const beta = pop.beta + s.skip_weight * extraSkips;
        return 1 + 4 * alpha / (alpha + beta);
    }

    function fillDestinations() {
        const current = select.value;
        const list = Object.values(popularity).sort((a, b) => a.name.localeCompare(b.name));
        select.replaceChildren(...list.map(p => {
            const option = el("option", "", `${p.name} (${p.state})`);
            option.value = String(p.destination_id);
            return option;
        }));
        const fallback = (stats.most_interacted[0] && String(stats.most_interacted[0].destination_id)) ||
            (list.find(p => p.name === "Hampi") || list[0] || {}).destination_id;
        select.value = current || String(fallback);
    }

    function drawRatingChart(pop) {
        const frame = document.getElementById("ratingChart");
        const W = 560, H = 270, L = 44, R = 20, T = 16, B = 40;
        const maxClicks = 50;
        const extraSkips = Number(skips.value);
        const chosen = Number(clicks.value);

        const x = c => L + (c / maxClicks) * (W - L - R);
        const y = r => T + (1 - (r - 1) / 4) * (H - T - B);
        const points = Array.from({ length: maxClicks + 1 }, (_, c) => [c, ratingFor(pop, c, extraSkips)]);

        const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
            "aria-label": `Rating of ${pop.name} rises from ${points[0][1].toFixed(2)} with no extra clicks to ${points[maxClicks][1].toFixed(2)} after 50 clicks` });

        for (let r = 1; r <= 5; r++) {
            chart.append(svg("line", { x1: L, x2: W - R, y1: y(r), y2: y(r), stroke: GRID, "stroke-width": 1 }));
            const label = svg("text", { x: L - 10, y: y(r) + 4, "text-anchor": "end", fill: MUTED, "font-size": 12 });
            label.textContent = `${r}★`;
            chart.append(label);
        }
        for (let c = 0; c <= maxClicks; c += 10) {
            const label = svg("text", { x: x(c), y: H - B + 20, "text-anchor": "middle", fill: MUTED, "font-size": 12 });
            label.textContent = c;
            chart.append(label);
        }
        const axisTitle = svg("text", { x: (L + W - R) / 2, y: H - 4, "text-anchor": "middle", fill: MUTED, "font-size": 12 });
        axisTitle.textContent = "Extra clicks";
        chart.append(axisTitle);

        const path = points.map(([c, r], i) => `${i ? "L" : "M"}${x(c).toFixed(1)},${y(r).toFixed(1)}`).join(" ");
        chart.append(svg("path", { d: `${path} L${x(maxClicks)},${y(1)} L${x(0)},${y(1)} Z`, fill: SERIES, "fill-opacity": 0.1 }));
        chart.append(svg("path", { d: path, fill: "none", stroke: SERIES, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));

        // Selected number of clicks: marker + direct label
        const chosenRating = points[chosen][1];
        chart.append(svg("circle", { cx: x(chosen), cy: y(chosenRating), r: 6, fill: SERIES, stroke: "#fff", "stroke-width": 2 }));
        const tag = svg("text", {
            x: x(chosen) + (chosen > 38 ? -10 : 10), y: y(chosenRating) - 12,
            "text-anchor": chosen > 38 ? "end" : "start", fill: INK, "font-size": 13, "font-weight": 600
        });
        tag.textContent = `${chosenRating.toFixed(2)}★ after ${chosen}`;
        chart.append(tag);

        // Crosshair + tooltip
        const cross = svg("line", { y1: T, y2: H - B, stroke: MUTED, "stroke-width": 1, visibility: "hidden" });
        const dot = svg("circle", { r: 5, fill: SERIES, stroke: "#fff", "stroke-width": 2, visibility: "hidden" });
        const hit = svg("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" });
        chart.append(cross, dot, hit);

        hit.addEventListener("pointermove", event => {
            const box = chart.getBoundingClientRect();
            const px = (event.clientX - box.left) * (W / box.width);
            const c = Math.max(0, Math.min(maxClicks, Math.round(((px - L) / (W - L - R)) * maxClicks)));
            const r = points[c][1];
            cross.setAttribute("x1", x(c)); cross.setAttribute("x2", x(c)); cross.setAttribute("visibility", "visible");
            dot.setAttribute("cx", x(c)); dot.setAttribute("cy", y(r)); dot.setAttribute("visibility", "visible");
            showTip(event, `${r.toFixed(2)}★`, `${pop.name} after ${c} more click${c === 1 ? "" : "s"}`);
        });
        hit.addEventListener("pointerleave", () => {
            cross.setAttribute("visibility", "hidden");
            dot.setAttribute("visibility", "hidden");
            hideTip();
        });
        hit.addEventListener("click", event => {
            const box = chart.getBoundingClientRect();
            const px = (event.clientX - box.left) * (W / box.width);
            clicks.value = Math.max(0, Math.min(maxClicks, Math.round(((px - L) / (W - L - R)) * maxClicks)));
            updateWhatIf();
        });

        frame.replaceChildren(chart);
    }

    function updateWhatIf() {
        document.getElementById("clicksValue").textContent = clicks.value;
        document.getElementById("skipsValue").textContent = skips.value;

        const pop = popularity[select.value];
        if (!pop || !stats) return;

        const before = 1 + 4 * pop.alpha / (pop.alpha + pop.beta);
        const after = ratingFor(pop, Number(clicks.value), Number(skips.value));
        const result = document.getElementById("whatIfResult");
        const change = after - before;

        result.replaceChildren(
            el("p", "what-if-now", `Now: ${stars(before)}  (α ${pop.alpha.toFixed(1)}, β ${pop.beta.toFixed(1)})`),
            el("p", "what-if-after", `After: ${stars(after)}`),
            el("p", "what-if-change", `${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(2)} stars`),
            el("p", "card-note",
                `α grows by 1 per click; β grows by ${stats.settings.skip_weight} per skip. ` +
                `The dataset popularity ` +
                `(${pop.dataset_popularity}) counts as ${stats.settings.prior_strength} pretend views, so early clicks move the rating most.`)
        );
        drawRatingChart(pop);
    }

    [clicks, skips].forEach(input => input.addEventListener("input", updateWhatIf));
    select.addEventListener("change", updateWhatIf);

    // ---------- model weights ----------

    function renderWeights() {
        const container = document.getElementById("weightsChart");
        const names = stats.features;
        const values = names.flatMap(n => [stats.weights[n], stats.prior_weights[n]]);
        const lo = Math.min(-0.2, ...values) - 0.05;
        const hi = Math.max(1, ...values) + 0.05;
        const pos = v => ((v - lo) / (hi - lo)) * 100;

        container.replaceChildren(...names.map(name => {
            const learned = stats.weights[name];
            const prior = stats.prior_weights[name];
            const spread = stats.weight_uncertainty[name];

            const row = el("div", "weight-row");
            row.tabIndex = 0;
            row.append(el("span", "weight-label", FEATURE_NAMES[name] || name));

            const track = el("div", "weight-track");
            const zero = el("i", "weight-zero");
            zero.style.left = `${pos(0)}%`;

            const bar = el("i", `weight-bar ${learned < 0 ? "is-negative" : ""}`);
            bar.style.left = `${Math.min(pos(0), pos(learned))}%`;
            bar.style.width = `${Math.max(0.6, Math.abs(pos(learned) - pos(0)))}%`;

            const tick = el("i", "weight-tick");
            tick.style.left = `${pos(prior)}%`;

            const value = el("span", "weight-value", learned.toFixed(2));
            value.style.left = `calc(${pos(Math.max(learned, 0))}% + 8px)`;
            if (learned < 0) value.style.left = `calc(${pos(0)}% + 8px)`;

            track.append(zero, bar, tick, value);
            row.append(track);

            const describe = event => showTip(event, learned.toFixed(3),
                `${FEATURE_NAMES[name] || name}: started at ${prior.toFixed(2)}, uncertainty ±${spread.toFixed(2)}`);
            row.addEventListener("pointermove", describe);
            row.addEventListener("pointerleave", hideTip);
            row.addEventListener("focus", () => {
                const box = row.getBoundingClientRect();
                describe({ clientX: box.left + box.width / 2, clientY: box.top });
            });
            row.addEventListener("blur", hideTip);
            return row;
        }));

        document.getElementById("modelNote").textContent =
            `${stats.model_updates} update${stats.model_updates === 1 ? "" : "s"} from ` +
            `${stats.positive_rewards} positive reward${stats.positive_rewards === 1 ? "" : "s"}. ` +
            `Exploration v = ${stats.settings.exploration}: each recommendation samples weights from ` +
            `N(μ, v²B⁻¹), so features the model is unsure about still get tried.`;
    }

    // ---------- table & events ----------

    function renderTable() {
        const body = document.querySelector("#popularityTable tbody");
        const rows = stats.most_interacted || [];
        document.getElementById("tableEmpty").hidden = rows.length > 0;
        body.replaceChildren(...rows.map(p => {
            const tr = el("tr");
            const name = el("th");
            name.scope = "row";
            const link = el("a", "", p.name);
            link.href = `/destinations/${encodeURIComponent(p.destination_id)}`;
            name.append(link, el("small", "", p.state || ""));
            const delta = p.rating - p.dataset_rating;
            const live = el("td", "live-rating", stars(p.rating));
            live.append(el("small", delta >= 0 ? "is-up" : "is-down", ` ${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta).toFixed(2)}`));
            tr.append(
                name,
                el("td", "", stars(p.dataset_rating)),
                live,
                el("td", "", p.impressions),
                el("td", "", p.clicks),
                el("td", "", p.ctr == null ? "–" : `${(100 * p.ctr).toFixed(1)}%`),
                el("td", "", p.skips),
                el("td", "", p.alpha.toFixed(1)),
                el("td", "", p.beta.toFixed(1))
            );
            return tr;
        }));
    }

    function renderEvents() {
        const list = document.getElementById("eventList");
        const events = stats.recent_events || [];
        if (!events.length) {
            list.replaceChildren(el("li", "card-note", "No clicks yet."));
            return;
        }
        list.replaceChildren(...events.map(e => {
            const li = el("li");
            const when = new Date(e.time);
            const what = `Someone clicked ${e.destination || e.destination_id}` +
                (e.rec_id ? " in their recommendations" : "");
            li.append(el("span", "event-what", what));
            const meta = [when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })];
            if (!e.counted) meta.push("repeat, not counted");
            else if (e.model_updates) meta.push(`${e.model_updates} model update${e.model_updates === 1 ? "" : "s"}`);
            else meta.push("arm popularity only");
            li.append(el("span", "event-meta", meta.join(" · ")));
            return li;
        }));
    }

    // ---------- load ----------

    async function load(first = false) {
        try {
            const [statsResponse, popResponse] = await Promise.all([
                fetch("/api/bandit/stats"),
                fetch("/api/popularity")
            ]);
            if (!statsResponse.ok || !popResponse.ok) throw new Error("service unavailable");
            stats = await statsResponse.json();
            popularity = (await popResponse.json()).popularity || {};

            statusEl.textContent = `Live model · updates every 15 seconds · learning since ${new Date(stats.since).toLocaleDateString()}`;
            renderStats();
            if (first) fillDestinations();
            updateWhatIf();
            renderWeights();
            renderTable();
            renderEvents();
        } catch (error) {
            statusEl.textContent =
                "Can't reach the recommendation service. Start the Python API (port 8000) and refresh this page.";
        }
    }

    load(true);
    setInterval(() => {
        if (!document.hidden) load(false);
    }, 15000);
});
