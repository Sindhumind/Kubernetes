FROM node:20-slim

RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable

WORKDIR /app

COPY package.json ./
RUN pnpm config set dangerously-allow-all-builds true && pnpm install

COPY prisma ./prisma
COPY tsconfig.json ./
COPY src ./src

RUN pnpm exec prisma generate && pnpm exec tsc

EXPOSE 3001
CMD ["node", "dist/index.js"]
