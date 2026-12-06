
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

from recommend import (
    destinations,
    recommend_destinations
)
from contextual_bandit import BanditStore

# Online learning model: Contextual Thompson Sampling + click-based popularity.
bandit = BanditStore(destinations)

app = FastAPI(
    title="TripWise Recommendation API",
    description="API for personalized, state-based travel recommendations",
    version="1.2.0"
)


# -----------------------------------------
# 1. REQUEST MODEL
# -----------------------------------------

class RecommendationRequest(BaseModel):

    state: str = Field(min_length=1)

    types: List[str] = Field(default_factory=list)

    activities: List[str] = Field(default_factory=list)

    budget: str = "Mid-range"

    top_k: int = Field(default=5, ge=1, le=20)

    # Anonymous id of the visitor (set by the website in a cookie).
    user_id: Optional[str] = Field(default=None, max_length=64)

    # "bandit" = Contextual Thompson Sampling (default), "content" = original content-based ranking.
    model: str = "bandit"


class ForYouRequest(BaseModel):

    # Anonymous id of the visitor (set by the website in a cookie).
    user_id: Optional[str] = Field(default=None, max_length=64)

    top_k: int = Field(default=6, ge=1, le=12)


class FeedbackRequest(BaseModel):

    user_id: Optional[str] = Field(default=None, max_length=64)

    destination_id: int

    # Only clicks are used as feedback.
    event: str = "click"

    # Id of the recommendation list the click came from (lets the model learn from context).
    rec_id: Optional[str] = Field(default=None, max_length=40)


# -----------------------------------------
# 2. HEALTH CHECK
# -----------------------------------------

@app.get("/")
def home():

    return {
        "message": "TripWise Recommendation API is running!",
        "total_destinations": len(destinations)
    }


# -----------------------------------------
# 3. STATE-BASED CONTENT RECOMMENDATIONS
# -----------------------------------------

@app.post("/recommend/content")
def get_content_recommendations(request: RecommendationRequest):

    try:

        selected_state = request.state.strip()

        if not selected_state:
            raise HTTPException(
                status_code=400,
                detail="Please select a state."
            )

        state_destinations = [
            destination
            for destination in destinations
            if str(destination.get("state", "")).strip().lower()
            == selected_state.lower()
        ]

        if not state_destinations:
            raise HTTPException(
                status_code=404,
                detail=f"No destinations found for {selected_state}."
            )

        budget_mapping = {
            "budget": "Budget",
            "mid-range": "Mid-range",
            "mid range": "Mid-range",
            "moderate": "Mid-range",
            "luxury": "Luxury"
        }

        normalized_budget = budget_mapping.get(
            request.budget.strip().lower()
        )

        if not normalized_budget:
            raise HTTPException(
                status_code=400,
                detail="Budget must be Budget, Mid-range, or Luxury."
            )

        user = {
            "types": request.types,
            "activities": request.activities,
            "budget": normalized_budget,
            "top_k": request.top_k
        }

        if request.model.strip().lower() == "content":

            recommendations = recommend_destinations(
                user,
                state_destinations
            )

            return {
                "success": True,
                "model": "content_based",
                "selected_state": selected_state,
                "total_destinations_in_state": len(state_destinations),
                "recommendation_count": len(recommendations),
                "recommendations": recommendations
            }

        # Content scores for every destination in the state (kept for display and comparison).
        content = recommend_destinations(
            {**user, "top_k": len(state_destinations)},
            state_destinations
        )
        content_by_id = {item["destination_id"]: item for item in content}

        rec_id, ranked = bandit.recommend(
            {"state": selected_state, **user},
            state_destinations,
            user_id=request.user_id,
            top_k=request.top_k,
            content_scores={k: v["score"] for k, v in content_by_id.items()}
        )

        recommendations = [
            {**content_by_id[item["destination_id"]], **item}
            for item in ranked
        ]

        return {
            "success": True,
            "model": "contextual_thompson_sampling",
            "rec_id": rec_id,
            "selected_state": selected_state,
            "total_destinations_in_state": len(state_destinations),
            "recommendation_count": len(recommendations),
            "recommendations": recommendations
        }

    except HTTPException:
        raise

    except Exception as error:

        print("Recommendation error:", error)

        raise HTTPException(
            status_code=500,
            detail="Unable to generate recommendations."
        )


