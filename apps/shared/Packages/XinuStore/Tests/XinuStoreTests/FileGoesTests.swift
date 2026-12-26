import Foundation
import Testing

@testable import XinuStore

@Suite struct FileGoesTests {
  /// A photo is on the screen while its message is taken out, and its file goes under whoever reads it. Here it is read
  /// without a break until it is gone, many times, for it goes wrong only between two questions to the disk.
  @Test func aFileThatGoesWhileItIsReadIsOnlyMissed() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = try Files(folder)
    for number in 0..<400 {
      let sha = String("\(number)".reversed()).padding(toLength: 64, withPad: "0", startingAt: 0)
      try files.keepOwn(Data("x".utf8), as: sha)
      let (reads, begun) = AsyncStream<Void>.makeStream()
      let reader = Task.detached {
        while files.place(of: sha) != nil {
          _ = files.read(sha)
          begun.finish()
        }
      }
      for await _ in reads {}
      files.dropOwn(sha)
      await reader.value
      #expect(files.read(sha) == nil)
    }
  }
}
