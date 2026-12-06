# TripWise: adaptive travel recommendations for India

Final-year project, Group 10: Parishmita Banik, Alvis Khan, Jilmil Saikia, Iftikar Hussain, Anusha Sharma.

TripWise recommends Indian destinations and learns from clicks: each destination is an arm of a
**Contextual Thompson Sampling** bandit (see `TripWise-Data-Preparation/recommendation_model/BANDIT.md`).

| Folder / file | What it is |
|---|---|
| `TripWise-Website/` | Node.js + Express website |
| `TripWise-Data-Preparation/` | Data (`processed/`, `raw/`, `scripts/`) and the Python model (`recommendation_model/`) |
| `Dockerfile`, `start.sh`, `render.yaml` | Hosting: one container on Render runs both servers |
| `.github/workflows/checks.yml` | Automatic checks on every push |

## Run on your laptop (same as before)

Website: in `TripWise-Website`, keep your `.env` with the data paths, then `npm install` (first time) and `npm run dev`.

Model: in `TripWise-Data-Preparation/recommendation_model`, activate your `.venv`, then
`python -m uvicorn api:app --reload --port 8000`.
(If Windows blocks `pip.exe` / `uvicorn.exe`, always use `python -m pip …` / `python -m uvicorn …`.
If pinned versions don't install on your Python, use `python -m pip install fastapi uvicorn numpy pydantic pymongo`.)

## How changes go live (continuous deployment)

```
push to GitHub ──▶ Checks (tests + page test) ──pass──▶ Render rebuilds ──▶ live site updated
```

```
git pull                      # get teammates' changes first
git add .
git commit -m "What you changed"
git push
```

If the checks fail (red ✗ on GitHub), the live site keeps the previous working version.
Never commit `.env`, `node_modules`, `.venv` or passwords (`.gitignore` blocks them).

## Online setup (one time)

1. **MongoDB Atlas** (free, keeps the bandit's learning when the free server restarts):
   create a Free cluster → Database Access: add user → Network Access: allow `0.0.0.0/0` →
   Connect → Drivers: copy the connection string, put your password in it.
2. **Render**: sign up with GitHub → New → Blueprint → choose this repository → fill
   `MONGODB_URI` (from step 1) and `WIKI_USER_AGENT` (e.g. `TripWiseGroup10/1.0 (you@example.com)`) → Apply.
   The first build takes 5–10 minutes.

Free plan notes: the site sleeps after 15 minutes without visitors and takes about a minute to wake,
so open it before a demo. The learned clicks are kept in MongoDB, so they aren't lost.
To reset the learning, delete the document in the `bandit_state` collection in Atlas and restart the service on Render.

Data credits: Wikipedia / Wikimedia Commons (CC BY-SA) and OpenStreetMap contributors (ODbL).
