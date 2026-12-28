import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The conversations of an account: which bots read, where they may post and which are closed to them. What is chosen
/// here counts once it is signed on the next sheet.
struct ConversationsPage: View {
  let flow: ConnectionFlow
  @State private var words = ""
  @FocusState private var isTyping: Bool

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      HeroWords(
        title: Text(verbatim: ConnectionWords.conversations(flow.name)).exactly(),
        line: Text(verbatim: ConnectionWords.whatConversations))
      if let choices = flow.conversations {
        list(choices)
      } else if let missing = flow.missing {
        Say(missing, colour: Tint.ink).accessibilityIdentifier("conversations.problem")
      } else {
        ComingRows("Loading the conversations")
      }
    } buttons: {
      if let choices = flow.conversations {
        if !choices.places.isEmpty {
          BigPill("Go on", id: "conversations.sign") { await flow.signConversations() }
            .disabled(!choices.canGoOn)
        }
      } else if flow.missing != nil {
        BigPill("Try again", id: "conversations.again") { await flow.lookAtConversations() }
      }
      WordButton("Back", id: "conversations.back") { flow.show(.detail) }
    }
  }

  @ViewBuilder private func list(_ choices: ConversationChoices) -> some View {
    if choices.incomplete {
      Say("Slack shows up to 2,000 conversations here. Enter a conversation ID to find one outside the list.",
        font: Letters.second, colour: Tint.text2)
      if let missing = flow.missing { Say(missing, colour: Tint.ink) }
    }
    if choices.places.isEmpty && !choices.incomplete {
      Say(ConnectionWords.noConversations, colour: Tint.ink)
    } else {
      Say(
        choices.isTooMuch
          ? ConnectionWords.tooManyConversations : ConnectionWords.conversationsCount,
        font: Letters.second, colour: choices.isTooMuch ? Tint.danger : Tint.text2)
      if choices.places.count > Self.fewEnough || choices.incomplete {
        SearchField(
          text: $words, isTyping: $isTyping, in: .page, id: "conversations.search",
          label: "Search conversations")
      }
      ForEach(Self.order, id: \.self) { access in
        let places = choices.places(now: access, named: words)
        if !places.isEmpty { group(access, places) }
      }
      if Self.order.allSatisfy({ choices.places(now: $0, named: words).isEmpty }) {
        let id = words.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if choices.incomplete && id.wholeMatch(of: /[CDG][A-Z0-9]{1,30}/) != nil {
          WordButton("Look up this ID in Slack", id: "conversations.lookup") {
            await flow.findConversation(id)
          }
        } else if !choices.incomplete {
          Say(ConnectionWords.noSuchConversation, font: Letters.second)
            .accessibilityIdentifier("conversations.not_found")
        }
      }
    }
  }

  private func group(_ access: ConversationChoices.Access, _ places: [ConversationChoices.Place])
    -> some View
  {
    VStack(alignment: .leading, spacing: 0) {
      Text(verbatim: access.heading).font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
        .padding(.top, Space.s).padding(.bottom, Space.xs)
      ForEach(places.prefix(Self.mostRows)) { place in
        ConversationRow(place: place) { flow.conversations?.choose($0, in: place.id) }
      }
      if places.count > Self.mostRows {
        Text(verbatim: ConnectionWords.moreConversations(places.count - Self.mostRows))
          .font(Letters.second).foregroundStyle(Tint.text2).padding(.vertical, Space.s)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// What the owner has decided stands first, and all the rest below it.
  private static let order: [ConversationChoices.Access] = [.write, .closed, .read]
  /// So many are seen without a search.
  private static let fewEnough = 8
  private static let mostRows = 40
}

private struct ConversationRow: View {
  let place: ConversationChoices.Place
  let choose: (ConversationChoices.Access) -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let row =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: Space.m))
    VStack(alignment: .leading, spacing: Space.xs) {
      Hairline()
      row {
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: place.title).exactly().font(Letters.message.medium)
            .foregroundStyle(Tint.ink)
          if let note = place.note {
            Text(verbatim: note).font(Letters.second).foregroundStyle(Tint.text2)
          }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        WordMenu(id: "conversation.\(place.id)") {
          ForEach(ConversationChoices.Access.allCases, id: \.self) { access in
            Button {
              choose(access)
            } label: {
              if access == place.access {
                Label(access.words, systemImage: "checkmark")
              } else {
                Text(verbatim: access.words)
              }
            }
          }
        } words: {
          HStack(spacing: Space.xs) {
            Text(verbatim: place.access.words)
              .foregroundStyle(place.isEdited ? Tint.ink : Tint.text2)
            Image(systemName: "chevron.down").font(Letters.chevron).accessibilityHidden(true)
          }
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: "What bots may do in \(place.title)").exactly())
          .accessibilityValue(Text(verbatim: said))
        }
      }
      .frame(minHeight: Size.touch)
    }
  }

  private var said: String {
    place.isEdited ? "\(place.access.words), not signed yet" : place.access.words
  }
}
