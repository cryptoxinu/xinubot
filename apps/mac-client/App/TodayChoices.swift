import Look
import SwiftUI
import XinuCompat

struct TodayChoices: View {
  let day: MacDay
  @State private var lists: [String: String] = [:]
  @State private var selected: [String] = []
  @State private var preferred = ""
  @State private var start = ""
  @State private var maps = false
  @State private var problem = ""
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    Form {
      Section("Apple Reminders") {
        Text("Apple will alert you for items in these lists. Your bot can read and update them.")
        Button("Choose lists") {
          Task {
            do {
              lists = Dictionary(
                uniqueKeysWithValues: try await day.choose().map { ($0.id, $0.title) })
              problem = ""
            } catch { problem = "Allow Reminders in System Settings, then choose your lists." }
          }
        }
        if !problem.isEmpty { Text(problem) }
        ForEach(lists.keys.sorted(), id: \.self) { id in
          Toggle(
            lists[id] ?? "",
            isOn: Binding(
              get: { selected.contains(id) },
              set: { on in
                if on {
                  selected.append(id)
                } else {
                  selected.removeAll { $0 == id }
                  if preferred == id { preferred = "" }
                }
              }))
        }
        if !selected.isEmpty {
          Picker("New reminders", selection: $preferred) {
            Text("Xinu Bot").tag("")
            ForEach(selected, id: \.self) { id in Text(lists[id] ?? "Apple Reminders").tag(id) }
          }
          Button("Stop sharing these lists") {
            selected = []
            preferred = ""
          }
        }
      }
      Section("Travel time") {
        Toggle("Let Apple Maps estimate driving time", isOn: $maps)
        if maps {
          Text(
            "Apple Maps receives the two places for each trip. A nearby earlier appointment supplies the starting point."
          )
          TextField("Usual starting address", text: $start)
        }
      }
      Button("Save") {
        day.selected = selected
        day.preferred = preferred.isEmpty ? nil : preferred
        day.maps = maps
        day.start = maps ? start : ""
        dismiss()
      }.keyboardShortcut(.defaultAction)
    }
    .formStyle(.grouped)
    .frame(minWidth: Size.Mac.dayChoices.width, minHeight: Size.Mac.dayChoices.height)
    .onAppear {
      selected = day.selected
      preferred = day.preferred ?? ""
      start = day.start
      maps = day.maps
    }
  }
}
