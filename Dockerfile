ARG NODE_IMAGE=node:22-alpine
ARG GO_IMAGE=golang:1.26.11-alpine

FROM ${NODE_IMAGE} AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY web/index.html web/tsconfig.json ./
COPY web/src ./src
COPY web/public ./public
RUN npm run build

FROM ${GO_IMAGE} AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -o /out/workbench ./cmd/workbench

FROM scratch
WORKDIR /app
COPY --from=build /out/workbench ./workbench
COPY --from=web /src/web/dist ./public
USER 65532:65532
ENV WB_CONTAINER=1 WB_WEB_DIR=/app/public
EXPOSE 8080/tcp
HEALTHCHECK --interval=10s --timeout=3s --start-period=4s --retries=3 CMD ["/app/workbench", "healthcheck"]
ENTRYPOINT ["/app/workbench"]
