import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// One version of a document that a bot wrote: its pages, where each value in it comes from, and what the checks still
/// found. Of a file that the owner gave back it says what else in it is not as it was (L51).
public enum DocumentModule: CardModule {
  public static let kind = CardKind.document

  public static func model(_ card: CardRecord) throws -> DocumentCard {
    guard case .document(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: DocumentCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: DocumentCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      head(model, context)
      if !model.fields.isEmpty || model.findings.count > shownFindings {
        QuietAction(
          to: Text(verbatim: more(model)), id: "document.open", action: context.open)
      }
    }
  }

  public static func detail(_ model: DocumentCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      head(model, context, isWhole: true)
      ForEach(Array(model.fields.enumerated()), id: \.offset) { _, field in
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(MarkedText.attributed(field.name)).exactly().font(Letters.second)
            .foregroundStyle(Tint.text2)
          Text(MarkedText.attributed(field.value)).exactly()
          Text(MarkedText.attributed(field.from)).exactly().font(Letters.small)
            .foregroundStyle(Tint.text2)
        }
        .accessibilityElement(children: .combine)
      }
    }
  }

  private static let shownFindings = 3

  @MainActor @ViewBuilder private static func head(
    _ model: DocumentCard, _ context: CardContext, isWhole: Bool = false
  ) -> some View {
    TileRow(
      "doc.text", title: Text(MarkedText.attributed(title(model))).exactly(),
      line: Text(verbatim: line(model)))
    if let file = file(model) { FileRow(file: file, stage: context.stage) }
    if let note = model.note {
      NoteLine(symbol: "info.circle", text: Text(MarkedText.attributed(note)).exactly())
    }
    if !model.pages.isEmpty {
      PictureStrip(
        files: model.pages.enumerated().map {
          ShownFile(name: "Page \($0.offset + 1).png", blob: $0.element)
        }, stage: context.stage)
    }
    ForEach(
      Array(model.findings.prefix(isWhole ? model.findings.count : shownFindings).enumerated()),
      id: \.offset
    ) { _, finding in
      NoteLine(
        symbol: "exclamationmark.circle",
        text: Text(MarkedText.attributed(words(finding))).exactly(),
        tint: Tint.ink)
    }
  }

  /// The very file of this version. It is the one that is given out later.
  static func file(_ model: DocumentCard) -> ShownFile? {
    model.digest.map {
      ShownFile(name: "\(title(model)) v\(model.version).\(ending(model.format))", blob: $0)
    }
  }
  /// A format that this app does not know gets no ending that would open it as something else.
  private static func ending(_ format: DocumentCard.Format?) -> String {
    switch format {
    case nil, .pdf: "pdf"
    case .docx: "docx"
    case .pptx: "pptx"
    case .unknown: "file"
    }
  }
  static func title(_ model: DocumentCard) -> String {
    model.title.isEmpty ? "A document without a title" : model.title
  }
  static func line(_ model: DocumentCard) -> String {
    if let version = model.comparedWith { return "Given back · compared with version \(version)" }
    return "Version \(model.version) · \(model.finished ? "Finished" : "Not finished")"
  }
  /// What the page behind the card has beside the card.
  static func more(_ model: DocumentCard) -> String {
    model.fields.isEmpty ? "All that was found" : "Where each value is from"
  }
  static func words(_ finding: DocumentFinding) -> String {
    finding.page.map { "Page \($0): \(finding.detail)" } ?? finding.detail
  }
}
