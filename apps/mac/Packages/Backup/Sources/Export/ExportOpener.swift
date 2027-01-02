import Foundation
import HelperCore

/// Opens the sealed file of an export with the program that lies beside the daemon (E13 of L34). That program leaves a
/// whole folder or nothing at all.
public struct ExportOpener: Sendable {
  struct Opened: Equatable, Sendable {
    let folder: URL
    let files: Int
    let space: String
    /// Of when it is.
    let at: Int
  }
  struct Refused: Error, Equatable {
    let words: String
    static let unknown = Refused(words: "The export could not be opened.")
  }

  private let runtime: String
  private let program: String
  private let commands: any CommandRunner
  private let isWhole: @Sendable () -> Bool

  /// `isWhole`: whether the files of the daemon are those that the app came with. The key is given to one of them.
  public init(
    runtime: String, program: String,
    commands: any CommandRunner = SystemCommands(patience: 12 * 60 * 60, grace: 30),
    isWhole: @escaping @Sendable () -> Bool
  ) {
    self.runtime = runtime
    self.program = program
    self.commands = commands
    self.isWhole = isWhole
  }

  @concurrent func open(
    _ file: URL, into folder: URL, key: String
  ) async throws -> Opened {
    guard isWhole() else {
      throw Refused(words: "Xinu Host was changed or damaged. Install it again first.")
    }
    let path = { (url: URL) in url.path(percentEncoded: false) }
    let place = path(folder)
    let answer = await commands.run(
      runtime,
      [
        "--disable-sigusr1", program, path(file),
        place.hasSuffix("/") ? String(place.dropLast()) : place,
      ], input: Data(key.utf8))
    try Task.checkCancellation()
    // The last line says what became of it. Before it a runtime may have warned of something.
    guard let line = answer?.output.split(separator: "\n").last,
      let said = try? JSONDecoder().decode(Said.self, from: Data(line.utf8))
    else { throw Refused.unknown }
    if let error = said.error { throw Refused(words: error) }
    guard answer?.status == 0, let files = said.files, let space = said.space, let at = said.at
    else { throw Refused.unknown }
    return Opened(folder: folder, files: files, space: space, at: at)
  }

  private struct Said: Decodable {
    var files: Int?
    var space: String?
    var at: Int?
    var error: String?
  }
}
