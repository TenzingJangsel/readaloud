FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
# Hugging Face Spaces expects port 7860; Render/Railway pass $PORT.
ENV PORT=7860
# Fewer malloc arenas = less memory growth across requests on the 512 MB free plan.
ENV MALLOC_ARENA_MAX=2
EXPOSE 7860
CMD uvicorn app.main:app --host 0.0.0.0 --port ${PORT}
