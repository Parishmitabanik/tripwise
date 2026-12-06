"""
SIMULATED experiment: does Contextual Thompson Sampling learn from clicks?

All clicks here come from simulated users, not real people (see the README's guidance on
labelling simulated interactions). The real website model in bandit_state.json is NOT touched.

Simulated users
---------------
* Each user has hidden tastes: 2-3 activities and 1-2 destination types they really like.
* In the search form they only mention SOME of them (people rarely fill forms completely).
* Every destination has a hidden "appeal" that the dataset doesn't know exactly
  (dataset popularity is only a noisy hint of it).
* Users look down the list from the top and stop at the first card they like
  (cascade behaviour; they look at rank r with probability 0.85^(r-1)).
* Users come back for several sessions, so the model can learn their history.

Compared rankers (same users, same random seed)
-----------------------------------------------
* random            - shuffle the state's destinations
* content-based     - the original recommend.py scoring (fixed, never learns)
* contextual TS     - contextual_bandit.BanditStore, learning from every click

Run:  python simulate_bandit.py            (about 20-40 seconds)
      python simulate_bandit.py --sessions 6000 --seed 7
"""

import argparse
import csv
import json
import random
from pathlib import Path

import numpy as np

from contextual_bandit import BanditStore, destination_tags
from recommend import recommend_destinations

BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "../processed/destinations_clean.json"
TOP_K = 5


def load_destinations():
    with open(DATA_PATH, "r", encoding="utf-8") as file:
        data = json.load(file)
    return data.get("destinations", []) if isinstance(data, dict) else data


def make_world(destinations, n_users, rng, hint=0.6):
    activities = sorted({a for d in destinations for a in d.get("activities", [])})
    types = sorted({t for d in destinations for t in d.get("types", [])})
    states = sorted({d["state"] for d in destinations if sum(x["state"] == d["state"] for x in destinations) >= 6})

    # Hidden appeal: dataset popularity is only a hint of it (hint = how much it agrees).
    appeal = {}
    for d in destinations:
        listed = float(d.get("popularity", 0.5))
        appeal[d["destination_id"]] = float(np.clip(hint * listed + (1 - hint) * rng.random() + rng.normal(0, 0.1), 0, 1))

    users = []
    for u in range(n_users):
        true_acts = rng.choice(activities, size=rng.integers(2, 4), replace=False).tolist()
        true_types = rng.choice(types, size=rng.integers(1, 3), replace=False).tolist()
        users.append({
            "id": f"sim-user-{u}",
            "true_activities": true_acts,
            "true_types": true_types,
            "home_states": rng.choice(states, size=2, replace=False).tolist(),
            "budget": rng.choice(["Budget", "Mid-range", "Luxury"]),
        })
    return users, appeal


def click_probability(user, destination, appeal):
    acts = set(destination.get("activities", []))
    kinds = set(destination.get("types", []))
    act = len(acts & set(user["true_activities"])) / len(user["true_activities"])
    kind = len(kinds & set(user["true_types"])) / len(user["true_types"])
    budget = 1.0 if destination.get("price_level") == user["budget"] else 0.0
    return float(np.clip(0.02 + 0.40 * act + 0.22 * kind + 0.06 * budget + 0.30 * appeal[destination["destination_id"]] ** 2, 0, 0.95))


def simulate_click(user, shown, appeal, rng):
    """Cascade: look from the top, stop at the first card the user likes. Returns rank or None."""
    for rank, destination in enumerate(shown, start=1):
        if rng.random() > 0.85 ** (rank - 1):
            return None
        if rng.random() < click_probability(user, destination, appeal):
            return rank
    return None


def stated_preferences(user, rng):
    # Users mention only part of what they like.
    acts = [a for a in user["true_activities"] if rng.random() < 0.6] or [user["true_activities"][0]]
    kinds = [t for t in user["true_types"] if rng.random() < 0.5]
    return {"activities": acts, "types": kinds, "budget": user["budget"]}


