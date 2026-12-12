# Checker environment lean-4.36.0-kit-0.2.0-nanoda-0.4.33 (DESIGN.md §3.2, §3.12): the environment
# lean-4.36.0-kit-0.2.0 (the official Lean 4.36.0 release, Node, lean-solana-kit v0.2.0 built read-only under
# /opt/env/kit) with one program replaced: the second kernel. The Lean release ships nanoda_bin 0.4.17; this image
# runs nanoda 0.4.33, built from upstream's source at a pinned commit with its own Cargo.lock (later versions check
# recursors, the field counts of nested inductive types and the quotient declarations more strictly, refuse a
# nested inductive type that shadows a declaration, and validate more in the reader). Lean, leanexport,
# leanchecker and the kit are byte for byte those of lean-4.36.0-kit-0.2.0, so a standard's trusted table is the
# same in both. env_hash = this image's sha256 digest (checker/envs.json).
ARG LEAN_VERSION=4.36.0
ARG LEAN_SHA256=2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb
ARG KIT_REV=490190a5da8e195a93a172203863c15a6e5abf7f
ARG NANODA_REV=7aa17cf6d5aca6a298db935f5a317076db2d1e25

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS lean
ARG LEAN_VERSION
ARG LEAN_SHA256
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl zstd \
 && curl -fsSL -o /lean.tar.zst https://github.com/leanprover/lean4/releases/download/v$LEAN_VERSION/lean-$LEAN_VERSION-linux.tar.zst \
 && echo "$LEAN_SHA256  /lean.tar.zst" | sha256sum -c - \
 && mkdir -p /opt/lean && tar --zstd -xf /lean.tar.zst -C /opt/lean --strip-components=1 && rm /lean.tar.zst

# nanoda, from source: upstream's repository at NANODA_REV (version 0.4.33), its own Cargo.lock (--locked)
FROM rust:1.88-slim-bookworm AS nanoda
ARG NANODA_REV
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
 && git clone -q https://github.com/ammkrn/nanoda_lib /nanoda && cd /nanoda && git checkout -q "$NANODA_REV" \
 && test "$(git rev-parse HEAD)" = "$NANODA_REV" && cargo build --release --locked --bin nanoda_bin \
 && ./target/release/nanoda_bin 2>&1 | grep -q 'configuration file'

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
ARG KIT_REV
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git nodejs \
 && rm -rf /var/lib/apt/lists/* && git config --system safe.directory '*'
COPY --from=lean /opt/lean /opt/lean
COPY --from=nanoda /nanoda/target/release/nanoda_bin /opt/lean/bin/nanoda_bin
ENV PATH=/opt/lean/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/tmp
RUN git clone -q https://github.com/Lean-Client/lean-solana-kit /opt/env/kit && cd /opt/env/kit \
 && git checkout -q "$KIT_REV" && LEAN_NUM_THREADS=4 nice -n 19 lake build Kit Spec \
 && rm -rf .git .lake/packages/*/.git/objects/pack/*.pack.tmp \
 && chmod -R a+rX,go-w /opt/env
LABEL org.opencontainers.image.source=https://github.com/Lean-Client/lean-proofs
LABEL org.opencontainers.image.description="Lean Proof Market checker environment: Lean 4.36.0, lean-solana-kit v0.2.0, nanoda 0.4.33"
WORKDIR /job
