# Everything backup and restore need, so nothing has to be installed on the server. age encrypts.
FROM postgres:17-alpine
RUN apk add --no-cache age sqlite tar
COPY images/tools.sh /usr/local/bin/cgmi-tools
RUN chmod 755 /usr/local/bin/cgmi-tools
ENTRYPOINT ["cgmi-tools"]
