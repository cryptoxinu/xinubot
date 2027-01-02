#if DEBUG
  import CryptoKit
  import Foundation
  import XinuPlatform
  import XinuProtocol
  import XinuSigning
  import XinuVaultBox

  /// The vault of the fake daemon, sealed as the real one seals it. It keeps what was put in beside that, as Xinu Host
  /// could open it before the set-up. Every value in it is made up.
  struct FakeVault {
    struct Kept {
      var item: VaultItem
      var values: [(name: String, secret: Bool, value: String)]
      var envelope: VaultEnvelope?
      var key: SymmetricKey?
      /// What it was called when it was sealed first.
      var name: String?
    }

    static let installation = "made-up-vault"
    var kept: [Kept] = []
    var ownerPub: String?
    /// Nobody has signed anything yet. Tests of other things begin with a vault that is set up already.
    var isNew = false
    var wraps: [DeviceId: OwnerKeyWrap] = [:]
    /// The Mac's own way into the items on "Always".
    var ways: [ItemId: SymmetricKey] = [:]
    var log: [ItemId: [VaultUse]] = [:]
    /// Xinu Host does not answer.
    var hostIsSilent = false
    let host = P256.KeyAgreement.PrivateKey()
    var hostPub: String { base64url(host.publicKey.x963Representation) }

    /// The key that Xinu Host signs with.
    var signer = P256.Signing.PrivateKey()
    /// Somebody hands out an earlier word of Xinu Host.
    var replayed: VaultWord?
    /// The owner's key as Xinu Host has it. A new Mac has none.
    var hostOwner: String?
    /// The recovery key of the Mac.
    var paper: P256.KeyAgreement.PrivateKey?
    var asks: [DeviceId: String] = [:]
    /// An older daemon returns only the chip for a form.
    var omitsSavedVersion = false
    var wereAlways: [ItemId] = []
    /// Those of them that have a new value since.
    var renewed: Set<ItemId> = []
    /// Those whose approval ended with the device that gave it.
    var deviceGone: Set<ItemId> = []
    /// What only another device can see, and what none can any more.
    var elsewhere: [VaultItem] = []
    var unseen: [VaultItem] = []
    /// What a device left that was never the owner's.
    var notYours: [VaultItem] = []
    /// An item that is typed in anew belongs to another device, or to one that is gone.
    var hidesSaved = false
    var losesSaved = false
    static func counted(_ items: [VaultItem]) -> VaultUnseen? {
      items.isEmpty
        ? nil
        : VaultUnseen(
          items: items.count, digest: "d\(items.map(\.id).joined(separator: ","))")
    }
    /// New locks that wait for a new key.
    var waiting: [ItemId: VaultWrap] = [:]
    /// Somebody puts something in, just before the locks are handed in.
    var disturb = 0
    /// An update is under way at the Mac. It says so, or it began a moment after it was asked.
    var isUpdating = false
    var saysUpdate = true
    /// The ten minutes of "Put back" are over.
    var isLate = false
    /// Who was removed, with the owner's key that it had.
    var gone: [DeviceId: String?] = [:]
    /// The backups that still hold whatever is removed.
    var backups: VaultInBackups?
    var words: [ItemId: [String]] = [:]
    var putBack: [ItemId: [String]] = [:]

    mutating func seal(_ index: Int) throws {
      guard let ownerPub, let point = bytes(ofBase64url: ownerPub) else { return }
      let owner = try P256.KeyAgreement.PublicKey(x963Representation: point)
      let (item, values) = (kept[index].item, kept[index].values)
      let name = kept[index].name ?? item.title
      kept[index].name = name
      let names = values.map { VaultFieldName(name: $0.name, secret: $0.secret) }
      let header = VaultBox.header(
        installation: Self.installation, item: item.id, version: item.version, space: item.space,
        kind: item.kind, title: name, fields: names)
      let key = SymmetricKey(size: .bits256)
      let fields = values.map {
        VaultFieldBytes(
          name: $0.name, secret: $0.secret, value: SecretBytes(copying: $0.value.utf8))
      }
      kept[index].envelope = VaultEnvelope(
        installation: Self.installation, item: item.id, version: item.version, space: item.space,
        kind: item.kind, title: name, fields: names, sealed: try VaultBox.seal(fields, key, header),
        owner: try VaultBox.wrap(key, to: owner, header))
      kept[index].key = key
      kept[index].item.isProvisional = false
    }

    mutating func setUp(_ signed: OwnerVaultSetup) throws {
      if ownerPub == signed.ownerPub {
        guard signed.wraps.allSatisfy({ wraps[$0.deviceId]?.vaultPub == $0.vaultPub }) else {
          throw Refusal(.needsDevice)
        }
        hostOwner = ownerPub
        return
      }
      guard ownerPub == nil else { throw Refusal(.conflict) }
      try mayChangeKey()
      (ownerPub, hostOwner) = (signed.ownerPub, signed.ownerPub)
      for wrap in signed.wraps { wraps[wrap.deviceId] = wrap }
      for index in kept.indices { try seal(index) }
    }

    private func mayChangeKey() throws {
      guard !isUpdating else {
        throw Refusal(.conflict, nil, ["reason": .string("update_unsettled")])
      }
    }

    // MARK: Who opens it

    /// The way in of the recovery key of now.
    var paperState: VaultItemsAnswer.Paper? {
      paper.map {
        let pub = base64url($0.publicKey.x963Representation)
        return wraps[VaultDesk.paperName]?.vaultPub == pub ? .ready : .waits
      }
    }
    /// It was set up, and neither a device nor the recovery key opens it any more.
    var isClosed: Bool {
      ownerPub != nil && !wraps.keys.contains { $0 != VaultDesk.paperName } && paperState != .ready
    }

    /// The word of Xinu Host, signed as the real one signs it.
    func said(_ nonce: String) throws -> VaultWord {
      guard !hostIsSilent else { throw Refusal(.vaultUnavailable) }
      let body = try canonicalJson(
        VaultSaid(
          nonce: nonce, hostPub: hostPub, ownerPub: hostOwner,
          recoveryPub: paper.map { base64url($0.publicKey.x963Representation) },
          devices: asks.sorted { $0.key < $1.key }
            .map { VaultAsker(deviceId: $0.key, vaultPub: $0.value) }))
      let signature = try signer.signature(for: Data(body.utf8)).rawRepresentation
      return VaultWord(body: body, signature: base64url(signature))
    }
    func keys(_ nonce: String, _ device: DeviceId) throws -> VaultKeysAnswer {
      let own = wraps[device]
      return VaultKeysAnswer(
        said: try replayed ?? said(nonce), ownerPub: own == nil ? nil : ownerPub,
        ownerWrap: own?.wrap,
        holders: wraps.values.sorted { $0.deviceId < $1.deviceId }
          .map { VaultHolder(recipient: $0.deviceId, vaultPub: $0.vaultPub, proof: $0.proof) },
        afterUpdate: isUpdating && saysUpdate ? true : nil)
    }

    mutating func ask(_ word: VaultWord, _ device: DeviceId) throws -> VaultAskAnswer {
      let ask = try parseCanonical(word.body, as: VaultAsk.self, whole: true)
      guard ask.deviceId == device else { throw Refusal(.invalidArgument) }
      if wraps[device]?.vaultPub == ask.vaultPub { return VaultAskAnswer(opens: true) }
      (wraps[device], asks[device]) = (nil, ask.vaultPub)
      return VaultAskAnswer(opens: false)
    }
    mutating func letIn(_ signed: OwnerVaultDevice, by device: DeviceId) throws {
      guard wraps[device] != nil else { throw Refusal(.needsDevice) }
      guard signed.ownerPub == ownerPub else { throw Refusal(.conflict) }
      wraps[signed.forDevice] = OwnerKeyWrap(
        deviceId: signed.forDevice, vaultPub: signed.vaultPub, wrap: signed.wrap,
        proof: signed.proof)
      asks[signed.forDevice] = nil
    }

    var locks: [VaultLock] {
      kept.compactMap(\.envelope).sorted { $0.item < $1.item }.compactMap { e in
        e.owner.map {
          VaultLock(
            installation: e.installation, item: e.item, version: e.version, space: e.space,
            kind: e.kind, title: e.title, fields: e.fields, held: e.held, owner: $0)
        }
      }
    }
    mutating func stage(_ new: [VaultNewLock]) throws {
      for lock in new {
        guard kept[try index(lock.item)].envelope?.owner?.sealed == lock.from else {
          throw Refusal(.conflict)
        }
        waiting[lock.item] = lock.owner
      }
    }
    mutating func rekey(_ signed: OwnerVaultRekey) throws {
      // What never was is not begun again.
      guard ownerPub != nil else { throw Refusal(.conflict) }
      try mayChangeKey()
      if disturb > 0 {
        disturb -= 1
        try seal(0)
        waiting = [:]
      }
      let new = locks.compactMap { lock in
        waiting[lock.item].map {
          VaultNewLock(item: lock.item, version: lock.version, from: "", owner: $0)
        }
      }
      let isBegin = isClosed
      guard isBegin || new.count == locks.count, signed.items == new.count,
        signed.digest == VaultNewLock.digest(new)
      else { throw Refusal(.conflict) }
      for lock in new { kept[try index(lock.item)].envelope?.owner = lock.owner }
      waiting = [:]
      (ownerPub, hostOwner) = (signed.ownerPub, signed.ownerPub)
      wraps = Dictionary(uniqueKeysWithValues: signed.wraps.map { ($0.deviceId, $0) })
      asks = asks.filter { wraps[$0.key] == nil }
    }

    /// The same set on another Mac: nothing is on "Always", and Xinu Host has other keys and no key of the owner.
    mutating func restore() {
      // A restore leaves earlier open notices in place, including those for a new value.
      for index in kept.indices where kept[index].item.choice == .always {
        wereAlways.append(kept[index].item.id)
        kept[index].item.choice = .ask
      }
      (ways, hostOwner, asks) = ([:], nil, [:])
    }

    // MARK: Put back

    func words(of item: ItemId, for device: DeviceId) throws -> VaultWordsAnswer {
      let index = try index(item)
      let open = try sealed(item, for: device)
      guard let key = kept[index].key else { throw Refusal(.vaultUnavailable) }
      return VaultWordsAnswer(
        open: open,
        said: try VaultBox.sealSaid(
          (words[item] ?? []).map { SecretBytes(copying: $0.utf8) }, key,
          VaultBox.header(open.envelope)))
    }
    mutating func putBack(_ item: ItemId, _ given: [String]?) throws {
      guard let given = given ?? (isLate ? nil : words[item]) else { throw Refusal(.needsDevice) }
      guard given.count == words[item]?.count else { throw Refusal(.invalidArgument) }
      putBack[item] = given
      kept.remove(at: try index(item))
    }

    func index(_ item: ItemId) throws -> Int {
      guard let index = kept.firstIndex(where: { $0.item.id == item }) else {
        throw Refusal(.notFound)
      }
      return index
    }

    func sealed(_ item: ItemId, for device: DeviceId) throws -> VaultEnvelopeAnswer {
      let kept = kept[try index(item)]
      guard let ownerPub, let wrap = wraps[device] else { throw Refusal(.needsDevice) }
      guard let envelope = kept.envelope else { throw Refusal(.vaultUnavailable) }
      return VaultEnvelopeAnswer(
        at: kept.item.updatedAt, envelope: envelope, ownerPub: ownerPub, ownerWrap: wrap.wrap,
        hostPub: hostIsSilent ? nil : hostPub)
    }

    /// Only a signature widens, and "Always" holds only when the way in that came with it opens this very item.
    mutating func choose(_ id: ItemId, _ signed: OwnerVaultChoice) throws {
      let index = try index(id)
      guard signed.item == id else { throw Refusal(.approvalMismatch) }
      guard signed.count == kept[index].item.count + 1 else { throw Refusal(.conflict) }
      ways[id] = nil
      if signed.choice == .always {
        guard signed.version == kept[index].item.version else { throw Refusal(.conflict) }
        guard let text = signed.hostWrap, let envelope = kept[index].envelope,
          let key = kept[index].key,
          let found = try? VaultBox.unwrap(
            VaultWrap(text, for: hostPub), with: host, VaultBox.header(envelope)),
          found == key
        else { throw Refusal(.approvalMismatch) }
        ways[id] = found
      }
      kept[index].item.choice = VaultChoice(rawValue: signed.choice.rawValue)
      kept[index].item.places = signed.places
      (kept[index].item.everyBot, kept[index].item.bots) = (signed.everyBot, signed.bots)
      kept[index].item.limit = signed.limit
      kept[index].item.count = signed.count
      kept[index].item.closing = nil
      if signed.choice == .always {
        kept[index].item.lastSigned = VaultSignedScope(
          places: signed.places, everyBot: signed.everyBot, bots: signed.bots)
      }
    }

    mutating func choose(_ id: ItemId, _ request: VaultChoiceRequest) throws {
      let index = try index(id)
      let choice = request.choice ?? kept[index].item.choice
      let rank: [VaultChoice] = [.never, .ask, .always]
      guard let new = rank.firstIndex(of: choice),
        let old = rank.firstIndex(of: kept[index].item.choice),
        new <= old
      else { throw Refusal(.needsApproval) }
      kept[index].item.choice = choice
      kept[index].item.count += 1
      if let places = request.places { kept[index].item.places = places }
      if let everyBot = request.everyBot { kept[index].item.everyBot = everyBot }
      if let bots = request.bots { kept[index].item.bots = bots }
      if let limit = request.limit { kept[index].item.limit = limit }
      // The row says it at once, and Xinu Host as soon as it answers.
      kept[index].item.closing = hostIsSilent ? true : nil
      try close(index)
    }

    /// As in vault/choice.ts, either kind of choice settles the reminder and changes the list.
    mutating func chosen(_ id: ItemId) throws -> VaultChanged {
      let item = kept[try index(id)].item
      wereAlways.removeAll { $0 == id }
      renewed.remove(id)
      deviceGone.remove(id)
      return VaultChanged(chip: FakeDaemon.chip(item), version: item.version)
    }

    /// Another value for an item. It is on "Ask me" until the owner signs for this version (L18, rule 32).
    mutating func renew(
      _ index: Int, _ values: [(name: String, secret: Bool, value: String)], at: Millis
    ) throws {
      kept[index].values = values
      kept[index].item.version += 1
      kept[index].item.updatedAt = at
      let item = kept[index].item
      ways[item.id] = nil
      if item.choice == .always {
        kept[index].item.choice = .ask
        kept[index].item.count += 1
        wereAlways.append(item.id)
        renewed.insert(item.id)
      }
      try seal(index)
    }

    private mutating func close(_ index: Int) throws {
      let item = kept[index].item
      guard !hostIsSilent, ways[item.id] != nil, item.choice != .always else { return }
      ways[item.id] = nil
      kept[index].item.version += 1
      try seal(index)
    }

    /// What waited for Xinu Host is brought to it.
    mutating func settle() throws {
      for index in kept.indices where kept[index].item.closing == true {
        kept[index].item.closing = nil
        try close(index)
      }
    }
  }

  extension FakeDaemon {
    /// Puts something made up into the vault, as an earlier message or form would have.
    public func keep(
      _ item: VaultItem, _ values: [(name: String, secret: Bool, value: String)],
      log: [VaultUse] = []
    ) throws {
      room.kept.append(FakeVault.Kept(item: item, values: values))
      room.log[item.id] = log
      try room.seal(room.kept.count - 1)
      if let chip = room.kept.last.map({ Self.chip($0.item) }) {
        append(.vaultChanged(VaultChanged(chip: chip, version: item.version)), in: nil)
      }
    }

    /// As if this device had given its first signature.
    public func setUpVault(for device: DeviceId, vaultPub: String) throws {
      let owner = OwnerKey()
      try room.setUp(
        OwnerVaultSetup(
          expiresAt: 0, epoch: epoch, deviceId: device, nonce: "", ownerPub: owner.pub,
          wraps: [try owner.letIn(device, vaultPub)]))
    }

    public func name(_ id: DeviceId, _ name: String, _ kind: DeviceKind = .phone) {
      (names[id], kinds[id]) = (name, kind)
    }
    /// Another device of the owner, known by its keys alone. It asks to be let in, or it opens the vault already.
    public func addDevice(
      _ id: DeviceId, _ name: String, _ kind: DeviceKind = .phone, opens: Bool = false,
      isGone: Bool = false
    ) {
      self.name(id, name, kind)
      guard !isGone else {
        room.gone[id] = room.ownerPub
        return
      }
      let pub = base64url(P256.KeyAgreement.PrivateKey().publicKey.x963Representation)
      enrol(id, signPub: pub)
      if opens {
        room.wraps[id] = OwnerKeyWrap(deviceId: id, vaultPub: pub, wrap: "", proof: "")
      } else {
        room.asks[id] = pub
      }
    }
    /// The devices that were removed, for the list of all.
    var gone: [DeviceRecord] {
      room.gone.sorted { $0.key < $1.key }.map { id, key in
        DeviceRecord(
          id: id, name: names[id] ?? "Phone", kind: kinds[id] ?? .phone, state: .revoked,
          revokedAt: now().millis, canApprove: false,
          openedVault: key == room.ownerPub ? true : nil, hostInstalled: false, presence: .offline)
      }
    }

    public func backUp(at: [Millis], goBy: Millis, isAway: Bool? = nil) {
      room.backups = VaultInBackups(sets: at, goBy: goBy, isAway: isAway)
    }
    /// Every device and the recovery key are gone: nothing opens the vault any more.
    public func loseEveryKey() { room.wraps = [:] }
    /// The Mac has a recovery key from now on.
    public func makePaper() { room.paper = P256.KeyAgreement.PrivateKey() }
    /// Whether the recovery key opens what the vault holds.
    public func opensWithPaper() throws -> Bool {
      guard let paper = room.paper, let pub = room.ownerPub,
        let wrap = room.wraps[VaultDesk.paperName]?.wrap
      else { return false }
      let owner = try OwnerKey(wrap, for: pub, with: paper)
      for e in room.kept.compactMap(\.envelope) { _ = try owner.open(e) }
      return true
    }
    /// The backup comes back on another Mac.
    public func restoreVault() { room.restore() }
    public var vaultHolders: [String] { room.wraps.keys.sorted() }
    public var vaultOwner: String? { room.ownerPub }

    /// The next signature of a device is its first.
    public func beginWithNewVault() { room.isNew = true }

    public var isVaultSetUp: Bool { room.ownerPub != nil }
    public var vaultItems: [VaultItem] { room.kept.map(\.item) }
    /// The items that the Mac could open by itself now.
    public var openToTheMac: Set<ItemId> { Set(room.ways.keys) }
    public func silence(host: Bool) throws {
      room.hostIsSilent = host
      guard !host else { return }
      let waiting = room.kept.map(\.item).filter { $0.closing == true }
      try room.settle()
      for item in waiting {
        append(.vaultChanged(VaultChanged(chip: Self.chip(item), version: item.version)), in: nil)
      }
    }

    static func chip(_ item: VaultItem) -> VaultChip {
      VaultChip(item: item.id, kind: item.kind, title: item.title, hint: item.hint)
    }

    /// `GET /vault/…`
    func vault(_ words: [String], _ query: (String) -> String?, _ device: DeviceId) throws
      -> any Encodable
    {
      switch (words.count, words.last) {
      case (2, "items"): return list(for: device)
      case (2, "keys"): return try room.keys(query("nonce") ?? "", device)
      case (2, "locks"):
        // A page of one, so that each change of the key turns some.
        let locks = room.locks
        let from = query("after").flatMap { after in
          locks.firstIndex { "\($0.item):\($0.version)" == after }.map { $0 + 1 }
        }
        let page = locks.dropFirst(from ?? 0).prefix(1)
        let isLast = page.last?.item == locks.last?.item
        return VaultLocksAnswer(
          locks: Array(page), next: isLast ? nil : page.last.map { "\($0.item):\($0.version)" })
      case (4, "words"): return try room.words(of: words[2], for: device)
      case (4, "envelope"): return try room.sealed(words[2], for: device)
      default:
        return VaultItemAnswer(
          item: room.kept[try room.index(words[2])].item, log: room.log[words[2]] ?? [])
      }
    }

    private func list(for device: DeviceId) -> VaultItemsAnswer {
      let own = room.wraps[device]
      let ownerPub = room.wraps.isEmpty ? nil : room.ownerPub
      return VaultItemsAnswer(
        items: room.kept.map(\.item), setUp: room.ownerPub != nil || !room.isNew,
        closed: room.isClosed ? true : nil, opens: own != nil,
        key: own.flatMap { keyId(of: $0.vaultPub) }, ownerPub: ownerPub, paper: room.paperState,
        host: room.ownerPub == nil
          ? nil : room.hostOwner == nil ? VaultItemsAnswer.Host.none : .same,
        asks: room.asks.isEmpty ? nil : room.asks.keys.sorted(),
        wereAlways: room.wereAlways.isEmpty ? nil : room.wereAlways,
        renewed: room.renewed.isEmpty ? nil : room.renewed.sorted(),
        deviceGone: room.deviceGone.isEmpty ? nil : room.deviceGone.sorted(),
        elsewhere: room.elsewhere.isEmpty ? nil : room.elsewhere.count,
        unseen: FakeVault.counted(room.unseen), notYours: FakeVault.counted(room.notYours))
    }

    /// What was typed under the lock becomes a message with a stand-in where the value was.
    func say(
      _ words: VaultGivenWords, _ chip: VaultChip, _ device: DeviceId, _ op: ClientOpId
    ) {
      let standIn = "[vault: \(chip.title)]"
      let start = words.before.utf16.count
      let range = TextRange(
        start: start, end: start + standIn.utf16.count, kind: .vault, item: chip.item)
      let text = TextBlock(
        text: words.before + standIn + words.after, inputKind: .typed, ranges: [range])
      add(
        message: MessageRecord(
          id: id("msg"), threadId: words.threadId, role: .owner, source: .owner,
          blocks: [.text(text)], deviceId: device, clientOpId: op, origin: .owner, chips: [chip],
          createdAt: Date().millis))
    }

    /// What was read off a photo. The real one sorts it. Here the figures of a card make one, and all else is a note.
    private func add(_ scan: VaultGivenScan) throws -> VaultAddAnswer {
      let figures = scan.text.filter(\.isNumber)
      let isCard = figures.count >= 16
      let field =
        isCard
        ? VaultGivenField(name: "number", value: String(figures.prefix(16)))
        : VaultGivenField(name: "text", value: scan.text)
      var fields = scan.text.isEmpty ? [] : [field]
      if let file = scan.file {
        // As the real one writes it down inside the seal.
        guard blobs[file.blob] != nil else { throw refusal(.notFound) }
        let key: JSONObject = [
          "v": .integer(1), "blob": .string(file.blob), "key": .string(file.key),
          "name": .string(file.name), "type": .string(file.mediaType),
          "size": .integer(Int64(file.size)),
        ]
        fields.append(VaultGivenField(name: VaultFile.field, value: try canonicalJson(key)))
      }
      let item = VaultGivenItem(
        kind: isCard ? .card : .note, title: isCard ? "Card" : "Note", fields: fields,
        space: scan.space ?? "personal")
      var answer = try add(VaultAddRequest(clientOpId: "scan", item: item))
      answer.isChecked = isCard
      return answer
    }

    func showUnseen(_ signed: OwnerVaultShow) throws {
      let said = VaultUnseen(items: signed.items, digest: signed.digest)
      let shown: [VaultItem]
      if said == FakeVault.counted(room.unseen) {
        (shown, room.unseen) = (room.unseen, [])
      } else if said == FakeVault.counted(room.notYours) {
        (shown, room.notYours) = (room.notYours, [])
      } else {
        throw refusal(.conflict)
      }
      for item in shown {
        try keep(item, [(name: "password", secret: true, value: "made up")])
      }
    }

    /// `POST /secrets/vault`. The title is made from the kind, as the real one does without a better one.
    func add(_ request: VaultAddRequest) throws -> VaultAddAnswer {
      if room.hidesSaved || room.losesSaved {
        return VaultAddAnswer(unseen: room.losesSaved ? true : nil, version: 2)
      }
      if let scan = request.scan { return try add(scan) }
      // The real one reads the message again. Here each has the same made-up password.
      if request.sent != nil {
        let password = VaultGivenField(name: "password", value: "Kestrel-lamp-4471")
        let item = VaultGivenItem(
          kind: .login, title: "Sign-in from dana@firm.example", fields: [password],
          space: "personal")
        return try add(VaultAddRequest(clientOpId: "sent", item: item))
      }
      let kind = request.item?.kind ?? .login
      let known = ["user", "expiry", "routing", "network"]
      let values =
        request.item?.fields.map {
          (name: $0.name, secret: !known.contains($0.name), value: $0.value)
        } ?? [(name: "password", secret: true, value: request.words?.secret ?? "")]
      let site = request.item?.site.map { [VaultPlace.site(SitePlace(origin: $0))] }
      // The real one looks at the open fields as well.
      let typed = request.item?.title
      let secrets = values.filter { $0.secret && $0.value.count >= 4 }.map(\.value)
      let title = typed.map { title in
        secrets.reduce(title) { $0.replacingOccurrences(of: $1, with: "") }
          .trimmingCharacters(in: .whitespaces)
      }
      let time = now().millis
      let user = values.first { $0.name == "user" }?.value
      if let user, let site,
        let index = room.kept.firstIndex(where: {
          $0.item.kind == kind && $0.item.space == (request.item?.space ?? "personal")
            && $0.item.places == site
            && $0.values.contains { $0.name == "user" && $0.value == user }
        })
      {
        let previous = room.kept[index].values
        let same = values.allSatisfy { field in
          previous.contains {
            $0.name == field.name && $0.value.utf8.elementsEqual(field.value.utf8)
          }
        }
        if !same { try room.renew(index, values, at: time) }
        let (chip, version) = (Self.chip(room.kept[index].item), room.kept[index].item.version)
        append(.vaultChanged(VaultChanged(chip: chip, version: version)), in: nil)
        return VaultAddAnswer(chip: chip, version: room.omitsSavedVersion ? nil : version)
      }
      let item = VaultItem(
        id: id("itm"), space: request.item?.space ?? "personal", kind: kind,
        title: title ?? request.item?.site ?? "Password", hint: VaultHint(),
        fields: values.map {
          VaultFieldShown(name: $0.name, secret: $0.secret, value: $0.secret ? nil : $0.value)
        },
        places: site ?? [], everyBot: true, bots: [], version: 1, choice: .ask, count: 0,
        isProvisional: room.ownerPub == nil, uses: 0, createdAt: time, updatedAt: time)
      try keep(item, values)
      return VaultAddAnswer(
        chip: Self.chip(item), version: room.omitsSavedVersion ? nil : item.version,
        leftOut: title == typed ? nil : ["title"])
    }
  }
#endif
