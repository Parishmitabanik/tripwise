
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");

const imageRoutes = require("./routes/imageRoutes");
const destinationRoutes = require("./routes/destinationRoutes");
const infoRoutes = require("./routes/infoRoutes");

const app = express();
const PORT = process.env.PORT || 3000;
// Python recommendation + bandit service
const RECOMMENDER_URL = (process.env.RECOMMENDER_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const itineraryRoutes = require("./routes/itineraryRoutes");
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.static(path.join(__dirname, "public")));

// Anonymous visitor id (cookie), so the bandit can learn each visitor's taste.
// No login or personal data: just a random id kept for a year.
app.use((req, res, next) => {
    const match = /(?:^|;\s*)tw_uid=([a-f0-9]{32})/.exec(req.headers.cookie || "");
    req.userId = match ? match[1] : crypto.randomBytes(16).toString("hex");
    if (!match) {
        res.append("Set-Cookie",
            `tw_uid=${req.userId}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
    }
    next();
});

// Call the Python service and pass its answer (or a friendly error) back to the browser.
async function proxy(res, path, options = {}) {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        const response = await fetch(`${RECOMMENDER_URL}${path}`, { ...options, signal: controller.signal });
        clearTimeout(timer);
        const data = await response.json();
        return res.status(response.status).json(data);
    } catch (error) {
        console.error(`Recommender API error (${path}):`, error.message);
        return res.status(503).json({
            success: false,
            message: "Recommendation service is unavailable. Start the Python API on port 8000."
        });
    }
}

// Existing routes
app.use("/api/images", imageRoutes);
app.use("/api/info", infoRoutes);
app.use("/destinations", destinationRoutes);
app.use("/itinerary", itineraryRoutes);
app.use("/api/itinerary", itineraryRoutes);
// Homepage
app.get("/", (req, res) => {
    res.render("index");
});

// Recommendation page
app.get("/recommendations", (req, res) => {
    res.render("recommendations/index");
});

// Get available preferences from Python API
app.get("/api/preferences", (req, res) => proxy(res, "/preferences"));

// Recommendations: ranked by Contextual Thompson Sampling in the Python API
app.post("/api/recommendations", (req, res) => proxy(res, "/recommend/content", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req.body, user_id: req.userId })
}));

// "Picked for you" row: ranked by the bandit from this visitor's click history (no form)
app.post("/api/for-you", (req, res) => proxy(res, "/recommend/for-you", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: req.userId, top_k: 6 })
}));

// Clicks -> rewards for the bandit (each destination is an arm)
app.post("/api/events", (req, res) => {
    const { event, destination_id, rec_id } = req.body || {};
    if (event !== "click" || !Number.isInteger(destination_id)) {
        return res.status(400).json({ success: false, message: "Invalid event." });
    }
    return proxy(res, "/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            user_id: req.userId,
            destination_id,
            event,
            rec_id: typeof rec_id === "string" ? rec_id.slice(0, 40) : null
        })
    });
});

// Live rating + popularity learned from clicks
app.get("/api/popularity", (req, res) => {
    const ids = String(req.query.ids || "").split(",").filter(id => /^\d+$/.test(id)).slice(0, 400);
    return proxy(res, `/popularity${ids.length ? `?ids=${ids.join(",")}` : ""}`);
});

// Model state for the "How TripWise learns" page
app.get("/api/bandit/stats", (req, res) => proxy(res, "/bandit/stats"));

app.get("/bandit", (req, res) => {
    res.render("bandit/index");
});

app.listen(PORT, () => {
    console.log(`TripWise running at http://localhost:${PORT}`);
});
