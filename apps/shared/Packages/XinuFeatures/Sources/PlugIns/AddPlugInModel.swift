import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// From a folder, an archive or a link to a plug-in that waits for the signature. Nothing is installed here.
@MainActor @Observable
final class AddPlugInModel {
  enum Step: Equatable {
    case choosing
    /// The file is on its way to the Mac.
    case sending
    case reading
    case list(PlugInCatalogue)
    case failed(String)
    /// It is among the others now, and waits.
    case done(String)
  }

  private(set) var step = Step.choosing
  var link = ""
  /// Asked for only when the link does not say it.
  var version = ""
  let workspace: Workspace
  @ObservationIgnored private let pause: Duration
  /// What the list that is shown was read from.
  @ObservationIgnored private var files: JSONValue?
  @ObservationIgnored private var importId: String?

  init(_ workspace: Workspace, pause: Duration = .milliseconds(500)) {
    self.workspace = workspace
    self.pause = pause
  }

  var isWorking: Bool { step == .sending || step == .reading }

  /// A folder goes as an archive. A list of plug-ins comes the same way as one of them, so nobody is asked which it is.
  func take(_ picked: URL) async {
    guard !isWorking else { return }
    step = .sending
    do {
      let sha = try await workspace.handOver(picked)
      let archive = JSONValue.object(["kind": .string("archive"), "blob": .string(sha)])
      files = archive
      do { try await run(archive) } catch let failure as PlugInFailure {
        // It is no plug-in itself. When it is no list either, the first answer is the one that helps.
        do { try await run(Self.catalogue(archive)) } catch is PlugInFailure { throw failure }
      }
    } catch { fail(error) }
  }

  /// What the link says, with the version that was typed beside it. Nil: something is missing.
  var wish: PlugInLink? { PlugInLink(link)?.at(version) }
  /// The link is one of a repository and says no version of it.
  var needsVersion: Bool { PlugInLink(link).map { $0.isOpen } ?? false }

  func fetch() async {
    guard !isWorking, let source = wish?.source else { return }
    await bring(source)
  }

  func take(entry: PlugInCatalogue.Entry) async {
    guard !isWorking, let files else { return }
    await bring(Self.catalogue(files, entry: entry.name))
  }

  /// The Mac gives up where it is. What was read until then is nowhere.
  func stop() async {
    guard step == .reading, let importId else { return }
    do {
      try await workspace.now(Mutation(kind: .other, route: "POST /imports/\(importId)/stop"))
    } catch { fail(error) }
  }

  func back() { if !isWorking { step = .choosing } }

  private func bring(_ source: JSONValue) async {
    do { try await run(source) } catch { fail(error) }
  }

  private func run(_ source: JSONValue) async throws {
    step = .reading
    defer { importId = nil }
    let report = try await PlugInImport(workspace, pause: pause).run(source) { importId = $0 }
    switch report {
    case .plugIn(let id, _): step = .done(id)
    case .catalogue(let list): step = .list(list)
    }
  }

  private func fail(_ error: any Error) {
    step = error is CancellationError ? .choosing : .failed(PlugInWords.problem(error))
  }

  private static func catalogue(_ files: JSONValue, entry: String? = nil) -> JSONValue {
    var source: JSONObject = ["kind": .string("catalogue"), "in": files]
    source["entry"] = entry.map(JSONValue.string)
    return .object(source)
  }
}

/// A repository on the web as somebody copies its address, also from the page of a version or of a folder in it.
struct PlugInLink: Equatable {
  var url: String
  var commit: String?
  var version: String?
  var subdir: String?

  /// Nil when it is no address of the web. What the daemon would refuse, it refuses in its own words.
  init?(_ words: String) {
    let typed = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !typed.isEmpty, !typed.contains(where: \.isWhitespace) else { return nil }
    let whole = typed.contains("://") ? typed : "https://\(typed)"
    guard let parts = URLComponents(string: whole), parts.scheme?.lowercased() == "https",
      parts.host?.contains(".") == true
    else { return nil }
    url = whole
    let path = parts.path.split(separator: "/").map(String.init)
    guard path.count >= 2 else { return nil }
    // GitHub has the version behind /tree/, and GitLab behind /-/tree/.
    guard let at = path.firstIndex(where: { ["tree", "commit", "releases"].contains($0) }),
      at >= 2, path.count > at + 1, let end = whole.range(of: "/" + path[at] + "/")
    else { return }
    let name = path[at] == "releases" ? path.dropFirst(at + 2).first : path[at + 1]
    guard let name, path[at] != "releases" || path[at + 1] == "tag" else { return }
    url = String(whole[..<end.lowerBound])
    if url.hasSuffix("/-") { url = String(url.dropLast(2)) }
    if name.wholeMatch(of: /[0-9a-f]{40}/) != nil { commit = name } else { version = name }
    let rest = path.dropFirst(at + 2)
    if path[at] == "tree", !rest.isEmpty { subdir = rest.joined(separator: "/") }
  }

  /// It says neither a version nor a commit.
  var isOpen: Bool { commit == nil && version == nil }

  func at(_ typed: String) -> Self? {
    guard isOpen else { return self }
    let name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else { return nil }
    var one = self
    if name.wholeMatch(of: /[0-9a-f]{40}/) != nil { one.commit = name } else { one.version = name }
    return one
  }

  /// Nil: nobody could say what would come.
  var source: JSONValue? {
    guard !isOpen else { return nil }
    var source: JSONObject = ["kind": .string("git"), "url": .string(url)]
    source["commit"] = commit.map(JSONValue.string)
    source["version"] = version.map(JSONValue.string)
    source["subdir"] = subdir.map(JSONValue.string)
    return .object(source)
  }
}
