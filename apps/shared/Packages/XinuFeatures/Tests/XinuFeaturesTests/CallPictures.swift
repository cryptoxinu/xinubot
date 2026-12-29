import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// The sheet of one call, a call that runs, what came of it, and the page of the calls beside the pictures of them in
/// `Pictures`. How to take them anew stands at `LookPicture`.
@MainActor @Suite struct CallPictures {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]
  private let samples = Samples(now: Self.now)

  private func expectAlike(
    _ view: some View, _ name: String, _ size: DynamicTypeSize, hasField: Bool = false
  ) {
    let problems = LookPicture.check(
      view, "\(name)-\(size == .large ? "usual" : "largest")", size: size, hasField: hasField)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func card(_ body: CardRecord.Body) -> CallCard {
    guard case .call(let call) = body else { preconditionFailure("this is no call") }
    return call
  }

  @Test(arguments: Self.sizes) func theSheetOfACall(size: DynamicTypeSize) throws {
    let call = try verify(call: samples.card(samples.callToSign()))
    let sheet = VStack(alignment: .leading, spacing: 0) { CallPage(call: call, now: Self.now) }
      .padding(Space.page)
    expectAlike(sheet, "call-sheet", size)
  }

  // MARK: A call that runs

  /// All of the page, without its scrolling and its header.
  private func page(_ stand: CallStand) -> some View {
    VStack(alignment: .leading, spacing: Space.l) {
      VStack(alignment: .leading, spacing: Space.m) {
        CallHeadline(stand: stand, now: Self.now)
        CallAgreements(call: stand.call, most: 2)
      }
      .padding(.horizontal, Space.page)
      Hairline()
      CallTranscript(call: stand.call, lines: stand.lines).padding(.horizontal, Space.page)
      if !stand.speaker.isOwner {
        CallWhisperLine(isLinked: stand.isLinked, words: .constant("")) { _ in }
          .padding(.horizontal, Space.composer)
      }
      CallFoot(stand: stand) { _ in }
    }
    .padding(.top, Space.l)
  }

  @Test(arguments: Self.sizes) func theBotSpeaks(size: DynamicTypeSize) {
    let stand = CallStand(call: card(samples.callOn()), lines: samples.callLines)
    expectAlike(page(stand), "call-live", size, hasField: true)
  }

  @Test(arguments: Self.sizes) func theyWantTheOwner(size: DynamicTypeSize) {
    let live = samples.callOn {
      ($0.needs, $0.until) = (.who, Self.now.millis + 14_000)
    }
    let stand = CallStand(
      call: card(live), lines: Array(samples.callLines.prefix(3)), isHeard: true)
    expectAlike(page(stand), "call-wants", size, hasField: true)
  }

  @Test(arguments: Self.sizes) func theOwnerSpeaks(size: DynamicTypeSize) {
    let words = CallLine(
      n: 9, rev: 9, who: .owner, text: "Hi, this is Mara. Outside is fine.", state: .said,
      at: Self.now.millis)
    let live = samples.callOn { ($0.owner, $0.by) = (.on, .app) }
    let stand = CallStand(
      call: card(live), lines: samples.callLines.suffix(3) + [words], speaker: .here, isHeard: true)
    expectAlike(page(stand), "call-mine", size)
  }

  @Test(arguments: Self.sizes) func theOwnerSpeaksOnAnotherDevice(size: DynamicTypeSize) {
    let live = samples.callOn { ($0.owner, $0.by) = (.on, .app) }
    let stand = CallStand(
      call: card(live), lines: samples.callLines.suffix(2) + [], speaker: .elsewhere)
    expectAlike(page(stand), "call-elsewhere", size)
  }

  @Test(arguments: Self.sizes) func whatWasAskedForIsOnItsWay(size: DynamicTypeSize) {
    let unsure = CallLine(
      n: 9, rev: 9, who: .them, text: "We could do half past", state: .cut, at: Self.now.millis)
    let stand = CallStand(
      call: card(samples.callOn()), lines: samples.callLines.suffix(2) + [unsure], asking: .ring)
    expectAlike(page(stand), "call-asked", size, hasField: true)
  }

  @Test(arguments: Self.sizes) func withoutAConnectionOrAMicrophone(size: DynamicTypeSize) {
    let stand = CallStand(
      call: card(samples.callOn()), lines: Array(samples.callLines.prefix(1)), isLinked: false,
      isRefused: true, problem: "Your line was lost, so your bot goes on. You can take over again.")
    expectAlike(page(stand), "call-trouble", size, hasField: true)
  }

  // MARK: Afterwards

  @Test(arguments: Self.sizes) func whatCameOfIt(size: DynamicTypeSize) {
    let call = card(samples.callThatWent)
    let view = VStack(alignment: .leading, spacing: Space.l) {
      CallResult(call: call) { _ in }
      SheetHeading("What was said")
      CallTranscript(call: call, lines: Array(samples.callLines.prefix(6)))
    }
    expectAlike(view.padding(Space.page), "call-result", size)
  }

  @Test(arguments: Self.sizes) func whatACallerWasPromised(size: DynamicTypeSize) {
    let view = CallResult(call: card(samples.callToOwner())) { _ in }
    expectAlike(view.padding(Space.page), "call-answered", size)
  }

  // MARK: The page of the calls

  private func parts(_ view: CallsView) async throws -> some View {
    let (_, workspace) = try await open(.empty)
    let model = CallsModel(workspace, zone: "Europe/Lisbon")
    return CallsParts(model: model, view: view, sign: { _ in }, connect: {})
      .padding(.vertical, Space.l)
  }

  @Test(arguments: Self.sizes) func theLineIsNotSignedYet(size: DynamicTypeSize) async throws {
    expectAlike(try await parts(Samples.callsView()), "calls-line", size, hasField: true)
  }

  @Test(arguments: Self.sizes) func everythingIsOn(size: DynamicTypeSize) async throws {
    expectAlike(try await parts(Samples.callsOn), "calls-on", size, hasField: true)
  }

  @Test(arguments: Self.sizes) func answeringIsOffered(size: DynamicTypeSize) async throws {
    let view = Samples.callsView {
      ($0.canCall, $0.canAnswer) = (true, true)
      $0.line = PhoneLineView(sheet: Samples.phoneLine, state: .on)
      ($0.name, $0.number, $0.opening) = ("Mara Quill", "+13125550199", .saysIt)
    }
    expectAlike(try await parts(view), "calls-answering", size, hasField: true)
  }
}
