import MatterSupport
import SwiftUI

@main struct PairsApp: App {
  var body: some Scene { WindowGroup { Pairs() } }
}

struct Pairs: View {
  @State private var desk = Shared.desk
  @State private var notes = Shared.notes
  @State private var isBusy = false

  var body: some View {
    List {
      Section("The Mac of this test") {
        TextField("The line that desk.ts copied", text: $desk)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
        button("Is it there?") {
          Shared.desk = desk
          let isThere = try await Desk(desk).isThere()
          Shared.note(isThere ? "The Mac answered" : "The Mac did not answer")
        }
      }
      Section("Q1 to Q4, Q7") { button("Add a new device", add) }
      Section("Notes") {
        ForEach(notes, id: \.self) { Text($0).font(.footnote.monospaced()) }
        ShareLink("Send the notes", item: notes.joined(separator: "\n"))
        button("Clear the notes and the Mac") {
          Shared.notes = []
          Shared.desk = ""
          desk = ""
        }
      }
    }
    .disabled(isBusy)
  }

  private func add() async throws {
    let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
    Shared.note("Q1  \(profile == nil ? "Build from TestFlight" : "Build for registered devices")")
    Shared.note("Q1  supported here: \(MatterAddDeviceRequest.isSupported)")
    let from = ContinuousClock.now
    // One ecosystem without homes: the system then asks neither for a home nor for a room.
    let request = MatterAddDeviceRequest(topology: .init(ecosystemName: "Xinu Bot", homes: []))
    defer {
      let took = (ContinuousClock.now - from).formatted(.units(allowed: [.seconds]))
      Shared.note("Q7  the system's screens were up for \(took)")
    }
    try await request.perform()
    Shared.note("Q1  the flow ended without an error")
  }

  private func button(_ title: String, _ work: @escaping @MainActor () async throws -> Void)
    -> some View
  {
    Button(title) {
      isBusy = true
      Task {
        do { try await work() } catch {
          let e = error as NSError
          Shared.note("\(title): \(e.domain) \(e.code)")
        }
        notes = Shared.notes
        isBusy = false
      }
    }
  }
}
