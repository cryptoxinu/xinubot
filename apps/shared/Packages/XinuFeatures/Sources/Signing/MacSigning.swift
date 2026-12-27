import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// The signing sheet in the window of the Mac: as high as what it says, and never higher than the window. Return does
/// not sign, and Escape puts the sheet away without an answer, as a swipe does on a phone.
struct MacSigning<Page: View>: View {
  let model: SigningModel
  let isLive: Bool
  let now: @Sendable () -> Date
  var changeRule: (() -> Void)?
  let turn: (ApprovalDecision) -> Void
  @ViewBuilder let page: Page
  @State private var height: CGFloat = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let reading = model.reading
    ScrollViewReader { scroll in
      VStack(alignment: .leading, spacing: 0) {
        SealLine(words: "Xinu Bot", until: model.approval?.expiresAt, now: now)
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            page
            Color.clear.frame(height: Size.line)
              .onScrollVisibilityChange(threshold: 0.5) { model.end(of: reading, isVisible: $0) }
              .id(model.end)
              .accessibilityHidden(true)
          }
          .foregroundStyle(Tint.ink)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: height)
        .accessibilityIdentifier("signing.sheet")
        MacSigningFoot(model: model, isLive: isLive, changeRule: changeRule, turn: turn) {
          withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
            scroll.scrollTo(model.end, anchor: .bottom)
          }
        }
      }
    }
    .padding(.horizontal, Space.xl).padding(.vertical, Space.page)
    .background {
      Button("Close") { model.dismiss() }.keyboardShortcut(.cancelAction)
        .opacity(0).accessibilityHidden(true)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Xinu Bot asks")
    .onFront { model.isInFront($0) }
    .accessibilityAction(.escape) { model.dismiss() }
  }
}

/// The warning that stands in the place of the sheet, in the same frame. Escape puts it away without an answer.
struct MacStopped: View {
  let warning: LookAlikeSheet
  let close: () -> Void
  @State private var height: CGFloat = 0

  init(_ warning: LookAlikeSheet, close: @escaping () -> Void) {
    self.warning = warning
    self.close = close
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) { warning.warning }
          .foregroundStyle(Tint.ink)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { height = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxHeight: height)
      .accessibilityIdentifier("lookalike")
      warning.foot
    }
    .padding(.horizontal, Space.xl).padding(.vertical, Space.page)
    .background {
      Button("Close", action: close).keyboardShortcut(.cancelAction)
        .opacity(0).accessibilityHidden(true)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Xinu Bot stopped this")
    .accessibilityAction(.escape, close)
  }
}

/// One line when it has the room: at the left what goes further than this act, at the right "Not now" and the black pill.
private struct MacSigningFoot: View {
  let model: SigningModel
  let isLive: Bool
  let changeRule: (() -> Void)?
  let turn: (ApprovalDecision) -> Void
  let toEnd: () -> Void

  var body: some View {
    VStack(spacing: Space.tight) {
      SigningNotes(model: model, toEnd: nil)
      HStack(alignment: .bottom, spacing: Space.page) {
        if let note = model.note {
          Text(verbatim: note).font(Letters.act).foregroundStyle(Tint.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("signing.note")
          Pill("Done", size: .large, id: "signing.done") { model.dismiss() }.fixedSize()
        } else if case .refused = model.content {
          Spacer(minLength: 0)
          StopRun(model: model).frame(minHeight: Size.pillLarge)
          Pill("Close", size: .large, id: "signing.not_now") { model.dismiss() }.fixedSize()
        } else {
          // Very large letters in a small window have no room for all of it on one line.
          ViewThatFits(in: .horizontal) {
            HStack(alignment: .bottom, spacing: Space.page) {
              further
              acts
            }
            VStack(alignment: .leading, spacing: 0) {
              further
              acts
            }
          }
        }
      }
    }
    .padding(.top, Space.l)
  }

  private var acts: some View {
    HStack(alignment: .bottom, spacing: Space.page) {
      Spacer(minLength: 0)
      notNow.disabled(model.isSigning)
      SignPill(model: model, turn: turn).fixedSize()
    }
  }

  /// Until everything is read, the way to the end stands where the wider choices come. On a line of its own it would take
  /// that line from the facts, and hide the end of some that fit.
  @ViewBuilder private var further: some View {
    if model.handsOver {
      if changeRule != nil { ruleThatAsked.frame(minHeight: Size.pillLarge) }
    } else if !model.wasReadToTheEnd, let hint = model.hint {
      VStack(alignment: .leading, spacing: 0) {
        QuietAction(to: Text(hint), id: "signing.scroll", action: toEnd)
          .frame(minHeight: Size.target)
        refusals
        ruleThatAsked
      }
      .frame(minHeight: Size.pillLarge)
    } else if let approval = model.approval, model.choice == .once {
      VStack(alignment: .leading, spacing: 0) {
        StandingChoices(model: model, approval: approval, height: Size.target, turn: turn)
        refusals
        ruleThatAsked
      }
      // One choice stands on the line of the pill; several stand above each other from the foot up.
      .frame(minHeight: Size.pillLarge)
      .disabled(model.isSigning)
    } else {
      refusals
    }
  }

  /// It signs nothing, so nobody has to read to the end for it. Among the facts it could push the end of some that fit out
  /// of sight.
  @ViewBuilder private var ruleThatAsked: some View {
    if let changeRule {
      QuietAction(to: Text("Change this rule"), id: "signing.rule", action: changeRule)
        .frame(minHeight: Size.target)
    }
  }

  /// "Never" is a rule for the time to come, and is there once all was read. To put a change away nobody has to read it.
  @ViewBuilder private var refusals: some View {
    if let approval = model.approval {
      if model.wasReadToTheEnd, model.choice == .once, approval.choices.contains(.never) {
        WordButton("Never allow this", id: "signing.never") {
          Task { await model.never() }
        }
        .frame(minHeight: Size.target).disabled(!model.canSignNever(isLive: isLive))
      }
    } else if model.change != nil {
      word("Decline", id: "signing.drop") { Task { await model.decline() } }
        .disabled(model.isSigning)
    }
  }

  @ViewBuilder private var notNow: some View {
    if model.approval == nil {
      word(model.leave, id: "signing.not_now") { model.dismiss() }
    } else if model.choice == .once || model.handsOver {
      word("Not now", id: "signing.deny") { Task { await model.deny() } }
    } else {
      word("Back", id: "signing.back") { turn(.once) }
    }
  }

  /// As high as the pill, so that both stand on one line.
  private func word(
    _ title: LocalizedStringKey, _ kind: WordKind = .quiet, id: String,
    act: @escaping () -> Void
  ) -> some View {
    WordButton(title, kind, id: id, action: act).frame(minHeight: Size.pillLarge)
  }
}
