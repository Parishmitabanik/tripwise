
import json
from datetime import datetime, timezone
from pathlib import Path


# -----------------------------------------
# 1. LOAD DESTINATION DATA
# -----------------------------------------

DATA_PATH = (
    Path(__file__).resolve().parent
    / "../processed/destinations_clean.json"
)

with open(DATA_PATH, "r", encoding="utf-8") as file:
    destinations = json.load(file)

if isinstance(destinations, dict):
    destinations = destinations.get("destinations", [])

print(f"Loaded {len(destinations)} destinations.")


# -----------------------------------------
# 2. USER PREFERENCES
# -----------------------------------------

def get_user_preferences():

    print("\n========== PLAN YOUR TRIP ==========")

    print("\nAvailable destination types:")
    print("Mountain, Nature, Beach, Historical, Cultural, Religious, Wildlife")

    types = input(
        "\nWhat type of destinations do you prefer? "
        "(Enter comma-separated values): "
    ).strip()

    print("\nAvailable activities:")
    print("Hiking, Photography, Sightseeing, Shopping, Adventure, Relaxation")

    activities = input(
        "\nWhat activities do you enjoy? "
        "(Enter comma-separated values): "
    ).strip()

    print("\nAvailable budgets:")
    print("Budget, Mid-range, Luxury")

    budget_options = {
        "budget": "Budget",
        "mid-range": "Mid-range",
        "mid range": "Mid-range",
        "moderate": "Mid-range",
        "luxury": "Luxury"
    }

    while True:

        budget_input = input(
            "\nEnter your budget (Budget/Mid-range/Luxury): "
        ).strip().lower()

        if budget_input in budget_options:
            budget = budget_options[budget_input]
            break

        print("Invalid budget. Please enter Budget, Mid-range, or Luxury.")

    top_k_input = input(
        "\nHow many recommendations do you want? (1-20): "
    ).strip()

    try:
        top_k = int(top_k_input)

        if not 1 <= top_k <= 20:
            raise ValueError

    except ValueError:
        print("Invalid number. Showing top 5 recommendations.")
        top_k = 5

    user = {
        "types": [x.strip() for x in types.split(",") if x.strip()],
        "activities": [
            x.strip() for x in activities.split(",") if x.strip()
        ],
        "budget": budget,
        "top_k": top_k
    }

    return user


# -----------------------------------------
# 3. SCORING FUNCTIONS
# -----------------------------------------

def normalize_text(value):
    return str(value).strip().lower()


def calculate_match(user_preferences, destination_features):

    if not user_preferences:
        return 0.0

    user_set = {
        normalize_text(item)
        for item in user_preferences
        if str(item).strip()
    }

    destination_set = {
        normalize_text(item)
        for item in (destination_features or [])
        if str(item).strip()
    }

    if not user_set:
        return 0.0

    matching = user_set.intersection(destination_set)

    return len(matching) / len(user_set)


def calculate_budget_match(user_budget, destination_budget):

    if not user_budget:
        return 0.5

    budget_mapping = {
        "budget": "budget",
        "moderate": "mid-range",
        "mid-range": "mid-range",
        "mid range": "mid-range",
        "luxury": "luxury"
    }

    user_normalized = budget_mapping.get(
        normalize_text(user_budget),
        normalize_text(user_budget)
    )

    destination_normalized = budget_mapping.get(
        normalize_text(destination_budget),
        normalize_text(destination_budget)
    )

    return 1.0 if user_normalized == destination_normalized else 0.0


# -----------------------------------------
# 4. CONTENT-BASED RECOMMENDATION
# -----------------------------------------

