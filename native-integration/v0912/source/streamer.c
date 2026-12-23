#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <signal.h>
#include <fcntl.h>
#include <dirent.h>
#include <limits.h>
#include <time.h>
#include <sys/types.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <netinet/in.h>
#include <arpa/inet.h>

#define VERSION "0.9.9.1"
#define MAX_CACHE (250ULL * 1024 * 1024)
#define MIN_FREE (250ULL * 1024 * 1024)
#define MAX_LOG (2ULL * 1024 * 1024)

static char cache[PATH_MAX];
static char ffmpeg[PATH_MAX];
static char state[32] = "idle";
static pid_t worker = -1;
static int listener_fd = -1;
static volatile sig_atomic_t running = 1;
static time_t started = 0;

static void shutdown_signal(int sig) {
    (void)sig;
    running = 0;
}

static void disable_cores(void) {
    struct rlimit r = {0, 0};
    if (setrlimit(RLIMIT_CORE, &r) != 0) {
        perror("setrlimit");
        exit(1);
    }
}

static unsigned long long free_space(void) {
    struct statvfs s;
    if (statvfs(cache, &s) != 0) return 0;
    return (unsigned long long)s.f_bavail * s.f_frsize;
}

static unsigned long long cache_size(void) {
    DIR *d = opendir(cache);
    if (!d) return 0;

    struct dirent *e;
    unsigned long long total = 0;
    char p[PATH_MAX];

    while ((e = readdir(d))) {
        struct stat s;
        if (snprintf(p, sizeof(p), "%s/%s", cache, e->d_name)
            >= (int)sizeof(p)) continue;
        if (lstat(p, &s) == 0 && S_ISREG(s.st_mode))
            total += s.st_size;
    }

    closedir(d);
    return total;
}

static int allowed_file(const char *name) {
    if (!strcmp(name, "index.m3u8")) return 1;
    if (!strcmp(name, "index.m3u8.tmp")) return 1;
    if (!strcmp(name, "ffmpeg.log")) return 1;

    if (strncmp(name, "segment-", 8)) return 0;

    const char *p = name + 8;
    int digits = 0;

    while (*p >= '0' && *p <= '9') {
        p++;
        digits++;
    }

    return digits > 0 &&
        (!strcmp(p, ".ts") || !strcmp(p, ".ts.tmp"));
}

static void clean_cache(void) {
    DIR *d = opendir(cache);
    if (!d) return;

    struct dirent *e;
    char p[PATH_MAX];

    while ((e = readdir(d))) {
        if (!allowed_file(e->d_name)) continue;

        if (snprintf(p, sizeof(p), "%s/%s",
                     cache, e->d_name) < (int)sizeof(p))
            unlink(p);
    }

    closedir(d);
}

static void stop_worker(void) {
    if (worker <= 0) return;

    kill(worker, SIGTERM);

    for (int i = 0; i < 20; i++) {
        if (waitpid(worker, NULL, WNOHANG) == worker) {
            worker = -1;
            return;
        }
        usleep(50000);
    }

    kill(worker, SIGKILL);
    waitpid(worker, NULL, 0);
    worker = -1;
}

static pid_t deliveries[32];

static void reap_deliveries(void) {
    for (int i = 0; i < 32; i++) {
        if (deliveries[i] <= 0) continue;
        pid_t r = waitpid(deliveries[i], NULL, WNOHANG);
        if (r == deliveries[i] ||
            (r < 0 && errno == ECHILD))
            deliveries[i] = 0;
    }
}

static void check_worker(void) {
    reap_deliveries();
    if (worker <= 0) return;

    int status;
    pid_t p = waitpid(worker, &status, WNOHANG);

    if (p == worker) {
        worker = -1;
        strcpy(state,
            WIFEXITED(status) && WEXITSTATUS(status) == 0
            ? "complete" : "failed");
        return;
    }

    if (cache_size() >= MAX_CACHE ||
        free_space() < MIN_FREE) {
        stop_worker();
        strcpy(state, "storage-limit");
    }
}

static int valid_source(const char *url) {
    if (strncmp(url, "https://", 8)) return 0;
    if (strlen(url) > 8192) return 0;

    for (const unsigned char *p =
         (const unsigned char *)url; *p; p++) {
        if (*p <= 32 || *p == 127) return 0;
    }

    return 1;
}

