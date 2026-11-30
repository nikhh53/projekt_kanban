FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json tsconfig.client.json ./
COPY src ./src
COPY client ./client
RUN npx tsc -p tsconfig.json && npx tsc -p tsconfig.client.json

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY public ./public
# Datenbank und Bilder liegen im Volume /data, das dem Benutzer node gehören muss.
RUN mkdir /data && chown node:node /data
USER node
CMD ["node", "dist/server/index.js"]
