
import json
import numpy as np

from pathlib import Path
from datetime import datetime, timezone


# =========================================
# 1. FILE PATHS AND CONFIGURATION
# =========================================

BASE_DIR = Path(__file__).resolve().parent

DATA_PATH = BASE_DIR / "../processed/destinations_clean.json"

# Separate files for the upgraded experiment
FEEDBACK_PATH = BASE_DIR / "bandit_feedback_v2.json"
MODEL_PATH = BASE_DIR / "bandit_model_v2.json"

TOP_K = 5
ALPHA = 1.0

#FEATURE_COUNT = 12


# =========================================
# 2. LOAD DESTINATIONS
# =========================================

with open(DATA_PATH, "r", encoding="utf-8") as file:
    destinations = json.load(file)

if isinstance(destinations, dict):
    destinations = destinations.get("destinations", [])

print(f"Loaded {len(destinations)} destinations.")

# =========================================
# 2.1 BUILD FEATURE VOCABULARY
# =========================================

def clean_feature(value):
    return str(value).strip().casefold()


ALL_TYPES = sorted({
    clean_feature(item)
    for destination in destinations
    for item in destination.get("types", [])
    if item
})

ALL_ACTIVITIES = sorted({
    clean_feature(item)
    for destination in destinations
    for item in destination.get("activities", [])
    if item
})

BUDGET_LEVELS = ["budget", "mid-range", "luxury"]

FEATURE_COUNT = (
    1
    + 3 * len(ALL_TYPES)
    + 3 * len(ALL_ACTIVITIES)
    + 6
    + 1
    + 1
)

print("Destination types:", len(ALL_TYPES))
print("Activities:", len(ALL_ACTIVITIES))
print("New feature count:", FEATURE_COUNT)

# =========================================
# 3. USER INPUT
# =========================================

def normalize_text(value):
    return str(value).strip().lower()


def get_user_preferences():

    print("\n========== PLAN YOUR TRIP ==========")

    types = input(
        "\nPreferred destination types (comma-separated): "
    ).strip()

    activities = input(
        "Preferred activities (comma-separated): "
    ).strip()

    budget_options = {
        "budget": "Budget",
        "mid-range": "Mid-range",
        "mid range": "Mid-range",
        "moderate": "Mid-range",
        "luxury": "Luxury"
    }

    while True:

        budget_input = input(
            "Budget (Budget/Mid-range/Luxury): "
        ).strip().lower()

        if budget_input in budget_options:
            budget = budget_options[budget_input]
            break

        print("Invalid budget. Try again.")

    return {
        "types": [x.strip() for x in types.split(",") if x.strip()],
        "activities": [
            x.strip() for x in activities.split(",") if x.strip()
        ],
        "budget": budget
    }


# =========================================
# 4. FEATURE CALCULATION
# =========================================

def calculate_match(user_preferences, destination_features):

    user_set = {
        normalize_text(x) for x in user_preferences
    }

    destination_set = {
        normalize_text(x) for x in (destination_features or [])
    }

    if not user_set:
        return 0.0

    return len(user_set.intersection(destination_set)) / len(user_set)


def normalize_budget(value):

    mapping = {
        "budget": "budget",
        "moderate": "mid-range",
        "mid range": "mid-range",
        "mid-range": "mid-range",
        "luxury": "luxury"
    }

    return mapping.get(normalize_text(value), normalize_text(value))


def calculate_budget_match(user_budget, destination_budget):

    return float(
        normalize_budget(user_budget) ==
        normalize_budget(destination_budget)
    )


def one_hot_budget(budget):

    budget = normalize_budget(budget)

    return [
        float(budget == "budget"),
        float(budget == "mid-range"),
        float(budget == "luxury")
    ]


def create_context_features(user, destination):

    features = []

    # User preferences
    user_types = {
        clean_feature(item)
        for item in user.get("types", [])
    }

    user_activities = {
        clean_feature(item)
        for item in user.get("activities", [])
    }

    # Destination characteristics
    destination_types = {
        clean_feature(item)
        for item in destination.get("types", [])
    }

    destination_activities = {
        clean_feature(item)
        for item in destination.get("activities", [])
    }

    # 1. Intercept
    features.append(1.0)

    # 2. User preferred types
    features.extend([
        float(item in user_types)
        for item in ALL_TYPES
    ])

    # 3. Destination types
    features.extend([
        float(item in destination_types)
        for item in ALL_TYPES
    ])

    # 4. Matching types
    features.extend([
        float(item in user_types and item in destination_types)
        for item in ALL_TYPES
    ])

    # 5. User preferred activities
    features.extend([
        float(item in user_activities)
        for item in ALL_ACTIVITIES
    ])

    # 6. Destination activities
    features.extend([
        float(item in destination_activities)
        for item in ALL_ACTIVITIES
    ])

    # 7. Matching activities
    features.extend([
        float(item in user_activities and item in destination_activities)
        for item in ALL_ACTIVITIES
    ])

    # 8. User budget
    user_budget = normalize_budget(user.get("budget", ""))

    features.extend([
        float(user_budget == level)
        for level in BUDGET_LEVELS
    ])

    # 9. Destination price level
    destination_budget = normalize_budget(
        destination.get("price_level", "")
    )

    features.extend([
        float(destination_budget == level)
        for level in BUDGET_LEVELS
    ])

    # 10. Budget compatibility
    features.append(
        float(user_budget == destination_budget)
    )

    # 11. Popularity
    try:
        popularity = float(destination.get("popularity", 0))
    except (TypeError, ValueError):
        popularity = 0.0

    popularity = max(0.0, min(1.0, popularity))

    features.append(popularity)

    return np.array(features, dtype=float)

