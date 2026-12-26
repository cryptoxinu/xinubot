#if DEBUG
  import Foundation
  import Synchronization
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// Xinu Host on the same Mac, holding one offer. A test says what the owner does at its window.
  public final class FakeHostDesk: HostTalk {
    public let words: AsyncThrowingStream<HostWord, any Error>
    public let offer: PairingOffer
    private let say: AsyncThrowingStream<HostWord, any Error>.Continuation
    private let secret: Data
    private let daemon: FakeDaemon
    private let said = Mutex<[SignedPairing]>([])
    private let closed = Mutex(false)
    private static let device: DeviceId = "dev_01JZ00000000000000000000HB"

    public init(_ offer: PairingOffer, _ secret: Data, _ daemon: FakeDaemon) {
      (self.offer, self.secret, self.daemon) = (offer, secret, daemon)
      (words, say) = AsyncThrowingStream.makeStream()
    }

    /// What the app answered to the digits.
    public var answers: [SignedPairing] { said.withLock { $0 } }
    public var isClosed: Bool { closed.withLock { $0 } }

    /// The window stands. `digits`: others than the two keys give.
    public func open(digits: String? = nil) {
      let right = Wire.sixDigits(daemonPub: daemon.publicKey, signPub: offer.signPub) ?? ""
      say.yield(
        .opened(
          PairingOpened(
            pairingId: "one", deviceId: Self.device, daemonPub: daemon.publicKey,
            sixDigits: digits ?? right, expiresAt: offer.expiresAt)))
    }

    /// The owner said yes there, and the daemon has let the Mac in.
    public func confirm() async {
      let code = OfferCode(offer, secret: secret)
      say.yield(.paired(await daemon.letIn(code, by: FakeDaemon.place, as: Self.device)))
      say.finish()
    }

    public func refuse() { say.finish() }
    public func leave() { say.finish(throwing: OfferFailure.hostSilent) }

    public func answer(_ answer: SignedPairing) { said.withLock { $0.append(answer) } }
    public func close() {
      closed.withLock { $0 = true }
      say.finish()
    }
  }
#endif
