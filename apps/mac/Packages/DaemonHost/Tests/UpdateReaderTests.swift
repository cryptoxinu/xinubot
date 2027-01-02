import Foundation
import Testing

@testable import DaemonHost

@Suite struct UpdateReaderTests {
  @Test(
    "A renewal replaces the private file only after a private repository and its index answered")
  func renewal() async throws {
    let fm = FileManager.default
    let data = fm.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? fm.removeItem(at: data) }
    let run = RunFolder(data: data)
    try fm.createDirectory(
      at: run.folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let path = run.folder.appending(path: "update-reader")
    let token = "github_" + "pat_" + String(repeating: "x", count: 20)
    let reader = UpdateReader(source: "sample/project", run: run)
    try await reader.connect(token) { request in
      #expect(request.url?.host == "api.github.com")
      #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)")
      if request.url?.path == "/repos/sample/project-updates" {
        return Data(#"{"private":true,"fork":false,"full_name":"sample/project-updates"}"#.utf8)
      }
      #expect(request.url?.path == "/repos/sample/project-updates/contents/index.json")
      return Data(#"{"lists":{},"withdrawn":[]}"#.utf8)
    }
    let attributes = try fm.attributesOfItem(atPath: path.path(percentEncoded: false))
    #expect(attributes[.posixPermissions] as? Int == 0o600)
    await #expect(throws: UpdateReader.Failure.self) {
      try await reader.connect(token + "2") { _ in
        Data(#"{"private":false,"fork":false,"full_name":"sample/project-updates"}"#.utf8)
      }
    }
    #expect(try String(contentsOf: path, encoding: .utf8) == token)
    try reader.disconnect()
    #expect(!fm.fileExists(atPath: path.path(percentEncoded: false)))
  }

  @Test("The host warns a week before access ends")
  func notice() {
    let now = Date()
    #expect(UpdateReader.warning(until: now.addingTimeInterval(8 * 86400), now: now) == nil)
    #expect(UpdateReader.warning(until: now.addingTimeInterval(6 * 86400), now: now) != nil)
    #expect(UpdateReader.warning(until: now, now: now) != nil)
  }
}
