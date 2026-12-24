# The controller runs on plain node: it spawns git, ssh, ssh-keyscan, ssh-keygen, mariadb-dump,
# mariadb, ytt, ps and sh, never ansible or python (playbooks run on an RTE, built in ansibleforms/rte).
# The images are pinned by DIGEST, not by tag alone : a new build moves the tag, and
# without the pin that would silently change what every application build starts from - with
# no commit here to show for it. Dependabot proposes a new pin as a pull request. The tags have
# the full version : Dependabot takes a closed pull request as the answer for its tag, and would
# stop proposing pins for a moving one.
#
#   docker pull debian:13.8-slim
#   docker inspect --format='{{index .RepoDigests 0}}' debian:13.8-slim
#
# ytt renders forms when USE_YTT=1. Built from its module (ytt/go.mod) : Dependabot moves its
# version there and the go it is built with here, which it does not for a downloaded binary. The
# version is set as ytt's own release does : a template may ask for a minimum one
FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS ytt
WORKDIR /src
COPY ytt/go.mod ytt/go.sum ./
RUN version="$(go list -m -f '{{.Version}}' carvel.dev/ytt)" \
 && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X carvel.dev/ytt/pkg/version.Version=${version#v}" \
      -o /ytt carvel.dev/ytt/cmd/ytt \
 && /ytt version

# the binary alone, for the release's bundle (release.yml : --target ytt-binary --output)
FROM scratch AS ytt-binary
COPY --from=ytt /ytt /ytt

# the jq the server runs (lib/jq.js) : node-jq brings one of its own, whose version only moves with
# that package. From here Dependabot moves it, and CI runs the server's tests on it
FROM ghcr.io/jqlang/jq:1.8.2@sha256:b9c68867e5766576263a222e91db3de422d802069c7af70440e667a95344e486 AS jq

# plain Debian with the node binary alone, not the node image : that one brings npm, which the app
# never runs and whose own modules every scanner reports. Removed in a layer of ours, its files
# would still be in the layer below, on the host's disk
FROM debian:13.8-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS nodebase

# the user the node image has, with the same uid and gid : volumes keep their owner
RUN groupadd --gid 1000 node && useradd --uid 1000 --gid node --shell /bin/bash --create-home node

# upgrade : the pinned base is as old as its pin, and the weekly refresh (refresh-images.yml)
# rebuilds a release to pick up Debian's security fixes. libatomic1 and libstdc++6 : node's own
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends libatomic1 libstdc++6 git openssh-client mariadb-client procps ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

##################################################
# builder stage
# intermediate build to compile the client application with vite
# can run in parallel with base stage

FROM node:26.15.1-trixie@sha256:92161bd46fb90ae229ff170d73c37f231bb152f52d2264b72b8ac5d00c760f21 AS tmp_builder

# Build arguments for git SHA, build time and version. VERSION is empty for a local build,
# which leaves server/package.json as the version shown ; CI passes the release or
# release candidate version (see .github/workflows/publish.yml)
ARG GIT_SHA=unknown
ARG BUILD_TIME=unknown
ARG VERSION=

########## prep client ###########

# Use /app/client
WORKDIR /app/client

# Copy client package.json and package-lock.json to /app/client
COPY ./client/package*.json ./

# install node modules for client
RUN npm ci

# copy all
COPY ./client ./

# the form engine shared with the server - the client imports it as @engine
# (../server/src/lib/formEngine), and the server itself is only copied further down
COPY ./server/src/lib/formEngine /app/server/src/lib/formEngine

# The client's build-info.json, BEFORE the build, in client/ (not dist/, which vite empties) :
# vite.config.mjs bakes it into the bundle, so the running client knows its own build (issue
# #660). It is no longer served as a file. An empty version : package.json's.
RUN printf '{"version": "%s", "gitSha": "%s", "dirty": false, "buildTime": "%s"}\n' "$VERSION" "$GIT_SHA" "$BUILD_TIME" > build-info.json

# build client
RUN npm run build

######### prep server ##########

# Use /app/server
WORKDIR /app/server

# Copy package.json and package-lock.json to /app/server
COPY ./server/package*.json ./

# install node modules
RUN npm ci --omit=dev
COPY --from=jq /jq ./node_modules/node-jq/bin/jq

# Copy the rest of the code
COPY ./server .

# the server's build-info.json : the build /api/v2/version and the health page report
RUN printf '{"version": "%s", "gitSha": "%s", "dirty": false, "buildTime": "%s"}\n' "$VERSION" "$GIT_SHA" "$BUILD_TIME" > build-info.json

# clean files
RUN rm -f .env.*
RUN rm -rf ./views
RUN mkdir ./views

# Copy built client files to server views directory
RUN cp -r ../client/dist/. ./views


##################################################
# final build
# take base and install production app dependencies
# copy built app from intermediate

FROM nodebase AS final

# OCI image labels. image.source is what links the image on ghcr.io to this repository
# (and what Dependabot and Renovate read to find release notes); the rest shows on the
# registry pages. The version label comes from the same VERSION build argument the
# builder stage uses, empty for a local build.
ARG VERSION=
LABEL org.opencontainers.image.source="https://github.com/ansibleforms/ansibleforms" \
      org.opencontainers.image.url="https://ansibleforms.com" \
      org.opencontainers.image.documentation="https://ansibleforms.com" \
      org.opencontainers.image.title="AnsibleForms" \
      org.opencontainers.image.description="Self-service forms that run Ansible playbooks on runtime environments (ansibleforms-rte-full) and AWX/AAP/Ascender templates" \
      org.opencontainers.image.licenses="GPL-3.0" \
      org.opencontainers.image.version="${VERSION}"

# for now we still run the controller under dist..
WORKDIR /app/dist

# copy the server code, no more compiling needed sing ESM. Owned by `node` (uid 1000), the
# user the controller runs as : it writes persistent/ (forms, repositories, uploads, backups) and
# its ssh key and known_hosts in /home/node/.ssh
COPY --from=tmp_builder /usr/local/bin/node /usr/local/bin/node
COPY --from=ytt /ytt /usr/local/bin/ytt
COPY --chown=node:node --from=tmp_builder /app/server/. ./
RUN mkdir -p /app/dist/persistent /home/node/.ssh \
 && chown node:node /app/dist /app/dist/persistent /home/node/.ssh \
 && chmod 700 /home/node/.ssh

# never root : a hole in the controller or a dependency gets a user that owns only the controller's files
USER node
ENV HOME=/home/node


EXPOSE 8000

# server/healthcheck.js : /api/v2/version answers 200 without a login
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["node", "./healthcheck.js"]

# Use js files to run the application
# tini as PID 1 : it hands SIGTERM to node (which stops cleanly, src/lib/shutdown.js) and reaps
# the git and ssh processes the controller leaves behind, which node as PID 1 never does
ENTRYPOINT ["/usr/bin/tini", "--", "node", "./index.js"]
