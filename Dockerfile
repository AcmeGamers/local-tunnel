FROM node:22-slim
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY . .
RUN npm install && npm run build

ENV NODE_ENV=production
EXPOSE 8080 8081 8082
VOLUME ["/data"]

CMD ["node", "packages/relay/dist/server.js"]
