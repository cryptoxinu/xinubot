#if DEBUG
  import Foundation
  import XinuCards
  import XinuFeatures
  import XinuPlatform
  import XinuProtocol
  import XinuSecurity
  import XinuSigning
  import XinuSync

  /// The app on a daemon in its own process, with invented bots and talks. For the simulator, the UI tests and the
  /// screenshots.
  @MainActor
  public final class Demo {
    /// What the app starts with.
    public enum Scenario: Equatable, Sendable {
      case talks
      case empty
      case unpaired
      /// One thread with the cards of a kind.
      case cards(CardKind)

      public init(_ name: String) {
        switch name {
        case "empty": self = .empty
        case "unpaired": self = .unpaired
        case _ where name.hasPrefix("cards."):
          self = .cards(CardKind(rawValue: String(name.dropFirst(6))))
        default: self = .talks
        }
      }
    }

    public let daemon: FakeDaemon
    public let client: Client
    public let vault: SoftwareVault
    public let notifier = TestNotifier()
    public let links = TestLinks()
    private static let device = "dev_01JZ0000000000000000000001"

    public init(
      _ scenario: Scenario = .talks, session: any SessionGuard = TestSession(),
      mirror: any MirrorVault = MemoryVault(), biometry: Biometry = .faceID,
      pace: Duration = .milliseconds(60)
    ) async throws {
      let daemon = FakeDaemon()
      self.daemon = daemon
      vault = SoftwareVault(biometry: biometry)
      let identities = MemoryIdentityStore()
      if scenario != .unpaired {
        let signer = vault.makeDeviceKey()
        let approval = try vault.makeApprovalKey()
        try vault.keepNewApprovalKey()
        await daemon.enrol(Self.device, signPub: signer.publicKey, approvePub: approval.publicKey)
        identities.save(
          Identity(
            host: "mac.example.net", daemonPub: daemon.publicKey, deviceId: Self.device, epoch: 1))
      }
      client = Client(
        platform: Platform(
          keys: vault, mirror: mirror, notifier: notifier, links: links, session: session),
        identities: identities, transport: { _ in daemon.transport })
      switch scenario {
      case .empty: await daemon.turn { $0.bots = [] }
      case .talks, .unpaired: await DemoTalks(daemon).fill()
      case .cards(let kind): await DemoTalks(daemon).show(kind)
      }
      let answers = DemoAnswers(pace: pace)
      await daemon.turn { daemon in
        daemon.script = { await answers.answer($0, $1, $2) }
      }
    }
  }
#endif
