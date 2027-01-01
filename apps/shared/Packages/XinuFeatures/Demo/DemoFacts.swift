#if DEBUG
  import CryptoKit
  import Look
  import SwiftUI
  import XinuFeatures
  import XinuProtocol
  import XinuSigning
  import XinuStore
  import XinuSync
  import XinuVerify

  /// What the daemon of the demo saw, as one line for UI tests: `messages=3 decisions=1 …`. Nobody else asks for it.
  public struct DemoFacts: View {
    private let demo: Demo
    /// Whether the files of the app are looked through for sound.
    private let looksForSound: Bool
    @State private var line = ""

    public init(_ demo: Demo, looksForSound: Bool = false) {
      (self.demo, self.looksForSound) = (demo, looksForSound)
    }

    public var body: some View {
      Text(verbatim: line).font(.caption2).foregroundStyle(.clear).lineLimit(1)
        .accessibilityLabel(line).accessibilityIdentifier("demo.facts")
        .allowsHitTesting(false)
        .task {
          while !Task.isCancelled {
            line = await read()
            try? await Task.sleep(for: .milliseconds(200))
          }
        }
    }

    private func read() async -> String {
      let seen = await demo.daemon.seen
      let owner = await demo.daemon.messages.filter { $0.role == .owner && $0.deviceId != nil }
      let nonces = seen.map(\.nonce)
      let resolved = await demo.daemon.log.count {
        if case .approvalResolved = $0.payload { true } else { false }
      }
      let decisions = seen.compactMap {
        try? JSONDecoder().decode(DecisionRequest.self, from: $0.body)
      }
      let compared = await compare()
      let keys = demo.vault.state.withLock { Array($0.device.keys) }
      let present = try? demo.identities.identity()?.keys
      let files = looksForSound ? await SoundFiles.look() : nil
      let facts: [(String, Int)] = [
        ("messages", owner.count), ("different", Set(owner.compactMap(\.clientOpId)).count),
        ("numbered", Self.numbered(owner)), ("waiting", await waiting()),
        ("decisions", resolved),
        ("tries", seen.count { $0.path.hasSuffix("/decision") }),
        ("grants", decisions.count { $0.grant != nil }),
        ("sheets", decisions.count { $0.selection != nil }),
        ("answers", seen.count { $0.path.hasSuffix("/answer") || $0.path.hasSuffix("/resolve") }),
        ("cancels", seen.count { $0.path.hasSuffix("/cancel") }),
        ("pauses", seen.count { $0.path == "/pause" }),
        ("house", seen.count { $0.path.hasPrefix("/house/") }),
        ("cuts", await demo.daemon.cuts), ("missing", compared.missing),
        ("doubled", compared.doubled), ("ordered", compared.ordered),
        ("requests", seen.count), ("repeated", nonces.count - Set(nonces).count),
        ("strayed", await demo.daemon.strayed),
        ("uploads", await demo.daemon.uploads), ("links", demo.links.opened.withLock { $0.count }),
        ("away", await demo.daemon.unreachable == nil ? 0 : 1),
        ("signins", demo.connections.turn { $0.open == nil ? 0 : 1 }),
        ("faces", demo.vault.state.withLock { $0.prompts.count }),
        ("keys", keys.count { $0 == present }), ("spare", keys.count { $0 != present }),
        ("sounds", files?.sounds.count ?? -1), ("files", files?.looked ?? -1),
      ]
      return facts.map { "\($0)=\($1)" }.joined(separator: " ")
    }

    /// How many of "message 1", "message 2" and so on have come, wherever they stand. With fewer messages than these, two
    /// went out as one; with fewer of these too, words were lost.
    private static func numbered(_ messages: [MessageRecord]) -> Int {
      let said = messages.flatMap(\.blocks).compactMap { block -> String? in
        if case .text(let text) = block { text.text } else { nil }
      }
      return Set(said.flatMap { $0.matches(of: /message (\d+)/).map { $0.output.1 } }).count
    }

    /// What this device has not handed over yet.
    private func waiting() async -> Int {
      guard case .open(let workspace) = demo.client.phase else { return 0 }
      var count = 0
      for thread in await demo.daemon.threads {
        count += (try? await workspace.store.thread(thread.id, limit: 1))?.outbox.count ?? 0
      }
      return count
    }

    private func compare() async -> Compared {
      let messages = await demo.daemon.messages
      // With nothing to look at, nothing is known to be here.
      guard case .open(let workspace) = demo.client.phase else {
        return Compared(missing: max(1, messages.count))
      }
      let store = workspace.store
      return await Self.compare(messages, await demo.daemon.threads.map(\.id)) {
        try await store.thread($0, limit: 10_000)
      }
    }

    /// What this device shows, held against what the daemon has.
    struct Compared: Equatable, Sendable {
      /// Messages of the daemon that are not here, or are other ones here. A talk that cannot be read lacks all of its
      /// own, and one at least.
      var missing = 0
      var doubled = 0
      /// How many of the owner's "message 1", "message 2" and so on stand in this order, from the first on.
      var ordered = 0
    }

    /// Not on the main actor, and each message is looked at once.
    @concurrent static func compare(
      _ messages: [MessageRecord], _ threads: [ThreadId],
      _ read: @Sendable (ThreadId) async throws -> ThreadContent
    ) async -> Compared {
      var found = Compared()
      let there = Dictionary(grouping: messages, by: \.threadId)
      for thread in threads {
        let own = there[thread, default: []]
        guard let shown = try? await read(thread) else {
          found.missing += max(1, own.count)
          continue
        }
        let byId = Dictionary(shown.messages.map { ($0.id, $0) }) { $1 }
        found.missing += own.count { byId[$0.id] != $0 }
        found.doubled += shown.messages.count - byId.count
        let sent = Set(shown.messages.compactMap(\.clientOpId))
        found.doubled += shown.outbox.count { sent.contains($0.id) }
        found.ordered += ordered(shown.messages)
      }
      return found
    }

    nonisolated private static func ordered(_ messages: [MessageRecord]) -> Int {
      let numbers = messages.filter { $0.role == .owner }.flatMap(\.blocks)
        .compactMap { block -> Int? in
          guard case .text(let text) = block else { return nil }
          return text.text.wholeMatch(of: /message (\d+)/).flatMap { Int($0.output.1) }
        }
      return zip(numbers, 1...).prefix { $0 == $1 }.count
    }
  }

  extension Demo {
    /// What a new Mac shows now. Nobody has the key any more after this.
    public nonisolated static func macCode(hostInstalled: Bool = false) -> String {
      let (key, approval) = (P256.Signing.PrivateKey(), P256.Signing.PrivateKey())
      let now = SampleTime.now().millis
      var offer = PairingOffer(
        offerId: "off_" + UUID().uuidString.lowercased(), name: "Desk Mac", kind: .mac,
        signPub: base64url(key.publicKey.x963Representation),
        approvePub: hostInstalled ? nil : base64url(approval.publicKey.x963Representation),
        link: OfferedLink(
          id: LinkKeys.publicKey(of: LinkKeys.newSecret()) ?? "",
          relays: [OfferedRelay(kind: .free, url: "https://relay.example.net/")]),
        hostInstalled: hostInstalled, issuedAt: now, expiresAt: now + OfferCode.life, proof: "")
      guard let text = try? offerProofText(offer),
        let proof = try? key.signature(for: Data(text.utf8))
      else { return "" }
      offer.proof = base64url(proof.rawRepresentation)
      return (try? OfferCode(offer, secret: LinkKeys.newSecret()).text()) ?? ""
    }

    /// The code in the pictures of the Mac: as long as a true one, and the same each time.
    public static let inventedCode = String(
      repeating: "This is an invented code. ", count: 30)

    /// For pictures: the pairing stands at "scan" or at "digits", and that of a Mac at "offer". At "vault.copy" a file
    /// costs next to nothing, as this build has no speed and a hosted Mac may have little to spare.
    public func pair(upTo step: String?) async {
      while step == "vault.copy" {
        if case .open(let workspace) = client.phase {
          workspace.secrets.exportWork = 4
          return
        }
        try? await Task.sleep(for: .milliseconds(20))
      }
      if step == "offer" || step == "digits-here" {
        // One that is paired asks for a new key on a live line.
        while case .open(let workspace) = client.phase, !workspace.link.isLive {
          try? await Task.sleep(for: .milliseconds(50))
        }
        while client.beginOffer(name: "Desk Mac") != .begun {
          try? await Task.sleep(for: .milliseconds(50))
        }
        guard step == "digits-here", let offering = client.offering else { return }
        while !offering.canPairHere { try? await Task.sleep(for: .milliseconds(50)) }
        offering.pairHere()
        return
      }
      guard step == "scan" || step == "digits" else { return }
      while client.beginPairing(.first) != .begun { try? await Task.sleep(for: .milliseconds(50)) }
      if step == "digits" { await client.pairing?.scanned(daemon.qr, deviceName: "Phone") }
    }

    /// Stands in for the camera: one tap reads what the camera would have read.
    public var scanner: CodeScanner {
      CodeScanner { [daemon, otherMac] found in
        ZStack {
          Color.black
          VStack(spacing: Space.l) {
            Button("Read the code") { found(daemon.qr) }.accessibilityIdentifier("demo.code")
            Button("Read the code of another Mac") { found(otherMac.qr) }
              .accessibilityIdentifier("demo.other_code")
            Button("Read the code of a new Mac") { found(Demo.macCode()) }
              .accessibilityIdentifier("demo.mac_code")
            Button("Read a link") { found("https://pair.example/code") }
              .accessibilityIdentifier("demo.link")
          }
          .buttonStyle(.bordered).tint(.white)
        }
      }
    }
  }
#endif
