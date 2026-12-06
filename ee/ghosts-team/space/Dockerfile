# ee/ghosts-team/space/Dockerfile: one person's space. Under the ghostfleet Team License (ee/LICENSE).
#
# Built on the VM by build.sh, which prints the resulting image id; the provisioner runs that
# id and nothing else (docs/ghosts-team.md, "3. The space"). The base is pinned by digest, and
# so is the claude CLI's version, so two builds from one release differ only by what apt hands
# out that day.
FROM node:22-slim@sha256:43ac6c60b8f89723f746e8a92ce91abd5017e627ce1ddfe4238355d3a30b772c

ARG CLAUDE_CODE_VERSION=2.1.336

# What a ghost's session and the fleet underneath it need. No sudo, no compiler, no ssh server.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tmux git jq curl ca-certificates procps less \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g --omit=dev "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force

# The ghostfleet runtime, read-only like the rest of /.
COPY runtime/ /opt/ghostfleet/

# install.sh runs ONCE, here, exactly as on anyone's machine, with HOME=/home/ghost: it stages
# the runtime into ~/.local/libexec/ghostfleet and wires the hooks and the MCP server into
# ~/.claude. The result is kept read-only at /opt/ghostfleet-home, and entry.sh copies it into
# the person's empty volume on the first start. Every path install.sh wrote says /home/ghost,
# which is where the volume is mounted, so nothing has to be rewritten.
# EDITOR=less: a space has no editor pane, and without it --yes would fetch Neovim and LazyVim.
RUN HOME=/home/ghost EDITOR=less CLAUDE_FLEET_YES=1 bash /opt/ghostfleet/install.sh --yes \
 && HOME=/home/ghost /home/ghost/.local/bin/fleet-serve init --bind 127.0.0.1 \
 && mkdir -p /home/ghost/.config/ghostfleet \
 && echo ghosts > /home/ghost/.config/ghostfleet/ui-mode \
 && mv /home/ghost /opt/ghostfleet-home \
 && chmod -R a+rX /opt/ghostfleet-home

# One passwd and group entry per uid the provisioner hands out (provisioner/spec.mjs UID_MIN..
# UID_MAX): the root filesystem cannot be written at run time, and tmux, git and node's
# os.userInfo() all ask the system who they are. The image's own `node` user (1000) is
# removed, so no uid inside means anything but "a ghost".
RUN userdel -r node 2>/dev/null || true \
 && for u in $(seq 20001 21000); do \
      echo "ghost:x:${u}:${u}:ghost:/home/ghost:/bin/bash" >> /etc/passwd; \
      echo "ghost:x:${u}:" >> /etc/group; \
    done \
 && mkdir -p /home/ghost && chmod 0755 /home/ghost \
# No file in the image may raise privileges: setuid and setgid bits come off everything, so
# no-new-privileges is the second wall, not the only one.
 && find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
 && chmod 0755 /opt/ghostfleet/ee/ghosts-team/space/entry.sh

ENV HOME=/home/ghost LANG=C.UTF-8 LC_ALL=C.UTF-8 TERM=xterm-256color \
    CLAUDE_FLEET_GHOSTS_HOME=/home/ghost/ghosts \
    DISABLE_AUTOUPDATER=1
WORKDIR /home/ghost
EXPOSE 8790
ENTRYPOINT ["/opt/ghostfleet/ee/ghosts-team/space/entry.sh"]
