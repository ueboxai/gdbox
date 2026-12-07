FROM gdbox-cloud-worker:dev
USER root
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
    lxde-core lxterminal xterm dbus-x11 x11vnc novnc websockify firefox-esr x11-utils \
    xdg-utils scrot procps locales && sed -i '/^# zh_CN.UTF-8/s/^# //' /etc/locale.gen && locale-gen \
    && useradd -m -u 10001 -s /bin/bash bot && mkdir -p /home/bot/Desktop && chown -R bot:bot /home/bot
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends libglib2.0-bin
RUN mkdir -p /usr/share/images/desktop-base && update-alternatives --install /usr/share/images/desktop-base/desktop-background desktop-background /usr/share/lxde/wallpapers/lxde_blue.jpg 10
RUN DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends arc-theme wmctrl fonts-wqy-microhei
COPY appearance/ /opt/gdbox/appearance/
RUN mkdir -p /usr/share/themes/GDBox/openbox-3 \
    && ln -s /opt/gdbox/appearance/themerc /usr/share/themes/GDBox/openbox-3/themerc \
    && ln -s /opt/gdbox/appearance/gdbox-project.desktop /usr/share/applications/gdbox-project.desktop
COPY appearance.py /opt/gdbox/appearance.py
COPY session.py /opt/gdbox/desktop_session.py
COPY apps.py /opt/gdbox/desktop_apps.py
COPY package_service.py /opt/gdbox/package_service.py
COPY --chmod=0755 install-app /usr/local/bin/install-app
ENV HOME=/home/bot USER=bot LOGNAME=bot DISPLAY=:1 LANG=zh_CN.UTF-8
WORKDIR /home/bot
ENTRYPOINT ["python3","/opt/gdbox/package_service.py"]
