# One container runs both parts of TripWise:
#   - the Python recommendation + bandit API on 127.0.0.1:8000 (internal only)
#   - the Node.js website on $PORT (the public URL)
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    NODE_ENV=production

WORKDIR /app

COPY TripWise-Data-Preparation/recommendation_model/requirements.txt TripWise-Data-Preparation/recommendation_model/requirements.txt
RUN pip install --no-cache-dir -r TripWise-Data-Preparation/recommendation_model/requirements.txt

COPY TripWise-Website/package.json TripWise-Website/package-lock.json TripWise-Website/
RUN cd TripWise-Website && npm ci --omit=dev

COPY TripWise-Data-Preparation/processed TripWise-Data-Preparation/processed
COPY TripWise-Data-Preparation/recommendation_model TripWise-Data-Preparation/recommendation_model
COPY TripWise-Website TripWise-Website
COPY start.sh start.sh
RUN chmod +x start.sh

# On the server the data is here (your laptop keeps using its own .env)
ENV DATASET_PATH=/app/TripWise-Data-Preparation/processed/destinations_clean.json \
    ATTRACTIONS_PATH=/app/TripWise-Data-Preparation/processed/attractions_clean.json \
    ACCOMMODATIONS_PATH=/app/TripWise-Data-Preparation/processed/accommodations_clean.json \
    PORT=10000
EXPOSE 10000

CMD ["./start.sh"]
