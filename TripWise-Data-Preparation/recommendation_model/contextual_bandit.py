"""
TripWise online learning: Contextual Thompson Sampling + click-based popularity.

How the website learns from users
---------------------------------
1. Every time recommendations are shown, each card is an "impression".
2. Clicks are the only feedback (each destination is an "arm"):
       click on a destination        -> reward 1
       a card shown ABOVE a clicked
       card but skipped              -> reward 0   ("skip-above" rule: the user saw it and passed)
   Cards below the click are not punished for popularity, because the user may never have looked at them.

3. Popularity and rating per arm (one Beta distribution per destination)
       alpha = prior_alpha + clicks
       beta  = prior_beta  + 0.5 * skips
       popularity = alpha / (alpha + beta)          (posterior mean, 0..1)
       rating     = 1 + 4 * popularity              (shown as stars, 1..5)
   The prior comes from the dataset's popularity value p, worth PRIOR_STRENGTH (10) pretend views:
   prior_alpha = 10 * p, prior_beta = 10 * (1 - p). So a destination starts exactly at its dataset
   rating and moves as real clicks arrive. A skip is weaker evidence than a click, so it counts half.
   Example: popularity 0.62 -> rating 3.48. After 10 clicks and 2 skips -> rating 4.09.

4. Ranking (Contextual Thompson Sampling, one shared linear model)
       x = context features of (user, destination)          see FEATURES below
       theta ~ Normal(mu, v^2 * B^-1)                       sample the weights
       score = x . theta                                    rank by sampled score
       after feedback:  B += x x^T,  f += reward * x,  mu = B^-1 f
   One model is shared by all destinations (instead of one model per destination), so a click on
   one beach teaches the model about all beaches. The per-destination Beta popularity is included
   as a *sampled* feature, which gives exploration at the destination level as well.

Storage: on your laptop the state is kept in bandit_state.json and every event is appended to
bandit_events.jsonl. On a server, set MONGODB_URI (e.g. a free MongoDB Atlas cluster) and the same
data is kept in the database instead, so learning survives restarts and redeploys.
"""

import json
import math
import os
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import numpy as np


BASE_DIR = Path(__file__).resolve().parent
STATE_PATH = BASE_DIR / "bandit_state.json"
EVENTS_PATH = BASE_DIR / "bandit_events.jsonl"

FEATURES = [
    "bias",               # constant 1
    "type_match",         # share of the user's chosen types this destination has
    "activity_match",     # share of the user's chosen activities this destination has
    "budget_match",       # 1 if the price level equals the user's budget
    "popularity",         # sample from the destination's Beta(alpha, beta) popularity
    "history_affinity",   # how well the destination fits what this user clicked before
    "similar_to_last",    # similarity to the last destination this user clicked
    "seen_before",        # 1 if this user already clicked this destination
]
D = len(FEATURES)

# Before any feedback the model behaves like the content-based recommender.
PRIOR_MEAN = np.array([0.0, 0.35, 0.40, 0.20, 0.30, 0.30, 0.15, 0.0])
PRIOR_PRECISION = 25.0     # how strongly we trust PRIOR_MEAN (pretend observations); keeps early learning stable
EXPLORATION = 0.5          # v: larger -> more exploration

PRIOR_STRENGTH = 10.0      # dataset popularity is worth this many pretend views
SKIP_WEIGHT = 0.5          # a skipped card is half a negative (the user may just prefer another)
CLICK_COOLDOWN = 30 * 60   # a user re-opening the same page within 30 min is one click
PENDING_TTL = 24 * 3600    # forget unanswered recommendation lists after a day
MAX_PENDING = 3000
HISTORY_DECAY = 0.9        # older clicks matter less in the user profile
NEGATIVE_DEPTH = 3         # when a list closes, unclicked cards down to this rank (or the lowest click) get reward 0

_lock = threading.RLock()


def _now():
    return time.time()


