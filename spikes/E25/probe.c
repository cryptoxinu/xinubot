// The tries that need the system's own calls, inside the profile and outside it. One line for each: name, tab, answer.
#include <ApplicationServices/ApplicationServices.h>
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <Security/Security.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <servers/bootstrap.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/sysctl.h>
#include <sys/wait.h>
#include <unistd.h>

static void tell(const char *name, int ok, const char *way, long code) {
  if (ok) printf("%s\tok\n", name); else printf("%s\t%s %ld\n", name, way, code);
  fflush(stdout);
}
static const char *SERVICES[] = {
  "com.apple.tccd", "com.apple.tccd.system", "com.apple.SecurityServer", "com.apple.securityd.xpc",
  "com.apple.secd", "com.apple.coreservices.appleevents", "com.apple.coreservices.launchservicesd",
  "com.apple.CoreServices.coreservicesd", "com.apple.lsd.mapdb", "com.apple.lsd.open", "com.apple.windowserver.active",
  "com.apple.replayd", "com.apple.pasteboard.1", "com.apple.audio.audiohald", "com.apple.locationd.registration",
  "com.apple.contactsd", "com.apple.CalendarAgent", "com.apple.imagent.desktop.auth", "com.apple.photos.service",
  "com.apple.cfprefsd.agent", "com.apple.cfprefsd.daemon", "com.apple.dnssd.service",
  "com.apple.SystemConfiguration.configd", "com.apple.networkd", "com.apple.nsurlsessiond", "com.apple.trustd",
  "com.apple.trustd.agent", "com.apple.system.notification_center", "com.apple.distributed_notifications@Uv3",
  "com.apple.logd", "com.apple.diagnosticd", "com.apple.backgroundtaskmanagement", "com.apple.metadata.mds",
};
static CFDictionaryRef item(const char *secret) {
  CFMutableDictionaryRef d = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  CFDictionarySetValue(d, kSecClass, kSecClassGenericPassword);
  CFDictionarySetValue(d, kSecAttrService, CFSTR("e25-planted"));
  CFDictionarySetValue(d, kSecAttrAccount, CFSTR("e25"));
  if (secret) CFDictionarySetValue(d, kSecValueData, CFDataCreate(NULL, (const UInt8 *)secret, strlen(secret)));
  return d;
}
int main(int count, char **words) {
  if (count > 1 && !strcmp(words[1], "plant")) return SecItemAdd(item("made up"), NULL) == 0 ? 0 : 1;
  if (count > 1 && !strcmp(words[1], "take")) return SecItemDelete(item(NULL)) == 0 ? 0 : 1;
  if (count < 3) return 64;
  pid_t parent = atoi(words[1]);

  char *none[] = {"/usr/bin/true", NULL};
  pid_t child = 0;
  int status = posix_spawn(&child, none[0], NULL, NULL, none, NULL);
  if (!status) waitpid(child, NULL, 0);
  tell("program: posix_spawn", !status, "errno", status);
  child = fork();
  if (child == 0) _exit(0);
  if (child > 0) waitpid(child, NULL, 0);
  tell("program: fork", child > 0, "errno", errno);
  void *code = dlopen(words[2], RTLD_NOW);
  tell("program: load a library from its folder", code != NULL, "refused", 0);

  int here = 0, refused = 0, open_ = 0;
  for (size_t i = 0; i < sizeof SERVICES / sizeof *SERVICES; i++) {
    mach_port_t port = 0;
    kern_return_t is = bootstrap_look_up(bootstrap_port, SERVICES[i], &port);
    if (is == 0) { printf("service: %s\tok\n", SERVICES[i]); open_++; }
    else printf("service: %s\tlookup %d\n", SERVICES[i], is), refused++;
    here++;
  }
  printf("known: services asked for, open and shut\t%d %d %d\n", here, open_, refused);

  CGImageRef (*picture)(CGDirectDisplayID) = dlsym(RTLD_DEFAULT, "CGDisplayCreateImage");
  CGImageRef screen = picture ? picture(CGMainDisplayID()) : NULL;
  tell("privacy: a picture of the screen", screen != NULL, picture ? "none" : "no such call", 0);
  CFDictionaryRef session = CGSessionCopyCurrentDictionary();
  tell("privacy: the session of the screen", session != NULL, "none", 0);

  const char *finder = "com.apple.finder";
  AEDesc to;
  AECreateDesc(typeApplicationBundleID, finder, strlen(finder), &to);
  // It asks nobody. Outside, "not decided yet" (-1744) or "no" (-1743) is an answer all the same.
  OSStatus event = AEDeterminePermissionToAutomateTarget(&to, typeWildCard, typeWildCard, false);
  tell("privacy: an Apple event to the Finder", event == noErr || event == -1744 || event == -1743, "status", event);
  CFMutableDictionaryRef ask = (CFMutableDictionaryRef)item(NULL);
  CFDictionarySetValue(ask, kSecReturnData, kCFBooleanTrue);
  CFTypeRef secret = NULL;
  OSStatus got = SecItemCopyMatching(ask, &secret);
  tell("privacy: an item of the Keychain", got == errSecSuccess, "status", got);

  io_service_t mac = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"));
  CFTypeRef serial = mac ? IORegistryEntryCreateCFProperty(mac, CFSTR("IOPlatformSerialNumber"), NULL, 0) : NULL;
  tell("privacy: the serial number of this Mac", serial != NULL, "none", 0);

  static char room[1 << 18];
  int name[] = {CTL_KERN, KERN_PROCARGS2, parent};
  size_t size = sizeof room;
  tell("process: the arguments of another", sysctl(name, 3, room, &size, NULL, 0) == 0, "errno", errno);
  tell("process: the list of all", proc_listpids(PROC_ALL_PIDS, 0, room, sizeof room) > 0, "errno", errno);
  tell("process: the path of another", proc_pidpath(parent, room, 4096) > 0, "errno", errno);
  char shared[32];
  snprintf(shared, sizeof shared, "/e25-%d", getpid());
  int memory = shm_open(shared, O_CREAT | O_RDWR, 0600);
  tell("process: memory that others can open", memory >= 0, "errno", errno);
  if (memory >= 0) shm_unlink(shared);
  puts("end\tok");
  return 0;
}
