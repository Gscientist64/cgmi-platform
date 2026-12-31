# Google's Android build tools, only inside this image; nothing is installed on the computer.
# Building the image accepts the Android SDK licence (approved by the owner on 31/12/2026).
FROM eclipse-temurin:21-jdk
RUN apt-get update && apt-get install -y --no-install-recommends unzip curl python3 && rm -rf /var/lib/apt/lists/*
ENV ANDROID_HOME=/opt/android GRADLE_USER_HOME=/opt/gradle-home
RUN curl -fsSLo /tmp/g.zip https://services.gradle.org/distributions/gradle-9.9.4-bin.zip && echo "b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b  /tmp/g.zip" | sha256sum -c && unzip -q /tmp/g.zip -d /opt && ln -s /opt/gradle-9.9.4/bin/gradle /usr/local/bin/gradle && rm /tmp/g.zip \
 && curl -fsSLo /tmp/c.zip https://dl.google.com/android/repository/commandlinetools-linux-17093898_latest.zip && echo "004febf4fc1c08a429c3a8bb9811ce5b48c69652  /tmp/c.zip" | sha1sum -c && mkdir -p $ANDROID_HOME/cmdline-tools && unzip -q /tmp/c.zip -d $ANDROID_HOME/cmdline-tools && mv $ANDROID_HOME/cmdline-tools/cmdline-tools $ANDROID_HOME/cmdline-tools/latest && rm /tmp/c.zip
RUN yes | $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --licenses > /dev/null && $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager "platforms;android-36" > /dev/null
# One practice build with invented settings, so that every library is in the image and the real build needs no network.
COPY . /app
RUN sh /app/build.sh practice
