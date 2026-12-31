import Darwin
import Foundation
import HelperCore
import Testing

@testable import DaemonHost

/// The sandbox of `xinu-vm` with common programs in the place of ours: what they cannot do, it cannot do either. That a
/// guest runs in it is shown on a host (E11), as no machine of GitHub's can run one.
@Suite("machine.sandbox") struct MachineSandboxTests {
  private let scratch: Scratch
  private let guest: URL
  private let sockets: URL

  init() throws {
    scratch = try Scratch()
    guest = scratch.url.appending(path: "vm/work", directoryHint: .isDirectory)
    sockets = scratch.url.appending(path: "r", directoryHint: .isDirectory)
    for folder in [guest, sockets] {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }
    try scratch.write("vm/work/disk.img", "a disk")
    try scratch.write("vm/kit.cdr", "a kit")
    try scratch.write("vm/other.img", "another disk")
  }

  private func path(_ name: String) -> String { Disk.path(scratch.url.appending(path: name)) }
  private var running: MachineSandbox {
    MachineSandbox(
      work: .run(way: path("r/web.sock")), folder: Disk.path(guest), kit: path("vm/kit.cdr"))
  }
  private var making: MachineSandbox {
    MachineSandbox(work: .make, folder: Disk.path(guest), kit: path("vm/kit.cdr"))
  }

  /// Whether the program succeeds inside, and outside as the control.
  private func tries(
    _ box: MachineSandbox, _ program: String, _ arguments: [String]
  ) async -> (inside: Bool, outside: Bool) {
    let plan = box.plan(program: program, data: scratch.url)
    let commands = SystemCommands()
    let inside = await commands.run(plan.program, plan.arguments + arguments)
    let outside = await commands.run(program, arguments)
    return (inside?.status == 0, outside?.status == 0)
  }

  @Test(
    "one that runs a guest has the folder of this guest, its helper's disk to read, and no other file"
  )
  func files() async throws {
    let box = running
    #expect(await tries(box, "/bin/cat", [path("vm/work/disk.img")]) == (true, true))
    #expect(await tries(box, "/usr/bin/touch", [path("vm/work/new")]) == (true, true))
    #expect(await tries(box, "/bin/cat", [path("vm/kit.cdr")]) == (true, true))
    #expect(await tries(box, "/usr/bin/touch", [path("vm/kit.cdr")]) == (false, true))
    #expect(await tries(box, "/bin/cat", [path("vm/other.img")]) == (false, true))
    #expect(await tries(box, "/usr/bin/touch", [path("vm/new")]) == (false, true))
    #expect(await tries(box, "/bin/ls", [NSHomeDirectory()]) == (false, true))
    #expect(await tries(box, "/bin/ls", ["/private/tmp"]) == (false, true))
    #expect(await tries(box, "/bin/sh", ["-c", "/usr/bin/true"]) == (false, true), "nor a program")
  }

  @Test("one that runs a guest reaches the socket of the proxy, and no other one and no network")
  func network() async throws {
    let (way, other) = (path("r/web.sock"), path("r/gateway.sock"))
    let listeners = try [way, other].map(Listener.init(unix:))
    let nearby = try Listener()
    #expect(await tries(running, "/usr/bin/nc", ["-w", "1", "-U", way]) == (true, true))
    #expect(await tries(running, "/usr/bin/nc", ["-w", "1", "-U", other]) == (false, true))
    let port = ["-z", "-w", "5", "127.0.0.1", String(nearby.port)]
    #expect(await tries(running, "/usr/bin/nc", port) == (false, true))
    #expect(await tries(making, "/usr/bin/nc", port) == (false, true))
    // An address of nobody, so only `-G` ends the try. What counts is who says no to it.
    for (box, target, isForbidden) in [
      (running, "443", true), (making, "80", true), (making, "443", false),
    ] {
      let plan = box.plan(program: "/usr/bin/nc", data: scratch.url)
      let said = await SystemCommands().run(
        plan.program, plan.arguments + ["-v", "-z", "-G", "1", "192.0.2.1", target])
      #expect(
        try #require(said).output.contains("not permitted") == isForbidden, "\(box.work) \(target)")
    }
    withExtendedLifetime((listeners, nearby)) {}
  }

