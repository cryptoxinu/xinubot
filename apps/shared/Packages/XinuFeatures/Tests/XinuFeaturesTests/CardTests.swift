import Foundation
import Testing
import XinuCardsTesting
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Every module on short, long, empty and hostile bodies (lane L09a, gate). One test for each kind, so that they run
/// side by side and a failure names its kind.
@MainActor @Suite struct CardModules {
  private let samples = Samples()

  private func check<M: CardModule>(_ module: M.Type) -> [String] {
    let fixtures = samples.fixtures(M.kind)
    return fixtures.count < 3 ? ["too few fixtures"] : CardHarness.run(module, fixtures: fixtures)
  }

  @Test func text() { #expect(check(TextModule.self) == []) }
  @Test func question() { #expect(check(QuestionModule.self) == []) }
  @Test func draft() { #expect(check(DraftModule.self) == []) }
  @Test func approval() { #expect(check(ApprovalModule.self) == []) }
  @Test func file() { #expect(check(FileModule.self) == []) }
  @Test func progress() { #expect(check(ProgressModule.self) == []) }
  @Test func table() { #expect(check(TableModule.self) == []) }
  @Test func trip() { #expect(check(TripModule.self) == []) }
  @Test func challenge() { #expect(check(ChallengeModule.self) == []) }
  @Test func signIn() { #expect(check(SignInModule.self) == []) }
  @Test func proposal() { #expect(check(ProposalModule.self) == []) }
  @Test func grantRenewal() { #expect(check(GrantRenewalModule.self) == []) }
  @Test func notice() { #expect(check(NoticeModule.self) == []) }

  @Test func aKindFromTheFutureGetsTheFallback() {
    let card = samples.card(.unknown("hologram", .object(["title": .string("Approve")])))
    let fixture = CardHarness.Fixture("unknown", card, isUnreadable: true)
    #expect(
      CardHarness.check(Catalog(registrations), fixtures: [fixture], kind: .unknown("hologram"))
        == [])
  }

  @Test func onlyTheEngineAsksForASignature() {
    let catalog = Catalog(registrations)
    let real = samples.card(samples.approval())
    #expect(catalog.actions(real, CardStatus()).isEmpty == false)
    for kind in [CardKind.approval, .grantRenewal, .draft, .challenge, .signIn, .proposal, .notice]
    {
      let body = samples.fixtures(kind)[0].card.body
      #expect(catalog.actions(samples.card(body, by: .bot), CardStatus()).isEmpty, "\(kind)")
    }
  }
}

@MainActor @Suite struct CardActions {
  private let samples = Samples()
  private let catalog = Catalog(registrations)

  private func ids(_ body: CardRecord.Body, _ status: CardStatus = CardStatus()) -> [String] {
    catalog.actions(samples.card(body), status).map(\.id)
  }

  @Test func aDraftHasNoSendYet() {
    #expect(ids(Samples.draft()) == ["edit", "discard"])
    #expect(ids(Samples.draft(state: .expired), CardStatus(state: .expired)) == ["reopen"])
    #expect(ids(Samples.draft(state: .sending)) == [])
  }

  @Test func anExpiredApprovalCanBeAskedAgainForADay() {
    let status = CardStatus(state: .expired)
    #expect(ids(samples.approval(expiresIn: -60), status) == ["ask_again"])
    #expect(ids(samples.approval(expiresIn: -60 * 25), status) == [])
  }

  @Test func aNewDeviceCanBeDenied() {
    let body = Samples.notice(
      "A device was added.", code: "device_enrolled", [.ack, NoticeAction(rawValue: "not_me")])
    #expect(ids(body) == ["ack", "not_me"])
    #expect(ids(Samples.notice("", code: "x", [NoticeAction(rawValue: "later")])) == [])
  }

  @Test func aSignatureNeedsALiveLink() {
    var status = CardStatus()
    status.link = .noInternet
    let actions = catalog.actions(samples.card(samples.approval()), status)
    #expect(actions.isEmpty == false)
    for action in actions {
      if case .sign = action.effect { #expect(Words.disabled(action.effect, status) != nil) }
    }
  }

  /// Nothing that waited through a new pairing goes by itself, and nothing gets stuck.
  @Test func aHeldAnswerIsSentAgainOrDropped() async {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let status = CardStatus(outbox: .held, answer: "one")
    let card = samples.card(samples.approval())
    #expect(catalog.actions(card, status).isEmpty)
    #expect(Words.status(card, status, thisDevice: nil) != nil)
    await stage.settle("one", sendsAgain: true)
    await stage.settle("two", sendsAgain: false)
    #expect(host.resent == ["one"] && host.dropped == ["two"])
  }

  @Test func timesOfATripAreThoseOfThePlace() {
    #expect(
      LocalTime.range(.string("2027-05-03T14:05+02:00"), .string("2027-05-03T16:25Z"))
        .contains(":25"))
    #expect(LocalTime.range(.string("soon"), .null).isEmpty)
  }
}
