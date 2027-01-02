import Darwin
import Foundation
import HelperCore
import Testing

@testable import DaemonHost

/// The sandbox of `xinu-link` with common programs in the place of ours: what they cannot do, it cannot do either.
@Suite("link.sandbox") struct LinkSandboxTests {
  private let scratch: Scratch
  private let run: URL

  init() throws {
    scratch = try Scratch()
    run = scratch.url.appending(path: "r")
    try FileManager.default.createDirectory(at: run, withIntermediateDirectories: true)
  }

  private func path(_ name: String) -> String {
    run.appending(path: name).path(percentEncoded: false)
  }

  /// Whether the program succeeds inside, and outside as the control.
  private func tries(
    _ program: String, _ arguments: [String], sockets: [String] = [], loopback: UInt16? = nil
  ) async -> (inside: Bool, outside: Bool) {
    let plan = LinkSandbox.plan(
      program: program, sockets: sockets, data: scratch.url, loopback: loopback)
    let commands = SystemCommands()
    async let inside = commands.run(plan.program, plan.arguments + arguments)
    async let outside = commands.run(program, arguments)
    return (await inside?.status == 0, await outside?.status == 0)
  }

  @Test func ipv6DatagramsStayOff() {
    let rule =
      #"(deny network-outbound (require-all (local udp6 "localhost:*") (remote udp6 "*:*")))"#
    let profile = LinkSandbox.profile(program: "/bin/true", sockets: [], loopback: nil)
    #expect(profile.components(separatedBy: "\n").contains(rule))
  }

  @Test func noFileOfTheOwnerOpens() async throws {
    try scratch.write("letter.txt", "Dear")
    let letter = scratch.url.appending(path: "letter.txt").path(percentEncoded: false)
    #expect(await tries("/bin/cat", [letter]) == (false, true))
    #expect(await tries("/bin/ls", [NSHomeDirectory()]) == (false, true))
    #expect(await tries("/usr/bin/touch", [path("new")]) == (false, true))
    // It runs at all, so the refusals are of the files.
    #expect(await tries("/bin/cat", ["/dev/null"]) == (true, true))
    #expect(await tries("/bin/sh", ["-c", "/usr/bin/true"]) == (false, true), "nor a program")
  }

  @Test func onlyTheTwoSocketsOfTheDaemonAreReached() async throws {
    let (ours, other) = (path("gateway.sock"), path("other.sock"))
    let listeners = try [ours, other].map(Listener.init(unix:))
    #expect(
      await tries("/usr/bin/nc", ["-w", "1", "-U", ours], sockets: [ours]) == (true, true))
    #expect(
      await tries("/usr/bin/nc", ["-w", "1", "-U", other], sockets: [ours]) == (false, true))
    withExtendedLifetime(listeners) {}
  }

  @Test func noOtherProgramOfThisMacIsReached() async throws {
    let listener = try Listener()
    let nc = ["-z", "-w", "5", "127.0.0.1", String(listener.port)]
    #expect(await tries("/usr/bin/nc", nc) == (false, true))
    // A port that a test names is, so the refusal is not of the network.
    #expect(await tries("/usr/bin/nc", nc, loopback: listener.port) == (true, true))
    for address in ["0.0.0.0", "::ffff:127.0.0.1", "::ffff:0.0.0.0"] {
      let other = ["-z", "-w", "5", address, String(listener.port)]
      #expect(await tries("/usr/bin/nc", other) == (false, true), "\(address)")
    }
    withExtendedLifetime(listener) {}
    // An address of nobody, and nothing is sent to it. On a Mac without a network both say no.
    let far = await tries("/usr/bin/nc", ["-u", "-w", "1", "192.0.2.1", "9"])
    #expect(far.inside == far.outside)
    // A connection to it gets no answer either. What counts is that nobody forbids it: a relay is reached over TCP.
    #expect(try await !forbids("192.0.2.1"))
    // Without the rule that forbids this one, "::ffff:0.0.0.0" above would lead to the programs of this Mac.
    #expect(try await forbids("2001:db8::1"))
    #expect(try await forbids("2001:db8::1", udp: true))
  }
  private func forbids(_ address: String, udp: Bool = false) async throws -> Bool {
    let plan = LinkSandbox.plan(program: "/usr/bin/nc", sockets: [], data: scratch.url)
    // Only `-G` ends a connection that nobody answers.
    let said = await SystemCommands().run(
      plan.program,
      plan.arguments + (udp ? ["-u", "-w", "1"] : ["-G", "1"]) + ["-v", "-z", address, "9"])
    return try #require(said).output.contains("not permitted")
  }

  /// The program that is asked about is outside the sandbox and in the same process group, which the system treats as
  /// nearer than any other. Of what it answers only the names of the ways are printed.
  @Test("link.other_processes: what other programs were started with stays unknown")
  func otherProcesses() async throws {
    try scratch.write("probe.c", Self.probe)
    let source = scratch.url.appending(path: "probe.c").path(percentEncoded: false)
    let probe = path("probe")
    let built = await SystemCommands(patience: 90).run("/usr/bin/cc", ["-o", probe, source])
    try #require(built?.status == 0, "\(built?.output ?? "no answer")")

    let planted = try Neighbour(probe, ["wait", "planted-argument"], ["PLANTED": "planted-value"])
    try #require(planted.firstByte() && getpgid(planted.pid) == getpgrp())
    func ask(_ pid: Int32, inside: Bool) throws -> String {
      let words = ["look", String(pid)]
      let plan = LinkSandbox.plan(program: probe, sockets: [], data: scratch.url)
      return try inside
        ? Neighbour(plan.program, plan.arguments + words).output()
        : Neighbour(probe, words).output()
    }
    let outside = try ask(planted.pid, inside: false).split(separator: "\n")
    for way in ["49 argument", "49 environment", "38 argument", "38 environment", "info", "path"] {
      #expect(outside.contains(Substring(way)), "the control: \(way)")
    }
    #expect(try ask(planted.pid, inside: true) == "end\n")
    // It may still ask about itself.
    #expect(try ask(0, inside: true) == "self\nend\n")
  }

  private static let probe = """
    #include <libproc.h>
    #include <stdio.h>
    #include <stdlib.h>
    #include <string.h>
    #include <sys/sysctl.h>
    #include <unistd.h>
    static char room[1 << 18];
    int main(int count, char **words) {
      if (count < 3) return 64;
      if (!strcmp(words[1], "wait")) { puts("on"); fflush(stdout); sleep(600); return 0; }
      int pid = atoi(words[2]);
      if (pid == 0) {
        if (proc_pidpath(getpid(), room, 4096) > 0) puts("self");
        puts("end");
        return 0;
      }
      int ways[] = {KERN_PROCARGS2, KERN_PROCARGS};
      for (int i = 0; i < 2; i++) {
        int name[] = {CTL_KERN, ways[i], pid};
        size_t size = sizeof room;
        if (sysctl(name, 3, room, &size, NULL, 0)) continue;
        if (memmem(room, size, "planted-argument", 16)) printf("%d argument\\n", ways[i]);
        if (memmem(room, size, "planted-value", 13)) printf("%d environment\\n", ways[i]);
      }
      struct proc_bsdinfo info;
      if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof info) > 0) puts("info");
      if (proc_pidpath(pid, room, 4096) > 0) puts("path");
      if (proc_listpids(PROC_ALL_PIDS, 0, room, sizeof room) > 0) puts("list");
      puts("end");
      return 0;
    }
    """
}

