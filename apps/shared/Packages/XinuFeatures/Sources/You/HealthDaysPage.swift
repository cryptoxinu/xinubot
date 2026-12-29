import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the owner's phone tells their own Mac of itself. Each thing is a section of its own.
struct FromPhonePage: View {
  let workspace: Workspace
  let stage: Stage

  var body: some View {
    SidePage("From your phone", id: "from_phone") {
      HealthDaysSection(health: workspace.healthDays, stage: stage)
        .padding(.horizontal, Space.page)
    }
  }
}

/// Four numbers a day of Apple Health: off until the owner switches them on, and off and deleted are two things (R-642).
struct HealthDaysSection: View {
  let health: HealthDays
  let stage: Stage
  @State private var picked: Set<HealthKind> = Set(HealthKind.known)
  @State private var wantsOlder = false
  @State private var isChanging = false

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(Text("Apple Health"), line: Text(HealthDaysWords.promise))
      if let state = health.state {
        if health.isOn, !isChanging {
          numbers(state)
        } else if health.canRead {
          choice(state)
        } else {
          Text("It is off. Only your iPhone has Apple Health, so you switch it on there.")
            .font(Letters.second).foregroundStyle(Tint.ink)
        }
        if state.holds { delete }
      } else {
        Text("Your Mac says how this stands as soon as it is connected.")
          .font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("health_days")
    .task { await health.show() }
    .onDisappear { health.hide() }
    .onChange(of: health.state?.revision) { isChanging = false }
    // The system asks over this page, and never over the sheet of the signature.
    .task(id: Asks(isOn: health.isOn, isSigning: stage.signing != nil)) {
      guard health.isOn, stage.signing == nil else { return }
      do { try await health.askSystem() } catch { stage.problem = Words.problem(error) }
    }
  }

  private struct Asks: Equatable {
    let isOn: Bool
    let isSigning: Bool
  }

  // MARK: On

  @ViewBuilder private func numbers(_ state: HealthState) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      ForEach(state.kinds, id: \.rawValue) { kind in
        TileRow(
          HealthDaysWords.symbol(kind),
          title: Text(verbatim: said(kind) ?? HealthDaysWords.name(kind)))
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("health_days.numbers")
    note(HealthDaysWords.silence)
    note(HealthDaysWords.kept)
    Pill("Switch off", .pale, size: .large, id: "health_days.off") {
      Task {
        do { try await health.switchOff() } catch { stage.problem = Words.problem(error) }
      }
    }
    if health.canRead {
      WordButton("Change what is read", .ink, id: "health_days.change") {
        picked = Set(state.kinds)
        wantsOlder = false
        isChanging = true
      }
    }
  }

  private func said(_ kind: HealthKind) -> String? {
    health.shown?.said.first { $0.kind == kind }?.text
  }

  // MARK: Off, or about to change

  @ViewBuilder private func choice(_ state: HealthState) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(HealthKind.known, id: \.rawValue) { kind in
        AnswerRow(
          Text(verbatim: HealthDaysWords.name(kind)),
          line: Text(verbatim: HealthDaysWords.value(kind)), isPicked: picked.contains(kind),
          id: "health_days.\(kind.rawValue)"
        ) {
          if picked.remove(kind) == nil { picked.insert(kind) }
        }
      }
      if let day = health.olderDay {
        AnswerRow(
          Text("Older days too"),
          line: Text(
            "You deleted the numbers. Without this, only days after that are read. With it, all since \(HealthDaysWords.day(day))."
          ), isPicked: wantsOlder, id: "health_days.older"
        ) { wantsOlder.toggle() }
      }
    }
    Pill(isChanging ? "Save the change" : "Switch on", size: .large, id: "health_days.on") {
      let kinds = HealthKind.known.filter(picked.contains)
      let body = health.body(of: kinds, older: wantsOlder && health.olderDay != nil)
      Task { await stage.perform(.sign(.owner(.healthKinds(body))), card: nil) }
    }
    .disabled(picked.isEmpty)
    if isChanging {
      WordButton("Leave it as it is", .ink, id: "health_days.keep") { isChanging = false }
    }
  }

  /// Offered as long as the Mac has some, so also right after the switch was turned off.
  private var delete: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      note(
        health.isOn
          ? HealthDaysWords.stays : "It is off. What came until now is still on your Mac, and nobody uses it.")
      WordButton("Delete the numbers", .danger, id: "health_days.delete") {
        stage.surface = SurfaceRoute(
          surface: PurgeSurface.id, parameters: ["refs": HealthDaysWords.all])
      }
    }
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
  }
}
