FROM node:20-slim
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable

WORKDIR /app/service-x
COPY tsconfig.base.json /app/tsconfig.base.json
COPY service-x/package.json ./
RUN pnpm config set dangerously-allow-all-builds true && pnpm install

COPY service-x/prisma ./prisma
COPY service-x/tsconfig.json ./
COPY service-x/src ./src

RUN pnpm exec prisma generate && pnpm exec tsc

RUN chown -R node:node /app
USER node

EXPOSE 3000
CMD ["node", "dist/index.js"]

