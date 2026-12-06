"""
Unit tests for the click-based bandit (run: pytest recommendation_model/tests).

They check the promises we make in BANDIT.md, so a teammate's change can't silently break them.
"""
import json
import sys
from pathlib import Path

import pytest

MODEL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MODEL_DIR))

from contextual_bandit import BanditStore, FEATURES  # noqa: E402

DATA_PATH = MODEL_DIR / "../processed/destinations_clean.json"


@pytest.fixture(scope="module")
def destinations():
    with open(DATA_PATH, "r", encoding="utf-8") as file:
        data = json.load(file)
    return data.get("destinations", []) if isinstance(data, dict) else data


@pytest.fixture()
def store(destinations):
    # In memory only: never touches bandit_state.json or a database.
    return BanditStore(destinations, state_path=None, events_path=None, seed=7, autosave=False, mongo_uri="")


def by_name(destinations, name):
    return next(d for d in destinations if d["name"] == name)


def test_starts_at_dataset_rating(store, destinations):
    for d in destinations[:50]:
        pop = store.popularity(d["destination_id"])
        assert pop["rating"] == pytest.approx(1 + 4 * d["popularity"], abs=0.01)


def test_ten_clicks_worked_example(store, destinations):
    """BANDIT.md: Visakhapatnam 3.48 -> 4.24 after 10 clicks."""
    d = by_name(destinations, "Visakhapatnam")
    assert store.popularity(d["destination_id"])["rating"] == pytest.approx(3.48, abs=0.01)
    for i in range(10):
        store.feedback(f"user-{i}", d["destination_id"], "click")
    pop = store.popularity(d["destination_id"])
    assert pop["clicks"] == 10
    assert pop["rating"] == pytest.approx(4.24, abs=0.01)


def test_rating_rises_but_never_passes_five(store, destinations):
    d = destinations[0]
    previous = store.popularity(d["destination_id"])["rating"]
    for i in range(300):
        store.feedback(f"fan-{i}", d["destination_id"], "click")
        rating = store.popularity(d["destination_id"])["rating"]
        assert previous <= rating < 5.0
        previous = rating


def test_repeat_click_within_cooldown_counts_once(store, destinations):
    d = destinations[1]
    first = store.feedback("same-user", d["destination_id"], "click")
    second = store.feedback("same-user", d["destination_id"], "click")
    assert first["counted"] is True
    assert second["counted"] is False
    assert store.popularity(d["destination_id"])["clicks"] == 1


def test_only_clicks_are_accepted(store, destinations):
    with pytest.raises(ValueError):
        store.feedback("u", destinations[0]["destination_id"], "rating")
    with pytest.raises(KeyError):
        store.feedback("u", 999999, "click")


def test_skip_above_lowers_rating_and_updates_model(store, destinations):
    state = "Karnataka"
    candidates = [d for d in destinations if d["state"] == state]
    context = {"state": state, "types": ["Historical"], "activities": ["Sightseeing"], "budget": "Budget"}
    rec_id, shown = store.recommend(context, candidates, user_id="tester", top_k=5)

    assert len(shown) == 5
    assert [item["rank"] for item in shown] == [1, 2, 3, 4, 5]
    top = shown[0]["destination_id"]
    before = store.popularity(top)["rating"]

    result = store.feedback("tester", shown[2]["destination_id"], "click", rec_id=rec_id)
    assert result["model_updates"] == 3            # 1 click + 2 skipped cards above it
    assert store.popularity(top)["skips"] == 1
    assert store.popularity(top)["rating"] < before
    assert store.state["model"]["updates"] == 3


def test_new_search_closes_old_list_with_negatives(store, destinations):
    candidates = [d for d in destinations if d["state"] == "Kerala"]
    context = {"state": "Kerala", "types": [], "activities": ["Relaxation"], "budget": "Mid-range"}
    store.recommend(context, candidates, user_id="browser", top_k=5)
    updates_before = store.state["model"]["updates"]
    store.recommend(context, candidates, user_id="browser", top_k=5)   # user searched again, no click
    assert store.state["model"]["updates"] == updates_before + 3       # top 3 unclicked = reward 0


def test_user_history_feeds_context(store, destinations):
    hampi = by_name(destinations, "Hampi")
    store.feedback("history-user", hampi["destination_id"], "click")
    user = store.state["users"]["history-user"]
    assert user["last"] == str(hampi["destination_id"])
    assert any(tag.startswith("type:") for tag in user["profile"])

    candidates = [d for d in destinations if d["state"] == "Karnataka"]
    _, shown = store.recommend({"state": "Karnataka", "types": [], "activities": [], "budget": "Budget"},
                               candidates, user_id="history-user", top_k=len(candidates))
    features = {item["destination_id"]: item["features"] for item in shown}
    assert features[hampi["destination_id"]]["seen_before"] == 1.0
    assert set(features[hampi["destination_id"]]) == set(FEATURES)


def test_state_survives_restart_in_database(destinations):
    mongomock = pytest.importorskip("mongomock")
    client = mongomock.MongoClient()
    first = BanditStore(destinations, mongo_client=client, seed=1)
    d = destinations[5]
    first.feedback("u1", d["destination_id"], "click")

    restarted = BanditStore(destinations, mongo_client=client, seed=2)
    assert restarted.popularity(d["destination_id"])["clicks"] == 1
    assert restarted.stats()["storage"] == "MongoDB"


def test_for_you_row_learns_from_history(store, destinations):
    """No form: after a visitor opens beaches, beach places should score higher for them."""
    beaches = [d for d in destinations if "Beach" in d.get("types", [])]
    others = [d for d in destinations if "Beach" not in d.get("types", [])]
    empty = {"state": None, "types": [], "activities": [], "budget": ""}

    for d in beaches[:3]:
        store.feedback("beach-lover", d["destination_id"], "click")

    _, ranked = store.recommend(empty, destinations, user_id="beach-lover", top_k=len(destinations), kind="for_you")
    affinity = {item["destination_id"]: item["features"]["history_affinity"] for item in ranked}
    beach_avg = sum(affinity[d["destination_id"]] for d in beaches[3:]) / len(beaches[3:])
    other_avg = sum(affinity[d["destination_id"]] for d in others) / len(others)
    assert beach_avg > other_avg


def test_for_you_list_does_not_close_a_search_list(store, destinations):
    candidates = [d for d in destinations if d["state"] == "Goa"]
    context = {"state": "Goa", "types": ["Beach"], "activities": [], "budget": "Mid-range"}
    rec_id, shown = store.recommend(context, candidates, user_id="both", top_k=3)
    store.recommend({"state": None, "types": [], "activities": [], "budget": ""}, destinations,
                    user_id="both", top_k=6, kind="for_you")
    assert rec_id in store.state["pending"]                  # the search list is still open
    result = store.feedback("both", shown[0]["destination_id"], "click", rec_id=rec_id)
    assert result["model_updates"] == 1

