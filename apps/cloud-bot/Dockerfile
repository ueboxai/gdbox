FROM debian:bookworm-slim
ARG GODOT_VERSION=4.6.1
ARG GODOT_SHA256=cecd0cb6b55e931318a9d7237dc4197d69ea914966787a454808523626e2789f
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl unzip python3 xvfb xauth libgl1 libgl1-mesa-dri \
    libx11-6 libxcursor1 libxinerama1 libxrandr2 libxi6 libxrender1 \
    libxkbcommon0 libfontconfig1 fonts-dejavu-core fonts-wqy-microhei libasound2 \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; asset="Godot_v${GODOT_VERSION}-stable_linux.x86_64"; \
    curl --fail --location --retry 3 "https://github.com/godotengine/godot-builds/releases/download/${GODOT_VERSION}-stable/${asset}.zip" -o /tmp/godot.zip; \
    echo "${GODOT_SHA256}  /tmp/godot.zip" | sha256sum -c -; \
    unzip -p /tmp/godot.zip "$asset" > /usr/local/bin/godot; \
    chmod 755 /usr/local/bin/godot; rm /tmp/godot.zip; godot --version
RUN mkdir /workspace && chown 10001:10001 /workspace
COPY resources/godot/gdbox_run.gd resources/godot/gdbox_load_check.gd /opt/gdbox/
COPY apps/cloud-bot/worker.py apps/cloud-bot/source_store.py /opt/gdbox/
USER 10001:10001
ENV HOME=/tmp LIBGL_ALWAYS_SOFTWARE=1 PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python3", "/opt/gdbox/worker.py"]
