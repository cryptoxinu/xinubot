import Foundation
import HelperCore
import Testing

@testable import DaemonHost

/// The sandbox of `xinu-near` with common programs in its place.
@Suite("near.sandbox") struct NearSandboxTests {
  private let scratch: Scratch
  init() throws { scratch = try Scratch() }
  private func path(_ name: String) -> String {
    scratch.url.appending(path: name).path(percentEncoded: false)
  }

  private func inside(_ program: String, _ arguments: [String]) async throws -> CommandResult {
    let profile = NearSandbox.profile(program: program, script: program)
    let plan = LaunchPlan(near: [program], profile: profile, data: scratch.url)
    return try #require(await SystemCommands().run(plan.program, plan.arguments + arguments))
  }
  /// Whether it succeeds inside, and outside as the control.
  private func tries(
    _ program: String, _ arguments: [String]
  ) async throws -> [Bool] {
    let first = try await inside(program, arguments).status == 0
    let control = try #require(await SystemCommands().run(program, arguments))
    return [first, control.status == 0]
  }

  @Test func onlyInheritedConnectionsAreOpen() async throws {
    let (device, other) = (try Listener(), try Listener())
    #expect(!NearSandbox.rules.contains("network-outbound"))
    #expect(try await dials("127.0.0.1", device) == [false, true])
    #expect(try await dials("127.0.0.1", other) == [false, true])
    let socket = path("gateway.sock")
    let unix = try Listener(unix: socket)
    #expect(try await tries("/usr/bin/nc", ["-w", "1", "-U", socket]) == [false, true])
    withExtendedLifetime([device, other, unix]) {}
  }

  /// The control connects outside the profile. Inside it Node receives the stream and sees the host end it.
  @Test(
    .enabled(
      if: ProcessInfo.processInfo.environment["XINU_NODE"] != nil,
      "needs the Node of the daemon; runs on GitHub's Mac"))
  func theHostHandsOverOneConnectedSocket() async throws {
    let node = try #require(ProcessInfo.processInfo.environment["XINU_NODE"])
    let device = try Listener()
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    try #require(fd >= 0)
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = UInt32(INADDR_LOOPBACK).bigEndian
    address.sin_port = device.port.bigEndian
    let status = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    try #require(status == 0)
    try scratch.write(
      "receive.mjs",
      """
      setTimeout(() => process.exit(2), 5000);
      process.on('message', ({id}, socket) => {
        if (id !== 7 || socket.remotePort !== Number(process.argv.at(-1))) process.exit(3);
        socket.once('end', () => process.exit(0));
        socket.resume();
        process.send({ready:true});
      });
      """)
    let plan = NearSandbox.plan(
      node: node, script: path("receive.mjs"), port: Int(device.port), data: scratch.url)
    let door = try ChannelPair()
    defer {
      close(door.ours)
      close(door.theirs)
    }
    let child = try Launcher.start(plan, given: door.theirs, log: { _ in })
    NearKeeper.handOver(file, id: 7, to: child)
    var received = false
    for await line in child.channel.lines
    where String(decoding: line, as: UTF8.self) == #"{"ready":true}"# {
      received = true
      shutdown(file.fileDescriptor, SHUT_RDWR)
      break
    }
    let exit = await child.ended()
    #expect(received && exit.code == 0)
    withExtendedLifetime(device) {}
  }

  @Test func thisMacIsNoDeviceWithAnyPort() async throws {
    let all = try #require(SystemNetwork.interfaces()).values.flatMap(\.own).map(\.address)
    let own = try #require(all.first { $0.isV4 && !$0.isLoopback }, "this Mac stands in no network")
    for address in [NetworkAddress([127, 0, 0, 1]), own] {
      var reached: [UInt16] = []
      for _ in 0..<40 {
        let here = try Listener(on: address.bytes)
        let nc = ["-z", "-w", "5", address.text, String(here.port)]
        if try await inside("/usr/bin/nc", nc).status == 0 {
          reached.append(here.port)
        }
        withExtendedLifetime(here) {}
      }
      let target = address.isLoopback ? "loopback" : "this Mac’s network interface"
      #expect(reached == [], "TCP/IPv4 \(target), \(reached.count) of 40 ports \(reached)")
    }
  }

  /// The same port on this Mac, by each address it has. Nothing leaves it: the system hands these over inside.
  @Test func thisMacIsNoDevice() async throws {
    let all = try #require(SystemNetwork.interfaces()).values.flatMap(\.own).map(\.address)
    let own = try #require(all.first { $0.isV4 && !$0.isLoopback }, "this Mac stands in no network")
    for address in [NetworkAddress([127, 0, 0, 1]), own] {
      let here = try Listener(on: address.bytes)
      // Named, so that a red test says which of the two it was: inside, or the control.
      let plain = try await dials(address.text, here)
      #expect(plain == [false, true])
      let mapped = try await dials("::ffff:\(address.text)", here)
      #expect(mapped == [false, true])
      withExtendedLifetime(here) {}
    }
  }

  private func dials(_ address: String, _ to: Listener) async throws -> [Bool] {
    let nc = ["-z", "-w", "5", address, String(to.port)]
    return try await tries("/usr/bin/nc", nc)
  }

  @Test func noFileAndNoProgramIsOpen() async throws {
    try scratch.write("letter.txt", "Dear")
    #expect(try await tries("/bin/cat", ["/dev/null"]) == [true, true], "it runs at all")
    #expect(try await tries("/bin/cat", [path("letter.txt")]) == [false, true])
    #expect(try await tries("/bin/ls", [NSHomeDirectory()]) == [false, true])
    #expect(try await tries("/usr/bin/touch", [path("new")]) == [false, true])
    #expect(try await tries("/bin/sh", ["-c", "/usr/bin/true"]) == [false, true])
  }

  @Test func theSerialNumberOfThisMacStaysUnknown() async throws {
    let (tool, name) = ("/usr/sbin/ioreg", "IOPlatformSerialNumber")
    let words = ["-r", "-d", "1", "-c", "IOPlatformExpertDevice"]
    let control = try #require(await SystemCommands().run(tool, words))
    #expect(control.output.contains(name), "the control")
    #expect(try await !inside(tool, words).output.contains(name))
  }
}