static int start_worker(const char *url) {
    if (!valid_source(url)) return -1;
    if (free_space() < MIN_FREE + 16 * 1024 * 1024)
        return -2;

    stop_worker();
    clean_cache();

    char playlist[PATH_MAX];
    char segments[PATH_MAX];
    char logfile[PATH_MAX];

    snprintf(playlist, sizeof(playlist),
             "%s/index.m3u8", cache);
    snprintf(segments, sizeof(segments),
             "%s/segment-%%05d.ts", cache);
    snprintf(logfile, sizeof(logfile),
             "%s/ffmpeg.log", cache);

    worker = fork();

    if (worker == 0) {
        disable_cores();

        int fd = open(logfile,
            O_WRONLY | O_CREAT | O_TRUNC, 0600);

        if (fd >= 0) {
            dup2(fd, STDOUT_FILENO);
            dup2(fd, STDERR_FILENO);
            close(fd);
        }

        execl(ffmpeg, ffmpeg,
            "-hide_banner",
            "-nostdin",
            "-loglevel", "error",
            "-rw_timeout", "15000000",
            "-fflags", "+genpts",
            "-dts_delta_threshold", "1",
            "-i", url,
            "-map", "0:v:0",
            "-map", "0:a:0",
            "-c", "copy",
            "-avoid_negative_ts", "make_zero",
            "-f", "hls",
            "-hls_time", "5",
            "-hls_list_size", "0",
            "-hls_playlist_type", "event",
            "-hls_flags", "temp_file",
            "-hls_segment_filename", segments,
            playlist,
            (char *)NULL);

        _exit(127);
    }

    if (worker < 0) {
        strcpy(state, "failed");
        return -3;
    }

    started = time(NULL);
    strcpy(state, "processing");
    return 0;
}

static int send_all(int fd, const void *buf, size_t n) {
    const char *p = buf;

    while (n) {
        ssize_t w = send(fd, p, n, MSG_NOSIGNAL);

        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) return -1;

        p += w;
        n -= w;
    }

    return 0;
}

static void response(int fd, int code,
                     const char *type, const char *body) {
    char header[1024];

    int n = snprintf(header, sizeof(header),
        "HTTP/1.1 %d %s\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %zu\r\n"
        "Connection: close\r\n"
        "Cache-Control: no-store\r\n\r\n",
        code,
        code == 200 ? "OK" :
        code == 202 ? "Accepted" :
        code == 404 ? "Not Found" : "Error",
        type, strlen(body));

    send_all(fd, header, n);
    send_all(fd, body, strlen(body));
}

static void status_response(int fd) {
    char p[PATH_MAX];
    snprintf(p, sizeof(p), "%s/index.m3u8", cache);

    FILE *f = fopen(p, "r");
    int segments = 0;
    double seconds = 0;
    char line[1024];

    if (f) {
        while (fgets(line, sizeof(line), f)) {
            if (!strncmp(line, "#EXTINF:", 8)) {
                segments++;
                seconds += atof(line + 8);
            }
        }
        fclose(f);
    }

    char body[1024];

    snprintf(body, sizeof(body),
        "{\"version\":\"%s\","
        "\"state\":\"%s\","
        "\"pid\":%d,"
        "\"segments\":%d,"
        "\"buffered_seconds\":%.3f,"
        "\"cache_mib\":%.2f,"
        "\"free_mib\":%.2f,"
        "\"elapsed_seconds\":%ld,"
        "\"playlist\":\"/hls/index.m3u8\"}\n",
        VERSION, state, (int)worker,
        segments, seconds,
        cache_size() / 1048576.0,
        free_space() / 1048576.0,
        started ? (long)(time(NULL)-started) : 0);

    response(fd, 200, "application/json", body);
}


