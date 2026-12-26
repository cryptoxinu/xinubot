# The relay on a rented server. It holds no secret and no data: see README.md.
FROM node:26.15.0-alpine3.25@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3 AS fetch
ARG VERSION=1.7.0
RUN set -eu; \
  case "$(uname -m)" in \
    x86_64) arch=x86_64; sum=5bae9cb4a5cc08a727d2dc8cb1572908daf1311db60daff863b60cb021f53704 ;; \
    aarch64) arch=aarch64; sum=20ce9b66f2f288e6c7ae7debd3db798c9ae0d3a6d2ed3d16d7ef825377062171 ;; \
    *) echo "no relay for this processor" >&2; exit 1 ;; \
  esac; \
  wget -q -O /relay.tar.gz "https://github.com/n0-computer/iroh/releases/download/v${VERSION}/iroh-relay-v${VERSION}-${arch}-unknown-linux-musl.tar.gz"; \
  echo "${sum}  /relay.tar.gz" | sha256sum -c -; \
  mkdir /out; tar -xzf /relay.tar.gz -C /out; \
  install -m 0755 "$(find /out -type f -name iroh-relay)" /iroh-relay
# The types are taken out here: Node would load a whole compiler for it at each start, and memory is what the relay costs.
WORKDIR /door
COPY src ./src
COPY strip.mjs ./
RUN node strip.mjs src js

FROM node:26.15.0-alpine3.25@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3
COPY --from=fetch /iroh-relay /usr/local/bin/iroh-relay
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node --from=fetch /door/js ./js
USER node
ENV PORT=8080
EXPOSE 8080
CMD ["node", "--max-old-space-size=32", "--max-semi-space-size=1", "js/main.js"]
