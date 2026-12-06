
import json
import math
from pathlib import Path

import recommend as baseline
import bandit as ts


# =========================================
# 1. CONFIGURATION
# =========================================

BASE_DIR = Path(__file__).resolve().parent

JUDGMENT_PATH = BASE_DIR / "relevance_judgments.json"

TOP_K = 5

TEST_PROFILES = [
    {
        "profile_id": "P1",
        "types": ["Nature", "Mountain"],
        "activities": ["Hiking", "Photography"],
        "budget": "Budget",
        "top_k": TOP_K
    },
    {
        "profile_id": "P2",
        "types": ["Beach", "Nature"],
        "activities": ["Swimming", "Relaxation"],
        "budget": "Mid-range",
        "top_k": TOP_K
    },
    {
        "profile_id": "P3",
        "types": ["Historical", "Cultural"],
        "activities": ["Sightseeing", "Photography"],
        "budget": "Mid-range",
        "top_k": TOP_K
    },
    {
        "profile_id": "P4",
        "types": ["Wildlife", "Nature"],
        "activities": ["Adventure", "Photography"],
        "budget": "Budget",
        "top_k": TOP_K
    }
]


# =========================================
# 2. GENERATE RECOMMENDATIONS
# =========================================

def generate_recommendations(user, bandit_model):

    baseline_results = baseline.recommend_destinations(
        user,
        baseline.destinations
    )

    bandit_results = ts.select_top_destinations(
        user,
        ts.destinations,
        bandit_model
    )

    return baseline_results[:TOP_K], bandit_results[:TOP_K]


# =========================================
# 3. COLLECT RELEVANCE JUDGMENTS
# =========================================

def load_judgments():

    if JUDGMENT_PATH.exists():

        with open(JUDGMENT_PATH, "r", encoding="utf-8") as file:
            return json.load(file)

    return {}


def collect_judgments(profile, baseline_results, bandit_results, judgments):

    profile_id = profile["profile_id"]

    if profile_id not in judgments:
        judgments[profile_id] = {}

    combined = {}

    for item in baseline_results + bandit_results:

        destination_id = str(item["destination_id"])

        combined[destination_id] = item["destination"]

    print("\n========== RELEVANCE JUDGMENTS ==========")
    print("Profile:", profile_id)
    print("Rate each destination from 0 to 3.")

    for destination_id, destination_name in combined.items():

        if destination_id in judgments[profile_id]:
            continue

        while True:

            print(f"\nDestination: {destination_name}")

            print("0 = Not relevant")
            print("1 = Slightly relevant")
            print("2 = Relevant")
            print("3 = Highly relevant")

            try:
                rating = int(input("Your rating: "))

                if rating not in [0, 1, 2, 3]:
                    raise ValueError

                judgments[profile_id][destination_id] = rating
                break

            except ValueError:
                print("Please enter only 0, 1, 2, or 3.")

    with open(JUDGMENT_PATH, "w", encoding="utf-8") as file:
        json.dump(judgments, file, indent=4)

    return judgments[profile_id]


# =========================================
# 4. EVALUATION METRICS
# =========================================

def calculate_metrics(recommendations, relevance, all_judged_ids):

    ranked_ids = [
        str(item["destination_id"])
        for item in recommendations[:TOP_K]
    ]

    ratings = [
        relevance.get(destination_id, 0)
        for destination_id in ranked_ids
    ]

    # Relevant means rating >= 2
    relevant_count = sum(
        1 for rating in ratings if rating >= 2
    )

    precision = relevant_count / TOP_K

    # Pooled Recall: relevant destinations in this ranking
    # divided by relevant destinations in the judged union.
    total_relevant = sum(
        1 for destination_id in all_judged_ids
        if relevance.get(destination_id, 0) >= 2
    )

    recall = (
        relevant_count / total_relevant
        if total_relevant > 0 else 0.0
    )

    hit_rate = 1.0 if relevant_count > 0 else 0.0

    # Graded NDCG
    dcg = 0.0

    for rank, rating in enumerate(ratings, start=1):

        gain = (2 ** rating) - 1

        dcg += gain / math.log2(rank + 1)

    ideal_ratings = sorted(
        [
            relevance.get(destination_id, 0)
            for destination_id in all_judged_ids
        ],
        reverse=True
    )[:TOP_K]

    idcg = sum(
        ((2 ** rating) - 1) / math.log2(rank + 1)
        for rank, rating in enumerate(ideal_ratings, start=1)
    )

    ndcg = dcg / idcg if idcg > 0 else 0.0

    return {
        "Precision@5": precision,
        "Pooled Recall@5": recall,
        "NDCG@5": ndcg,
        "Hit Rate@5": hit_rate
    }


# =========================================
# 5. MAIN EVALUATION
# =========================================

def main():

    print("\n========== TRIPWISE MODEL EVALUATION ==========")

    print("Baseline destinations:", len(baseline.destinations))
    print("Bandit destinations:", len(ts.destinations))

    if len(baseline.destinations) != len(ts.destinations):
        print("Destination datasets do not match!")
        return

    bandit_model = ts.load_model()

    judgments = load_judgments()

    baseline_scores = []
    bandit_scores = []

    for profile in TEST_PROFILES:

        print("\n\n========================================")
        print("Evaluating profile:", profile["profile_id"])
        print("Types:", profile["types"])
        print("Activities:", profile["activities"])
        print("Budget:", profile["budget"])

        baseline_results, bandit_results = generate_recommendations(
            profile,
            bandit_model
        )

        print("\n--- BASELINE TOP 5 ---")

        for rank, item in enumerate(baseline_results, start=1):
            print(f"{rank}. {item['destination']}")

        print("\n--- THOMPSON SAMPLING TOP 5 ---")

        for rank, item in enumerate(bandit_results, start=1):
            print(f"{rank}. {item['destination']}")

        profile_judgments = collect_judgments(
            profile,
            baseline_results,
            bandit_results,
            judgments
        )

        judged_ids = list(profile_judgments.keys())

        baseline_metrics = calculate_metrics(
            baseline_results,
            profile_judgments,
            judged_ids
        )

        bandit_metrics = calculate_metrics(
            bandit_results,
            profile_judgments,
            judged_ids
        )

        baseline_scores.append(baseline_metrics)
        bandit_scores.append(bandit_metrics)

    # =====================================
    # 6. FINAL COMPARISON
    # =====================================

    metric_names = [
        "Precision@5",
        "Pooled Recall@5",
        "NDCG@5",
        "Hit Rate@5"
    ]

    print("\n\n========== FINAL COMPARISON ==========")

    print(
        f"{'Metric':<20}"
        f"{'Baseline':>14}"
        f"{'Thompson TS':>16}"
    )

    for metric in metric_names:

        baseline_average = sum(
            result[metric] for result in baseline_scores
        ) / len(baseline_scores)

        bandit_average = sum(
            result[metric] for result in bandit_scores
        ) / len(bandit_scores)

        print(
            f"{metric:<20}"
            f"{baseline_average:>14.4f}"
            f"{bandit_average:>16.4f}"
        )

    print("\nEvaluation completed.")
    print("Judgments saved in:", JUDGMENT_PATH.name)


if __name__ == "__main__":
    main()
