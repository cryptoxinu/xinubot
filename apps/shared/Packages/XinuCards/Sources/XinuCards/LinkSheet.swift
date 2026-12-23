import SwiftUI

/// Shows where a link really goes before it opens in the browser.
public struct LinkSheet: View {
  private let url: URL
  private let link: WebLink
  private let open: () -> Void
  private let close: () -> Void

  public init(_ url: URL, open: @escaping () -> Void, close: @escaping () -> Void) {
    self.url = url
    link = WebLink(url)
    self.open = open
    self.close = close
  }

  public var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.l) {
        Text("Open this page?").font(.title3.bold()).accessibilityAddTraits(.isHeader)
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(MarkedText.attributed(link.host)).font(.headline)
          Text(MarkedText.attributed(link.address)).font(.callout.monospaced())
            .foregroundStyle(Tint.quiet)
            .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Space.m)
        .background(Tint.well, in: .rect(cornerRadius: Corner.small))
        ForEach(Array(link.warnings.enumerated()), id: \.offset) { _, warning in
          Label(Self.words(warning), systemImage: "exclamationmark.triangle.fill")
            .font(.subheadline).foregroundStyle(Tint.warn)
        }
        VStack(spacing: Space.s) {
          Button(action: open) {
            Text("Open in browser").frame(maxWidth: .infinity, minHeight: Space.xl)
          }
          .buttonStyle(.borderedProminent)
          .accessibilityIdentifier("link.open")
          Button(action: close) {
            Text("Cancel").frame(maxWidth: .infinity, minHeight: Space.xl)
          }
          .buttonStyle(.bordered)
        }
        .buttonBorderShape(.capsule)
        .font(.body.weight(.semibold))
      }
      .padding(Space.xl)
    }
    .tint(Tint.accent)
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  public static func words(_ warning: WebLink.Warning) -> LocalizedStringKey {
    switch warning {
    case .mixedScripts: "This name mixes alphabets. One of its letters may pass for another."
    case .otherScript: "This name uses letters outside the Latin alphabet."
    case .hiddenCharacters: "This address has characters that cannot be seen."
    case .userPart: "The part before the @ is not the name of the site."
    case .notEncrypted: "This page is not encrypted."
    }
  }
}
