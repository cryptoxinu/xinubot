#if DEBUG
  import CryptoKit
  import Foundation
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

    private struct Host: VaultKeyHolder {
      let key: P256.KeyAgreement.PrivateKey
      func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
        try HPKE.Recipient(
          privateKey: key, ciphersuite: VaultBox.suite, info: info, encapsulatedKey: encapsulated)
      }
    }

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
      guard ownerPub == nil else { throw Refusal(.conflict) }
      ownerPub = signed.ownerPub
      for wrap in signed.wraps { wraps[wrap.deviceId] = wrap }
      for index in kept.indices { try seal(index) }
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
        envelope: envelope, ownerPub: ownerPub, ownerWrap: wrap.wrap,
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
            VaultWrap(text, for: hostPub), with: Host(key: host), VaultBox.header(envelope)),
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
    func vault(_ words: [String], _ device: DeviceId) throws -> any Encodable {
      switch (words.count, words.last) {
      case (2, "items"):
        return VaultItemsAnswer(
          items: room.kept.map(\.item), setUp: room.ownerPub != nil || !room.isNew,
          opens: room.wraps[device] != nil)
      case (4, "envelope"): return try room.sealed(words[2], for: device)
      default:
        return VaultItemAnswer(
          item: room.kept[try room.index(words[2])].item, log: room.log[words[2]] ?? [])
      }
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

    /// `POST /secrets/vault`. The title is made from the kind, as the real one does without a better one.
    func add(_ request: VaultAddRequest) throws -> VaultAddAnswer {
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
      let time = Date().millis
      let item = VaultItem(
        id: id("itm"), space: request.item?.space ?? "personal", kind: kind,
        title: title ?? request.item?.site ?? "Password", hint: VaultHint(),
        fields: values.map {
          VaultFieldShown(name: $0.name, secret: $0.secret, value: $0.secret ? nil : $0.value)
        },
        places: site ?? [], everyBot: true, bots: [], version: 1, choice: .ask, count: 0,
        isProvisional: room.ownerPub == nil, uses: 0, createdAt: time, updatedAt: time)
      try keep(item, values)
      return VaultAddAnswer(chip: Self.chip(item), leftOut: title == typed ? nil : ["title"])
    }
  }
#endif