# -----------------------------------------
# 4. AVAILABLE PREFERENCES AND STATES
# -----------------------------------------

@app.get("/preferences")
def get_preferences():

    all_states = sorted({
        destination.get("state", "").strip()
        for destination in destinations
        if destination.get("state")
        and destination.get("state").strip()
    })

    all_types = sorted({
        item
        for destination in destinations
        for item in destination.get("types", [])
    })

    all_activities = sorted({
        item
        for destination in destinations
        for item in destination.get("activities", [])
    })

    return {
        "states": all_states,
        "types": all_types,
        "activities": all_activities,
        "budgets": [
            "Budget",
            "Mid-range",
            "Luxury"
        ]
    }


# -----------------------------------------
# 5. ONLINE LEARNING: FEEDBACK, POPULARITY, MODEL STATS
# -----------------------------------------

@app.post("/feedback")
def record_feedback(request: FeedbackRequest):

    try:
        result = bandit.feedback(
            request.user_id,
            request.destination_id,
            request.event,
            rec_id=request.rec_id
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="Destination not found.")
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))

    return {"success": True, **result}


@app.get("/popularity")
def get_popularity(ids: Optional[str] = Query(default=None, description="Comma-separated destination ids; empty = all")):

    if ids:
        wanted = [part.strip() for part in ids.split(",") if part.strip()][:400]
    else:
        wanted = [str(d["destination_id"]) for d in destinations]

    return {
        "success": True,
        "popularity": {
            key: bandit.popularity(key)
            for key in wanted
            if key in bandit.destinations
        }
    }


@app.get("/bandit/stats")
def get_bandit_stats():

    return {"success": True, **bandit.stats()}


@app.post("/bandit/reset")
def reset_bandit(confirm: str = Query(default="")):

    if confirm != "RESET":
        raise HTTPException(status_code=400, detail="Add ?confirm=RESET to erase all learned clicks.")

    bandit.reset()
    return {"success": True, "message": "Bandit model and popularity counts were reset."}


# -----------------------------------------
# 6. "PICKED FOR YOU": NO FORM, CONTEXT = THIS VISITOR'S CLICK HISTORY
# -----------------------------------------

@app.post("/recommend/for-you")
def get_for_you(request: ForYouRequest):
    """
    Rank all destinations for one visitor using only their click history and live popularity.

    A new visitor gets popular places (with some exploration). After they open a few
    destinations, places similar to those rise: the history_affinity and similar_to_last
    features carry the context.
    """

    user = bandit.state["users"].get(str(request.user_id)) if request.user_id else None
    personalised = bool(user and user.get("clicked"))

    # Show places they haven't opened yet (unless that leaves too few).
    opened = set(user.get("clicked", {})) if user else set()
    candidates = [d for d in destinations if str(d["destination_id"]) not in opened]
    if len(candidates) < request.top_k:
        candidates = destinations

    rec_id, ranked = bandit.recommend(
        {"state": None, "types": [], "activities": [], "budget": ""},
        candidates,
        user_id=request.user_id,
        top_k=request.top_k,
        kind="for_you"
    )

    by_id = {d["destination_id"]: d for d in destinations}
    recommendations = []
    for item in ranked:
        destination = by_id[item["destination_id"]]
        recommendations.append({
            **item,
            "destination": destination.get("name"),
            "state": destination.get("state"),
            "types": destination.get("types", [])[:3],
            "price_level": destination.get("price_level"),
        })

    return {
        "success": True,
        "model": "contextual_thompson_sampling",
        "rec_id": rec_id,
        "personalised": personalised,
        "recommendations": recommendations
    }