def recommend_destinations(user, destinations):

    results = []

    for destination in destinations:

        type_score = calculate_match(
            user["types"],
            destination.get("types", [])
        )

        activity_score = calculate_match(
            user["activities"],
            destination.get("activities", [])
        )

        budget_score = calculate_budget_match(
            user.get("budget"),
            destination.get("price_level")
        )

        popularity_score = max(
            0.0,
            min(1.0, float(destination.get("popularity", 0)))
        )

        final_score = (
            0.35 * type_score +
            0.40 * activity_score +
            0.20 * budget_score +
            0.05 * popularity_score
        )

        matched_types = [
            item for item in destination.get("types", [])
            if normalize_text(item) in [
                normalize_text(x) for x in user["types"]
            ]
        ]

        matched_activities = [
            item for item in destination.get("activities", [])
            if normalize_text(item) in [
                normalize_text(x) for x in user["activities"]
            ]
        ]

        results.append({
            "destination_id": destination["destination_id"],
            "destination": destination["name"],
            "state": destination["state"],
            "score": final_score,
            "price_level": destination["price_level"],
            "matched_types": matched_types,
            "matched_activities": matched_activities,
            "popularity": popularity_score
        })

    results.sort(
        key=lambda item: item["score"],
        reverse=True
    )

    return results[:user["top_k"]]



# -----------------------------------------
# 5. FEEDBACK COLLECTION
# -----------------------------------------


# -----------------------------------------
# 5. IMPRESSION AND CLICK COLLECTION
# -----------------------------------------

FEEDBACK_PATH = Path(__file__).resolve().parent / "feedback.json"


def record_clicks(user, recommendations):

    if not recommendations:
        print("\nNo recommendations available.")
        return

    print("\n========== CLICK TRACKING ==========")

    print("\nWhich destinations did the user click?")
    print("Enter recommendation numbers separated by commas.")
    print("Example: 1,3")
    print("Enter 0 if no destination was clicked.")

    clicked_input = input("\nClicked destinations: ").strip()

    clicked_numbers = set()

    try:
        if clicked_input != "0":
            clicked_numbers = {
                int(x.strip())
                for x in clicked_input.split(",")
                if x.strip()
            }

        if any(
            number < 1 or number > len(recommendations)
            for number in clicked_numbers
        ):
            print("Invalid recommendation number.")
            return

    except ValueError:
        print("Invalid input. Please enter numbers separated by commas.")
        return

    if FEEDBACK_PATH.exists():
        with open(FEEDBACK_PATH, "r", encoding="utf-8") as file:
            feedback_data = json.load(file)
    else:
        feedback_data = []

    timestamp = datetime.now(timezone.utc).isoformat()

    for rank, destination in enumerate(recommendations, start=1):

        clicked = 1 if rank in clicked_numbers else 0

        record = {
            "timestamp": timestamp,
            "context": {
                "types": user["types"],
                "activities": user["activities"],
                "budget": user["budget"]
            },
            "destination_id": destination["destination_id"],
            "destination": destination["destination"],
            "rank": rank,
            "impression": 1,
            "clicked": clicked,
            "reward": clicked
        }

        feedback_data.append(record)

    with open(FEEDBACK_PATH, "w", encoding="utf-8") as file:
        json.dump(feedback_data, file, indent=4)

    print("\nClick data saved successfully!")
    print(f"Destinations displayed: {len(recommendations)}")
    print(f"Destinations clicked: {len(clicked_numbers)}")
    print(f"Destinations not clicked: {len(recommendations) - len(clicked_numbers)}")

# -----------------------------------------
# -----------------------------------------
# 6. MAIN PROGRAM
# -----------------------------------------

def main():

    user = get_user_preferences()

    recommendations = recommend_destinations(
        user,
        destinations
    )

    print("\n========== TRIPWISE RECOMMENDATIONS ==========")

    for rank, item in enumerate(recommendations, start=1):

        print(f"\n{rank}. {item['destination']}")
        print(f"   State: {item['state']}")
        print(f"   Match score: {item['score'] * 100:.2f}%")
        print(f"   Budget: {item['price_level']}")
        print(f"   Matching types: {item['matched_types']}")
        print(f"   Matching activities: {item['matched_activities']}")

    print("\n==============================================")

    record_clicks(user, recommendations)


if __name__ == "__main__":
    main()