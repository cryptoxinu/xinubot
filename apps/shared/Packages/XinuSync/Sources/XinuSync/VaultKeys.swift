import Foundation
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuStore
import XinuVaultBox
import XinuVerify

/// Who opens the vault: this device, another one, the recovery key (R-314, R-315). The daemon carries all of it and is
/// believed in nothing: whom a key is closed for stands in what Xinu Host has signed.
extension VaultDesk {
  /// The recovery key among those who open the vault.
  public nonisolated static let paperName = "recovery"

  struct Heard: Sendable {
    let said: VaultSaid
    let answer: VaultKeysAnswer
  }

  /// The public halves as Xinu Host has them. A nonce keeps an older answer out.
  func heard() async throws -> Heard {
    let (answer, said) = try await keys()
    guard let said else { throw VaultProblem.unproven }
    return Heard(said: said, answer: answer)
  }

  private func keys() async throws -> (VaultKeysAnswer, VaultSaid?) {
    let nonce = Wire.nonce()
    let answer: VaultKeysAnswer = try await get("/vault/keys?nonce=\(nonce)")
    guard let hostSignPub = workspace?.hostSignPub else { return (answer, nil) }
    let (body, signature) = (answer.said.body, answer.said.signature)
    guard verifySignature(body, signature, hostSignPub),
      let said = try? parseCanonical(body, as: VaultSaid.self, whole: true),
      said.kind == "vault_said", said.nonce == nonce
    else { throw VaultProblem.notTheMac }
    return (answer, said)
  }

  // MARK: What the next gesture takes along

  /// What the Mac still needs from a device that opens the vault: the owner's public key after a restore, and the way in
  /// for the recovery key. The prompt says it, and nobody is asked for a face of its own.
  struct Owed: Sendable {
    let device: DeviceId
    let vaultPub: String
    /// The Mac has no key of the owner.
    let isNewMac: Bool
    let paper: String?

    var words: String {
      (isNewMac ? " This also gives your Mac the key it seals new things with." : "")
        + (paper == nil ? "" : " This also lets your recovery key open the vault.")
    }
    func bodies(_ owner: OwnerKey) throws -> [OwnerBody] {
      var bodies: [OwnerBody] = []
      if isNewMac {
        bodies.append(
          .vaultSetup(
            OwnerVaultSetup(
              expiresAt: 0, epoch: 0, deviceId: "", nonce: "", ownerPub: owner.pub,
              wraps: [try owner.letIn(device, vaultPub)])))
      }
      if let paper {
        bodies.append(.vaultDevice(try .init(letting: VaultDesk.paperName, paper, in: owner)))
      }
      return bodies
    }
  }

  /// Nil when nothing is owed, or when the Mac cannot say it now. It is owed until then.
  func owed() async -> Owed? {
    guard content.host == VaultItemsAnswer.Host.none || content.paper == .waits, let workspace,
      workspace.link.isLive, let said = try? await heard().said, let pub = try? workspace.vaultPub()
    else { return nil }
    let paper = content.paper == .waits ? said.recoveryPub : nil
    guard paper != nil || said.ownerPub == nil else { return nil }
    return Owed(
      device: workspace.deviceId, vaultPub: pub, isNewMac: said.ownerPub == nil, paper: paper)
  }

  func give(_ bodies: [OwnerBody], with gesture: any OwnerGesture) async throws {
    for body in bodies { try await send(body, with: gesture) }
    refresh()
  }

