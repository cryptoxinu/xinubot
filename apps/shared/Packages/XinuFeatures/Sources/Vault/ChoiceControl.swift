import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// "Always", "Ask me", "Never": three answers, one sentence that says what the picked one means, and for an answer that
/// lets bots do more one button that signs it. It knows nothing of the vault, so forms and their sites use it too.
struct ChoiceControl<Meaning: View>: View {
  let id: String
  /// The answer that is looked at.
  let picked: VaultChoice
  /// It is not in force yet: the owner still has to allow it.
  let asks: Bool
  /// One more clause while it asks.
  let risk: String?
  let canAllow: Bool
  let isBusy: Bool
  let pick: (VaultChoice) -> Void
  let allow: () -> Void
  let back: () -> Void
  @ViewBuilder let meaning: Meaning
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private static var choices: [VaultChoice] { VaultWords.choices }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      meaning
      if asks, let risk {
        Text(verbatim: risk).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("\(id).risk")
      }
      ThreePills(
        ["Always", "Ask me", "Never"], picked: Self.choices.firstIndex(of: picked) ?? 2, id: id
      ) { pick(Self.choices[$0]) }
      if asks {
        ButtonRow {
          Pill("Not now", .pale, size: .large, id: "\(id).back", action: back)
          Pill(
            "Allow", symbol: Compat.isPhone ? "faceid" : "touchid", size: .large,
            id: "\(id).allow", action: allow
          )
          .disabled(!canAllow)
        }
        .transition(.opacity)
      }
    }
    .disabled(isBusy)
    .sensoryFeedback(.selection, trigger: picked)
    .animation(Motion.unless(reduceMotion), value: asks)
  }
}

/// A sentence whose pills can be tapped. A listener hears it whole, and then what can be changed.
struct TappedSentence<Pill: View>: View {
  let parts: [VaultWords.Part]
  @ViewBuilder let pill: (VaultWords.Part) -> Pill

  private struct Piece: Identifiable {
    let id: Int
    let part: VaultWords.Part
  }

  private var pieces: [Piece] {
    parts.flatMap { part -> [VaultWords.Part] in
      guard case .words(let text) = part else { return [part] }
      return text.split(separator: " ").map { .words(String($0)) }
    }
    .enumerated().map(Piece.init)
  }

  private var hasPills: Bool {
    parts.contains { if case .words = $0 { false } else { true } }
  }

  var body: some View {
    let whole = VaultWords.plain(parts)
    if hasPills {
      Sentence {
        ForEach(pieces) { piece in
          if case .words(let word) = piece.part {
            Text(verbatim: word).font(Letters.lead.medium).accessibilityHidden(true)
          } else {
            pill(piece.part)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .background { Color.clear.accessibilityElement().accessibilityLabel(whole) }
    } else {
      Text(verbatim: whole).font(Letters.lead.medium).exactly()
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: Size.touch, alignment: .leading)
    }
  }
}