# =========================================
# 5. LOAD OR INITIALIZE BANDIT MODEL
# =========================================

def load_model():

    if MODEL_PATH.exists():

        with open(MODEL_PATH, "r", encoding="utf-8") as file:
            return json.load(file)

    return {}

def get_arm_state(model, destination_id):

    arm_id = str(destination_id)

    if arm_id not in model:

        model[arm_id] = {
            "A": np.eye(FEATURE_COUNT).tolist(),
            "b": np.zeros(FEATURE_COUNT).tolist()
        }

    return model[arm_id]

def validate_model(model):

    print("\n========== MODEL VALIDATION ==========")

    print("Number of arms:", len(model))

    errors = []

    for arm_id, state in model.items():

        A = np.array(state["A"], dtype=float)
        b = np.array(state["b"], dtype=float)

        if A.shape != (FEATURE_COUNT, FEATURE_COUNT):
            errors.append(
                f"Arm {arm_id}: Invalid A matrix {A.shape}"
            )

        if b.shape != (FEATURE_COUNT,):
            errors.append(
                f"Arm {arm_id}: Invalid b vector {b.shape}"
            )

    if errors:

        print("Model validation failed!")

        for error in errors:
            print(error)

        return False

    print("All model dimensions are valid!")
    print("Expected A shape:", (FEATURE_COUNT, FEATURE_COUNT))
    print("Expected b shape:", (FEATURE_COUNT,))

    return True

# =========================================
# 6. THOMPSON SAMPLING
# =========================================

def select_top_destinations(user, destinations, model):

    candidates = []

    for destination in destinations:

        destination_id = destination["destination_id"]

        state = get_arm_state(model, destination_id)

        A = np.array(state["A"], dtype=float)
        b = np.array(state["b"], dtype=float)

        # Posterior mean and covariance
        covariance = np.linalg.inv(A)
        mean = covariance @ b

        # Sample possible reward parameters
        sampled_theta = np.random.multivariate_normal(
            mean,
            ALPHA ** 2 * covariance
        )

        # Contextual feature vector
        x = create_context_features(user, destination)

        # Sampled expected reward score
        sampled_score = float(x @ sampled_theta)

        candidates.append({
            "destination_id": destination_id,
            "destination": destination["name"],
            "state": destination.get("state", "Unknown"),
            "price_level": destination.get("price_level", "Unknown"),
            "score": sampled_score,
            "features": x.tolist()
        })

    candidates.sort(
        key=lambda item: item["score"],
        reverse=True
    )

    return candidates[:min(TOP_K, len(candidates))]


# =========================================
# 7. RECORD IMPRESSIONS AND CLICKS
# =========================================

def record_feedback(user, recommendations, model):

    print("\n========== CLICK TRACKING ==========")

    print("Enter clicked recommendation numbers separated by commas.")
    print("Example: 1,3")
    print("Enter 0 if none were clicked.")

    clicked_input = input("\nClicked destinations: ").strip()

    try:

        clicked_numbers = set()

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
            print("Invalid recommendation number. No data saved.")
            return

    except ValueError:
        print("Invalid input. No data saved.")
        return

    if FEEDBACK_PATH.exists():

        with open(FEEDBACK_PATH, "r", encoding="utf-8") as file:
            feedback_data = json.load(file)

    else:
        feedback_data = []

    timestamp = datetime.now(timezone.utc).isoformat()

    for rank, item in enumerate(recommendations, start=1):

        clicked = int(rank in clicked_numbers)

        record = {
            "timestamp": timestamp,
            "context": user,
            "destination_id": item["destination_id"],
            "destination": item["destination"],
            "rank": rank,
            "impression": 1,
            "clicked": clicked,
            "reward": clicked
        }

        feedback_data.append(record)

        # Update this destination arm
        state = get_arm_state(model, item["destination_id"])

        A = np.array(state["A"], dtype=float)
        b = np.array(state["b"], dtype=float)

        x = np.array(item["features"], dtype=float)

        # Bayesian linear regression update
        A = A + np.outer(x, x)
        b = b + clicked * x

        state["A"] = A.tolist()
        state["b"] = b.tolist()

    with open(FEEDBACK_PATH, "w", encoding="utf-8") as file:
        json.dump(feedback_data, file, indent=4)

    with open(MODEL_PATH, "w", encoding="utf-8") as file:
        json.dump(model, file, indent=4)

    print("\nFeedback and model updated successfully!")
    print(f"Impressions: {len(recommendations)}")
    print(f"Clicks: {len(clicked_numbers)}")
    print(f"No clicks: {len(recommendations) - len(clicked_numbers)}")


# =========================================
# 8. MAIN PROGRAM
# =========================================
def main():

    user = get_user_preferences()

    model = load_model()

    recommendations = select_top_destinations(
        user,
        destinations,
        model
    )

    # Validate the model after all destination arms are initialized
    if not validate_model(model):
        print("Stopping because the model dimensions are incorrect.")
        return

    print("\n========== THOMPSON SAMPLING RESULTS ==========")

    for rank, item in enumerate(recommendations, start=1):

        print(f"\n{rank}. {item['destination']}")
        print(f"   State: {item['state']}")
        print(f"   Budget: {item['price_level']}")
        print(f"   Sampled reward score: {item['score']:.4f}")

    record_feedback(user, recommendations, model)


if __name__ == "__main__":
    main()

