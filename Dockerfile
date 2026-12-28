# ── Stage 1: Dependencies ────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
# @nuptechs/nupidentity-sdk vive no GitHub Packages (ver .npmrc). O token de
# leitura entra só neste estágio de build; a imagem final (runner) não o herda.
ARG NPM_TOKEN
ENV NPM_TOKEN=${NPM_TOKEN}
COPY package.json package-lock.json .npmrc ./
RUN npm ci

# ── Stage 2: Build ───────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Origem do nup-energy usada nos rewrites de /energiasolar e /energy-assets.
# Os rewrites são gravados no build, então a variável entra aqui (build-arg).
# Não informada = vazia = next.config.js usa o endereço padrão.
ARG ENERGY_APP_ORIGIN
ENV ENERGY_APP_ORIGIN=${ENERGY_APP_ORIGIN}
RUN npm run build

# ── Stage 3: Production ─────────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# Copy standalone output
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