  @Test("neither finds the services of the Keychain") func keychain() async throws {
    try scratch.write(
      "probe.c",
      """
      #include <servers/bootstrap.h>
      int main(int count, char **words) {
        mach_port_t port;
        return count == 2 && bootstrap_look_up(bootstrap_port, words[1], &port) == 0 ? 0 : 1;
      }
      """)
    let probe = path("probe")
    let built = await SystemCommands(patience: 90)
      .run("/usr/bin/cc", ["-o", probe, path("probe.c")])
    try #require(built?.status == 0, "\(built?.output ?? "no answer")")
    for box in [running, making] {
      #expect(await tries(box, probe, ["com.apple.SecurityServer"]) == (false, true), "\(box.work)")
      // Its window needs neither the clipboard nor whoever grants the keys and the pictures of this Mac.
      if box == running {
        for name in ["com.apple.pasteboard.1", "com.apple.tccd"] {
          #expect(await tries(box, probe, [name]).inside == false, "\(name)")
        }
      }
      // It looks at all, so the refusal is of that service.
      let notices = "com.apple.system.notification_center"
      #expect(await tries(box, probe, [notices]) == (true, true), "\(box.work)")
    }
  }

  /// What `HiddenScreen` does without a guest: Apple's view in a window beside every screen, a picture in shared memory in it,
  /// and that drawn into one of ours. It says what came of each.
  static let windowProbe = """
    #import <Cocoa/Cocoa.h>
    #import <IOSurface/IOSurface.h>
    #import <QuartzCore/QuartzCore.h>
    #import <Virtualization/Virtualization.h>
    int main(void) {
      @autoreleasepool {
        [[NSApplication sharedApplication] setActivationPolicy:NSApplicationActivationPolicyAccessory];
        NSRect place = NSMakeRect(-20000, -20000, 64, 64);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:place
            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        VZVirtualMachineView *view = [[VZVirtualMachineView alloc] initWithFrame:NSMakeRect(0, 0, 64, 64)];
        view.capturesSystemKeys = NO;
        view.wantsLayer = YES;
        window.contentView = view;
        IOSurfaceRef surface = IOSurfaceCreate((__bridge CFDictionaryRef)@{
          (id)kIOSurfaceWidth: @64, (id)kIOSurfaceHeight: @64, (id)kIOSurfaceBytesPerElement: @4,
          (id)kIOSurfacePixelFormat: @((unsigned)'BGRA') });
        if (surface != NULL) {
          IOSurfaceLock(surface, 0, NULL);
          uint32_t *dots = IOSurfaceGetBaseAddress(surface);
          size_t count = IOSurfaceGetAllocSize(surface) / 4;
          for (size_t i = 0; i < count; i++) dots[i] = 0xff00ff00;
          IOSurfaceUnlock(surface, 0, NULL);
          CALayer *shown = [CALayer layer];
          shown.frame = view.bounds;
          shown.contents = (__bridge id)surface;
          [view.layer addSublayer:shown];
        }
        [window orderFrontRegardless];
        [window makeFirstResponder:view];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.3]];
        NSBitmapImageRep *picture = [view bitmapImageRepForCachingDisplayInRect:view.bounds];
        [view cacheDisplayInRect:view.bounds toBitmapImageRep:picture];
        printf("window %d surface %d picture %d\\n", window.windowNumber > 0, surface != NULL,
            picture.CGImage != NULL);
      }
      return 0;
    }
    """

  /// On GitHub's machines it is green without the keyboard service too, as no guest runs there. What falls when that is
  /// shut is the list of the services below.
  @Test("the first picture survives the view's asynchronous connection")
  func firstPicture() async throws {
    try scratch.write("view.m", Self.windowProbe)
    let probe = path("view")
    let built = await SystemCommands(patience: 90).run(
      "/usr/bin/cc",
      [
        "-o", probe, path("view.m"), "-framework", "Cocoa", "-framework", "Virtualization",
        "-framework", "IOSurface", "-framework", "QuartzCore",
      ])
    try #require(built?.status == 0, "\(built?.output ?? "no compiler answer")")
    let plan = running.plan(program: probe, data: scratch.url)
    let answer = await SystemCommands().run(plan.program, plan.arguments)
    #expect(answer?.status == 0, "\(answer?.output ?? "the view did not answer")")
    #expect(answer?.output.contains("window 1 surface 1 picture 1") == true)
  }

