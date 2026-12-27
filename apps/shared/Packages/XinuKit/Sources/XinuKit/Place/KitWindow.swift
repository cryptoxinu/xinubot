import Look
import SwiftUI

/// A page on its own on the desktop. The system keeps the traffic lights and the kit draws the name and age.
public struct KitWindow<Content: View>: View {
  private let bot: BotFace
  private let name: String
  private let note: String?
  private let content: Content

  public init(_ name: String, bot: BotFace, note: String?, @ViewBuilder content: () -> Content) {
    self.name = name
    self.bot = bot
    self.note = note
    self.content = content()
  }

  public var body: some View {
    ScrollView {
      content.padding(Space.page).frame(maxWidth: KitSize.pageWidest)
        .frame(maxWidth: .infinity, alignment: .top)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        TitlePill(bot, title: name, note: note)
      }
      .environment(\.headerLead, Size.Mac.windowButtons - Space.m)
      .padding(.bottom, Space.s)
    }
    .background(Tint.canvas)
    .ignoresSafeArea()
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("view.window")
  }
}
