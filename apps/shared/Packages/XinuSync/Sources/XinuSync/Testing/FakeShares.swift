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

    /// What the rules say of a sheet that they list already: its new terms, each in the place of the one before.
    func list(_ sheet: MandateBody, _ offer: MandateOffer) {
      let isListed = settings.grants.contains { $0.body?.mandateId == sheet.mandateId }
      guard isListed || lists.contains(sheet.pendingId) else { return }
      set {
        for term in offer.terms where term.digest == nil {
          $0.grants.removeAll { old in
            guard var body = old.body else { return false }
            // The folder that has taken the place of its own.
            if let now = old.folder?.now { body.subject = .folder(FolderSubject(folderId: now)) }
            return term.grant.isSameAct(body)
          }
          $0.grants.append(Rules.Grant(id: term.grant.grantId, counts: true, body: term.grant))
        }
        $0.note("policy")
      }
    }

    /// What the owner allows on a page, without a question of a bot. It goes on the list of that bot, or starts one.
    func newList(_ draft: MandateDraft) throws -> MandateOffer {
      let old = settings.grants.filter(\.counts).compactMap(\.body).filter { grant in
        grant.mandateId != nil && grant.bot == draft.bot && grant.space == draft.space
          && draft.add?.contains {
            $0.tool == grant.tool && $0.operation == grant.operation && $0.subject == grant.subject
          } != true
      }
      let terms = try old.map { MandateTerm(grant: $0, digest: sha256Hex(try canonicalJson($0))) }
      let (pending, mandate) = (
        draft.pendingId ?? id("prp"), old.first?.mandateId ?? id("mnd")
      )
      let fresh = (draft.add ?? []).map { wish in
        let covers: [GrantSwitch] =
          (wish.coversTainted == true ? [.tainted] : [])
          + (wish.coversDisclosure == true ? [.disclosure] : [])
        let grant = GrantBody(
          grantId: id("grt"), tool: wish.tool, operation: wish.operation, subject: wish.subject,
          binding: 1, bot: draft.bot, space: draft.space,
          coversTainted: wish.coversTainted == true,
          coversDisclosure: wish.coversDisclosure == true,
          scope: .standing, issuedAt: now().millis,
          notAfter: now().addingTimeInterval(180 * 86_400).millis, epoch: epoch,
          mandateId: mandate, covers: wish.covers, perDay: wish.perDay, sameText: wish.sameText,
          deviceId: "", nonce: "")
        return MandateTerm(grant: grant, switches: covers)
      }
      guard !fresh.isEmpty else { throw refusal(.invalidArgument) }
      lists.insert(pending)
      return offer(draft, terms + fresh, pending, mandate, base: old.isEmpty ? 0 : 1)
    }

    /// An edit of a sheet that is in force, as `mandates/draw.ts` draws it.
    func drawn(_ draft: MandateDraft, over mandate: MandateId) throws -> MandateOffer {
      let all = settings.grants.filter {
        $0.body?.mandateId == mandate && $0.body?.bot == draft.bot && $0.body?.space == draft.space
      }
      guard !all.isEmpty else { throw refusal(.notFound) }
      let stays = try all.filter { $0.counts && draft.remove?.contains($0.id) != true }
        .compactMap(\.body).map {
          MandateTerm(grant: $0, digest: sha256Hex(try canonicalJson($0)))
        }
      let fresh = try (draft.add ?? []).map { wish in
        guard
          var grant = all.compactMap(\.body).first(where: {
            $0.tool == wish.tool && $0.operation == wish.operation
              && ($0.subject == wish.subject || draft.remove?.contains($0.grantId) == true)
          })
        else { throw refusal(.invalidArgument) }
        grant.subject = wish.subject
        (grant.grantId, grant.epoch) = (id("grt"), epoch)
        (grant.coversTainted, grant.coversDisclosure) = (
          wish.coversTainted == true, wish.coversDisclosure == true
        )
        return MandateTerm(
          grant: grant,
          switches: (grant.coversTainted ? [.tainted] : [])
            + (grant.coversDisclosure ? [.disclosure] : []))
      }
      return offer(draft, stays + fresh, id("prp"), mandate, base: 1)
    }

    private func offer(
      _ draft: MandateDraft, _ terms: [MandateTerm], _ pending: ProposalId, _ mandate: MandateId,
      base: Int
    ) -> MandateOffer {
      let sheet = MandateBody(
        expiresAt: 0, epoch: epoch, deviceId: "", nonce: "", pendingId: pending,
        mandateId: mandate, version: base + 1, baseRevision: base, bot: draft.bot,
        space: draft.space,
        everyday: true, purpose: "What you allowed from now on.", purposeBy: .owner,
        grants: terms.map { $0.digest ?? "" },
        reach: MandateReach(uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0),
        balance: MandateBalance(modelDayMicro: 0, modelMonthMicro: 0), report: .brief, awayDays: 3,
        notAfter: now().addingTimeInterval(90 * 86_400).millis)
      return MandateOffer(
        pendingId: pending, why: .new, baseRevision: base, sheet: sheet, terms: terms, changes: [],
        bounds: [])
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
