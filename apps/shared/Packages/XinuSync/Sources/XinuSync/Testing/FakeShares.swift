#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// A folder that waits for its signature.
  struct FakeShare: Sendable {
    let id: ProposalId
    let folder: Rules.Folder
    var diff: String { "Folder \(folder.path): \(folder.access)" }
  }

  extension FakeDaemon {
    /// Nil when it is about something else.
    func stageShare(_ items: [JSONValue]) throws -> Data? {
      guard items.count == 1, case .object(let item) = items[0],
        item["kind"] == .string("folder")
      else { return nil }
      func text(_ name: String) throws -> String {
        guard case .string(let value)? = item[name] else { throw refusal(.invalidArgument) }
        return value
      }
      let share = FakeShare(
        id: id("prp"),
        folder: Rules.Folder(
          folderId: id("fld"), space: try text("space"), label: try text("label"),
          path: try text("path"), access: try text("access")))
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
      for share in settings.shares where share.folder.folderId == body.folderId {
        let folder = share.folder
        guard folder.path == body.path, folder.space == body.space,
          folder.access == body.access.rawValue,
          settings.copiedBy[folder.path] == body.copiedBy
        else { throw refusal(.approvalMismatch) }
        set {
          $0.shares.removeAll { $0.id == share.id }
          $0.folders.removeAll { $0.path == folder.path && $0.space == folder.space }
          $0.folders.append(folder)
          $0.note("policy")
        }
        return
      }
      throw refusal(.notFound)
    }

    /// What the rules say of a sheet that they list already: its new terms, each in the place of the one before.
    func list(_ sheet: MandateBody, _ offer: MandateOffer) {
      guard settings.grants.contains(where: { $0.body?.mandateId == sheet.mandateId }) else {
        return
      }
      set {
        for term in offer.terms where term.digest == nil {
          $0.grants.removeAll { $0.body.map(term.grant.isSameAct) == true }
          $0.grants.append(Rules.Grant(id: term.grant.grantId, counts: true, body: term.grant))
        }
        $0.note("policy")
      }
    }

    /// An edit of a sheet that is in force, as `mandates/draw.ts` draws it.
    func drawn(_ draft: MandateDraft, over mandate: MandateId) throws -> MandateOffer {
      let holding = settings.grants.filter(\.counts).compactMap(\.body).filter {
        $0.mandateId == mandate && $0.bot == draft.bot && $0.space == draft.space
      }
      guard !holding.isEmpty else { throw refusal(.notFound) }
      let stays = try holding.filter { draft.remove?.contains($0.grantId) != true }.map {
        MandateTerm(grant: $0, digest: sha256Hex(try canonicalJson($0)))
      }
      let fresh = try (draft.add ?? []).map { wish in
        guard
          var grant = holding.first(where: {
            $0.tool == wish.tool && $0.operation == wish.operation && $0.subject == wish.subject
          })
        else { throw refusal(.invalidArgument) }
        (grant.grantId, grant.epoch) = (id("grt"), epoch)
        (grant.coversTainted, grant.coversDisclosure) = (
          wish.coversTainted == true, wish.coversDisclosure == true
        )
        return MandateTerm(
          grant: grant,
          switches: (grant.coversTainted ? [.tainted] : [])
            + (grant.coversDisclosure ? [.disclosure] : []))
      }
      let (terms, pending) = (stays + fresh, id("prp"))
      let sheet = MandateBody(
        expiresAt: 0, epoch: epoch, deviceId: "", nonce: "", pendingId: pending,
        mandateId: mandate, version: 2, baseRevision: 1, bot: draft.bot, space: draft.space,
        everyday: true, purpose: "What you allowed from now on.", purposeBy: .owner,
        grants: terms.map { $0.digest ?? "" },
        reach: MandateReach(uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0),
        balance: MandateBalance(modelDayMicro: 0, modelMonthMicro: 0), report: .brief, awayDays: 3,
        notAfter: now().addingTimeInterval(90 * 86_400).millis)
      return MandateOffer(
        pendingId: pending, why: .new, baseRevision: 1, sheet: sheet, terms: terms, changes: [],
        bounds: [])
    }

    /// One tap, which may come twice.
    func close(folder id: FolderId) {
      set {
        $0.folders.removeAll { $0.folderId == id }
        $0.note("policy")
      }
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
          var folder = try loose([share.folder])[0]
          folder["copiedBy"] = settings.copiedBy[share.folder.path]
          return [
            "pendingId": share.id, "diff": share.diff, "diffDigest": sha256Hex(share.diff),
            "createdAt": now().millis, "fromDisk": false, "folder": folder,
          ]
        }
      }
    }
  }

  extension GrantBody {
    fileprivate func isSameAct(_ other: GrantBody) -> Bool {
      tool == other.tool && operation == other.operation && subject == other.subject
        && bot == other.bot && space == other.space
    }
  }
#endif
