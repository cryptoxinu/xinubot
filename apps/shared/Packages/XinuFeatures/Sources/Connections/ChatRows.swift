import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The chats of which something is kept here, the newest first. Each can be forgotten for good.
struct ChatRows: View {
  let flow: ConnectionFlow
  @State private var showsAll = false
  private static let few = 5

  var body: some View {
    VStack(spacing: 0) {
      ForEach(showsAll ? flow.chats : Array(flow.chats.prefix(Self.few)), id: \.id) { chat in
        Hairline()
        HStack(spacing: Space.m) {
          Text(address: name(chat)).font(Letters.message.medium).foregroundStyle(Tint.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
          WordMenu(id: "chat.menu.\(chat.id)") {
            Button("Forget this chat", role: .destructive) { flow.forget(chat) }
          } words: {
            Image(systemName: "ellipsis")
              .accessibilityLabel(Text(verbatim: "More for \(name(chat))"))
          }
        }
        .padding(.vertical, Space.xs)
      }
      if !showsAll, flow.chats.count > Self.few {
        Hairline()
        WordButton("Show all \(flow.chats.count)", id: "chat.all") { showsAll = true }
      }
    }
    .task(id: flow.row?.rev) { await flow.readChats() }
  }

  private func name(_ chat: ConnectionChoice) -> String {
    chat.title.isEmpty ? "Somebody without a name" : chat.title
  }
}
