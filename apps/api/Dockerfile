# Portable production Dockerfile for @famba/api
# Works identically on Render, Railway, Fly.io, DigitalOcean, AWS ECS, GCP Cloud Run, or any VPS.
FROM node:20-alpine AS builder

WORKDIR /app

# OpenSSL is required by Prisma Client on Alpine
RUN apk add --no-cache openssl

COPY package*.json ./
COPY prisma ./prisma/

RUN npm install --include=dev

COPY tsconfig.json ./
COPY src ./src/

RUN npm run build

FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache openssl

COPY package*.json ./
COPY prisma ./prisma/

# Install production deps + pinned Prisma 5.14.0 CLI for fast, additive-only schema push on boot
RUN npm install --omit=dev \
  && npm install --no-save prisma@5.14.0 \
  && ./node_modules/.bin/prisma generate --schema=prisma/schema.prisma

COPY --from=builder /app/dist ./dist

EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const p=process.env.PORT||10000; fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Safely apply additive schema changes (never drops data) before starting Express
CMD ["sh", "-c", "./node_modules/.bin/prisma db push --schema=prisma/schema.prisma --skip-generate && exec node dist/index.js"]
