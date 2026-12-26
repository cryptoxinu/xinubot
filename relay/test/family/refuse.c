// Refuses connections over IPv6 as the sandbox of `xinu-link` does on a Mac: at once, with "Operation not permitted".
// Datagrams pass, as they do there. Each try is written down: the family, the port, and when, by the clock of the system.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

int connect(int fd, const struct sockaddr *to, socklen_t length) {
  int (*real)(int, const struct sockaddr *, socklen_t) = dlsym(RTLD_NEXT, "connect");
  int kind = 0;
  socklen_t size = sizeof kind;
  getsockopt(fd, SOL_SOCKET, SO_TYPE, &kind, &size);
  int is_six = to->sa_family == AF_INET6;
  if (kind != SOCK_STREAM || (!is_six && to->sa_family != AF_INET)) return real(fd, to, length);
  // The port stands at the same place in both.
  int port = ntohs(((const struct sockaddr_in *)to)->sin_port);
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  char line[64];
  int said = snprintf(line, sizeof line, "%d %d %lld\n", is_six ? 6 : 4, port,
                      now.tv_sec * 1000000000LL + now.tv_nsec);
  const char *file = getenv("XINU_TRIES");
  int log = file == NULL ? -1 : open(file, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0600);
  if (log < 0 || write(log, line, said) != said) abort();
  close(log);
  if (is_six) {
    errno = EPERM;
    return -1;
  }
  return real(fd, to, length);
}
