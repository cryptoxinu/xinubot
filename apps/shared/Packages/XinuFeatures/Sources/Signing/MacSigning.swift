import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync
import XinuVerify

/// The signing sheet in the window of the Mac: as high as what it says, and never higher than the window. Return does
/// not sign, and Escape leaves everything as it was.
struct MacSigning<Head: View, Content: View>: View {
  let model: SigningModel
  let now: @Sendable () -> Date
  /// "Never" is signed, so it needs the engine there and a device that may sign.
  let canSayNever: Bool
  /// The mark, and the time that is left.
  @ViewBuilder let head: (String?) -> Head
  @ViewBuilder let content: Content
  @State private var height: CGFloat = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      TimelineView(.periodic(from: .now, by: 1)) { _ in
        head(model.approval.flatMap(timeLeft))
      }
      ScrollViewReader { scroll in
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            content
            if !model.isLoading { EndOfSigning(model: model) }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: height)
        .accessibilityIdentifier("signing.sheet")
        SigningNotes(model: model) {
          withAnimation(Motion.settle) { scroll.scrollTo(EndOfSigning.id, anchor: .bottom) }
        }
        .padding(.top, Space.s)
      }
      foot.padding(.top, Space.m)
    }
    .padding(.horizontal, Space.xl).padding(.vertical, Space.page)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Xinu Bot asks")
  }

  private func timeLeft(_ approval: VerifiedApproval) -> String? {
    let seconds = approval.expiresAt.timeIntervalSince(now())
    guard seconds > 0 else { return nil }
    guard seconds < Self.hour else { return Words.timeLeft(until: approval.expiresAt, now: now()) }
    let time = Duration.seconds(seconds.rounded(.down)).formatted(.time(pattern: .minuteSecond))
    return String(localized: "\(time) left")
  }

  private static var hour: TimeInterval { 60 * 60 }

  private var foot: some View {
    HStack(spacing: Space.l) {
      if model.standingChoices.count > 1 { howLong }
      if model.approval != nil { deny }
      Spacer(minLength: 0)
      WordButton("Not now", id: "signing.not_now") { model.dismiss() }
        .keyboardShortcut(.cancelAction)
      if !model.isRefused {
        Pill(size: .large, id: "signing.approve") {
          Task { await model.sign() }
        } words: {
          if model.isSigning {
            ProgressView().controlSize(.small)
          } else {
            Label(model.signTitle, systemImage: "touchid")
          }
        }
        .fixedSize().disabled(!model.canSign)
      }
    }
    .lineLimit(1)
  }

  /// How long the answer counts. Another choice brings the whole permission onto the sheet.
  private var howLong: some View {
    WordMenu(id: "signing.how_long") {
      ForEach(model.standingChoices, id: \.self) { choice in
        Toggle(
          SigningWords.choice(choice),
          isOn: Binding(get: { model.choice == choice }, set: { if $0 { model.choice = choice } })
        )
        .accessibilityIdentifier("signing.choice.\(choice.rawValue)")
      }
    } words: {
      ChoiceWord(SigningWords.choice(model.choice))
    }
    .disabled(model.isSigning)
  }

  @ViewBuilder private var deny: some View {
    Group {
      if model.approval?.choices.contains(.never) == true {
        WordMenu(id: "signing.deny") {
          Button("Deny this time") { Task { await model.deny() } }
            .accessibilityIdentifier("signing.deny.once")
          Button("Never allow this", role: .destructive) { Task { await model.never() } }
            .disabled(!canSayNever).accessibilityIdentifier("signing.never")
        } words: {
          Text("Deny")
        }
      } else {
        WordButton("Deny", id: "signing.deny") { Task { await model.deny() } }
      }
    }
    .disabled(model.isSigning)
  }
}

/// What will be done, where, with what, and who asked, on one sheet.
struct MacDecision: View {
  let model: SigningModel
  let approval: VerifiedApproval
  let differences: [DraftDifference]
  let stage: Stage
  let bot: BotLook?
  let now: Date

