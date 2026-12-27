# ee/ghosts-team/test/rig/Dockerfile: a stand-in for the company's VM, for isolation-rig.sh.
# Under the ghostfleet Team License (ee/LICENSE). Ubuntu with the distro's own Docker Engine
# (rootful, with userns-remap, as docs/ghosts-team.md requires), nftables, node, and what
# host/gvisor.sh and host/disk.sh need.
FROM ubuntu:24.04@sha256:33ceb71981b602c1a7443a53469e4dba065f7503eab3078a2d7a57a2ab987517
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      docker.io nftables iproute2 nodejs curl ca-certificates procps util-linux bzip2 xfsprogs \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /etc/docker && printf '{"userns-remap":"default"}\n' > /etc/docker/daemon.json
COPY rig-init.sh /rig-init.sh
ENTRYPOINT ["/bin/sh", "/rig-init.sh"]
