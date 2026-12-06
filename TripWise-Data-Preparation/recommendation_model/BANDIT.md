# TripWise online learning: clicks → rewards → rating, popularity and ranking

This explains how the website learns from user behaviour, with the exact formulas used in
`contextual_bandit.py`. Use it for the report and the viva.

## 1. Feedback = clicks per arm

Each destination is an **arm** of the bandit. The only feedback is clicks: no ratings page and no forms.

| What happens on the website | Reward | Where it is sent from |
|---|---|---|
| A recommendation list is shown | each card = 1 **impression** of that arm | Python, when ranking |
| User opens a destination page (from any card or link) | click = **1** | `public/js/destinationFeedback.js` |
| User presses "Plan a trip here" on a recommendation | click = **1** | `public/js/itinerary.js` |
| A card shown **above** the clicked card, not clicked | **0** ("skip-above") | worked out in Python |
| When a list is finished (new search or 24 h), unclicked cards in the top 3 | **0** (contextual model only) | worked out in Python |

Repeat protection: the same visitor clicking the same destination again within 30 minutes is counted once.
Visitors are identified only by a random anonymous cookie (`tw_uid`), with no login and no personal data.

Per arm the model stores: impressions, clicks, clicks that came from a recommendation list
(for click-through rate = recommended clicks ÷ impressions) and skips.

## 2. Clicks → rating and popularity (Beta–Bernoulli, one per arm)

Each destination has a Beta(α, β) distribution over "how likely a user is to click it".

```
prior:   α₀ = 10 × p        β₀ = 10 × (1 − p)        p = dataset popularity (0.18 … 0.8)
update:  α = α₀ + clicks
         β = β₀ + 0.5 × skips

popularity = α / (α + β)            (posterior mean, 0 … 1)
rating     = 1 + 4 × popularity     (shown as ★, 1 … 5; can never exceed 5)
```

The dataset popularity counts as 10 "pretend views", so a destination starts exactly at its dataset
rating and real clicks gradually take over. A skip counts half, because a skipped card is weaker
evidence than a click (the user may simply prefer another one).

**Worked example: "suppose 10 clicks, the rating increases".**
Visakhapatnam has dataset popularity p = 0.62 → α₀ = 6.2, β₀ = 3.8 → rating = 1 + 4 × 6.2/10 = **3.48 ★**.

| Clicks | α | β | Rating |
|---:|---:|---:|---:|
| 0 | 6.2 | 3.8 | 3.48 ★ |
| 1 | 7.2 | 3.8 | 3.62 ★ |
| 5 | 11.2 | 3.8 | 3.99 ★ |
| 10 | 16.2 | 3.8 | **4.24 ★** |
| 20 | 26.2 | 3.8 | 4.49 ★ |
| 50 | 56.2 | 3.8 | 4.75 ★ |

A destination at 3.8 ★ (p = 0.7) reaches 4.52 ★ after 15 clicks and 4.89 ★ after 100. α ÷ (α + β) is
always below 1, so the rating approaches 5 but never passes it. Early clicks move it most. If the
destination is often skipped instead, β grows and the rating falls. The **How it learns** page
(`/bandit`) has a slider showing this curve for any destination, and a clicks-per-arm table.

## 3. Ranking with Contextual Thompson Sampling (one shared linear model)

For a user with context *c* (state, chosen types, activities, budget, and their click history) and a
candidate destination *d*, the model builds a feature vector **x**:

| Feature | Meaning |
|---|---|
| bias | constant 1 |
| type_match | share of the user's chosen types that *d* has |
| activity_match | share of the user's chosen activities that *d* has |
| budget_match | 1 if *d*'s price level equals the user's budget |
| popularity | a **sample** from *d*'s Beta(α, β) above (exploration per destination) |
| history_affinity | similarity between *d* and everything this user clicked before (rare tags weigh more) |
| similar_to_last | similarity (Jaccard of types + activities) to the last destination the user opened |
| seen_before | 1 if the user already opened *d* |

Bayesian linear regression with Thompson sampling:

```
start:          B = 25·I,  f = 25·μ₀     (μ₀ = content-based weights: types 0.35, activities 0.40, budget 0.20, ...)
each request:   μ = B⁻¹ f
                θ ~ N(μ, v² B⁻¹)           v = 0.5 (exploration)
                score(d) = xᵀθ  for every destination in the state → show the top 5
each reward r:  B ← B + x xᵀ
                f ← f + r·x
```

Why one **shared** model instead of one model per destination (as in the earlier `bandit.py`)?
The earlier version had ~150 features and a separate 150×150 matrix per destination (a 51 MB file),
so each destination needed many clicks before it learned anything. The shared model has 8 features,
learns from every click on every destination ("users who pick activity matches click more") and stays
tiny. The per-destination part is handled by the Beta popularity, which is sampled, so lesser-known
destinations still get shown sometimes (exploration).

Before any clicks, μ₀ makes the model rank like the content-based recommender. The strong prior
(B = 25·I) stops a handful of clicks from swinging the weights wildly.

## 4. Evidence: simulation (clearly SIMULATED, not real users)

`python simulate_bandit.py` creates 250 simulated users with hidden tastes. They fill in only part of
their tastes in the form, scan cards top-down and click the first one they like. Four rankers see the
same users:

* **random**
* **content-based**: `recommend.py`, fixed
* **contextual TS**: this model, learning online
* **oracle**: knows every hidden taste, the best possible result, shown for reference

Typical result (6000 sessions, second half, share of sessions with a click; averaged over 3 seeds):

| Dataset popularity reflects real appeal… | random | content | contextual TS | oracle | share of possible gain captured |
|---|---:|---:|---:|---:|---:|
| fairly well (`--hint 0.6`, default) | 0.51 | 0.646 | 0.658 | 0.694 | ~24 % |
| poorly (`--hint 0.2`) | 0.53 | 0.649 | 0.671 | 0.723 | ~30 % |

Use the default 4000+ sessions and several seeds (`--seed`): short runs are noisy (blocks of ~125 sessions swing by ±8 points, and the model is still exploring early on).

With only ~10 destinations per state and 5 shown, even a perfect ranker gains only about 5 points over
content-based. The bandit closes roughly a quarter to a third of that gap. It helps most when the dataset's
popularity values are wrong, because it learns real popularity from clicks. Report these as
simulation results, not as user-study results.

## 5. Files

* `contextual_bandit.py`: the model (Beta popularity + shared LinTS + skip-above + user profiles)
* `api.py`: `POST /recommend/content` (now ranked by the bandit; `"model": "content"` gives the old
  ranking), `POST /feedback` (clicks), `GET /popularity`, `GET /bandit/stats`, `POST /bandit/reset?confirm=RESET`
* `bandit_state.json`: the learned model on a laptop (created automatically; delete it to start over)
* `bandit_events.jsonl`: one line per event on a laptop, useful for evaluation and the report
* Online (Render), with `MONGODB_URI` set, the same data lives in MongoDB instead: collection
  `bandit_state` (one document) and `bandit_events` (one document per event). Export it from Atlas
  for the report.
* `tests/test_bandit.py`: unit tests for the promises above (`pytest recommendation_model/tests`)
* `simulate_bandit.py`: the offline simulation above
* `bandit.py`: your earlier terminal experiment, left unchanged
