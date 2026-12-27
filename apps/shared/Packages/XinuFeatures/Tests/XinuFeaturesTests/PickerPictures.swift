import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The picker and the sign-ins beside the pictures of them in `Pictures`. How to take them anew stands at
/// `LookPicture`.
@MainActor @Suite struct PickerPictures {
  /// Text on the Mac has one size.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ view: some View,
    hasField: Bool = false, hasMenu: Bool = false
  ) {
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasField: hasField, hasMenu: hasMenu)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  // MARK: The picker

  @Test(arguments: Self.sizes) func theModels(size: DynamicTypeSize) async throws {
    let picker = try await PickerScene().picker(.thread("thr_1"), .bot("poppy"), .everyone)
    expectAlike("picker", size, PickerPages(model: picker))
  }

  /// One is at its limit, and a plan has lost its sign-in.
  @Test(arguments: Self.sizes) func aModelThatIsOut(size: DynamicTypeSize) async throws {
    let picker = try await PickerScene("models_out").picker(.thread("thr_1"), .everyone)
    expectAlike("picker-out", size, PickerPages(model: picker))
  }

  @Test(arguments: Self.sizes) func noSignIn(size: DynamicTypeSize) async throws {
    let picker = try await PickerScene("models_none").picker(.thread("thr_1"), .everyone)
    expectAlike("picker-none", size, PickerPages(model: picker))
  }

  @Test(arguments: Self.sizes) func theBounds(size: DynamicTypeSize) async throws {
    let picker = try await PickerScene("models_careful").picker(.everyone)
    picker.show(.bounds)
    expectAlike("picker-bounds", size, PickerPages(model: picker), hasMenu: true)
  }

  @Test(arguments: Self.sizes) func forEveryone(size: DynamicTypeSize) async throws {
    let picker = try await PickerScene().picker(.everyone)
    await picker.choose(try model("Opus 5.6", of: picker))
    expectAlike("picker-everyone", size, PickerPages(model: picker))
  }

  // MARK: The talk

  @Test(arguments: Self.sizes) func underAnAnswer(size: DynamicTypeSize) async throws {
    let scene = try await PickerScene("models_careful")
    let answered = AnsweredBy(
      provider: "claude", model: "haiku-5.5", name: "Haiku 5.5",
      line: "Haiku 5.5, because today’s spending has reached $6.00", offer: .strongToday)
    let line = AnsweredLine(
      answered: answered, opens: PickerSurface.route(thread: "thr_1"), stage: scene.stage)
    await line.strongToday()
    let done = try #require(scene.stage.done)
    expectAlike(
      "answered", size,
      VStack(spacing: Space.xl) {
        line
        DoneBanner(stage: scene.stage, line: done)
      })
  }

  // MARK: The sign-ins

  @Test(arguments: Self.sizes) func theSignIns(size: DynamicTypeSize) async throws {
    let flow = try await PickerScene("models_out").signIn()
    expectAlike("sign-ins", size, SignInsList(model: flow.model) { _ in })
  }

  @Test func noSignIns() async throws {
    let flow = try await PickerScene("models_none").signIn()
    expectAlike("sign-ins-none", .large, SignInsList(model: flow.model) { _ in })
  }

  private func sheet(_ flow: SignInFlow) -> some View {
    let parts = SignInParts(flow: flow)
    return VStack(spacing: Space.m) {
      parts.words
      VStack(spacing: Space.ten) { parts.buttons }.padding(.top, Space.page)
    }
    .padding(.horizontal, Space.page)
  }

  @Test(arguments: Self.sizes) func aPlanThatWaits(size: DynamicTypeSize) async throws {
    let flow = try await PickerScene("models_none").signIn(through: "openai-plan")
    await flow.open()
    expectAlike("sign-in-waits", size, sheet(flow))
  }

  @Test(arguments: Self.sizes) func aPlanThatWaitsForACode(size: DynamicTypeSize) async throws {
    let flow = try await PickerScene("models_none").signIn(through: "claude-plan")
    await flow.open()
    expectAlike("sign-in-code", size, sheet(flow), hasField: true)
  }

  @Test(arguments: Self.sizes) func whoMayUseIt(size: DynamicTypeSize) async throws {
    let scene = try await PickerScene("models_none")
    scene.demo.models.turn { $0.looksAtOnce = true }
    let flow = await scene.signIn(through: "claude-plan")
    await flow.open()
    flow.code = "good#code"
    await flow.handIn()
    flow.doesNotTrain = true
    expectAlike("sign-in-allow", size, sheet(flow))
  }

  /// The name is the owner's, and the address says where it leads.
  @Test(arguments: Self.sizes) func whoMayUseAnAddress(size: DynamicTypeSize) async throws {
    let flow = try await PickerScene("models_none").signIn(through: "address")
    (flow.name, flow.address, flow.key) = ("Kitchen", "https://models.example.com/v1", "good-key")
    await flow.open()
    expectAlike("sign-in-address", size, sheet(flow))
  }

  /// What is in force can be turned off, for one space or for all.
  @Test func whatIsTurnedOff() async throws {
    let flow = try await PickerScene().signIn("acc_openai")
    flow.show(.allow)
    expectAlike("sign-in-change", .large, sheet(flow))
    flow.spaces = []
    expectAlike("sign-in-off", .large, sheet(flow))
  }

  /// The whole signed text and the decision controls, as they stand once the end is visible.
  @Test(arguments: Self.sizes) func whatIsSigned(size: DynamicTypeSize) async throws {
    let scene = try await PickerScene()
    let text = AccessTests.everyModel
    let pending = FakeSettings.Waiting(
      id: "prp_1", diff: text,
      words: ["Claude may answer in Personal, with every model of this sign-in, on your plan."])
    await scene.demo.daemon.set { $0.waiting.append(pending) }
    let policy = OwnerPolicy(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: pending.id,
      diffDigest: sha256Hex(text), policyVersion: 3)
    let item = SigningItem(request: .owner(.policy(policy)), card: nil)
    let model = SigningModel(item, workspace: scene.workspace) {}
    await model.load()
    guard case .owner(_, let change, let words, _) = model.content else {
      Issue.record("The plan change did not load.")
      return
    }
    #expect(change == text && words.isEmpty)
    #expect(!model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    expectAlike(
      "sign-in-signed", size,
      VStack(alignment: .leading, spacing: 0) {
        SealLine(words: "Xinu Bot", now: scene.workspace.now)
        SigningPage(model: model, stage: scene.stage, workspace: scene.workspace, bots: [])
        SigningFoot(model: model, isLive: scene.workspace.link.isLive, turn: { _ in }, toEnd: {})
      }
      .padding(.horizontal, Space.page))
  }

  @Test func whatIsOutOfOrder() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn {
      ($0.signIns[0].state, $0.signIns[0].text) = (.failed, "Claude does not answer")
    }
    expectAlike("sign-in-failed", .large, sheet(await scene.signIn("acc_claude")))
    expectAlike("sign-in-gone", .large, sheet(await scene.signIn("acc_gone")))
  }

  @Test func whatStandsInItsSheet() async throws {
    let scene = try await PickerScene()
    expectAlike("sign-in-door", .large, sheet(await scene.signIn(through: "openai-plan")))
    expectAlike("sign-in-plan", .large, sheet(await scene.signIn("acc_openai")))
    expectAlike("sign-in-key", .large, sheet(await scene.signIn("acc_claude")))
    let removal = await scene.signIn("acc_claude")
    removal.show(.removal)
    expectAlike("sign-in-removal", .large, sheet(removal))
  }
}
