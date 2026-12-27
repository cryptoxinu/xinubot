#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// The exports of the invented Mac. It packs nothing: a test says when one is ready and what it holds.
  public struct FakeExports: Sendable {
    public var look = ExportPreview(
      threads: 14, messages: 312, files: 25, facts: 40, notes: 12, size: 118_000_000,
      leftOut: [
        LeftOut(what: .vaultValues, n: 9), LeftOut(what: .otherSpaces, n: 3),
        LeftOut(what: .privateChats, n: 1), LeftOut(what: .signIns), LeftOut(what: .permissions),
        LeftOut(what: .log), LeftOut(what: .workingCopies),
      ], recovery: "age1recovery")
    /// The newest first.
    public var all: [ExportState] = []
    public var bytes = Data("a sealed file".utf8)
    /// What the owner signed.
    public internal(set) var signed: [OwnerExport] = []
    /// So long each of the two halves takes, as in the demo. Nil: a test says how far it is.
    public var pace: Duration?
    fileprivate var count = 0

    public init() {}
  }

  extension FakeDaemon {
    /// The Mac is so far with the newest one, and tells it.
    public func turnExport(_ change: @Sendable (inout ExportState) -> Void) {
      guard var export = exports.all.first else { return }
      change(&export)
      exports.all[0] = export
      _ = append(.exportState(export), in: nil)
    }

    public func finishExport() {
      let bytes = exports.bytes
      turnExport {
        ($0.state, $0.done) = (.ready, nil)
        ($0.size, $0.sha256) = (bytes.count, sha256Hex(bytes))
      }
    }

    func exported(_ words: [String]) throws -> Data {
      if words.count == 1 { return try json(ExportList(exports: exports.all)) }
      if words[1] == "preview" { return try json(exports.look) }
      let export = try oneExport(words[1])
      guard words.count > 2 else { return try json(export) }
      guard export.state == .ready else { throw notReady }
      return exports.bytes
    }

    func export(
      _ method: String, _ words: [String], _ fields: JSONObject, _ device: DeviceId
    ) throws -> Data {
      if words.count == 1 { return try begin(fields, device) }
      let export = try oneExport(words[1])
      if method == "DELETE" {
        turnExport { ($0.state, $0.why) = (.stopped, .owner) }
      } else {
        guard export.state == .ready else { throw notReady }
        guard fields["sha256"] == export.sha256.map(JSONValue.string) else {
          throw refusal(.conflict, ["reason": .string("other_file")])
        }
        turnExport { $0.state = .saved }
      }
      return try json(oneExport(words[1]))
    }

    private var notReady: Refusal {
      refusal(.conflict, ["reason": .string("export_not_ready")])
    }

    private func oneExport(_ id: ExportId) throws -> ExportState {
      guard let export = exports.all.first(where: { $0.id == id }) else {
        throw refusal(.notFound)
      }
      return export
    }

    private func begin(_ fields: JSONObject, _ device: DeviceId) throws -> Data {
      guard case .export(let signed) = try owner(fields, [.export], device),
        fields["space"] == .string(signed.space),
        let locks = fields["recipients"].flatMap({ Lenient.decode($0) as SignedExportLocks? }),
        locks == signed.recipients
      else { throw refusal(.approvalMismatch) }
      guard signed.recipients.recovery == exports.look.recovery else {
        throw refusal(.conflict, ["reason": .string("other_recovery")])
      }
      guard !exports.all.contains(where: { [.waiting, .making, .ready].contains($0.state) }) else {
        throw refusal(.conflict, ["reason": .string("export_running")])
      }
      exports.signed.append(signed)
      exports.count += 1
      let export = ExportState(
        id: "exp_\(exports.count)", space: signed.space, at: now().millis, state: .making, done: 0,
        leftOut: exports.look.leftOut)
      exports.all.insert(export, at: 0)
      if let pace = exports.pace {
        Task {
          try? await Task.sleep(for: pace)
          turnExport { $0.done = 60 }
          try? await Task.sleep(for: pace)
          finishExport()
        }
      }
      return try json(ExportAnswer(exportId: export.id))
    }
  }
#endif
