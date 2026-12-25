import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One key: whose it is, what it is for, and then who does what with it. One signature ends it.
struct ModelKeyPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  @State private var model: KeyModel
  @FocusState private var isTyping: Bool
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  init(workspace: Workspace, roster: RosterModel, stage: Stage) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    _model = State(initialValue: KeyModel(workspace: workspace))
  }

  var body: some View {
    SidePage("A key", id: "key") {
      VStack(alignment: .leading, spacing: Space.xl) {
        switch model.step {
        case .key: key
        case .models: jobs
        }
        if let problem = model.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("key.problem")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      switch model.step {
      case .key:
        Pill(size: .large, id: "key.add") {
          isTyping = false
          Task { await model.add() }
        } words: {
          Text(add)
        }
        .disabled(!model.canAdd)
      case .models:
        Pill(model.isBusy ? "One moment" : "Let them answer", size: .large, id: "key.use") {
          Task { await sign() }
        }
        .disabled(model.isBusy || !workspace.link.isLive)
      }
    }
    .onChange(of: scenePhase) { if scenePhase == .background { model.drop() } }
    .onDisappear { model.drop() }
    .rereads(workspace, stage, on: workspace.news.health) {
      await roster.setUp.read(from: workspace)
      if !roster.setUp.isDone(.modelKey) {
        await model.goOn()
      } else if model.staged != nil {
        dismiss()
      }
    }
  }

  private var add: LocalizedStringKey {
    if model.isBusy { return "Asking \(model.vendor.name)" }
    return model.isKept ? "Try again" : "Hand it to my Mac"
  }

  private func sign() async {
    if let ask = await model.use() { await stage.perform(.sign(.owner(ask)), card: nil) }
  }

  // MARK: The key

  @ViewBuilder private var key: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Your bots think with the models of a company. A key from there lets them in.")
        .font(Letters.message).foregroundStyle(Tint.text2)
      Sentence {
        Text("Mine is from")
        InlinePill(model.vendor.name, id: "key.vendor") {
          ForEach(Vendor.allCases) { vendor in Button(vendor.name) { model.vendor = vendor } }
        }
        Text("and is for")
        InlinePill(Self.words(model.space), id: "key.space") {
          Button(Self.words(nil)) { model.space = nil }
          ForEach(KeyModel.spaces, id: \.self) { space in
            Button(Self.words(space)) { model.space = space }
          }
        }
      }
      .font(Letters.lead).foregroundStyle(Tint.ink)
    }
    VStack(alignment: .leading, spacing: Space.s) {
      SecureField("Paste the key here", text: $model.key).secretEntry()
        .font(Letters.message).entryLook().focused($isTyping)
        .accessibilityIdentifier("key.field")
      if model.isAside {
        Text(
          "Your Mac has the key and does not use it yet. Say on your other device that this \(Compat.deviceWord) is yours, then go on here."
        )
        .font(Letters.message).foregroundStyle(Tint.ink)
        .accessibilityIdentifier("key.aside")
      }
      Text(
        "It goes straight to your Mac and is kept there. This \(Compat.deviceWord) does not keep it."
      )
      .font(Letters.small).foregroundStyle(Tint.text2)
    }
  }

  private static func words(_ space: Slug?) -> String {
    space.map(Words.space) ?? "everything"
  }

  // MARK: Who does what

  private var jobs: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      HeroWords(
        title: Text("The key works"),
        line: Text("This is who does what. Change it here if you like, or leave it.")
      )
      .frame(maxWidth: .infinity)
      VStack(spacing: Space.ten) {
        ForEach(KeyModel.jobs) { job in
          if let model = model.picked[job.role] { card(job, model) }
        }
      }
      AnswerRow(
        Text("\(model.vendor.name) does not train on what I send"),
        line: Text(
          "Most paid keys say so in their terms. Without this nothing private goes there, and your bots cannot answer you."
        ),
        isPicked: model.doesNotTrain, id: "key.trains"
      ) { model.doesNotTrain.toggle() }
      QuietAction(to: Text("Use another key"), id: "key.another") { model.useAnother() }
        .frame(maxWidth: .infinity, minHeight: Size.touch)
    }
  }

  private func card(_ job: KeyModel.Job, _ picked: String) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(verbatim: job.title).font(Letters.second).foregroundStyle(Tint.text2)
      InlinePill(ModelName.words(picked), id: "key.job.\(job.role)") {
        ForEach(model.models, id: \.self) { name in
          Button(ModelName.words(name)) { model.pick(name, for: job.role) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
  }
}
