import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// A plain list of what the bots may do alone, with Stop on each (L42c).
public enum MandatesSurface: Surface {
  public static let id = "mandates"

  public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    MandatesScreen(stage: context.stage)
  }
}

struct MandatesScreen: View {
  private let stage: Stage
  @State private var model: MandatesModel
  @State private var stopping: MandateView?

  init(stage: Stage) {
    self.stage = stage
    _model = State(initialValue: MandatesModel(host: stage.host))
  }

  var body: some View {
    NavigationStack {
      List {
        if let problem = model.problem {
          NoteLine(
            symbol: "exclamationmark.triangle.fill", text: Text(verbatim: problem), tint: Tint.warn)
        }
        if !model.waiting.isEmpty {
          Section("Waits for your signature") { ForEach(model.waiting) { offered($0) } }
        }
        ForEach(model.working, id: \.mandateId) { mandate in Section { row(mandate) } }
        if !model.over.isEmpty {
          Section("Over") {
            ForEach(model.over, id: \.mandateId) { mandate in
              VStack(alignment: .leading, spacing: Space.hair) {
                Text(MarkedText.attributed(mandate.purpose)).exactly()
                Text(verbatim: MandateWords.state(mandate, now: .now)).font(Letters.note)
                  .foregroundStyle(Tint.quiet)
              }
            }
          }
        }
      }
      .accessibilityIdentifier("mandates")
      .overlay { empty }
      .navigationTitle("Without asking")
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { stage.surface = nil }.accessibilityIdentifier("mandates.done")
        }
      }
      .refreshable { await model.load() }
    }
    .task { await model.load() }
    .confirmationDialog(
      "Stop this?", isPresented: isStopping, titleVisibility: .visible, presenting: stopping
    ) { mandate in
      Button("Stop", role: .destructive) { Task { await model.stop(mandate) } }
        .accessibilityIdentifier("mandates.stop.confirm")
    } message: { _ in
      Text("Nothing more is done under it. To start again you sign a new one.")
    }
  }

  private var isStopping: Binding<Bool> {
    Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } })
  }

  @ViewBuilder private var empty: some View {
    if model.isLoaded, model.mandates.isEmpty, model.waiting.isEmpty {
      ContentUnavailableView(
        "Your bots ask first", systemImage: "hand.raised",
        description: Text("What you allow from now on, or for a piece of work, shows up here."))
    } else if !model.isLoaded, model.problem == nil {
      ProgressView()
    }
  }

  private func offered(_ sheet: VerifiedOffer) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(
        MarkedText.attributed(
          MandateWords.title(sheet.offer, bot: sheet.sheet.bot, now: .now))
      )
      .font(Letters.strong).exactly()
      Text(MarkedText.attributed(sheet.sheet.purpose)).exactly()
      MainButton("Review", .card, id: "mandates.review.\(sheet.id)") {
        Task { await stage.perform(.sign(.mandate([sheet])), card: nil) }
      }
    }
  }

  @ViewBuilder private func row(_ mandate: MandateView) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed(mandate.purpose)).font(Letters.strong).exactly()
      Text(MarkedText.attributed("\(mandate.bot), in \(Words.space(mandate.space))")).exactly()
        .font(Letters.text)
      Text(verbatim: MandateWords.left(mandate)).font(Letters.text)
      Text(verbatim: MandateWords.state(mandate, now: .now)).font(Letters.note)
        .foregroundStyle(Tint.quiet)
    }
    .accessibilityElement(children: .combine)
    ForEach(mandate.terms, id: \.grant.grantId) { term in
      Text(MarkedText.attributed(MandateWords.term(term))).exactly()
        .swipeActions {
          Button("Remove", role: .destructive) {
            Task { await model.remove(term, from: mandate) }
          }
        }
        .contextMenu {
          Button("Remove", systemImage: "minus.circle", role: .destructive) {
            Task { await model.remove(term, from: mandate) }
          }
        }
    }
    QuietButton("Stop", .card, role: .destructive, id: "mandates.stop.\(mandate.mandateId)") {
      stopping = mandate
    }
    .disabled(model.busy != nil)
  }
}
