FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV AT_GATEWAY_CONFIG=/app/gateway.config.json
EXPOSE 8787
CMD ["node", "src/server.js"]
