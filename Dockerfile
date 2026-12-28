FROM node:26-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@10
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ARG VITE_REPO_SLUG=
ENV VITE_REPO_SLUG=$VITE_REPO_SLUG
RUN pnpm build

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=4000
RUN npm install -g pnpm@10
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY --from=build /app/client/dist ./client/dist
COPY server ./server
EXPOSE 4000
VOLUME /app/data
CMD ["node", "server/index.ts"]
