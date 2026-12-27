import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol

/// A step in a program that no bot steers. The owner takes the file, does it there, and gives the changed file back
/// (L50b).
public enum FileHandoffModule: CardModule {
  public static let kind = CardKind.fileHandoff

  public static func model(_ card: CardRecord) throws -> FileHandoffCard {
    guard case .fileHandoff(let body) = card.body else { throw WrongBody() }
    return body
  }

  /// "Give back" needs a file first, so the module draws it itself.
  public static func actions(_ model: FileHandoffCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: FileHandoffCard, _ context: CardContext) -> some View {
    HandoffView(model: model, context: context)
  }

  public static func detail(_ model: FileHandoffCard, _ context: CardContext) -> some View {
    row(model, context)
  }

  static func title(_ model: FileHandoffCard) -> String {
    switch model.app {
    case .acrobat: "A step for you in Acrobat"
    case .office: "A step for you in Office"
    default: "A step for you"
    }
  }

  static func giveBack(_ blob: Sha256, named name: String) -> ActionEffect {
    .answer(CardAnswerBody(action: "give_back", ["blob": .string(blob), "name": .string(name)]))
  }

  /// What the checks said of the file that came back.
  static func checked(_ model: FileHandoffCard) -> (symbol: String, line: String)? {
    guard model.returned != nil else { return nil }
    switch model.checked {
    case .passed: return ("checkmark.circle", "The file was checked and is as it should be.")
    case .failed:
      let what = (model.failed ?? []).formatted(.list(type: .and))
      return (
        "exclamationmark.circle",
        what.isEmpty ? "The file did not pass its checks." : "The file did not pass: \(what)."
      )
    case .some(.none):
      let what = (model.failed ?? []).formatted(.list(type: .and))
      return (
        "info.circle",
        what.isEmpty
          ? "This file was not checked, so please look at it."
          : "This could not be checked, so please look at it: \(what)."
      )
    default: return ("clock", "The file is being checked.")
    }
  }
}

private struct HandoffView: View {
  let model: FileHandoffCard
  let context: CardContext
  @State private var picks = false
  @State private var isSending = false

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TileRow(
        "hand.point.up.left", title: Text(verbatim: FileHandoffModule.title(model)),
        line: Text(MarkedText.attributed(model.wanted)).exactly())
      if let why = model.why {
        NoteLine(symbol: "info.circle", text: Text(MarkedText.attributed(why)).exactly())
      }
      FileRow(file: ShownFile(name: model.name, blob: model.blob), stage: context.stage)
      if !model.opens {
        NoteLine(
          symbol: "exclamationmark.circle",
          text: Text("This file came from outside. Open it only if you know who made it."),
          tint: Tint.ink)
      }
      if let returned = model.returned {
        FileRow(file: ShownFile(name: returned.name, blob: returned.blob), stage: context.stage)
      }
      if let (symbol, line) = FileHandoffModule.checked(model) {
        NoteLine(symbol: symbol, text: Text(MarkedText.attributed(line)).exactly(), tint: Tint.ink)
      }
      if context.isOpen, model.returned == nil {
        Pill(isSending ? "Sending…" : "Give back the file", id: "handoff.give_back") {
          picks = true
        }
        .disabled(isSending || !context.stage.host.link.isLive)
      }
    }
    .fileImporter(isPresented: $picks, allowedContentTypes: [.item]) { picked in
      guard case .success(let url) = picked else { return }
      send(url)
    }
  }

  private func send(_ url: URL) {
    isSending = true
    let stage = context.stage
    Task {
      defer { isSending = false }
      do {
        let blob = try await stage.host.handOver(url)
        context.perform(FileHandoffModule.giveBack(blob, named: url.lastPathComponent))
      } catch { stage.problem = Words.problem(error) }
    }
  }
}
