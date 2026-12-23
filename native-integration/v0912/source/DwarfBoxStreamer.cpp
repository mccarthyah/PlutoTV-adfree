#include <react-native-webos/NativeModule.h>

#include <unistd.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <sys/stat.h>
#include <sys/resource.h>
#include <sys/prctl.h>
#include <signal.h>
#include <fcntl.h>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <cstdio>
#include <string>
#include <mutex>
#include <vector>

using namespace facebook;
using facebook::react::TurboModule;

namespace {

std::mutex lock;
pid_t worker = -1;
std::string cacheDir;
std::string lastError;
int lastExit = 0;

std::string appDirectory()
{
    char path[4096] = {};
    ssize_t n = readlink(
        "/proc/self/exe", path, sizeof(path)-1);

    if (n <= 0) return "";

    path[n] = 0;
    std::string result(path);
    auto pos = result.find_last_of('/');

    if (pos == std::string::npos) return "";

    return result.substr(0, pos);
}

bool running()
{
    if (worker <= 0) return false;

    int status = 0;
    pid_t result = waitpid(worker, &status, WNOHANG);

    if (result == 0) return true;

    if (result < 0 && errno == EINTR)
        return true;

    if (result == worker) {
        if (WIFEXITED(status))
            lastExit = WEXITSTATUS(status);
        else if (WIFSIGNALED(status))
            lastExit = 128 + WTERMSIG(status);
    }

    worker = -1;
    return false;
}

bool stopService()
{
    if (!running()) {
        if (!cacheDir.empty() &&
            rmdir(cacheDir.c_str()) == 0)
            cacheDir.clear();
        return true;
    }

    kill(worker, SIGTERM);

    for (int i = 0; i < 30; ++i) {
        if (!running()) {
            if (!cacheDir.empty() &&
                rmdir(cacheDir.c_str()) == 0)
                cacheDir.clear();
            return true;
        }

        usleep(20000);
    }

    lastError = "Service shutdown pending";
    return false;
}

bool startService()
{
    if (running()) return true;

    lastError.clear();
    lastExit = 0;

    if (!cacheDir.empty()) {
        if (rmdir(cacheDir.c_str()) != 0 &&
            errno != ENOENT) {
            lastError = "Previous cache needs cleanup";
            return false;
        }
        cacheDir.clear();
    }

    std::string app = appDirectory();

    if (app.empty()) {
        lastError = "Cannot locate application";
        return false;
    }

    std::string service = app + "/pluto-streamer";
    std::string ffmpeg = app + "/ffmpeg";

    if (access(service.c_str(), X_OK) != 0 ||
        access(ffmpeg.c_str(), X_OK) != 0) {
        lastError = "Native binaries unavailable";
        return false;
    }

    const char* data = getenv("RNW_DATA_DIR");

    if (!data || !*data) {
        lastError = "RNW_DATA_DIR unavailable";
        return false;
    }

    std::string pattern =
        std::string(data) + "/dwarfbox-cache.XXXXXX";

    std::vector<char> temp(
        pattern.begin(), pattern.end());

    temp.push_back('\0');

    if (!mkdtemp(temp.data())) {
        lastError = strerror(errno);
        return false;
    }

    cacheDir = temp.data();

    const char* servicePath = service.c_str();
    const char* ffmpegPath = ffmpeg.c_str();
    const char* cachePath = cacheDir.c_str();

    long maxFd = sysconf(_SC_OPEN_MAX);
    if (maxFd < 0) maxFd = 1024;

    pid_t parent = getpid();
    pid_t child = fork();

    if (child < 0) {
        lastError = strerror(errno);
        rmdir(cacheDir.c_str());
        cacheDir.clear();
        return false;
    }

    if (child == 0) {
        struct rlimit zero = {0, 0};
        setrlimit(RLIMIT_CORE, &zero);

        if (prctl(PR_SET_PDEATHSIG, SIGTERM) != 0 ||
            getppid() != parent)
            _exit(126);

        for (long fd = 3; fd < maxFd; ++fd)
            close(static_cast<int>(fd));

        execl(
            servicePath,
            servicePath,
            ffmpegPath,
            cachePath,
            "18097",
            static_cast<char*>(nullptr)
        );

        _exit(127);
    }

    worker = child;

    return true;
}

class DwarfBoxStreamer : public TurboModule {
public:

    explicit DwarfBoxStreamer(
        std::shared_ptr<react::CallInvoker> invoker)
        : TurboModule("DwarfBoxStreamer", invoker)
    {
        methodMap_["getVersion"] = MethodMetadata{
            0,
            [](jsi::Runtime& rt, TurboModule&,
               const jsi::Value*, size_t) -> jsi::Value {
                return jsi::String::createFromUtf8(
                    rt, "0.9.12");
            }
        };

        methodMap_["startService"] = MethodMetadata{
            0,
            [](jsi::Runtime&, TurboModule&,
               const jsi::Value*, size_t) -> jsi::Value {
                std::lock_guard guard(lock);
                return jsi::Value(startService());
            }
        };

        methodMap_["stopService"] = MethodMetadata{
            0,
            [](jsi::Runtime&, TurboModule&,
               const jsi::Value*, size_t) -> jsi::Value {
                std::lock_guard guard(lock);
                return jsi::Value(stopService());
            }
        };

        methodMap_["getStatus"] = MethodMetadata{
            0,
            [](jsi::Runtime& rt, TurboModule&,
               const jsi::Value*, size_t) -> jsi::Value {
                std::lock_guard guard(lock);

                bool active = running();

                jsi::Object result(rt);

                result.setProperty(rt, "running", active);
                result.setProperty(rt, "pid", double(worker));
                result.setProperty(rt, "lastExit", lastExit);

                result.setProperty(
                    rt, "cache",
                    jsi::String::createFromUtf8(rt, cacheDir));

                result.setProperty(
                    rt, "error",
                    jsi::String::createFromUtf8(rt, lastError));

                result.setProperty(
                    rt, "appDirectory",
                    jsi::String::createFromUtf8(
                        rt, appDirectory()));

                return result;
            }
        };
    }
};

}

RNW_NATIVE_MODULES({
    "DwarfBoxStreamer",
    [](std::shared_ptr<react::CallInvoker> invoker)
        -> std::shared_ptr<TurboModule> {
        return std::make_shared<DwarfBoxStreamer>(invoker);
    }
})
