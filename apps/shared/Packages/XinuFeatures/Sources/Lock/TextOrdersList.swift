import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

/// An order belongs to one job. Taking it back does not change any other routine.
struct TextOrdersList: View {
  let workspace: Workspace
  let stage: Stage
  @State private var orders: [TextWorkCard] = []
  @State private var busy: String?
  @State private var problem: String?
  private var shown: [TextWorkCard] { orders.filter { $0.state == .active || $0.state == .ending } }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !shown.isEmpty || problem != nil { GroupLabel("Texts while the app is closed") }
      if let problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .padding(.horizontal, Space.page)
      }
      ForEach(shown, id: \.order.orderId) { card in
        row(card)
      }
    }
    .rereads(workspace, stage, on: workspace.news.textOrders) { await read() }
  }

  private func row(_ card: TextWorkCard) -> some View {
    let order = card.order
    let end = Date(millis: order.expiresAt).formatted(date: .abbreviated, time: .shortened)
    return VStack(alignment: .leading, spacing: Space.xs) {
      Text(MarkedText.attributed(order.participants.joined(separator: ", "))).exactly()
        .font(Letters.message.medium)
      Text(MarkedText.attributed(order.purpose)).exactly().font(Letters.second)
      Text(MarkedText.attributed("\(order.bot) · \(order.space) · \(order.account)")).exactly()
        .font(Letters.second).foregroundStyle(Tint.text2)
      if order.scope == .routine {
        Text(
          order.exactSha256 == nil ? "The words can change each time." : "The same words each time."
        )
        .font(Letters.second).foregroundStyle(Tint.text2)
        Text("Up to \(order.perRun) per run and \(order.perDay) per UTC day, until \(end)")
          .font(Letters.second).foregroundStyle(Tint.text2)
      } else {
        Text("One text by \(end)").font(Letters.second).foregroundStyle(Tint.text2)
      }
      if card.state == .ending {
        Text("Waiting for your Mac to confirm it has stopped.").font(Letters.second)
      }
      if let next = workspace.renewal(of: card, among: orders) {
        let date = Date(millis: next.order.expiresAt).formatted(
          date: .abbreviated, time: .shortened)
        WordButton("Renew until \(date)", .ink, id: "text_order.renew") { renew(card, next) }
          .disabled(busy != nil || !workspace.link.isLive || !workspace.canApprove)
      }
      WordButton(
        card.state == .ending ? "Try again" : "Take back", .danger, id: "text_order.revoke"
      ) {
        takeBack(card)
      }
      .disabled(busy != nil || !workspace.link.isLive)
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, Space.page).padding(.top, Space.m)
  }

  private func read() async {
    do {
      let latest = try await workspace.readTextOrders()
      try Task.checkCancellation()
      orders = latest
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  private func renew(_ card: TextWorkCard, _ next: TextWorkCard) {
    guard busy == nil else { return }
    busy = card.order.orderId
    Task {
      defer { busy = nil }
      do {
        try await workspace.renewText(card, with: next)
        await read()
      } catch WorkspaceError.notSigned {
        // The existing end date still stands.
      } catch { problem = Words.problem(error) }
    }
  }

  private func takeBack(_ card: TextWorkCard) {
    guard busy == nil else { return }
    busy = card.order.orderId
    Task {
      defer { busy = nil }
      do {
        try await workspace.takeBackText(card)
        orders.removeAll { $0.order.orderId == card.order.orderId }
        problem = nil
      } catch {
        problem = "Your Mac hasn’t confirmed that the texts have stopped. \(Words.problem(error))"
      }
    }
  }
}
