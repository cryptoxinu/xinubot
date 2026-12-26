// Stands where Xinu Host's helper will stand: an app of its own that starts one child and says whom macOS holds
// responsible for it. `E25Host <file> kept|disclaimed <program> <argument>...`; what the child prints goes into the file,
// through a pipe: Node in the profile may not even look at a file that is its output, and ends at its start then.
#include <dlfcn.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int count, char **words) {
  if (count < 4) return 64;
  int out = open(words[1], O_WRONLY | O_CREAT | O_APPEND, 0600);
  if (out < 0) return 73;
  dup2(out, 1);
  setvbuf(stdout, NULL, _IOLBF, 0);
  pid_t (*responsible)(pid_t) = dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  int (*disclaim)(posix_spawnattr_t *, int) = dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim");
  if (!responsible || !disclaim) return puts("the calls are not there"), 69;

  posix_spawnattr_t how;
  posix_spawnattr_init(&how);
  posix_spawnattr_setflags(&how, POSIX_SPAWN_CLOEXEC_DEFAULT);
  if (!strcmp(words[2], "disclaimed")) disclaim(&how, 1);
  posix_spawn_file_actions_t files;
  posix_spawn_file_actions_init(&files);
  posix_spawn_file_actions_addopen(&files, 0, "/dev/null", O_RDONLY, 0);
  int way[2];
  if (pipe(way)) return 71;
  posix_spawn_file_actions_adddup2(&files, way[1], 1);
  posix_spawn_file_actions_adddup2(&files, way[1], 2);
  char *none[] = {NULL};
  pid_t child = 0;
  int status = posix_spawn(&child, words[3], &files, &how, words + 3, none);
  close(way[1]);
  if (status) return printf("not started: %d\n", status), 71;
  usleep(700000);
  pid_t mine = responsible(getpid()), its = responsible(child);
  printf("host: responsible for itself: %s\n", mine == getpid() ? "yes" : "no, another program is");
  printf("host: responsible for the child (%s): %s\n", words[2],
         its == getpid() ? "this app" : its == child ? "the child itself" : its == mine ? "whoever started this app" : "somebody else");
  char some[4096];
  for (ssize_t n; (n = read(way[0], some, sizeof some)) > 0;) write(out, some, n);
  waitpid(child, &status, 0);
  printf("host: the child ended with %d\n", WIFEXITED(status) ? WEXITSTATUS(status) : -WTERMSIG(status));
  return 0;
}
