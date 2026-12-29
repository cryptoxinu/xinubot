import Foundation
import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// The signing sheet and the list show the same recipients, wording and limits.
struct TextOrderDetails: View {
  let terms: TextWorkTerms
  private var order: TextWorkOrder { terms.order }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      SignedFact("Purpose", order.purpose)
      if let exact = order.exactText {
        SignedFact("Message", exact)
      } else {
        Text("Xinu Bot writes the message for this purpose")
          .font(Letters.message).fixedSize(horizontal: false, vertical: true)
      }
      ForEach(Array(terms.destinations.enumerated()), id: \.offset) { _, to in
        SignedFact(to.group ? "Group" : "To", to.participants.joined(separator: "\n"))
        SignedFact("From", to.account)
        if to.group { SignedFact("Chat", to.chat) }
      }
      SignedFact("Bot", "\(order.bot) · \(order.space)")
      if let schedule = order.schedule { SignedFact("When", schedule) }
      if order.scope == .once {
        SignedFact("How often", "Once per destination")
      } else {
        SignedFact("How many", "Up to \(order.perRun) per run and \(order.perDay) per day")
      }
      if let total = order.total { SignedFact("Total", total == 1 ? "1 text" : "\(total) texts") }
      SignedFact("Time zone", terms.zone.identifier)
      SignedFact("Starts", date(order.issuedAt))
      SignedFact("Ends", date(order.expiresAt))
    }
    .padding(.top, Space.m)
  }

  private func date(_ time: Millis) -> String {
    var style = Date.FormatStyle(date: .abbreviated, time: .standard)
    style.timeZone = terms.zone
    return Date(millis: time).formatted(style)
  }
}

struct TextOrderReview: View {
  let card: TextWorkCard
  let stage: Stage
  var body: some View {
    WordButton(
      card.renewal == true ? "Review renewal" : "Review and sign", .ink, id: "text_order.review"
    ) {
      Task { await stage.perform(.sign(.textOrder(card)), card: nil) }
    }
  }
}

struct TextOrderReminder: View {
  let orders: TextOrders
  let stage: Stage
  let thread: ThreadId
  let workspace: Workspace
  @State private var conversation: ThreadId?
  @State private var messages: Set<MessageId> = []

  var body: some View {
    let waiting = orders.cards.filter { orders.needsReview($0) }
    Group {
      if conversation == thread,
        let card = waiting.first(where: { messages.contains($0.order.messageId) })
      {
        Banner(Text(verbatim: orders.explanation(card))) {
          TextOrderReview(card: card, stage: stage)
        }
        .padding(.horizontal, Space.composer)
      } else if orders.couldNotRead && workspace.link.isLive {
        Banner(Text("Your Mac couldn’t show the latest text orders.")) {
          WordButton("Check again", .ink, id: "text_order.check") {
            Task {
              do { try await workspace.refreshTextOrders() } catch {
                stage.problem = Words.problem(error)
              }
            }
          }
        }
        .padding(.horizontal, Space.composer)
      }
    }
    .task(id: [thread] + waiting.map(\.order.messageId)) {
      var found: Set<MessageId> = []
      do {
        for card in waiting {
          let id = card.order.messageId
          if try await workspace.store.talks(of: [id]).found.contains(thread) { found.insert(id) }
        }
        try Task.checkCancellation()
        conversation = thread
        messages = found
      } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
    }
  }
}

extension TextOrders {
  fileprivate func explanation(_ card: TextWorkCard) -> String {
    if interrupted.contains(card.order.orderId) {
      return "Your Mac didn’t confirm this text order. Review it to finish."
    }
    if card.renewal == true { return "This text routine needs your signature to continue." }
    return "This text order is waiting for your signature."
  }
}

struct TextOrdersList: View {
  let workspace: Workspace
  let stage: Stage
  let orders: TextOrders
  @State private var busy = false
  @State private var problem: String?

  /// Show the renewal on the existing order until it ends, then on its own.
  private var shown: [TextWorkCard] {
    let paired = Set(
      orders.cards.compactMap { workspace.renewal(of: $0, among: orders.cards)?.order.orderId })
    return orders.cards.filter {
      $0.state == .active || $0.state == .ending
        || (orders.needsReview($0) && !paired.contains($0.order.orderId))
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      let cards = shown
      if !cards.isEmpty || problem != nil || orders.couldNotRead {
        GroupLabel("Texts while the app is closed")
      }
      if orders.couldNotRead {
        NoteLine(
          symbol: "exclamationmark.triangle",
          text: Text("Your Mac couldn’t show the latest text orders."), tint: Tint.danger
        )
        .padding(.horizontal, Space.page)
        WordButton("Check again", .ink, id: "text_order.refresh") { Task { await read() } }
          .padding(.horizontal, Space.page)
      } else if let problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .padding(.horizontal, Space.page)
      }
      ForEach(cards, id: \.order.orderId) { card in row(card) }
    }
    .rereads(workspace, stage, on: workspace.news.textOrders) { await read() }
  }

  private func row(_ card: TextWorkCard) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if card.state == .pending {
        Text(verbatim: orders.explanation(card)).font(Letters.message.medium)
      }
      if let terms = TextWorkTerms(card.order) {
        TextOrderDetails(terms: terms)
        if card.state == .pending {
          TextOrderReview(card: card, stage: stage)
        } else if let next = workspace.renewal(of: card, among: orders.cards) {
          Text(verbatim: orders.explanation(next)).font(Letters.second)
          TextOrderReview(card: next, stage: stage)
        }
      } else {
        Text("The words or recipients could not be verified.").foregroundStyle(Tint.danger)
      }
      if card.state == .ending {
        Text("Waiting for your Mac to confirm it has stopped.").font(Letters.second)
      }
      if card.state != .pending {
        WordButton(
          card.state == .ending ? "Try again" : "Take back", .danger, id: "text_order.revoke"
        ) {
          takeBack(card)
        }
      }
    }
    .disabled(busy || !workspace.link.isLive || orders.busy.contains(card.order.messageId))
    .padding(.horizontal, Space.page).padding(.top, Space.m)
  }

  private func read() async {
    do { try await workspace.refreshTextOrders() } catch is CancellationError {} catch {
      if !orders.couldNotRead { stage.problem = Words.problem(error) }
    }
  }

  private func takeBack(_ card: TextWorkCard) {
    guard !busy else { return }
    busy = true
    Task {
      defer { busy = false }
      do {
        try await workspace.takeBackText(card)
        problem = nil
        await read()
      } catch {
        problem = "Your Mac hasn’t confirmed that the texts have stopped. \(Words.problem(error))"
      }
    }
  }
}