  var body: some View {
    let target = approval.content.target
    let place = ActionWords.place(target)
    VStack(alignment: .leading, spacing: 0) {
      Text(verbatim: ActionWords.title(approval.content) + "?").exactly().titleLetters()
        .accessibilityAddTraits(.isHeader)
      if let place {
        Text(MarkedText.attributed(place.words)).exactly().font(Letters.place)
          .padding(.top, Space.hair)
      }
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(Array(differences.enumerated()), id: \.offset) { _, difference in
          SheetWarning(SigningWords.difference(difference))
        }
        HostWarnings(target: target)
        if !approval.earlier.isEmpty {
          EarlierCopies(model: model, approval: approval, stage: stage, now: now)
        }
      }
      .padding(.top, Space.s)
      facts(besides: place)
      if let text = approval.payloadText {
        if !text.isEmpty, !isShort(text) { SignedPayload(text: text).padding(.top, Space.ten) }
      } else {
        SheetWarning("The content is not text and cannot be shown in full. It can only be denied.")
      }
      let files = ActionWords.attachments(target)
      if !files.isEmpty {
        VStack(alignment: .leading, spacing: Space.s) {
          ForEach(files, id: \.sha256) { FileRow(file: ShownFile($0), stage: stage, isWhole: true) }
        }
        .padding(.top, Space.m)
      }
      if let grant = model.grant {
        PermissionToSign(model: model, grant: grant, bot: bot, now: now).padding(.top, Space.l)
      }
    }
    .padding(.top, Space.ten)
    .foregroundStyle(Tint.ink)
  }

  private struct Fact: Identifiable {
    let id: String
    let name: Text
    let value: String
    var bot: BotLook?
  }

  private func facts(besides place: ActionWords.Place?) -> some View {
    let facts = list(besides: place)
    return VStack(spacing: 0) {
      ForEach(Array(facts.enumerated()), id: \.element.id) { index, fact in
        if index > 0 { Hairline() }
        FactRow(fact.name) {
          HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            if let bot = fact.bot {
              Avatar(bot, state: .waiting, size: Size.Avatar.fact)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - Space.xs }
            }
            Text(MarkedText.attributed(fact.value)).exactly()
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
    .padding(.top, Space.ten)
  }

  /// First what the act is about, then who asked, from where and why. None of the signed fields is left out.
  private func list(besides place: ActionWords.Place?) -> [Fact] {
    let content = approval.content
    var facts = ActionWords.fields(content.target)
      .filter { place?.isWhole != true || $0.id != place?.field }
      .map { Fact(id: $0.id, name: Text(verbatim: $0.name), value: $0.value) }
    func add(_ id: String, _ name: LocalizedStringKey, _ value: String?, _ bot: BotLook? = nil) {
      // A field of the target may be called like one of these.
      if let value {
        facts.append(Fact(id: "about." + id, name: Text(name), value: value, bot: bot))
      }
    }
    add("what", "What", approval.payloadText.flatMap { !$0.isEmpty && isShort($0) ? $0 : nil })
    add("account", "Account", ActionWords.account(content.target))
    add("bot", "Asked by", "\(bot?.name ?? content.bot), in \(Words.space(content.space))", bot)
    add("machine", "Where", ActionWords.machine(content.machine))
    add("rule", "Because of", approval.rule.isEmpty ? nil : approval.rule)
    add("source", "It had read", approval.taintSource)
    add("leaves", "What leaves", approval.disclosure)
    return facts
  }

  /// A few plain lines read as a fact. Anything longer, and every change, stands in a block of its own.
  private func isShort(_ text: String) -> Bool {
    text.count <= Self.shortText && text.split(whereSeparator: \.isNewline).count <= Self.shortLines
      && !SignedPayload.isDiff(text)
  }

  private static let shortText = 200
  private static let shortLines = 3
}