  private func send(_ body: OwnerBody, with gesture: any OwnerGesture) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    let route = try Workspace.route(of: body).path.split(separator: " ")
    _ = try await post(
      String(route[1]), ["authority": json(workspace.sign(body, with: gesture))],
      as: JSONValue.self)
  }

  /// Whether this device can sign for the owner.
  public var canApprove: Bool { workspace?.canApprove == true }

  /// Shows on every device what none can see any more: these things, as the list counted them, and no other.
  public func show(_ unseen: VaultUnseen, reason: String) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    let signed = try await workspace.sign(
      .vaultShow(
        OwnerVaultShow(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", items: unseen.items,
          digest: unseen.digest)), reason: reason)
    _ = try await post(
      "/vault/show", ["authority": workspace.json(signed)], as: JSONValue.self)
    await read()
  }

  /// Throws away what a device left that was never the owner's: just what the list counted. It needs no signature, as
  /// nothing of it is shown.
  public func throwAway(_ left: VaultUnseen) async throws {
    _ = try await post(
      "/vault/throw-away", ["items": json(left.items), "digest": .string(left.digest)],
      as: JSONValue.self)
    await read()
  }

  // MARK: Another device

  /// A device that approves and opens nothing asks by itself: it was paired just now, or the faces on it changed. True:
  /// the recovery key at the Mac let it in at once.
  func askToBeLetIn(_ answer: VaultItemsAnswer) async throws -> Bool {
    guard answer.ownerPub != nil, answer.closed != true, let workspace, workspace.canApprove,
      let pub = try? workspace.vaultPub(), keyId(of: pub) != answer.key,
      askedWith != pub || answer.asks?.contains(workspace.deviceId) != true
    else { return false }
    askedWith = pub
    let word = try await workspace.question(pub)
    let said = try await post("/vault/ask", ["ask": json(word)], as: VaultAskAnswer.self)
    return said.opens
  }

  /// Lets a device in that asks. Xinu Host has checked that the question is its own.
  public func letIn(_ device: DeviceId, reason: String) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    let heard = try await heard()
    guard let asker = heard.said.devices.first(where: { $0.deviceId == device }) else {
      throw VaultProblem.changed
    }
    try await letIn(asker, heard, workspace, reason: reason)
  }

  private func letIn(
    _ asker: VaultAsker, _ heard: Heard, _ workspace: Workspace, reason: String
  ) async throws {
    guard let pub = heard.answer.ownerPub, let wrap = heard.answer.ownerWrap else {
      throw VaultProblem.cannotOpen
    }
    guard heard.said.ownerPub == nil || heard.said.ownerPub == pub else {
      throw VaultProblem.notTheMac
    }
    let gesture = try await workspace.gesture(.openAndSign, reason: reason)
    let body = try await Self.off {
      let owner = try OwnerKey(wrap, for: pub, with: gesture)
      return try OwnerVaultDevice(letting: asker.deviceId, asker.vaultPub, in: owner)
    }
    try await send(.vaultDevice(body), with: gesture)
    try? await readDevices()
    await read()
  }

  /// Reads who the owner's devices are, with those that are gone and once had the key.
  public func readDevices() async throws {
    let answer: DevicesAnswer = try await get("/devices")
    devices = answer.devices
  }

  /// Lets the recovery key in now, without waiting for the next Face ID.
  public func letPaperIn(reason: String) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    let heard = try await heard()
    guard let paper = heard.said.recoveryPub else { throw VaultProblem.changed }
    try await letIn(
      VaultAsker(deviceId: Self.paperName, vaultPub: paper), heard, workspace, reason: reason)
  }

  // MARK: Another key

  /// Whether this build may begin a vault, for the first time or again.
  public var mayBegin: Bool { workspace?.setsUpVault == true }

  /// So long the removal of a device waits for the number below. A lost one has to go at once.
  static let countsWithin = Duration.seconds(3)

  /// How many things in the vault can be seen on this device alone. Nil when the Mac does not say it, or not soon.
  public func seenOnly(on device: DeviceId) async -> Int? {
    let (answers, said) = AsyncStream<Int?>.makeStream()
    let asking = Task {
      let answer: DeviceWorkAnswer? = try? await get("/devices/\(device)/work")
      said.yield(answer?.vault)
    }
    let timer = Task { [clock] in
      if (try? await clock.sleep(for: Self.countsWithin)) != nil { said.yield(nil) }
    }
    defer {
      asking.cancel()
      timer.cancel()
    }
    for await count in answers { return count }
    return nil
  }

  /// A device is lost: it is removed at once, and then the vault gets a key that it never had. Whoever does not sign the
  /// second has still done the first.
  public func lose(_ device: DeviceId, reason: String) async throws {
    _ = try await post("/devices/\(device)/revoke", as: JSONValue.self)
    try? await readDevices()
    await read()
    if content.opens, devices.contains(where: { $0.id == device && $0.openedVault == true }) {
      try await changeKey(reason: reason)
    }
  }

  /// "Change the vault's key" (R-314): every version gets a lock for a new key, and then the old one opens nothing. Who
  /// opened the vault before does so after it, except whoever is no device any more.
  public func changeKey(reason: String) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    // Nobody is asked for a face in vain.
    guard try await keys().0.afterUpdate != true else { throw VaultProblem.updateFirst }
    let gesture = try await workspace.gesture(.openAndSign, reason: reason)
    for attempt in 1... {
      do {
        try await changeOnce(workspace, gesture)
        break
      } catch VaultProblem.changed where attempt < 3 {
        // Something came into the vault meanwhile. The locks are made anew with it.
      }
    }
    try? await readDevices()
    await read()
  }

  private func changeOnce(_ workspace: Workspace, _ gesture: any OwnerGesture) async throws {
    let (answer, said) = try await keys()
    guard let pub = answer.ownerPub, let wrap = answer.ownerWrap else {
      throw VaultProblem.cannotOpen
    }
    let own = VaultAsker(deviceId: workspace.deviceId, vaultPub: try workspace.vaultPub())
    let (former, next, wraps) = try await Self.off {
      let former = try OwnerKey(wrap, for: pub, with: gesture)
      let next = OwnerKey()
      // Only whom a holder of the old key let in: a row that somebody wrote into the database has no proof.
      let proven = answer.holders.filter { former.proof(of: $0.recipient, $0.vaultPub) == $0.proof }
      var others = proven.filter { $0.recipient != own.deviceId && $0.recipient != Self.paperName }
        .map { VaultAsker(deviceId: $0.recipient, vaultPub: $0.vaultPub) }
      let paper = proven.first { $0.recipient == Self.paperName }?.vaultPub
      if let paper = said?.recoveryPub ?? paper {
        others.append(VaultAsker(deviceId: Self.paperName, vaultPub: paper))
      }
      return (former, next, try ([own] + others).map { try next.letIn($0.deviceId, $0.vaultPub) })
    }
    var locks: [VaultNewLock] = []
    var after: String?
    repeat {
      let page: VaultLocksAnswer = try await get(
        "/vault/locks" + (after.map { "?after=\($0)" } ?? ""))
      let new = try await Self.off { try page.locks.map { try former.relock($0, for: next) } }
      if !new.isEmpty {
        _ = try await post("/vault/locks", ["locks": json(new)], as: JSONValue.self)
      }
      locks += new
      after = page.next
    } while after != nil
    try await send(
      .vaultRekey(
        OwnerVaultRekey(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", ownerPub: next.pub, wraps: wraps,
          items: locks.count, former: former.pub, digest: VaultNewLock.digest(locks))),
      with: gesture)
  }

  /// Nobody opens the vault any more, and there is no recovery key: a new key for what comes from now on. What is in the
  /// vault stays there, closed. What was never set up is not begun again: it is set up, and the owner is told so.
  public func startOver(reason: String) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    let next = try workspace.beginKey()
    // As it is now, and not as it was when the page was drawn.
    let list: VaultItemsAnswer = try await get("/vault/items")
    guard list.setUp else { throw VaultProblem.notYet }
    guard list.closed == true else { throw VaultProblem.changed }
    let (answer, said) = try await keys()
    guard answer.afterUpdate != true else { throw VaultProblem.updateFirst }
    var wraps = [try next.letIn(workspace.deviceId, try workspace.vaultPub())]
    if let paper = said?.recoveryPub { wraps.append(try next.letIn(Self.paperName, paper)) }
    let gesture = try await workspace.gesture(.openAndSign, reason: reason)
    try await send(
      .vaultRekey(
        OwnerVaultRekey(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", ownerPub: next.pub, wraps: wraps,
          items: 0, former: said?.ownerPub ?? list.ownerPub ?? "", digest: VaultNewLock.digest([]))),
      with: gesture)
    await read()
  }

  // MARK: After a restore

  /// Turns items on again that were on "Always" before a restore or before a new value, as the owner signed them then, under
  /// one gesture. Answers with those that need a look of their own: they changed, or nobody knows any more what was signed.
  public func turnOn(
    _ items: [VaultItem], reason: String, excluding excluded: Set<ItemId>? = nil
  ) async throws -> [ItemId] {
    guard let workspace else { throw VaultProblem.needsLink }
    try mustOpen()
    func candidates() -> [VaultItem] {
      let byId = Dictionary(uniqueKeysWithValues: content.items.map { ($0.id, $0) })
      return content.wereAlways.compactMap { byId[$0] }.filter { $0.lastSigned != nil }
    }
    // A choice can reach the list before its reply. Compare the full remaining selection,
    // ignoring only unchecked rows and choices that already succeeded.
    let unchecked = excluded ?? Set(candidates().map(\.id)).subtracting(items.map(\.id))
    var submitted: Set<ItemId> = []
    func checkReview() throws {
      let current = candidates().filter { !unchecked.contains($0.id) && !submitted.contains($0.id) }
      let remaining = items.filter { $0.lastSigned != nil && !submitted.contains($0.id) }
      guard content.opens, current == remaining else {
        if !submitted.isEmpty { refresh() }
        throw VaultProblem.changed
      }
    }
    try checkReview()
    let hostPub = try await heard().said.hostPub
    var left: [ItemId] = []
    var ready: [(VaultItem, VaultEnvelopeAnswer)] = []
    for item in items {
      do {
        let sealed = try await sealed(item)
        try Self.compare(sealed.envelope, with: item, former: nil)
        guard item.lastSigned != nil else { throw VaultProblem.another }
        ready.append((item, sealed))
      } catch VaultProblem.another, VaultProblem.renamed, VaultProblem.changed {
        left.append(item.id)
      }
    }
    guard !ready.isEmpty else { return left }
    let owed = await owed()
    try checkReview()
    let gesture = try await workspace.gesture(.openAndSign, reason: reason + (owed?.words ?? ""))
    var bodies: [OwnerBody] = []
    for (item, sealed) in ready {
      try checkReview()
      let wrap: (String, [OwnerBody])
      do {
        wrap = try await Self.off {
          let owner = try OwnerKey(sealed.ownerWrap, for: sealed.ownerPub, with: gesture)
          try Self.compare(try owner.open(sealed.envelope), with: item)
          return (
            try owner.hostWrap(of: sealed.envelope, for: hostPub), try owed?.bodies(owner) ?? []
          )
        }
      } catch VaultProblem.another {
        left.append(item.id)
        continue
      }
      bodies = wrap.1
      let signed = try await workspace.sign(
        body(VaultWish(again: item), item, hostWrap: wrap.0), with: gesture, checking: checkReview)
      try checkReview()
      do {
        try await sendChoice(item, ["authority": json(signed)])
        submitted.insert(item.id)
      } catch VaultProblem.changed { left.append(item.id) }
    }
    try? await give(bodies, with: gesture)
    await read()
    return left
  }

  // MARK: Put back

  /// "Put back": the owner's own words go into the message again, and the item is gone. For ten minutes Xinu Host has the
  /// key of them. After that this device opens them, under a gesture, and hands them in.
  public func putBack(_ item: ItemId, of source: VaultWordsQuery, reason: String) async throws {
    let path = "/vault/items/\(item)/put-back"
    guard case .object(let from) = try json(source), let workspace else {
      throw VaultProblem.needsLink
    }
    do {
      _ = try await post(path, from, as: JSONValue.self)
      return
    } catch VaultProblem.cannotOpen where content.opens {}
    let query = [source.messageId.map { "messageId=\($0)" }, source.cardId.map { "cardId=\($0)" }]
      .compactMap(\.self)
    let words: VaultWordsAnswer = try await get(
      "/vault/items/\(item)/words?" + query.joined(separator: "&"))
    guard words.open.envelope.item == item else { throw VaultProblem.broken }
    let gesture = try await workspace.gesture(.open, reason: reason)
    let said = try await Self.off {
      let owner = try OwnerKey(words.open.ownerWrap, for: words.open.ownerPub, with: gesture)
      return try owner.openSaid(words.said, of: words.open.envelope).map { try $0.text() }
    }
    _ = try await post(path, from.merging(["words": json(said)]) { $1 }, as: JSONValue.self)
  }

  /// Beside the main actor, as `apart`.
  private nonisolated static func off<T: Sendable>(
    _ work: @escaping @Sendable () throws -> T
  ) async throws -> T {
    do { return try await Task.detached { try work() }.value } catch is VaultBroken {
      throw VaultProblem.broken
    }
  }
}

extension OwnerVaultDevice {
  fileprivate init(letting device: String, _ vaultPub: String, in owner: OwnerKey) throws {
    let wrap = try owner.letIn(device, vaultPub)
    self.init(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", ownerPub: owner.pub, forDevice: device,
      vaultPub: vaultPub, wrap: wrap.wrap, proof: wrap.proof)
  }
}

extension VaultWish {
  /// "Always" for just what the owner signed last.
  fileprivate init(again item: VaultItem) {
    let scope = item.lastSigned
    self.init(
      choice: .always, places: scope?.places ?? [], everyBot: scope?.everyBot ?? false,
      bots: scope?.bots ?? [], limit: item.limit)
  }
}