def run(sessions=4000, n_users=250, seed=42, hint=0.6):
    destinations = load_destinations()
    by_state = {}
    for d in destinations:
        by_state.setdefault(d["state"], []).append(d)

    rng = np.random.default_rng(seed)
    users, appeal = make_world(destinations, n_users, rng, hint)
    bandit = BanditStore(destinations, state_path=None, events_path=None, seed=seed, autosave=False)

    rngs = {name: np.random.default_rng(seed + i) for i, name in enumerate(["random", "content", "bandit", "oracle"])}
    pick = random.Random(seed)
    clicks = {name: [] for name in rngs}

    for session in range(sessions):
        user = users[pick.randrange(n_users)]
        state = pick.choice(user["home_states"])
        candidates = by_state[state]
        prefs = stated_preferences(user, rng)
        context = {"state": state, **prefs}

        # 0. oracle: knows the user's true tastes and every hidden appeal (best possible, for reference)
        best = sorted(candidates, key=lambda d: -click_probability(user, d, appeal))[:TOP_K]
        rank = simulate_click(user, best, appeal, rngs["oracle"])
        clicks["oracle"].append(rank is not None)

        # 1. random
        shuffled = list(candidates)
        pick.shuffle(shuffled)
        rank = simulate_click(user, shuffled[:TOP_K], appeal, rngs["random"])
        clicks["random"].append(rank is not None)

        # 2. content-based (fixed)
        content = recommend_destinations({**prefs, "top_k": TOP_K}, candidates)
        shown = [next(d for d in candidates if d["destination_id"] == c["destination_id"]) for c in content]
        rank = simulate_click(user, shown, appeal, rngs["content"])
        clicks["content"].append(rank is not None)

        # 3. contextual Thompson sampling (learns)
        rec_id, ranked = bandit.recommend(context, candidates, user_id=user["id"], top_k=TOP_K)
        shown = [next(d for d in candidates if d["destination_id"] == r["destination_id"]) for r in ranked]
        rank = simulate_click(user, shown, appeal, rngs["bandit"])
        clicks["bandit"].append(rank is not None)
        if rank is not None:
            bandit.feedback(user["id"], shown[rank - 1]["destination_id"], "click", rec_id=rec_id)
        bandit.close_list(rec_id)      # session over (on the website: next search or 24 h timeout)

    return clicks, bandit, appeal, destinations


def main():
    parser = argparse.ArgumentParser(description="SIMULATED comparison of TripWise rankers")
    parser.add_argument("--sessions", type=int, default=4000)
    parser.add_argument("--users", type=int, default=250)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--hint", type=float, default=0.6,
                        help="how much the dataset popularity agrees with what users really like (0-1)")
    args = parser.parse_args()

    print("SIMULATED USERS - not real feedback. The live model (bandit_state.json) is not changed.\n")
    clicks, bandit, appeal, destinations = run(args.sessions, args.users, args.seed, args.hint)

    window = max(1, args.sessions // 8)
    print(f"Click-through rate per block of {window} sessions (share of sessions with a click):\n")
    print(f"{'sessions':>14} {'random':>9} {'content':>9} {'contextual TS':>14} {'oracle*':>9}")
    rows = []
    for start in range(0, args.sessions, window):
        end = min(args.sessions, start + window)
        r = {name: float(np.mean(values[start:end])) for name, values in clicks.items()}
        rows.append({"from": start + 1, "to": end, **r})
        print(f"{start + 1:>6}-{end:<7} {r['random']:>9.3f} {r['content']:>9.3f} {r['bandit']:>14.3f} {r['oracle']:>9.3f}")

    total = {name: float(np.mean(values)) for name, values in clicks.items()}
    last = {name: float(np.mean(values[-window:])) for name, values in clicks.items()}
    print(f"\n{'overall':>14} {total['random']:>9.3f} {total['content']:>9.3f} {total['bandit']:>14.3f} {total['oracle']:>9.3f}")
    second = {name: float(np.mean(values[len(values) // 2:])) for name, values in clicks.items()}
    print(f"{'second half':>14} {second['random']:>9.3f} {second['content']:>9.3f} {second['bandit']:>14.3f} {second['oracle']:>9.3f}")
    print("* oracle knows every user's true tastes - the best any ranker could do, shown for reference.")

    lift = (second["bandit"] / second["content"] - 1) * 100 if second["content"] else 0
    gap = second["oracle"] - second["content"]
    captured = (second["bandit"] - second["content"]) / gap * 100 if gap > 0 else 0
    print(f"\nSecond half: contextual TS vs content-based {lift:+.1f}% clicks; "
          f"it captures {captured:.0f}% of the possible improvement over content-based.")

    # Does the learned rating track the hidden appeal better than the dataset popularity?
    ids = [d["destination_id"] for d in destinations if bandit.popularity(d["destination_id"])["impressions"] >= 20]
    if len(ids) >= 10:
        hidden = [appeal[i] for i in ids]
        dataset = [float(next(d for d in destinations if d["destination_id"] == i)["popularity"]) for i in ids]
        learned = [bandit.popularity(i)["popularity"] for i in ids]
        print(f"\nDestinations shown 20+ times: {len(ids)}")
        print(f"Correlation with hidden appeal - dataset popularity: {np.corrcoef(hidden, dataset)[0, 1]:.3f}"
              f" | learned popularity: {np.corrcoef(hidden, learned)[0, 1]:.3f}")

    print("\nLearned weights:", json.dumps(bandit.weights()))

    out = BASE_DIR / "simulation_results.csv"
    with open(out, "w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=["from", "to", "random", "content", "bandit", "oracle"])
        writer.writeheader()
        writer.writerows(rows)
    print(f"\nSaved per-block click-through rates to {out.name} (label it SIMULATED in reports).")


if __name__ == "__main__":
    main()
