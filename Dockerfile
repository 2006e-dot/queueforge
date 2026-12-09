FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/backend/package.json apps/backend/
COPY apps/worker/package.json apps/worker/
COPY apps/frontend/package.json apps/frontend/
COPY packages/shared/package.json packages/shared/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production AGENT_PYTHON=/opt/queueforge-agent/bin/python
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3-venv \
    && rm -rf /var/lib/apt/lists/*
COPY apps/backend/agent/requirements.txt /tmp/queueforge-agent-requirements.txt
RUN python3 -m venv /opt/queueforge-agent \
    && /opt/queueforge-agent/bin/python -m pip install --no-cache-dir -r /tmp/queueforge-agent-requirements.txt
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps ./apps
COPY --from=build --chown=node:node /app/packages ./packages
USER node
EXPOSE 4000
CMD ["node", "apps/backend/dist/index.js"]
