import Look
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
      VStack(alignment: .leading, spacing: 0) {
        Text("Open this page?").titleLetters().accessibilityAddTraits(.isHeader)
        Text(address: MarkedText.attributed(link.host)).font(Letters.lead)
          .padding(.top, Space.xs)
        // Without the places for a new line: they would go along in a copy.
        Text(MarkedText.attributed(link.address)).font(Letters.code).exactly()
          .foregroundStyle(Tint.text2).textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(Space.card).ground(.field)
          .padding(.top, Space.l)
        ForEach(Array(link.warnings.enumerated()), id: \.offset) { _, warning in
          Label(Self.words(warning), systemImage: "exclamationmark.triangle")
            .font(Letters.second).foregroundStyle(Tint.danger)
            .padding(.top, Space.m)
        }
        VStack(spacing: Space.l) {
          Pill("Open in browser", size: .large, id: "link.open", action: open)
          WordButton("Not now", id: "link.cancel", action: close)
        }
        .padding(.top, Space.page)
      }
      .foregroundStyle(Tint.ink)
      .padding(.horizontal, Space.page).padding(.top, Space.xl + Space.ten)
      .padding(.bottom, Space.m)
    }
    .scrollBounceBehavior(.basedOnSize)
    .presentationDetents([.medium, .large])
    .sheetLook()
  }

  public static func words(_ warning: WebLink.Warning) -> LocalizedStringResource {
    switch warning {
    case .mixedScripts: "This name mixes alphabets. One of its letters may pass for another."
    case .otherScript: "This name uses letters outside the Latin alphabet."
    case .hiddenCharacters: "This address has characters that cannot be seen."
    case .userPart: "The part before the @ is not the name of the site."
    case .notEncrypted: "This page is not encrypted."
    }
  }
}
