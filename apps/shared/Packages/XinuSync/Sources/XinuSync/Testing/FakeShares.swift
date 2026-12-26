#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// A folder or a permission that waits for its signature.
  struct FakeShare: Sendable {
    enum Kind: Sendable {
      case folder(Rules.Folder)
      case grant(GrantBody, covers: [GrantSwitch])
    }
    let id: ProposalId
    let kind: Kind
    let diff: String
  }

  extension FakeDaemon {
    /// Nil when it is about something else.
    func stageShare(_ items: [JSONValue]) throws -> Data? {
      guard items.count == 1, case .object(let item) = items[0],
        case .string(let kind)? = item["kind"], kind == "folder" || kind == "grant"
      else { return nil }
      func text(_ name: String) throws -> String {
        guard case .string(let value)? = item[name] else { throw refusal(.invalidArgument) }
        return value
      }
      let share: FakeShare
      if kind == "folder" {
        let folder = Rules.Folder(
          folderId: id("fld"), space: try text("space"), label: try text("label"),
          path: try text("path"), access: try text("access"))
        share = FakeShare(
          id: id("prp"), kind: .folder(folder), diff: "Folder \(folder.path): \(folder.access)")
      } else {
        let covers: [GrantSwitch] =
          (item["coversTainted"] == .bool(true) ? [.tainted] : [])
          + (item["coversDisclosure"] == .bool(true) ? [.disclosure] : [])
        let body = GrantBody(
          grantId: id("grt"), tool: try text("tool"), operation: try text("operation"),
          subject: try read(Subject.self, json(item["subject"] ?? .null)), binding: 1,
          bot: try text("bot"), space: try text("space"), coversTainted: false,
          coversDisclosure: false, scope: .standing, issuedAt: now().millis,
          notAfter: now().addingTimeInterval(180 * 86_400).millis, epoch: epoch, deviceId: "",
          nonce: "")
        share = FakeShare(
          id: id("prp"), kind: .grant(body, covers: covers),
          diff: "Without asking again, \(body.tool)")
      }
      settings.shares.append(share)
      return try json(
        PolicyPendingAnswer(
          pendingId: share.id, diff: share.diff, diffDigest: sha256Hex(share.diff),
          policyVersion: settings.policyVersion))
    }

    /// False when no such thing waits here.
    func dropShare(_ id: ProposalId) -> Bool {
      let count = settings.shares.count
      settings.shares.removeAll { $0.id == id }
      return settings.shares.count < count
    }

    /// The newer signature takes the place of the one before for the same folder and space.
    func sign(_ body: OwnerFolder) throws {
      for share in settings.shares {
        guard case .folder(let folder) = share.kind, folder.folderId == body.folderId else {
          continue
        }
        guard folder.path == body.path, folder.space == body.space,
          folder.access == body.access.rawValue,
          settings.copiedBy[folder.path] == body.copiedBy
        else { throw refusal(.approvalMismatch) }
        set {
          $0.shares.removeAll { $0.id == share.id }
          let before = $0.folders.filter { $0.path == folder.path && $0.space == folder.space }
          $0.folders.removeAll { before.contains($0) }
          $0.folders.append(folder)
          $0.grants = $0.grants.map { grant in
            Self.stopped(grant, by: before, now: folder.folderId)
          }
          $0.note("policy")
        }
        return
      }
      throw refusal(.notFound)
    }

    /// The permission as it was offered. Nil when it does not wait here.
    func minted(_ grant: String) -> (body: GrantBody, covers: [GrantSwitch])? {
      for case .grant(let body, let covers) in settings.shares.map(\.kind)
      where body.grantId == grant { return (body, covers) }
      return nil
    }

    func put(_ signed: GrantBody) {
      set {
        $0.shares.removeAll {
          if case .grant(let body, _) = $0.kind { body.grantId == signed.grantId } else { false }
        }
        $0.grants.removeAll {
          guard let old = $0.body else { return false }
          let isSamePlace =
            if case .folder(let folder) = signed.subject { $0.folder?.now == folder.folderId } else
            {
              false
            }
          return old.tool == signed.tool && old.operation == signed.operation
            && (old.subject == signed.subject || isSamePlace) && old.bot == signed.bot
            && old.space == signed.space
        }
        $0.grants.append(Rules.Grant(id: signed.grantId, counts: true, body: signed))
        $0.note("policy")
      }
    }

    /// One tap, which may come twice.
    func close(folder id: FolderId) {
      set {
        let before = $0.folders.filter { $0.folderId == id }
        $0.folders.removeAll { $0.folderId == id }
        $0.grants = $0.grants.map { grant in Self.stopped(grant, by: before, now: nil) }
        $0.note("policy")
      }
    }

    /// A permission names its folder by an id, and a folder that is shared again has a new one.
    private static func stopped(
      _ grant: Rules.Grant, by closed: [Rules.Folder], now: FolderId?
    ) -> Rules.Grant {
      guard case .folder(let place)? = grant.body?.subject,
        let folder = closed.first(where: { $0.folderId == place.folderId })
      else { return grant }
      return Rules.Grant(
        id: grant.id, counts: false, body: grant.body, folder: .init(label: folder.label, now: now))
    }

    func revoke(grant id: String) {
      set {
        $0.grants.removeAll { $0.id == id }
        $0.note("policy")
      }
    }

    var sharesPending: [[String: Any]] {
      get throws {
        try settings.shares.map { share in
          var all: [String: Any] = [
            "pendingId": share.id, "diff": share.diff, "diffDigest": sha256Hex(share.diff),
            "createdAt": now().millis, "fromDisk": false,
          ]
          switch share.kind {
          case .folder(let folder):
            var shown = try loose([folder])[0]
            shown["copiedBy"] = settings.copiedBy[folder.path]
            all["folder"] = shown
          case .grant(let body, let covers):
            all["grant"] = try loose([body])[0]
            all["switches"] = [
              "tainted": covers.contains(.tainted), "disclosure": covers.contains(.disclosure),
            ]
          }
          return all
        }
      }
    }
  }
#endif
