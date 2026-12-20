FROM node:20-slim
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable

WORKDIR /app/service-z
COPY tsconfig.base.json /app/tsconfig.base.json
COPY service-z/package.json ./
RUN pnpm config set dangerously-allow-all-builds true && pnpm install

COPY service-z/prisma ./prisma
COPY service-z/tsconfig.json ./
COPY service-z/src ./src

RUN pnpm exec prisma generate && pnpm exec tsc

RUN chown -R node:node /app
USER node

EXPOSE 3002
CMD ["node", "dist/index.js"]

