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

#define VERSION "0.9.15-exp3"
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
static int rolling = 0, suspended = 0;
static double origin = 0, viewer = 0, window_start = 0, window_end = 0;
static double durations[200000];
static int seen_count = 0, timeline_error = 0;
static void update_window(void) {
    char path[PATH_MAX], line[1024];
    snprintf(path,sizeof(path),"%s/index.m3u8",cache);
    FILE *f=fopen(path,"r"); if (!f) return;
    int seq=0, n=0; double d=0, total=0;
    while(fgets(line,sizeof(line),f)) {
        if (!strncmp(line,"#EXT-X-MEDIA-SEQUENCE:",22)) seq=atoi(line+22);
        else if (!strncmp(line,"#EXTINF:",8)) d=atof(line+8);
        else if (!strncmp(line,"segment-",8)) {
            int i=atoi(line+8);
            if(i<0 || i>=200000 || i>seen_count || d<=0) {timeline_error=1;break;}
            if(i==seen_count) durations[seen_count++]=d;
            total+=d; n++; d=0;
        }
    }
    fclose(f);
    if(n && !timeline_error && seq>=0 && seq<=seen_count) {
        double prefix=0; for(int i=0;i<seq;i++) prefix+=durations[i];
        window_start=origin+prefix; window_end=window_start+total;
    }
}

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

    kill(worker, SIGCONT);
    suspended = 0;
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

    if (rolling) {
        update_window();
        if (timeline_error || viewer < window_start - 0.5) {
            stop_worker(); strcpy(state,"window-error"); return;
        }
        double ahead=window_end-viewer;
        if (!suspended && ahead>=90) { if(kill(worker,SIGSTOP)==0) suspended=1; }
        else if(suspended && ahead<=60) { if(kill(worker,SIGCONT)==0) suspended=0; }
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

static int start_worker(const char *url, int mode, double offset, int vi, int ai) {
    if (!valid_source(url)) return -1;
    if (free_space() < MIN_FREE + 16 * 1024 * 1024)
        return -2;

    stop_worker();
    clean_cache();
    rolling=mode; origin=viewer=window_start=window_end=offset;
    seen_count=timeline_error=suspended=0;
    char seek[32], vm[32], am[32];
    snprintf(seek,sizeof(seek),"%.3f",offset);
    if(vi<0) strcpy(vm,"0:v:0"); else snprintf(vm,sizeof(vm),"0:%d",vi);
    if(ai<0) strcpy(am,"1:a:0"); else snprintf(am,sizeof(am),"1:%d",ai);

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

        char *args[80]; int n=0;
#define A(x) args[n++]=(char *)(x)
        A(ffmpeg); A("-hide_banner"); A("-nostdin"); A("-loglevel"); A("warning");
        for(int i=0;i<2;i++) {
            A("-rw_timeout"); A("15000000"); A("-fflags"); A("+genpts");
            A("-dts_delta_threshold"); A("1");
            if(offset>0) { A("-ss"); A(seek); }
            A("-i"); A(url);
        }
        A("-map"); A(vm); A("-map"); A(am); A("-c"); A("copy");
        A("-max_interleave_delta"); A("0"); A("-avoid_negative_ts"); A("make_zero");
        A("-f"); A("hls"); A("-hls_time"); A("5"); A("-hls_list_size"); A(mode?"42":"0");
        if(mode) { A("-hls_delete_threshold"); A("2"); }
        else { A("-hls_playlist_type"); A("event"); }
        A("-hls_flags"); A(mode?"delete_segments+temp_file":"temp_file");
        A("-hls_segment_filename"); A(segments); A(playlist); args[n]=NULL;
        execv(ffmpeg,args);
#undef A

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

    if(rolling) update_window();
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
        "\"origin\":%.3f,\"window_start\":%.3f,\"window_end\":%.3f,\"suspended\":%d,"
        "\"playlist\":\"/hls/index.m3u8\"}\n",
        VERSION, state, (int)worker,
        segments, seconds,
        cache_size() / 1048576.0,
        free_space() / 1048576.0,
        started ? (long)(time(NULL)-started) : 0,
        origin,window_start,window_end,suspended);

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

/* Bounded discovery; run only before starting a playback worker. */
static void qualities(int fd, const char *url) {
    if (!valid_source(url) || worker > 0) { response(fd,400,"text/plain","Discovery requires idle service"); return; }
    char probe[PATH_MAX], *slash;
    strcpy(probe,ffmpeg); slash=strrchr(probe,'/');
    if (!slash || (size_t)(slash-probe)+9>=sizeof(probe)) { response(fd,500,"text/plain","Probe path"); return; }
    strcpy(slash+1,"ffprobe");
    FILE *tmp=tmpfile();
    if (!tmp) { response(fd,500,"text/plain","Probe temporary file"); return; }
    pid_t p=fork();
    if(p==0) {
        disable_cores();
        struct rlimit limit={1048576,1048576}; setrlimit(RLIMIT_FSIZE,&limit);
        dup2(fileno(tmp),STDOUT_FILENO);
        int null=open("/dev/null",O_WRONLY); if(null>=0) {dup2(null,STDERR_FILENO);close(null);}
        close(fd); close(listener_fd);
        execl(probe,probe,"-v","error","-rw_timeout","15000000","-show_entries","stream=index,codec_type,width,height:program=program_id:program_tags=variant_bitrate","-of","json",url,(char*)NULL);
        _exit(127);
    }
    int st=0, done=0;
    if(p>0) for(int i=0;i<250 && running;i++) { if(waitpid(p,&st,WNOHANG)==p){done=1;break;} usleep(100000); }
    if(p>0 && !done){kill(p,SIGKILL);waitpid(p,NULL,0);}
    if(!done || !WIFEXITED(st) || WEXITSTATUS(st)!=0){fclose(tmp);response(fd,502,"text/plain","Probe failed");return;}
    rewind(tmp); char *out=calloc(1,1048577);
    if(!out){fclose(tmp);response(fd,500,"text/plain","Probe allocation");return;}
    size_t n=fread(out,1,1048576,tmp); fclose(tmp); out[n]=0;
    response(fd,200,"application/json",out); free(out);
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
        started = 0; rolling=0; origin=window_start=window_end=0;
        status_response(fd);
        return;
    }

    if (!strcmp(method,"POST") && !strncmp(path,"/position/",10)) {
        char *end; double pos=strtod(path+10,&end);
        if(!rolling || *end || !(pos>=window_start && pos<=window_end+2)) {
            response(fd,400,"text/plain","Invalid position"); return;
        }
        viewer=pos; status_response(fd); return;
    }
    if (!strcmp(method, "POST") &&
        (!strcmp(path, "/start") || !strcmp(path,"/qualities") || !strncmp(path,"/experimental/",14))) {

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

        if (!strcmp(path,"/qualities")) { if(memchr(body,0,len)) response(fd,400,"text/plain","Invalid source"); else qualities(fd,body); return; }
        int mode=0, vi=-1, ai=-1, consumed=0; double offset=0;
        if(strcmp(path,"/start")) {
            mode=1;
            if(sscanf(path+14,"%lf/%d/%d%n",&offset,&vi,&ai,&consumed)!=3 ||
               path[14+consumed] || !(offset>=0 && offset<=86400) || vi<0 || ai<0 || vi>10000 || ai>10000) {
                response(fd,400,"text/plain","Invalid experimental options"); return;
            }
        }
        if (memchr(body, 0, len) ||
            start_worker(body,mode,offset,vi,ai) != 0) {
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
        printf("DwarfBox Native Streamer %s\n", VERSION);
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

    printf("DwarfBox Native Streamer %s\n", VERSION);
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
