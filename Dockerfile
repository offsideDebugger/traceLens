FROM oven/bun:1.4.5-slim

WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
# Build-time placeholder so Next.js can collect route configuration; it is a
# build arg only (not baked as a runtime ENV). Runtime DATABASE_URL is supplied
# by docker-compose or your deployment environment.
ARG DATABASE_URL=postgresql://postgres:postgres@localhost:5432/project_db
RUN mkdir -p /app/.uploads && bun run build

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV UPLOAD_DIR=/app/.uploads

EXPOSE 3000

CMD ["bun", "run", "start"]
