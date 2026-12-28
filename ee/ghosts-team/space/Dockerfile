# ee/ghosts-team/space/Dockerfile: one person's space. Under the ghostfleet Team License (ee/LICENSE).
#
# Built on the VM by build.sh, which prints the resulting image id; the provisioner runs that
# id and nothing else (docs/ghosts-team.md, "3. The space"). The base is pinned by digest, the
# claude CLI by its version, and the browser by its version and its checksum, so two builds from
# one release differ only by what apt hands out that day.
#
# TO MOVE A PIN, move it here and run ee/ghosts-team/test/isolation-rig.sh: Connect Claude reads
# the program's own screen (login.mjs), and the browser's sandbox needs what seccomp.json allows,
# so a new version of either can stop working without a single error in the build.
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base

# The browser a ghost uses: Chrome for Testing, Google's own build of Chrome that never updates
# itself, for both processors. Not Debian's chromium, whose version is whatever the archive holds
# on the day of the build.
FROM base AS chrome
ARG CHROME_VERSION=159.0.8154.112
ARG CHROME_SHA256_ARM64=e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d
ARG CHROME_SHA256_X64=6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates unzip \
 && case "$(uname -m)" in \
      aarch64) p=linux-arm64; sum="$CHROME_SHA256_ARM64" ;; \
      x86_64) p=linux64; sum="$CHROME_SHA256_X64" ;; \
      *) echo "no browser is pinned for $(uname -m)" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /chrome.zip "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/${p}/chrome-${p}.zip" \
 && echo "${sum}  /chrome.zip" | sha256sum -c - \
 && unzip -q /chrome.zip -d /unpacked && mkdir -p /opt/google && mv "/unpacked/chrome-${p}" /opt/google/chrome \
# Its setuid helper is the older of Chrome's two sandboxes. No file here may raise privileges, so
# it could never work, and a browser that found it would try it first.
 && rm -f /opt/google/chrome/chrome_sandbox /opt/google/chrome/chrome-sandbox /chrome.zip

FROM base
ARG CLAUDE_CODE_VERSION=2.1.354

# What a ghost's session and the fleet underneath it need. No sudo, no compiler, no ssh server.
# The second line is what the browser links against, and two fonts: Liberation, which stands in for
# the faces most pages name, and the emoji. A page in Chinese, Japanese or Korean shows boxes: the
# fonts for those three are larger than everything else on this line together.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tmux git jq curl ca-certificates procps less \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libexpat1 libgbm1 \
      libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libudev1 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
      libxfixes3 libxkbcommon0 libxrandr2 fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g --omit=dev "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force

# /opt/google/chrome/chrome is one of the places the engine already looks (lib/browser.mjs), so
# nothing has to name it: a variable would have to survive every shell between here and a ghost.
COPY --from=chrome /opt/google/chrome /opt/google/chrome

# The ghostfleet runtime, read-only like the rest of /.
COPY runtime/ /opt/ghostfleet/

# This is a person's space, for lib/space.mjs. On the root filesystem, so nothing inside removes it.
RUN echo "ghostfleet space" > /etc/ghostfleet-space && chmod 0444 /etc/ghostfleet-space

# install.sh runs ONCE, here, exactly as on anyone's machine, with HOME=/home/ghost: it stages
# the runtime into ~/.local/libexec/ghostfleet and wires the hooks and the MCP server into
# ~/.claude. The result is kept read-only at /opt/ghostfleet-home, and entry.sh copies it into
# the person's empty volume on the first start. Every path install.sh wrote says /home/ghost,
# which is where the volume is mounted, so nothing has to be rewritten.
# Automations are an experiment elsewhere, off until somebody runs a command. A person here may have no
# terminal, and a ghost without them has no timer: it was told "automations are switched off" instead.
# EDITOR=less: a space has no editor pane, and without it --yes would fetch Neovim and LazyVim.
RUN HOME=/home/ghost EDITOR=less CLAUDE_FLEET_YES=1 bash /opt/ghostfleet/install.sh --yes \
 && HOME=/home/ghost /home/ghost/.local/bin/fleet-serve init --bind 127.0.0.1 \
 && HOME=/home/ghost /home/ghost/.local/bin/fleet-experimental enable automations \
 && mkdir -p /home/ghost/.config/ghostfleet \
 && echo ghosts > /home/ghost/.config/ghostfleet/ui-mode \
 && mv /home/ghost /opt/ghostfleet-home \
 && chmod -R a+rX /opt/ghostfleet-home

# What the person's claude.ai account would bring in by itself (managed-settings.json, beside this file).
# In /etc, on the read-only root: Claude Code lets no other settings file loosen what it says, and a
# ghost writes the ones in its home.
COPY runtime/ee/ghosts-team/space/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod 0755 /etc/claude-code && chmod 0444 /etc/claude-code/managed-settings.json

# git refuses the first commit of somebody it cannot name ("Please tell me who you are"). For the whole system, so
# that what a person sets in their home, or in one repository, goes before it.
RUN git config --system user.name "Ghost" && git config --system user.email "ghost@localhost" && chmod 0444 /etc/gitconfig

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

# CLAUDE_CONFIG_DIR, because Claude Code keeps its account in ~/.claude.json without it and in
# ~/.claude/.claude.json with it, and a ghost's session has it. A terminal the person opened before any
# ghost ran had not, so what was signed in there landed where no ghost looked.
# The last three are Claude Code's own reports to its maker. Not CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,
# which would also stop it from noticing that a usage limit was lifted.
ENV HOME=/home/ghost CLAUDE_CONFIG_DIR=/home/ghost/.claude LANG=C.UTF-8 LC_ALL=C.UTF-8 TERM=xterm-256color \
    CLAUDE_FLEET_GHOSTS_HOME=/home/ghost/ghosts \
    DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 DISABLE_FEEDBACK_COMMAND=1
WORKDIR /home/ghost
EXPOSE 8790
ENTRYPOINT ["/opt/ghostfleet/ee/ghosts-team/space/entry.sh"]
