FROM alpine:3.22
RUN apk add --no-cache build-base file
WORKDIR /build
COPY streamer.c .
RUN gcc -Os -static -Wall -Wextra \
    -o pluto-streamer streamer.c \
    && strip pluto-streamer
RUN file pluto-streamer
RUN ./pluto-streamer --version