/// A program in the process group of the test. `Process` and our launcher give each one a group of its own.
private final class Neighbour {
  let pid: Int32
  private let answers: FileHandle

  init(_ program: String, _ arguments: [String], _ environment: [String: String] = [:]) throws {
    let pipe = Pipe()
    var actions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_adddup2(&actions, pipe.fileHandleForWriting.fileDescriptor, 1)
    posix_spawn_file_actions_addclose(&actions, pipe.fileHandleForReading.fileDescriptor)
    var words = ([program] + arguments).map { strdup($0) } + [nil]
    var given = environment.map { strdup("\($0)=\($1)") } + [nil]
    defer { for word in words + given { free(word) } }
    var child: pid_t = 0
    let error = posix_spawn(&child, program, &actions, nil, &words, &given)
    guard error == 0 else { throw LaunchFault.system("posix_spawn", error) }
    try pipe.fileHandleForWriting.close()
    pid = child
    answers = pipe.fileHandleForReading
  }

  /// It runs once it has said something.
  func firstByte() -> Bool { (try? answers.read(upToCount: 1))?.count == 1 }
  func output() throws -> String {
    String(decoding: try answers.readToEnd() ?? Data(), as: UTF8.self)
  }

  deinit {
    kill(pid, SIGKILL)
    var status: Int32 = 0
    waitpid(pid, &status, 0)
  }
}

/// Takes connections in the kernel and never looks at them.
final class Listener: Sendable {
  private let descriptor: Int32
  let port: UInt16

  init(unix path: String) throws {
    descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    port = 0
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
    try withUnsafePointer(to: &address) { try bound($0, MemoryLayout<sockaddr_un>.size) }
  }

  /// On an address of this Mac, by its four bytes.
  init(on own: [UInt8] = [127, 0, 0, 1]) throws {
    descriptor = socket(AF_INET, SOCK_STREAM, 0)
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = own.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let descriptor = descriptor
    let isBound = withUnsafeMutablePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(descriptor, $0, size) == 0 && listen(descriptor, 8) == 0
          && getsockname(descriptor, $0, &size) == 0
      }
    }
    guard isBound else { throw LaunchFault.system("bind", errno) }
    port = UInt16(bigEndian: address.sin_port)
  }

  private func bound<T>(_ address: UnsafePointer<T>, _ size: Int) throws {
    let isBound = address.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(descriptor, $0, socklen_t(size)) == 0 && listen(descriptor, 8) == 0
    }
    guard isBound else { throw LaunchFault.system("bind", errno) }
  }

  deinit { close(descriptor) }
}
