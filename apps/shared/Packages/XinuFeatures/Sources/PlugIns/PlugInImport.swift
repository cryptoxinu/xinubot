import Foundation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// One import of a plug-in, from the request to its end. A connection that goes away meanwhile stops nothing on the Mac.
/// Whoever cancels the work around it, or waits longer than it may take, ends it there too.
@MainActor
struct PlugInImport {
  enum Report: Equatable {
    /// `proposal`: what waits for the signature.
    case plugIn(id: String, proposal: ProposalId?)
    case catalogue(PlugInCatalogue)
    /// The link can mean each of these.
    case which([PlugInMeaning])
  }

  /// Longer than the Mac itself gives to a repository and to the one before it in the line.
  static let patience = Duration.seconds(360)
  /// It asks less and less often: this many times the first pause at most.
  private static let slowest = 4

  let workspace: Workspace
  let pause: Duration
  let patience: Duration

  init(_ workspace: Workspace, pause: Duration, patience: Duration = Self.patience) {
    self.workspace = workspace
    self.pause = pause
    self.patience = patience
  }

  func run(_ source: JSONValue) async throws -> Report {
    let workspace = workspace
    // Whoever leaves while this is on its way still learns the name of the import, and can end it.
    let begun = Task {
      try await workspace.now(
        Mutation(
          kind: .other, route: "POST /imports",
          body: ["kind": .string("extension"), "input": .object(["source": source])]),
        reading: ImportStarted.self)
    }
    let id = try await begun.value.importId
    do { return try await result(of: id) } catch let error {
      if error is CancellationError || error is PlugInTooSlow || Task.isCancelled {
        end(id)
        if Task.isCancelled { throw CancellationError() }
      }
      throw error
    }
  }

  private func result(of id: String) async throws -> Report {
    let end = ContinuousClock.now + patience
    var rest = pause
    while ContinuousClock.now < end {
      try Task.checkCancellation()
      do {
        let now: ImportAnswer = try await workspace.load("/imports/\(id)")
        if now.state == .ready { return try Report(now.report) }
        if now.state == .failed { throw PlugInFailure(now.report) }
      } catch let error where error is TransportError || !workspace.link.isLive {
        if error is PlugInFailure { throw error }
      }
      try await Task.sleep(for: rest)
      rest = min(rest * 5 / 4, pause * Self.slowest)
    }
    throw PlugInTooSlow()
  }

  /// Nobody waits for the answer. Without a connection what comes of it waits for the owner like any other.
  private func end(_ id: String) {
    let workspace = workspace
    Task {
      _ = try? await workspace.now(Mutation(kind: .other, route: "POST /imports/\(id)/stop"))
    }
  }
}

/// The Mac has not come to an end in the time that anybody would wait.
struct PlugInTooSlow: Error {}

extension PlugInImport.Report {
  init(_ report: JSONValue) throws {
    guard case .object(let fields) = report else { throw DaemonError.unreadable }
    if let list = fields["catalogue"] {
      self = .catalogue(try list.read(PlugInCatalogue.self))
    } else if let meanings = fields["meanings"] {
      self = .which(try meanings.read([PlugInMeaning].self))
    } else if case .string(let id)? = fields["id"] {
      let proposal: ProposalId? =
        if case .string(let asked)? = fields["proposalId"] { asked } else { nil }
      self = .plugIn(id: id, proposal: proposal)
    } else {
      throw DaemonError.unreadable
    }
  }
}

/// One thing that a link can mean: a version, and the folder in it. As it stands it can be asked for.
struct PlugInMeaning: Codable, Equatable, Sendable {
  let kind: String
  let url: String
  let version: String
  let subdir: String?

  var source: JSONValue {
    var source: JSONObject = [
      "kind": .string(kind), "url": .string(url), "version": .string(version),
    ]
    source["subdir"] = subdir.map(JSONValue.string)
    return .object(source)
  }
}

/// What a list of plug-ins offers. Nothing of it is here yet.
struct PlugInCatalogue: Codable, Equatable, Sendable {
  struct Entry: Codable, Equatable, Sendable {
    let name: String
    let description: String
    let version: String?
    let state: String
    /// What the daemon says of it, for the owner.
    let text: String
    /// Of a list on the web: what to ask for to get just this one.
    var source: JSONValue?

    var isImportable: Bool { state == "can_import" }
  }
  let name: String
  let entries: [Entry]
}

/// Why the Mac did not take it: in its own sentence, and by what it names.
struct PlugInFailure: Error, Equatable {
  let message: String?
  var code: String?
  var field: String?
  var reason: String?

  init(_ report: JSONValue) {
    guard case .object(let fields) = report else {
      message = nil
      return
    }
    func text(_ name: String, in fields: JSONObject) -> String? {
      if case .string(let text)? = fields[name] { text } else { nil }
    }
    message = text("message", in: fields)
    code = text("error", in: fields)
    if case .object(let details)? = fields["details"] {
      field = text("field", in: details)
      reason = text("reason", in: details)
    }
  }
}