def _iso(ts=None):
    return datetime.fromtimestamp(ts or _now(), timezone.utc).isoformat()


def _norm(value):
    return str(value or "").strip().casefold()


def _budget(value):
    mapping = {"budget": "budget", "moderate": "mid-range", "mid range": "mid-range",
               "mid-range": "mid-range", "luxury": "luxury"}
    return mapping.get(_norm(value), _norm(value))


def destination_tags(destination):
    return {f"type:{_norm(t)}" for t in destination.get("types", []) if t} | \
           {f"activity:{_norm(a)}" for a in destination.get("activities", []) if a}


def _match(wanted, have):
    wanted = {_norm(x) for x in wanted or [] if str(x).strip()}
    have = {_norm(x) for x in have or []}
    return len(wanted & have) / len(wanted) if wanted else 0.0


def _jaccard(a, b):
    return len(a & b) / len(a | b) if (a or b) else 0.0


# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------

def _empty_state():
    return {
        "version": 1,
        "created": _iso(),
        "model": {
            "B": (PRIOR_PRECISION * np.eye(D)).tolist(),
            "f": (PRIOR_PRECISION * PRIOR_MEAN).tolist(),
            "updates": 0,
            "rewards": 0.0,
        },
        "arms": {},
        "users": {},
        "pending": {},
        "totals": {"impressions": 0, "clicks": 0, "skips": 0},
    }


