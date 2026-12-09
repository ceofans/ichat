FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV BIND_HOST=0.0.0.0
ENV PORT=18761
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY apps/server ./apps/server
COPY packages ./packages
COPY --from=builder /app/dist ./dist
EXPOSE 18761
CMD ["sh", "-c", "node apps/server/migrate.mjs && exec node apps/server/main.mjs"]
