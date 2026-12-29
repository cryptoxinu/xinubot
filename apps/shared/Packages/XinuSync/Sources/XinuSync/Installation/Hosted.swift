import Foundation
import XinuProtocol
import XinuSigning
import XinuStore

/// An installation on the computer of another person (R-240). On the owner's own computer `installation` says so, and
/// nothing else here is ever asked for.
extension Workspace {
  @discardableResult
  public func installation() async throws -> InstallationView {
    let view: InstallationView = try await read("/installation")
    heardHost(view)
    return view
  }

  /// The person has read who runs the computer. Until then nothing else answers there.
  public func sign(_ notice: HostedNotice, reason: String) async throws {
    try await submit(try notice.body(daemonPub: daemonPub), reason: reason)
    heardNotice(isSigned: true)
    // It waits between two tries by now.
    await engine.pathChanged()
  }

  /// Hands over what follows from the recovery key (R-252). The key itself stays with the person.
  public func keep(working bundle: KeyBundle) async throws {
    let text = String(decoding: try JSONEncoder().encode(bundle), as: UTF8.self)
    try await keep(secret: text, as: .workingKey)
  }

  /// The sealed files of the newest whole backup. Without a set there is none yet.
  public func carriable() async throws -> RelayAnswer { try await read("/backup/relay") }

  /// Fetches one of them into this folder and checks it there. What is there already and is whole is not fetched again.
  @concurrent nonisolated public func carry(_ file: RelayFile, into folder: URL) async throws {
    let parts = file.name.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    // Names come from the other side, and lead nowhere else than into this folder.
    guard !parts.isEmpty, parts.allSatisfy(Self.isPlain) else { throw DaemonError.unreadable }
    let place = parts.reduce(folder) { $0.appending(path: $1) }
    let files = FileManager.default
    if files.fileExists(atPath: place.path), try await digest(ofFileAt: place) == file.sha256 {
      return
    }
    try files.createDirectory(
      at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
    let new = place.appendingPathExtension("part")
    try? files.removeItem(at: new)
    defer { try? files.removeItem(at: new) }
    let path = "/backup/relay/\(parts.joined(separator: ":"))"
    guard try await engine.fetch(path, to: BodyFile(new), isUnasked: false) == file.sha256,
      try await digest(ofFileAt: new) == file.sha256
    else { throw WorkspaceError.wrongBytes }
    try? files.removeItem(at: place)
    try files.moveItem(at: new, to: place)
  }

  /// This device holds all of it, and has read each file back.
  public func carried(_ set: String, files: Int) async throws {
    try await now(
      Mutation(
        kind: .other, route: "POST /backup/relay/carried",
        body: ["set": .string(set), "files": .integer(Int64(files)), "checked": .bool(true)]))
  }

  private nonisolated static func isPlain(_ part: String) -> Bool {
    part.wholeMatch(of: /[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}/) != nil
  }
}
