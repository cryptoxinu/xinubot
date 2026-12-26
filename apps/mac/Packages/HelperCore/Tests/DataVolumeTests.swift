import Foundation
import Testing
import XinuProtocol

@testable import HelperCore

/// Real volumes, in files: what `home-setup.sh` makes looks the same from here.
@Suite("data-volume", .serialized) struct DataVolumeTests {
  /// Root's folder for this account, with the list of the setup, and disks to open in it.
  private final class Bench {
    let base = URL.temporaryDirectory.appending(path: "\(UUID())", directoryHint: .isDirectory)
    let folder: URL
    let place: URL
    private var devices: [String] = []

    init() throws {
      folder = base.appending(path: NSUserName(), directoryHint: .isDirectory)
      place = folder.appending(path: "data", directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    }
    deinit {
      for one in devices { detach(one) }
      try? FileManager.default.removeItem(at: base)
    }

    var state: DataVolume.State? { DataVolume(base: base)?.state() }

    /// A new disk, open at the place of the data. Its device, and the identity of its volume as `diskutil` has it.
    func open(_ name: String) throws -> (device: String, identity: String) {
      let image = base.appending(path: "\(name).dmg").path
      _ = try run(
        "/usr/bin/hdiutil", "create", "-size", "20m", "-fs", "APFS", "-volname", name, image)
      let said = try run(
        "/usr/bin/hdiutil", "attach", image, "-mountpoint", place.path, "-nobrowse")
      let device = try #require(said.split(whereSeparator: \.isWhitespace).first.map(String.init))
      devices.append(device)
      let facts = try PropertyListSerialization.propertyList(
        from: Data(try run("/usr/sbin/diskutil", "info", "-plist", place.path).utf8), format: nil)
      let identity = try #require((facts as? [String: Any])?["VolumeUUID"] as? String)
      return (device, identity)
    }
    func close() throws { _ = try run("/usr/sbin/diskutil", "unmount", "force", place.path) }
    func detach(_ device: String) {
      _ = try? run("/usr/bin/hdiutil", "detach", device, "-force")
      devices.removeAll { $0 == device }
    }
    func list(_ lines: String...) throws {
      try Data((lines + ["check\t0"]).joined(separator: "\n").utf8).write(
        to: folder.appending(path: "installed.txt"))
    }

    private func run(_ path: String, _ words: String...) throws -> String {
      let tool = Process()
      let output = Pipe()
      tool.executableURL = URL(filePath: path)
      tool.arguments = words
      tool.standardOutput = output
      try tool.run()
      let said = try output.fileHandleForReading.readToEnd() ?? Data()
      tool.waitUntilExit()
      try #require(tool.terminationStatus == 0, "\(path) \(words)")
      return String(decoding: said, as: UTF8.self)
    }
  }

  @Test func whereTheSetupMadeNoneThereIsNone() throws {
    let base = URL.temporaryDirectory.appending(path: "\(UUID())")
    #expect(DataVolume(base: base) == nil)
  }

  @Test func open() throws {
    let bench = try Bench()
    let disk = try bench.open("own")
    try bench.list("account\tx", "volume-id\t\(disk.identity)", "mac-volume-id\tother")
    #expect(bench.state == .open)
    // Between its opening and its handing over in the setup it still belongs to root.
    #expect(DataVolume(base: bench.base)?.state(of: getuid() + 1) == .wrong)
  }

  @Test func locked() throws {
    let bench = try Bench()
    let disk = try bench.open("own")
    try bench.list("volume-id\t\(disk.identity)")
    try bench.close()
    // The folder under it belongs to this account here, and still nothing may be written there.
    #expect(bench.state == .locked)
  }

  @Test func missing() throws {
    let bench = try Bench()
    let disk = try bench.open("own")
    try bench.list("volume-id\t\(disk.identity)")
    bench.detach(disk.device)
    #expect(bench.state == .missing)
    try FileManager.default.removeItem(at: bench.place)
    #expect(bench.state == .missing)
    // The setup was cut off before it made one.
    try bench.list("account\tx")
    #expect(bench.state == .missing)
  }

  @Test func wrong() throws {
    let bench = try Bench()
    let own = try bench.open("own")
    try bench.close()
    let other = try bench.open("other")
    #expect(own.identity != other.identity)
    try bench.list("volume-id\t\(own.identity)")
    #expect(bench.state == .wrong)
    // One that is on no list is nobody's.
    try bench.list("mac-volume-id\t\(other.identity)")
    #expect(bench.state == .wrong)
  }

  @Test func eachHasASentenceOfItsOwnAndOnlyTheOpenOneLetsWrite() throws {
    let states = DataVolume.State.known
    #expect(states == [.open, .locked, .missing, .wrong])
    #expect(Set(states.map(\.sentence)).count == 4)
    let mac = FakeMac()
    #expect(mac.closedVolume == nil)
    for state in states {
      mac.dataVolume.withLock { $0 = state }
      #expect(mac.closedVolume == (state == .open ? nil : state))
      var inputs = HealthInputs()
      inputs.volume = state
      let row = try #require(healthRows(inputs).first { $0.component == "volume" })
      #expect(row.weight == (state == .open ? .fine : .critical) && row.sentence == state.sentence)
    }
    #expect(!healthRows(HealthInputs()).contains { $0.component == "volume" })
  }
}
