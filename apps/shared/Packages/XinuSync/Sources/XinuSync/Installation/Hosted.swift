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
    try await keep(secret: Self.text(of: bundle), as: .workingKey)
  }
  private static func text(of bundle: KeyBundle) throws -> String {
    String(decoding: try JSONEncoder().encode(bundle), as: UTF8.self)
  }

  /// The sealed files of the newest whole backup. Without a set there is none yet.
  public func carriable() async throws -> RelayAnswer { try await read("/backup/relay") }

  /// Fetches one of them into this folder and checks it there. What is there already and is whole is not fetched again.
  @concurrent nonisolated public func carry(_ file: RelayFile, into folder: URL) async throws {
    let (parts, place) = try Self.place(of: file.name, in: folder)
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

  // -- The copy comes back (R-725)

  /// What of it is there and what is missing. Without a signature for one, nothing is.
  public func staging() async throws -> RestoreStaging { try await read("/restore/staging") }

  /// Hands over what opens the copy. The key in force there stays as it is. False: it waits until this device was confirmed.
  public func keep(coming bundle: KeyBundle) async throws -> Bool {
    try await keep(secret: Self.text(of: bundle), as: .comingKey)
  }

  /// Some bytes of one of its files, as it lies in this folder. None of them: the computer has all of it, and looks at it
  /// again.
  @concurrent nonisolated public func bring(
    _ name: String, _ range: Range<Int>, of size: Int, from folder: URL
  ) async throws -> RestorePart {
    let (parts, place) = try Self.place(of: name, in: folder)
    let piece = try Self.piece(range, of: place)
    let path =
      "/restore/staging/\(parts.joined(separator: ":"))?from=\(range.lowerBound)&of=\(size)"
    return try await engine.transfers.inTurn(.up, name) {
      try await engine.provenForFiles().bring(piece, to: path)
    }
  }

  /// The person does not want it any more. What was there before is as it was.
  public func closeStaging() async throws {
    try await now(Mutation(kind: .other, route: "POST /restore/staging/close"))
  }

  private nonisolated static func piece(_ range: Range<Int>, of place: URL) throws -> Data {
    if range.isEmpty { return Data() }
    let file = try FileHandle(forReadingFrom: place)
    defer { try? file.close() }
    try file.seek(toOffset: UInt64(range.lowerBound))
    guard let piece = try file.read(upToCount: range.count), piece.count == range.count else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return piece
  }

  /// Names come from the other side, and lead nowhere else than into this folder.
  public nonisolated static func place(
    of name: String, in folder: URL
  ) throws -> (parts: [String], url: URL) {
    let parts = name.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard !parts.isEmpty, parts.allSatisfy(isPlain) else { throw DaemonError.unreadable }
    return (parts, parts.reduce(folder) { $0.appending(path: $1) })
  }
  private nonisolated static func isPlain(_ part: String) -> Bool {
    part.wholeMatch(of: /[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}/) != nil
  }
}

extension Daemon {
  /// A part of a file of the copy. Which part, the address says, and it is signed.
  fileprivate func bring(_ piece: Data, to path: String) async throws -> RestorePart {
    let (request, nonce) = try signed(
      "PUT", path, piece, type: "application/octet-stream", mutation: false)
    let answer = try await transport.send(request)
    try check(answer, digest: sha256Hex(answer.body), nonce)
    guard let part = try? JSONDecoder().decode(RestorePart.self, from: answer.body) else {
      throw DaemonError.unreadable
    }
    return part
  }
}
