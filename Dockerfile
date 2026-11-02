FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NAV_DATA_DIR=/data

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends nginx \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY server.py app.js index.html style.css logo.svg gunicorn.conf.py container_entrypoint.py ./
COPY nginx.conf /etc/nginx/nginx.conf

RUN mkdir -p /data

EXPOSE 5678

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
    CMD ["python", "/app/container_entrypoint.py", "--check"]

CMD ["python", "/app/container_entrypoint.py"]
