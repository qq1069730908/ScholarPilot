# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS frontend
WORKDIR /build/react-apple-pro
COPY react-apple-pro/package.json react-apple-pro/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY react-apple-pro/ ./
RUN npm run build

FROM ghcr.io/astral-sh/uv:0.9.22 AS uv

FROM python:3.12-slim-bookworm AS application
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    NANOBOT_SKIP_WEBUI_BUILD=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright \
    HOME=/home/scholarpilot
WORKDIR /opt/scholarpilot

RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update \
    && apt-get -o Acquire::Retries=3 install -y --no-install-recommends ca-certificates git openssh-client libmagic1 libstdc++6 libgomp1 fonts-wqy-zenhei tesseract-ocr tesseract-ocr-chi-sim \
    && rm -rf /var/lib/apt/lists/*
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node

COPY vendor/nanobot/pyproject.toml vendor/nanobot/README.md vendor/nanobot/LICENSE vendor/nanobot/THIRD_PARTY_NOTICES.md vendor/nanobot/hatch_build.py /build/nanobot/
COPY vendor/nanobot/docs/ /build/nanobot/docs/
COPY vendor/nanobot/nanobot/ /build/nanobot/nanobot/
COPY --from=frontend /build/react-apple-pro/dist/ /build/nanobot/nanobot/web/dist/
COPY research_ext/ /build/research_ext/
RUN --mount=type=bind,from=uv,source=/uv,target=/usr/local/bin/uv \
    --mount=type=cache,target=/root/.cache/uv \
    UV_CACHE_DIR=/root/.cache/uv uv pip install --system --link-mode copy /build/nanobot '/build/research_ext[figures]' \
    && rm -rf /build

FROM application AS gallery
RUN python -m research_ext.figures.prepare --root /gallery --semantic

FROM application
RUN apt-get -o Acquire::Retries=3 update \
    && apt-get -o Acquire::Retries=3 install -y --no-install-recommends libatomic1 \
    && python -m playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 1000 --shell /bin/bash scholarpilot \
    && install -d -o scholarpilot -g scholarpilot /home/scholarpilot/.nanobot
COPY --from=gallery --chown=scholarpilot:scholarpilot /gallery/ /home/scholarpilot/.nanobot/figure-gallery/
COPY docker/scholarpilot.py ./scholarpilot.py
USER scholarpilot

EXPOSE 8765
CMD ["python", "/opt/scholarpilot/scholarpilot.py", "start"]
