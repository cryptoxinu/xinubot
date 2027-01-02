import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The sign-ins at the companies of the models (R-563).
enum SignInsSurface: Surface {
  nonisolated static let id = "sign_ins"
  nonisolated static let list = SurfaceRoute(surface: id)
  /// One that is there.
  nonisolated static func route(to signIn: AccountId) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["sign_in": signIn])
  }
  /// The way to a new one.
  nonisolated static func route(through door: String) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["door": door])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any PickerHost {
      let model = SignInsModel(host: host)
      if parameters.isEmpty {
        SignInsPage(model: model, stage: context.stage)
      } else {
        SignInSheet(
          SignInFlow(
            parameters["sign_in"], door: parameters["door"], model: model, stage: context.stage))
      }
    }
  }
}

struct SignInsPage: View {
  @State private var model: SignInsModel
  private let stage: Stage

  init(model: SignInsModel, stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  var body: some View {
    SidePage("Sign-ins", id: "sign_ins") {
      SignInsList(model: model) { route in
        Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
      }
      .padding(.top, Space.m)
    } buttons: {
      EmptyView()
    }
    .refreshable { await model.load() }
    // It looks again when the sheet of one of them, or that of a signature, is gone.
    .task(id: Moment(isLive: model.host.link.isLive, isCovered: isCovered)) {
      if !isCovered { await model.load() }
    }
  }

  /// The page can be a sheet itself, and that one covers nothing.
  private var isCovered: Bool {
    stage.signing != nil || (stage.surface != nil && stage.surface != SignInsSurface.list)
  }
  private struct Moment: Equatable { let isLive, isCovered: Bool }
}

struct SignInsList: View {
  let model: SignInsModel
  let open: (SurfaceRoute) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let problem = model.problem {
        Banner(Text(verbatim: problem)).padding(.horizontal, Space.page).frame(maxWidth: .infinity)
      }
      if let answer = model.answer {
        if answer.signIns.isEmpty {
          Hero(
            .app, size: Size.Avatar.pin, title: Text("No model is signed in yet"),
            line: Text(
              "Your bots think with the models of a company. A plan or a key lets them in.")
          )
          .padding(.vertical, Space.xl)
        } else if let accounts = answer.accounts {
          AccountsPart(model: model, accounts: accounts, open: open)
        } else {
          GroupLabel("Saved sign-ins")
          rows(answer.signIns)
        }
        GroupLabel("Add")
        ForEach(answer.newDoors, id: \.id) { door in
          DoorRow(door: door) { open(SignInsSurface.route(through: door.id)) }
        }
      } else if model.problem == nil {
        ComingRows("Loading your sign-ins")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .animation(Motion.calm(Motion.settle), value: model.answer)
  }

  private func rows(_ signIns: [ModelSignIn]) -> some View {
    ForEach(signIns, id: \.id) { signIn in
      SignInRow(signIn: signIn) { open(SignInsSurface.route(to: signIn.id)) }
    }
  }
}

struct SignInRow: View {
  let signIn: ModelSignIn
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ListRow(
        Text(verbatim: signIn.label).exactly(),
        line: Text(verbatim: PickerWords.line(signIn)).exactly()
      ) {
        VaultFace(of: signIn)
      } end: {
        if let act {
          Text(act).font(Letters.second.semibold).foregroundStyle(Tint.ink)
        } else if let role = PickerWords.role(signIn.account) {
          Text(role)
        }
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("sign_in.\(signIn.id)")
  }

  /// One word when the owner has something to do there.
  private var act: LocalizedStringResource? {
    switch signIn.state {
    case .needsKey: "Add the key"
    case .signedOut, .lost, .waiting: "Sign in"
    case .works, .limit: signIn.mayBeUsed ? nil : "Allow"
    case .failed, .gettingReady, .paused, .unknown: nil
    }
  }
}

extension ModelDoor {
  /// The door of a plan does all of it: the program, the sign-in and who may use it.
  var title: Text {
    asks.contains(.plan) ? Text(exactly: "Set up \(name)") : Text(verbatim: name).exactly()
  }
  /// The same where one is there already.
  var another: Text {
    asks.contains(.plan)
      ? Text(exactly: "Another \(name) account") : Text(exactly: "Another \(name)")
  }
}

/// A way to a new sign-in.
struct DoorRow: View {
  let door: ModelDoor
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ListRow(door.title, line: Text(line), isBeside: true) {
        VaultFace(of: door)
      } end: {
        Image(systemName: "plus").font(Letters.tileSymbol).foregroundStyle(Tint.ink)
          .accessibilityHidden(true)
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("door.\(door.id)")
  }

  private var line: LocalizedStringResource {
    if door.asks.contains(.plan) { return "With the plan that you pay already" }
    if door.id == "claude-proxy" { return "Connect to Claude through a private socket or HTTPS" }
    if door.asks.contains(.name) { return "A model on a computer of yours, or another company" }
    return "Paid by use"
  }
}
