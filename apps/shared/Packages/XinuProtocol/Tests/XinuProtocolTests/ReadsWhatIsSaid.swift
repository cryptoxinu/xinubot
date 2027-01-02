import Foundation
import Testing
import XinuProtocol

/// The app of one release and the daemon of another (R-566). `pnpm kept say` writes a folder with what a daemon answers
/// on a kept installation, and the types of this app read it. `XINU_SAID` names the folder.
@Suite struct ReadsWhatIsSaid {
  private struct Said: Decodable {
    let route: String?
    let body: JSONValue?
    let event: JSONValue?
  }

  /// The files that this app cannot read, and how many it has read. A route that it does not know is not asked by it.
  private func read(_ folder: URL) throws -> (faults: [String], count: Int) {
    var faults: [String] = []
    var count = 0
    for file in try FileManager.default.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: nil)
    where file.pathExtension == "json" {
      let said = try JSONDecoder().decode(Said.self, from: Data(contentsOf: file))
      let name = said.route ?? "an event"
      guard let type = said.route.map({ answerTypes[$0] }) ?? EventFrame.self,
        let value = said.route == nil ? said.event : said.body
      else { continue }
      count += 1
      do { _ = try decode(type, value) } catch { faults.append("\(name): \(error)") }
    }
    return (faults, count)
  }

  @Test(
    .enabled(
      if: ProcessInfo.processInfo.environment["XINU_SAID"] != nil,
      "needs what another version said; runs in prove.yml"))
  func whatAnotherDaemonSays() throws {
    let folder = try #require(ProcessInfo.processInfo.environment["XINU_SAID"])
    let (faults, count) = try read(URL(filePath: folder))
    #expect(faults == [])
    #expect(count > 0)
  }

  @Test func whatItCannotReadIsNamed() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let samples = try protoFile("fixtures/types.json", as: [Fixture].self)
    func sample(_ type: String) throws -> JSONValue {
      try #require(samples.first { $0.type == type }).value
    }
    let said: [JSONObject] = [
      ["route": .string("GET /bots"), "body": try sample("BotsAnswer")],
      ["route": .string("GET /bots"), "body": .object(["bots": .string("none")])],
      ["route": .string("GET /not/known/yet"), "body": .object([:])],
      ["event": try sample("EventFrame")],
      ["event": .object(["seq": .string("one")])],
    ]
    for (i, one) in said.enumerated() {
      try JSONEncoder().encode(one).write(to: folder.appending(path: "\(i).json"))
    }
    let (faults, count) = try read(folder)
    #expect(count == 4)
    #expect(faults.count == 2)
    #expect(faults.contains { $0.hasPrefix("GET /bots:") })
    #expect(faults.contains { $0.hasPrefix("an event:") })
  }
}
