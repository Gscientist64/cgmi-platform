# Android build tools from Debian's own open-source packages. Used only to build, without a network; nothing is installed on the computer.
# Bullseye is the last Debian with all of them. It is retired, so its packages come from the archive.
FROM debian:bullseye-slim
RUN printf 'deb http://archive.debian.org/debian bullseye main\ndeb http://archive.debian.org/debian-security bullseye-security main\n' > /etc/apt/sources.list \
 && apt-get -o Acquire::Check-Valid-Until=false update && apt-get -o Acquire::Retries=4 install -y --no-install-recommends openjdk-11-jdk-headless aapt apksigner zipalign dalvik-exchange libandroid-23-java && rm -rf /var/lib/apt/lists/*