static void serve_file(int fd, const char *name,
                       int head_only,
                       const char *request) {

    if (!allowed_file(name) ||
        strstr(name, ".tmp") ||
        !strcmp(name, "ffmpeg.log")) {
        response(fd, 404, "text/plain", "Not found");
        return;
    }

    char path[PATH_MAX];
    snprintf(path, sizeof(path), "%s/%s", cache, name);

    int f = open(path, O_RDONLY | O_NOFOLLOW);
    struct stat st;

    if (f < 0 || fstat(f, &st) != 0 ||
        !S_ISREG(st.st_mode)) {
        if (f >= 0) close(f);
        response(fd, 404, "text/plain", "Not ready");
        return;
    }

    long long size = st.st_size;
    long long first = 0;
    long long last = size - 1;
    int partial = 0;
    int invalid = 0;

    const char *range =
        strcasestr(request, "\r\nRange:");

    if (range) {
        range += 8;

        while (*range == ' ' || *range == '\t')
            range++;

        if (strncmp(range, "bytes=", 6)) {
            invalid = 1;
        } else {
            range += 6;

            char value[128];
            size_t n = strcspn(range, "\r\n");

            if (n >= sizeof(value)) {
                invalid = 1;
            } else {
                memcpy(value, range, n);
                value[n] = 0;

                char *dash = strchr(value, '-');

                if (!dash || strchr(value, ',')) {
                    invalid = 1;
                } else {
                    *dash = 0;
                    char *tail = NULL;

                    if (!value[0]) {
                        long long suffix =
                            strtoll(dash+1, &tail, 10);

                        if (!dash[1] || *tail || suffix <= 0)
                            invalid = 1;
                        else
                            first = suffix >= size
                                ? 0 : size-suffix;
                    } else {
                        first = strtoll(value, &tail, 10);

                        if (*tail) invalid = 1;

                        if (dash[1]) {
                            last = strtoll(dash+1, &tail, 10);
                            if (*tail) invalid = 1;
                        }
                    }

                    partial = 1;
                }
            }
        }
    }

    if (last >= size) last = size-1;

    if (invalid || (partial &&
        (first < 0 || first >= size || last < first))) {

        char h[512];

        int n = snprintf(h, sizeof(h),
            "HTTP/1.1 416 Range Not Satisfiable\r\n"
            "Content-Range: bytes */%lld\r\n"
            "Content-Length: 0\r\n"
            "Connection: close\r\n\r\n", size);

        send_all(fd, h, n);
        close(f);
        return;
    }

    long long remaining = size ? last-first+1 : 0;

    char header[1024];
    char content_range[128] = "";

    if (partial) {
        snprintf(content_range, sizeof(content_range),
            "Content-Range: bytes %lld-%lld/%lld\r\n",
            first, last, size);
    }

    int n = snprintf(header, sizeof(header),
        "HTTP/1.1 %s\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %lld\r\n"
        "Accept-Ranges: bytes\r\n"
        "%s"
        "Connection: close\r\n"
        "Cache-Control: no-store\r\n\r\n",
        partial ? "206 Partial Content" : "200 OK",
        strstr(name, ".m3u8")
            ? "application/vnd.apple.mpegurl"
            : "video/mp2t",
        remaining, content_range);

    if (send_all(fd, header, n) != 0) {
        close(f);
        return;
    }

    if (!head_only && lseek(f, first, SEEK_SET) >= 0) {

        char buf[65536];

        while (remaining > 0) {

            size_t want = remaining > sizeof(buf)
                ? sizeof(buf) : (size_t)remaining;

            ssize_t r = read(f, buf, want);

            if (r < 0 && errno == EINTR) continue;
            if (r <= 0) break;

            if (send_all(fd, buf, r) != 0)
                break;

            remaining -= r;
        }
    }

    close(f);
}

