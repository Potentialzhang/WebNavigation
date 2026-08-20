FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NAV_DATA_DIR=/data

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY server.py app.js index.html style.css logo.svg ./

RUN mkdir -p /data

EXPOSE 5678

CMD ["gunicorn", "--bind", "0.0.0.0:5678", "--workers", "1", "--threads", "4", "--access-logfile", "-", "server:app"]
