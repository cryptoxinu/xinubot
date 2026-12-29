import AppKit
import Look
import SwiftUI

struct JournalCard: View {
  let journal: WorkJournal
  @State private var apps: [String: String] = [:]
  private var day: WorkDay { journal.day }
  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Toggle("Work journal", isOn: Binding(get: { day.enabled }, set: { journal.set($0) }))
        .toggleStyle(.switch).accessibilityIdentifier("journal.enabled")
      Text(
        "When you switch to a chosen app, save its name, the time and the window title if available. Only on this Mac, for today."
      ).font(Letters.small)
      if day.enabled {
        DisclosureGroup("Choose apps") {
          ForEach(Set(apps.keys).union(day.chosen).sorted(), id: \.self) { id in
            Toggle(
              isOn: Binding(get: { day.chosen.contains(id) }, set: { journal.choose(id, on: $0) })
            ) {
              Text(verbatim: apps[id] ?? id)
            }.toggleStyle(.checkbox)
          }
        }
      }
      if let problem = journal.problem { Text(verbatim: problem).font(Letters.small) }
      if !day.entries.isEmpty {
        Hairline()
        DisclosureGroup("Today on this Mac") {
          ForEach(Array(day.entries.reversed().enumerated()), id: \.offset) { _, entry in
            HStack(alignment: .firstTextBaseline, spacing: Space.m) {
              Text(entry.time, style: .time).monospacedDigit()
              Text(verbatim: [entry.app, entry.title].compactMap { $0 }.joined(separator: " · "))
                .frame(maxWidth: .infinity, alignment: .leading)
            }.font(Letters.small)
          }
          Button("Clear today’s journal", role: .destructive) { journal.clear() }
        }
      } else if day.enabled {
        Text("No app changes recorded today.").font(Letters.small)
      }
    }
    .padding(Space.l).ground(.card)
    .onAppear {
      journal.current()
      loadChoices()
    }
    .onChange(of: day.enabled) { loadChoices() }
    .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
      journal.current()
    }
  }
  private func loadChoices() {
    apps = [:]
    guard day.enabled else { return }
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
      if let id = app.bundleIdentifier, id != Bundle.main.bundleIdentifier,
        let name = app.localizedName
      {
        apps[id] = name
      }
    }
  }
}
