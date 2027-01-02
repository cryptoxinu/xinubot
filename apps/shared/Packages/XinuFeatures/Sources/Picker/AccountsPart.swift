import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Several accounts at one company (R-148): what happens when one reaches its limit, and what each of them has left.
struct AccountsPart: View {
  let model: SignInsModel
  let accounts: ModelAccounts
  let open: (SurfaceRoute) -> Void

  var body: some View {
    if accounts.groups.contains(where: \.maySwitch) { switching }
    ForEach(accounts.groups, id: \.id) { group in
      GroupLabel("\(group.name)")
      ForEach(model.signIns(of: group), id: \.id) { signIn in
        SignInRow(signIn: signIn) { open(SignInsSurface.route(to: signIn.id)) }
        if let left = signIn.account?.leftPct {
          // The words of the row say it already.
          ProgressBar(Double(left) / 100).accessibilityHidden(true)
            .padding(.horizontal, Space.page).padding(.bottom, Space.ten)
        }
      }
      if let next = model.next(in: group) {
        BigPill("Switch to \(next.label)", id: "accounts.switch.\(next.id)") {
          await model.use(next.id)
        }
        .disabled(model.isBusy || !model.isLive)
        .padding(.horizontal, Space.page).padding(.bottom, Space.s)
      }
      if group.accounts.count > 1, let not = group.not { note(not) }
      if let door = group.door { another(door) }
    }
    if !model.loose.isEmpty {
      GroupLabel("Not ready yet")
      ForEach(model.loose, id: \.id) { signIn in
        SignInRow(signIn: signIn) { open(SignInsSurface.route(to: signIn.id)) }
      }
    }
  }

  @ViewBuilder private var switching: some View {
    GroupLabel("When an account reaches its limit")
    VStack(alignment: .leading, spacing: 0) {
      AnswerRow(
        Text("Manual"), line: Text("Nothing moves until you switch to another account yourself."),
        isPicked: accounts.switching == .manual, prominentCheck: true, id: "accounts.manual"
      ) { Task { await model.choose(.manual) } }
      AnswerRow(
        Text("Automatic"),
        line: automaticLine,
        isPicked: accounts.switching == .automatic, prominentCheck: true, id: "accounts.automatic"
      ) { Task { await model.choose(.automatic) } }
    }
    .disabled(model.isBusy || !model.isLive)
    .padding(.horizontal, Space.page)
    note(accounts.terms).accessibilityIdentifier("accounts.terms")
  }

  private var automaticLine: Text {
    if accounts.groups.contains(where: { $0.door == "claude-proxy" }) {
      return Text(
        "Plans can switch to another plan at the same company. Claude proxies can switch to another proxy and may charge by use. The first account returns when its limit resets."
      )
    }
    return Text(
      "Another account of yours at the same company goes on, and the first comes back when its limit is full again. Never a key that is paid by use."
    )
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).exactly().font(Letters.small).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.bottom, Space.s)
  }

  private func another(_ door: String) -> some View {
    WordButton("Add another account", id: "accounts.another.\(door)") {
      open(SignInsSurface.route(through: door))
    }
    .disabled(!model.isLive)
    .padding(.horizontal, Space.page).padding(.bottom, Space.s)
  }
}

extension ModelAccountGroup {
  /// A company can have a group of plans and one of keys.
  fileprivate var id: String { accounts.first ?? name }
}

extension ModelDoorsAnswer {
  /// Those of a company that has an account already stand beside that account.
  var newDoors: [ModelDoor] {
    let known = Set(accounts?.groups.compactMap(\.door) ?? [])
    return doors.filter { !known.contains($0.id) }
  }
}