class BanditStore:
    def __init__(self, destinations, state_path=STATE_PATH, events_path=EVENTS_PATH, seed=None, autosave=True,
                 mongo_uri=None, mongo_db=None, mongo_client=None):
        self.destinations = {str(d["destination_id"]): d for d in destinations}
        self.autosave = autosave
        self.state_path = Path(state_path) if state_path else None
        self.events_path = Path(events_path) if events_path else None
        self.db = self._connect(mongo_client, mongo_uri, mongo_db)
        self.rng = np.random.default_rng(seed)
        # Rare tags say more about taste than common ones ("Surfing" vs "Sightseeing").
        counts = {}
        for destination in self.destinations.values():
            for tag in destination_tags(destination):
                counts[tag] = counts.get(tag, 0) + 1
        total = max(1, len(self.destinations))
        self.tag_weight = {tag: math.log(1 + total / n) for tag, n in counts.items()}
        self.state = self._load()

    # ---------- persistence ----------

    def _connect(self, client, uri, db_name):
        """Use MongoDB when MONGODB_URI is set; otherwise local files."""
        uri = uri if uri is not None else os.environ.get("MONGODB_URI", "").strip()
        if client is None and not uri:
            return None
        try:
            if client is None:
                from pymongo import MongoClient          # only needed when a database is used
                client = MongoClient(uri, serverSelectionTimeoutMS=8000, appname="tripwise-bandit")
                client.admin.command("ping")
            db = client[db_name or os.environ.get("MONGODB_DB", "tripwise")]
            print("Bandit storage: MongoDB")
            return db
        except Exception as error:                      # never stop the site because of storage
            print("Could not connect to MongoDB, using local files instead:", error)
            return None

    def _load(self):
        if self.db is not None:
            try:
                doc = self.db.bandit_state.find_one({"_id": "live"})
                if doc and doc.get("json"):
                    state = json.loads(doc["json"])
                    if state.get("version") == 1 and len(state["model"]["f"]) == D:
                        return state
            except Exception as error:
                print("Could not read bandit state from MongoDB, starting fresh:", error)
            return _empty_state()

        if self.state_path and self.state_path.exists():
            try:
                with open(self.state_path, "r", encoding="utf-8") as file:
                    state = json.load(file)
                if state.get("version") == 1 and len(state["model"]["f"]) == D:
                    return state
                print("bandit_state.json has an old format; starting a fresh model.")
            except (OSError, ValueError, KeyError) as error:
                print("Could not read bandit_state.json, starting fresh:", error)
        return _empty_state()

    def save(self):
        if not self.autosave:
            return
        if self.db is not None:
            try:
                # Stored as one JSON string: simple, and avoids MongoDB's rules on key names.
                self.db.bandit_state.replace_one(
                    {"_id": "live"},
                    {"_id": "live", "json": json.dumps(self.state), "updated": _iso()},
                    upsert=True,
                )
            except Exception as error:
                print("Could not save bandit state to MongoDB:", error)
            return
        if not self.state_path:
            return
        tmp = self.state_path.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as file:
            json.dump(self.state, file)
        tmp.replace(self.state_path)

    def _log(self, record):
        if self.db is not None:
            try:
                self.db.bandit_events.insert_one({"time": _iso(), **record})
            except Exception as error:
                print("Could not write bandit event to MongoDB:", error)
            return
        if not self.events_path:
            return
        try:
            with open(self.events_path, "a", encoding="utf-8") as file:
                file.write(json.dumps({"time": _iso(), **record}) + "\n")
        except OSError as error:
            print("Could not write bandit event:", error)

    def reset(self):
        with _lock:
            self.state = _empty_state()
            self.save()

    # ---------- per-destination popularity (Beta) ----------

    def _arm(self, destination_id):
        key = str(destination_id)
        arms = self.state["arms"]
        if key not in arms:
            arms[key] = {"impressions": 0, "clicks": 0, "skips": 0}
        return arms[key]

    def beta_params(self, destination_id):
        destination = self.destinations.get(str(destination_id), {})
        prior = min(0.95, max(0.05, float(destination.get("popularity", 0.5) or 0.5)))
        arm = self.state["arms"].get(str(destination_id))

        alpha = PRIOR_STRENGTH * prior
        beta = PRIOR_STRENGTH * (1.0 - prior)
        if arm:
            alpha += arm.get("clicks", 0)
            beta += SKIP_WEIGHT * arm.get("skips", 0)
        return alpha, beta

    def popularity(self, destination_id):
        """Live rating and popularity of one destination (arm)."""
        alpha, beta = self.beta_params(destination_id)
        mean = alpha / (alpha + beta)
        arm = self.state["arms"].get(str(destination_id)) or {}
        impressions = arm.get("impressions", 0)
        destination = self.destinations.get(str(destination_id), {})
        return {
            "destination_id": destination.get("destination_id", destination_id),
            "name": destination.get("name"),
            "state": destination.get("state"),
            "popularity": round(mean, 4),
            "rating": round(1.0 + 4.0 * mean, 2),
            "dataset_popularity": destination.get("popularity"),
            "dataset_rating": round(1.0 + 4.0 * float(destination.get("popularity", 0.5) or 0.5), 2),
            "alpha": round(alpha, 3),
            "beta": round(beta, 3),
            "clicks": arm.get("clicks", 0),
            "impressions": arm.get("impressions", 0),
            "skips": arm.get("skips", 0),
            "ctr": round(arm.get("recommended_clicks", 0) / impressions, 4) if impressions else None,
            "interactions": arm.get("clicks", 0),
        }

    # ---------- users ----------

    def _user(self, user_id):
        users = self.state["users"]
        key = str(user_id or "anonymous")
        if key not in users:
            users[key] = {"profile": {}, "last": None, "clicked": {}, "seen": _iso()}
        return users[key]

    def _remember_click(self, user, destination_id):
        destination = self.destinations.get(str(destination_id))
        if not destination:
            return
        profile = user["profile"]
        for tag in list(profile):
            profile[tag] *= HISTORY_DECAY
            if profile[tag] < 0.02:
                del profile[tag]
        for tag in destination_tags(destination):
            profile[tag] = profile.get(tag, 0.0) + 1.0
        user["last"] = str(destination_id)
        user["seen"] = _iso()

    # ---------- features ----------

    def features(self, context, destination, user, popularity_sample):
        tags = destination_tags(destination)
        profile = user["profile"] if user else {}

        affinity = 0.0
        if profile and tags:
            w = self.tag_weight
            dot = sum(profile.get(tag, 0.0) * w.get(tag, 1.0) ** 2 for tag in tags)
            norm_user = math.sqrt(sum((v * w.get(tag, 1.0)) ** 2 for tag, v in profile.items()))
            norm_dest = math.sqrt(sum(w.get(tag, 1.0) ** 2 for tag in tags))
            affinity = dot / (norm_user * norm_dest) if norm_user and norm_dest else 0.0

        similar = 0.0
        if user and user.get("last") and user["last"] in self.destinations:
            similar = _jaccard(tags, destination_tags(self.destinations[user["last"]]))

        seen = 1.0 if user and str(destination["destination_id"]) in user.get("clicked", {}) else 0.0

        return np.array([
            1.0,
            _match(context.get("types"), destination.get("types")),
            _match(context.get("activities"), destination.get("activities")),
            float(_budget(context.get("budget")) == _budget(destination.get("price_level"))),
            popularity_sample,
            affinity,
            similar,
            seen,
        ])

    # ---------- the linear model ----------

    def _posterior(self):
        B = np.array(self.state["model"]["B"])
        f = np.array(self.state["model"]["f"])
        B_inv = np.linalg.inv(B)
        return B_inv @ f, B_inv

    def weights(self):
        mean, _ = self._posterior()
        return {name: round(float(w), 4) for name, w in zip(FEATURES, mean)}

    def _update_model(self, x, reward):
        model = self.state["model"]
        x = np.array(x, dtype=float)
        model["B"] = (np.array(model["B"]) + np.outer(x, x)).tolist()
        model["f"] = (np.array(model["f"]) + reward * x).tolist()
        model["updates"] += 1
        model["rewards"] += reward

    # ---------- recommend ----------

    def recommend(self, context, candidates, user_id=None, top_k=5, content_scores=None, kind="search"):
        """Rank candidate destinations with Contextual Thompson Sampling.

        kind = "search" for the Plan a Trip form, "for_you" for the "Picked for you" row.
        A new list closes the same visitor's earlier lists of the same kind only.
        """
        with _lock:
            user = self.state["users"].get(str(user_id)) if user_id else None
            mean, B_inv = self._posterior()
            cov = (EXPLORATION ** 2) * (B_inv + B_inv.T) / 2.0
            theta = self.rng.multivariate_normal(mean, cov)

            scored = []
            for destination in candidates:
                alpha, beta = self.beta_params(destination["destination_id"])
                pop_sample = float(self.rng.beta(alpha, beta))
                x = self.features(context, destination, user, pop_sample)
                scored.append({
                    "destination": destination,
                    "x": x,
                    "sampled_score": float(x @ theta),
                    "expected_score": float(x @ mean),
                })

            scored.sort(key=lambda item: item["sampled_score"], reverse=True)
            chosen = scored[:max(1, int(top_k))]

            rec_id = uuid.uuid4().hex[:16]
            now = _now()
            # A new list means the user is done with their earlier lists of the same kind.
            for old_id, old in list(self.state["pending"].items()):
                if old["user_id"] == str(user_id or "anonymous") and old.get("kind", "search") == kind:
                    self.close_list(old_id)
            self.state["pending"][rec_id] = {
                "user_id": str(user_id or "anonymous"),
                "time": now,
                "kind": kind,
                "context": {k: context.get(k) for k in ("state", "types", "activities", "budget")},
                "items": [
                    {"destination_id": str(item["destination"]["destination_id"]), "rank": rank,
                     "x": [round(v, 5) for v in item["x"].tolist()], "rewarded": False}
                    for rank, item in enumerate(chosen, start=1)
                ],
            }
            for item in chosen:
                self._arm(item["destination"]["destination_id"])["impressions"] += 1
            self.state["totals"]["impressions"] += len(chosen)
            self._prune_pending(now)
            self.save()

            results = []
            for rank, item in enumerate(chosen, start=1):
                destination = item["destination"]
                pop = self.popularity(destination["destination_id"])
                x = dict(zip(FEATURES, item["x"].tolist()))
                results.append({
                    "rank": rank,
                    "destination_id": destination["destination_id"],
                    "ts_score": round(item["sampled_score"], 4),
                    "expected_score": round(item["expected_score"], 4),
                    "content_score": round(content_scores.get(destination["destination_id"], 0.0), 4)
                    if content_scores else None,
                    "features": {k: round(v, 3) for k, v in x.items()},
                    "rating": pop["rating"],
                    "live_popularity": pop["popularity"],
                    "clicks": pop["clicks"],
                    "interactions": pop["interactions"],
                    "why": self._explain(x, user, pop),
                })

            self._log({"event": "impression", "rec_id": rec_id, "user_id": str(user_id or "anonymous"),
                       "context": self.state["pending"][rec_id]["context"],
                       "shown": [r["destination_id"] for r in results]})
            return rec_id, results

    def _explain(self, x, user, pop):
        reasons = []
        if x["activity_match"] > 0:
            reasons.append("matches your activities")
        if x["type_match"] > 0:
            reasons.append("matches the kind of place you like")
        if x["similar_to_last"] >= 0.4 and user and user.get("last") in self.destinations:
            reasons.append(f"similar to {self.destinations[user['last']]['name']}")
        elif x["history_affinity"] >= 0.35:
            reasons.append("similar to places you opened before")
        if pop["clicks"] >= 3:
            reasons.append(f"popular with TripWise users ({pop['clicks']} clicks)")
        if not reasons and x["popularity"] >= 0.65:
            reasons.append("highly rated by travellers")
        if not reasons:
            reasons.append("suggested to explore something new")
        return reasons

    def _prune_pending(self, now):
        pending = self.state["pending"]
        for rec_id in [k for k, v in pending.items() if now - v["time"] > PENDING_TTL]:
            self.close_list(rec_id)
        if len(pending) > MAX_PENDING:
            for rec_id in sorted(pending, key=lambda k: pending[k]["time"])[: len(pending) - MAX_PENDING]:
                self.close_list(rec_id)

    def close_list(self, rec_id):
        """The user has finished with a recommendation list (new search or timeout).

        Unclicked cards the user most likely looked at - down to the lowest clicked rank,
        or the top NEGATIVE_DEPTH cards - are reward 0 for the contextual model, so it also
        learns what people do NOT pick. (Popularity only counts skips above a click.)
        """
        with _lock:
            pending = self.state["pending"].pop(rec_id, None)
            if not pending:
                return 0
            items = pending["items"]
            clicked_ranks = [item["rank"] for item in items if item["rewarded"]]
            depth = max(clicked_ranks + [NEGATIVE_DEPTH])
            updates = 0
            for item in items:
                if item["rank"] <= depth and not item["rewarded"] and not item.get("skipped"):
                    self._update_model(item["x"], 0.0)
                    updates += 1
            return updates

    # ---------- feedback ----------

    def feedback(self, user_id, destination_id, event="click", rec_id=None):
        """Record a click on a destination (arm). Returns its new rating and popularity."""
        destination_id = str(destination_id)
        user_id = str(user_id or "anonymous")
        if destination_id not in self.destinations:
            raise KeyError(f"Unknown destination {destination_id}")
        if event != "click":
            raise ValueError("Only click events are used by the model.")

        with _lock:
            now = _now()
            user = self._user(user_id)
            arm = self._arm(destination_id)
            totals = self.state["totals"]
            counted = True
            model_updates = 0

            last = user["clicked"].get(destination_id)
            if last and now - last < CLICK_COOLDOWN:
                counted = False                         # refresh / double click: ignore
            else:
                arm["clicks"] += 1
                totals["clicks"] += 1
                user["clicked"][destination_id] = now
                self._remember_click(user, destination_id)

            # Contextual model update, only for clicks on a recommendation list.
            # (The cooldown above only protects the popularity counter; each list can reward
            # a destination once, so a repeat click on a NEW list is still a real signal.)
            if rec_id:
                model_updates = self._reward_list(rec_id, destination_id)

            self.save()
            self._log({"event": "click", "user_id": user_id, "destination_id": destination_id,
                       "rec_id": rec_id, "counted": counted, "model_updates": model_updates})

            result = self.popularity(destination_id)
            result["counted"] = counted
            result["model_updates"] = model_updates
            return result

    def _reward_list(self, rec_id, destination_id):
        pending = self.state["pending"].get(rec_id)
        if not pending:
            return 0
        items = pending["items"]
        clicked = next((item for item in items if item["destination_id"] == destination_id), None)
        if not clicked:
            return 0

        updates = 0
        if not clicked["rewarded"]:
            self._update_model(clicked["x"], 1.0)
            clicked["rewarded"] = True
            # click-through rate per arm: clicks that came from a recommendation list / impressions
            arm = self._arm(destination_id)
            arm["recommended_clicks"] = arm.get("recommended_clicks", 0) + 1
            updates += 1

        # Skip-above: cards ranked above the clicked one were seen and passed over.
        for item in items:
            if item["rank"] < clicked["rank"] and not item["rewarded"] and not item.get("skipped"):
                self._update_model(item["x"], 0.0)
                item["skipped"] = True
                self._arm(item["destination_id"])["skips"] += 1
                self.state["totals"]["skips"] += 1
                updates += 1
        return updates

    # ---------- reporting ----------

    def stats(self, top=15):
        with _lock:
            arms = self.state["arms"]
            active = [self.popularity(d) for d in arms if d in self.destinations]
            active.sort(key=lambda p: (p["clicks"], p["impressions"], p["rating"]), reverse=True)
            movers = sorted(active, key=lambda p: p["rating"] - p["dataset_rating"], reverse=True)
            mean, B_inv = self._posterior()
            recent = []
            if self.db is not None:
                try:
                    cursor = self.db.bandit_events.find({"event": {"$ne": "impression"}}, {"_id": 0})
                    recent = list(cursor.sort("time", -1).limit(12))
                except Exception:
                    recent = []
            elif self.events_path and self.events_path.exists():
                try:
                    with open(self.events_path, "r", encoding="utf-8") as file:
                        lines = file.readlines()[-25:]
                    recent = [json.loads(line) for line in reversed(lines)
                              if '"impression"' not in line][:12]
                except (OSError, ValueError):
                    recent = []
            for event in recent:
                d = self.destinations.get(str(event.get("destination_id")))
                event["destination"] = d["name"] if d else None
            return {
                "model": "contextual_thompson_sampling",
                "features": FEATURES,
                "weights": {name: round(float(w), 4) for name, w in zip(FEATURES, mean)},
                "weight_uncertainty": {name: round(float(EXPLORATION * math.sqrt(max(B_inv[i, i], 0))), 4)
                                       for i, name in enumerate(FEATURES)},
                "prior_weights": dict(zip(FEATURES, PRIOR_MEAN.tolist())),
                "model_updates": self.state["model"]["updates"],
                "positive_rewards": self.state["model"]["rewards"],
                "totals": self.state["totals"],
                "users": len(self.state["users"]),
                "settings": {
                    "prior_strength": PRIOR_STRENGTH,
                    "skip_weight": SKIP_WEIGHT,
                    "exploration": EXPLORATION,
                },
                "most_interacted": active[:top],
                "biggest_risers": [m for m in movers if m["rating"] > m["dataset_rating"]][:5],
                "recent_events": recent,
                "since": self.state.get("created"),
                "storage": "MongoDB" if self.db is not None else "local file",
            }
