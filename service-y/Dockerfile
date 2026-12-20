FROM node:20-slim
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable

WORKDIR /app/service-y
COPY tsconfig.base.json /app/tsconfig.base.json
COPY service-y/package.json ./
RUN pnpm config set dangerously-allow-all-builds true && pnpm install

COPY service-y/prisma ./prisma
COPY service-y/tsconfig.json ./
COPY service-y/src ./src

RUN pnpm exec prisma generate && pnpm exec tsc

RUN chown -R node:node /app
USER node

EXPOSE 3001
CMD ["node", "dist/index.js"]

