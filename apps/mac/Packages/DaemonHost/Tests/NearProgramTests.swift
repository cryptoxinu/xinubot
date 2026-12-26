import Foundation
import Synchronization
import Testing
import XinuProtocol

@testable import DaemonHost
@testable import HelperCore

/// The app that `scripts/near-on-mac.sh` has signed, and the machine that it has put beside this one. A person's Mac has
/// neither, so these tests are left out there.
private let builtApp = ProcessInfo.processInfo.environment["XINU_NEAR_APP"]
private let machine = ProcessInfo.processInfo.environment["XINU_NEAR_DEVICE"].flatMap(Device.init)

/// An address in the network of this Mac that is not its own, with the port at which it answers.
private struct Device {
  let interface: String
  let address: String
  let port: UInt16
  /// `en0 <address> <port>`
  init?(_ text: String) {
    let parts = text.split(separator: " ").map(String.init)
    guard parts.count == 3, let port = UInt16(parts[2]) else { return nil }
    (interface, address, self.port) = (parts[0], parts[1], port)
  }
}

private func text(_ time: Duration) -> String { String(format: "%.3f s", time / .seconds(1)) }
private func text(_ line: Data?) -> String? { line.map { String(decoding: $0, as: UTF8.self) } }

/// How long each check of the signature took.
private final class Checks: Sendable {
  private let all = Mutex<[Duration]>([])
  func add(_ one: Duration) { all.withLock { $0.append(one) } }
  func take() -> [Duration] {
    all.withLock { all in
      defer { all = [] }
      return all
    }
  }
}

/// The built `xinu-near.mjs` with the Node of the same app, started as the daemon has it started: by the keeper, inside the
/// profile that ships, and with the routers that this Mac really has.
@Suite(
  "near.program",
  .enabled(if: builtApp != nil && machine != nil, "needs a built app; runs on GitHub's Mac"),
  .serialized, .timeLimit(.minutes(5)))
struct NearProgramTests {
  private static let word = String(repeating: "w", count: 43)
  private static let mark = String(repeating: "m", count: 43)
  private let app: String
  private let device: Device
  private let files: DaemonFiles
  private let scratch: Scratch
  private let door: Door
  private let keeper: NearKeeper
  private let checks = Checks()
  private let said = Lines()

  init() async throws {
    app = try #require(builtApp)
    device = try #require(machine)
    scratch = try Scratch()
    let folder = URL(filePath: app).appending(path: "Contents/Resources/daemon")
    files = DaemonFiles(folder: folder)
    let run = RunFolder(data: scratch.url)
    door = try Door(run, "near1.sock")
    let network = try #require(SystemNetwork().facts(), "this Mac stands in no network")
    let waysOut = try #require(network.waysOut, "nobody can say the routers")
    #expect(!waysOut.isEmpty)
    let (data, app, files, checks, said) = (scratch.url, app, files, checks, said)
    let script = folder.appending(path: "xinu-near.mjs").path(percentEncoded: false)
    keeper = NearKeeper(
      .init(
        plan: { NearSandbox.plan(node: files.runtime, script: script, port: $0, data: data) },
        isOurs: {
          // What `StartGate.isDaemonOurs` does, but for whose signature it is.
          var isWhole = true
          let time = ContinuousClock().measure {
            isWhole =
              SystemCodeCheck.isWhole(app, nil) && SystemCodeCheck.isWhole(files.runtime, nil)
              && files.areIntact()
          }
          checks.add(time)
          return isWhole
        }, run: run, table: SystemProcesses(), clock: SystemClock(),
        network: { NetworkNow(mark: Self.mark, waysOut: waysOut) }, log: { said.add($0) }))
    await keeper.serves(getpid())
  }

  /// Until it says that it is ready.
  private func start() async throws -> LineChannel {
    let asked = NearStartParams(
      slot: 1, port: Int(device.port), word: Self.word, mark: Self.mark)
    _ = try await keeper.handle(.nearStart, jsonValue(asked))
    let daemon = door.next()
    let first = try await answer(daemon, 2)
    #expect(first == [Self.word, #"{"event":"ready"}"#], "it wrote: \(said.text)")
    return daemon
  }
  /// So many lines, or fewer when it has ended.
  private func answer(_ daemon: LineChannel, _ count: Int) async throws -> [String] {
    var all: [String] = []
    for await line in daemon.lines {
      all.append(text(line) ?? "")
      if all.count == count { break }
    }
    return all
  }
  private func asks(_ id: Int, _ address: String) -> Data {
    Data(
      """
      {"id":\(id),"op":"send","address":"\(address)","interface":"\(device.interface)","method":"GET","path":"/","headers":[],"body":null}
      """.utf8)
  }

  @Test func aDeviceAnswersAndThisMacIsNotReached() async throws {
    let all = try #require(SystemNetwork.interfaces())
    let here = try #require(all.values.first { $0.name == device.interface })
    let own = try #require(here.own.map(\.address).first { $0.isV4 })
    let listener = try Listener(on: own.bytes, port: device.port)

    let daemon = try await start()
    var lines = daemon.lines.makeAsyncIterator()
    func next() async throws -> JSONObject {
      let line = try #require(await lines.next(), "it ended: \(said.text)")
      return try JSONDecoder().decode(JSONValue.self, from: line).fields
    }
    daemon.send(asks(1, device.address))
    let first = try await next()
    #expect(first["status"] == .integer(200), "\(first)")
    #expect(first["body"] == .string(Data("the lamp is on".utf8).base64EncodedString()))
    daemon.send(asks(2, own.text))
    let second = try await next()
    #expect(second == ["id": .integer(2), "failed": .string("this_mac")])
    #expect(!listener.wasCalled)

    // The control: another program does get there.
    let nc = ["-z", "-w", "5", own.text, String(device.port)]
    #expect(await SystemCommands().run("/usr/bin/nc", nc)?.status == 0)
    #expect(listener.wasCalled)
    await keeper.stop()
  }

  /// An act at home has about 2.7 seconds in all, and this is a part of it (R-631). It judges nothing: it prints the times.
  @Test func howLongAStartTakes() async throws {
    for count in 1...10 {
      let clock = ContinuousClock()
      let from = clock.now
      _ = try await start()
      let whole = clock.now - from
      let checks = checks.take()
      #expect(checks.count == 1)
      let signature = text(checks.reduce(.zero, +))
      print("near.start to ready, start \(count): \(text(whole)), of it the signature \(signature)")
      await keeper.stop()
      await keeper.serves(getpid())
    }
  }
}