  @Test("one that runs a guest reaches these services for its window, and no other ones")
  func window()
    async throws
  {
    // Each of them is a way out of the guest, so another one needs a reason and a line here.
    let rules = running.profile(program: "/bin/x", data: "/y").split(separator: "\n")
    let services: [String] = [
      "com.apple.system.logger", "com.apple.system.notification_center",
      "com.apple.windowserver.active", "com.apple.CARenderServer", "com.apple.window_proxies",
      "com.apple.coreservices.launchservicesd", "com.apple.lsd.mapdb", "com.apple.fonts",
      "com.apple.FontObjectsServer", "com.apple.bsd.dirhelper",
    ]
    let names: String = services.map { " (global-name \"\($0)\")" }.joined()
    let machine =
      "(xpc-service-name \"com.apple.Virtualization.VirtualMachine\")"
      + " (xpc-service-name \"com.apple.Virtualization.EventTap\")"
    let lookups: [String] = rules.filter { $0.contains("mach-lookup") }.map(String.init)
    #expect(lookups == ["(allow mach-lookup \(machine)\(names))"])
    let clients: String = ["IOSurfaceRootUserClient", "AGXDeviceUserClient"]
      .map { " (iokit-user-client-class \"\($0)\")" }.joined()
    let opened: [String] = rules.filter { $0.contains("iokit") }.map(String.init)
    #expect(opened == ["(allow iokit-open\(clients))"])
    // What it may hand on to Apple's process: the graphics, and nothing of this Mac that a guest could use otherwise.
    let rights: String = [
      "paravirtualized-graphics", "io-surface", "videotoolbox", "fp", "avp.rtc", "strong-identity",
      "usb-hci",
    ]
    .map { " (extension-class \"com.apple.virtualization.extension.\($0)\")" }.joined()
    let handed: [String] = rules.filter { $0.contains("generic-issue") }.map(String.init)
    #expect(handed == ["(allow generic-issue-extension\(rights))"])
  }

  /// Without them the framework starts no guest with a screen, which only a host can show (CHANGES 1821).
  @Test(
    "one that runs a guest has the folders for its graphics among the caches, and no other cache")
  func caches() async throws {
    let place = try #require(MachineSandbox.cacheFolder)
    let mark = UUID().uuidString
    for (name, isOpen) in [
      ("com.apple.paravirtualizedgraphics-", true), ("com.apple.metal-", true),
      ("com.apple.metal", false),
      ("other-", false),
    ] {
      let file = "\(place)/\(name)\(isOpen ? "" : ".")\(mark)"
      defer { try? FileManager.default.removeItem(atPath: file) }
      #expect(await tries(running, "/usr/bin/touch", [file]) == (isOpen, true), "\(name)")
    }
  }

  @Test("the one that makes a guest opens nothing of the home folder and starts no other program")
  func theOneThatMakes() async throws {
    let box = making
    #expect(await tries(box, "/bin/ls", [NSHomeDirectory()]) == (false, true))
    #expect(await tries(box, "/bin/cat", [path("vm/work/disk.img")]) == (true, true))
    #expect(await tries(box, "/usr/bin/touch", [path("vm/work/new")]) == (true, true))
    #expect(await tries(box, "/bin/sh", ["-c", "/usr/bin/true"]) == (false, true))
  }

  /// Here the data lies outside the home folder, as on a Mac with volumes of its own (R-561).
  @Test("nor does it open the bot's data, another volume or a socket of another program")
  func theOneThatMakesAndTheData() async throws {
    try scratch.write("db/store.sqlite", "the store")
    for box in [making, MachineSandbox(work: .look)] {
      #expect(await tries(box, "/bin/cat", [path("db/store.sqlite")]) == (false, true))
      #expect(await tries(box, "/usr/bin/touch", [path("db/new")]) == (false, true))
      #expect(await tries(box, "/bin/cat", [path("vm/other.img")]) == (false, true))
      #expect(await tries(box, "/bin/ls", ["/Volumes"]) == (false, true))
    }
    #expect(await tries(making, "/bin/cat", [path("vm/kit.cdr")]) == (true, true))
    #expect(await tries(making, "/usr/bin/touch", [path("vm/kit.cdr")]) == (false, true))
    let socket = path("r/gateway.sock")
    let listener = try Listener(unix: socket)
    #expect(await tries(making, "/usr/bin/nc", ["-w", "1", "-U", socket]) == (false, true))
    withExtendedLifetime(listener) {}
  }

  @Test("a name with a quote in it ends no rule") func names() {
    let box = MachineSandbox(work: .look, folder: "/x\") (allow default) (\"", kit: nil)
    #expect(box.profile(program: "/bin/x", data: "/y").contains("/x\\\") (allow default) (\\\""))
  }
}