static void handle(int fd) {
    char req[16384];
    size_t used = 0;
    char *body = NULL;

    struct timeval tv = {30, 0};

    int sendbuf = 1024 * 1024;
    setsockopt(fd, SOL_SOCKET, SO_SNDBUF,
               &sendbuf, sizeof(sendbuf));

    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO,
               &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO,
               &tv, sizeof(tv));

    while (used < sizeof(req)-1) {
        ssize_t n = recv(fd, req+used,
                         sizeof(req)-1-used, 0);

        if (n <= 0) return;

        used += n;
        req[used] = 0;

        body = strstr(req, "\r\n\r\n");
        if (body) break;
    }

    if (!body) return;

    *body = 0;
    body += 4;

    char method[16], path[1024];

    if (sscanf(req, "%15s %1023s", method, path) != 2)
        return;

    if (!strcmp(method, "GET") &&
        (!strcmp(path, "/health") ||
         !strcmp(path, "/status"))) {
        status_response(fd);
        return;
    }

    if (!strcmp(method, "POST") &&
        !strcmp(path, "/stop")) {
        stop_worker();
        clean_cache();
        strcpy(state, "idle");
        started = 0;
        status_response(fd);
        return;
    }

    if (!strcmp(method, "POST") &&
        !strcmp(path, "/start")) {

        char *cl = strcasestr(req, "\r\nContent-Length:");
        if (!cl) {
            response(fd, 400, "text/plain",
                     "Content-Length required");
            return;
        }

        long len = strtol(cl + 17, NULL, 10);

        if (len <= 0 || len > 8192 ||
            (size_t)(body-req)+len >= sizeof(req)) {
            response(fd, 400, "text/plain",
                     "Invalid source length");
            return;
        }

        size_t have = used - (body-req);

        while (have < (size_t)len) {
            ssize_t n = recv(fd, body+have,
                             len-have, 0);
            if (n <= 0) return;
            have += n;
        }

        body[len] = 0;

        if (memchr(body, 0, len) ||
            start_worker(body) != 0) {
            response(fd, 400, "text/plain",
                     "Unable to start source");
            return;
        }

        response(fd, 202, "application/json",
            "{\"state\":\"processing\","
            "\"playlist\":\"/hls/index.m3u8\"}");
        return;
    }

    if ((!strcmp(method, "GET") ||
         !strcmp(method, "HEAD")) &&
        !strncmp(path, "/hls/", 5)) {
        reap_deliveries();

        int slot = -1;

        for (int i = 0; i < 32; i++) {
            if (deliveries[i] == 0) {
                slot = i;
                break;
            }
        }

        if (slot < 0) {
            response(fd, 503, "text/plain", "Busy");
            return;
        }

        pid_t delivery = fork();

        if (delivery == 0) {
            if (listener_fd >= 0) close(listener_fd);
            serve_file(fd, path+5,
                       !strcmp(method, "HEAD"), req);
            close(fd);
            _exit(0);
        }

        if (delivery > 0)
            deliveries[slot] = delivery;

        if (delivery < 0)
            response(fd, 503, "text/plain", "Busy");
        return;
    }

    response(fd, 404, "text/plain", "Not found");
}

int main(int argc, char **argv) {
    disable_cores();

    if (argc == 2 && !strcmp(argv[1], "--version")) {
        printf("Pluto Native Streamer %s\n", VERSION);
        return 0;
    }

    if (argc != 4) {
        fprintf(stderr,
            "Usage: %s FFMPEG CACHE PORT\n", argv[0]);
        return 1;
    }

    if (strlen(argv[1]) >= sizeof(ffmpeg) ||
        strlen(argv[2]) >= sizeof(cache)-128)
        return 1;

    strcpy(ffmpeg, argv[1]);
    strcpy(cache, argv[2]);

    int port = atoi(argv[3]);

    if (port < 1024 || port > 65535) return 1;
    if (access(ffmpeg, X_OK) != 0) return 1;

    mkdir(cache, 0700);

    struct stat s;
    if (lstat(cache, &s) != 0 || !S_ISDIR(s.st_mode))
        return 1;

    signal(SIGPIPE, SIG_IGN);
    signal(SIGTERM, shutdown_signal);
    signal(SIGINT, shutdown_signal);

    int server = socket(AF_INET, SOCK_STREAM, 0);
    if (server < 0) return 1;
    listener_fd = server;

    fcntl(server, F_SETFD, FD_CLOEXEC);

    int yes = 1;

    setsockopt(server, SOL_SOCKET, SO_REUSEADDR,
               &yes, sizeof(yes));

    struct sockaddr_in addr = {0};

    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

    if (bind(server, (struct sockaddr *)&addr,
             sizeof(addr)) != 0 ||
        listen(server, 8) != 0) {
        perror("listen");
        return 1;
    }

    clean_cache();

    printf("Pluto Native Streamer %s\n", VERSION);
    printf("Listening on 127.0.0.1:%d\n", port);
    fflush(stdout);

    while (running) {
        check_worker();

        fd_set fds;
        FD_ZERO(&fds);
        FD_SET(server, &fds);

        struct timeval timeout = {0, 200000};

        if (select(server+1, &fds, NULL, NULL,
                   &timeout) > 0) {

            int client = accept(server, NULL, NULL);

            if (client >= 0) {
                fcntl(client, F_SETFD, FD_CLOEXEC);
                handle(client);
                close(client);
            }
        }

        char log[PATH_MAX];
        snprintf(log, sizeof(log),
                 "%s/ffmpeg.log", cache);

        if (stat(log, &s) == 0 &&
            (unsigned long long)s.st_size > MAX_LOG)
            truncate(log, 0);
    }

    stop_worker();

    for (int i = 0; i < 32; i++) {
        if (deliveries[i] > 0) {
            kill(deliveries[i], SIGKILL);
            waitpid(deliveries[i], NULL, 0);
        }
    }

    clean_cache();
    close(server);

    return 0;
}
