import Look
import SwiftUI
import XinuCompat

/// How the app stands around on this Mac. On the page of the device, and only in the Mac app.
struct MacOptionsCard: View {
  let options: MacOptions
  @Environment(\.wakeDesk) private var wake

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Toggle(isOn: Binding(get: { options.showsItem }, set: { options.show(item: $0) })) {
        words("In the menu bar", "Says when something needs you, also without a window.")
      }
      .accessibilityIdentifier("mac.item")
      Hairline()
      Toggle(
        isOn: Binding(get: { options.login != .off }, set: { options.turnLogin($0) })
      ) {
        words("Open when you log in", loginLine)
      }
      .accessibilityIdentifier("mac.login")
      if options.login == .waitsForSystem {
        WordButton("Open System Settings", .ink, id: "mac.login.settings") {
          options.showLoginSettings()
        }
      }
      if let wake {
        Hairline()
        Toggle(isOn: Binding(get: { wake.isOn }, set: { wake.set(all: $0) })) {
          words(
            "Listen for your bots' names",
            "Say a name and what you want, and a live talk begins. Nothing leaves this Mac before that. For one bot alone: Talking, in the menu of its talk."
          )
        }
        .accessibilityIdentifier("mac.wake")
        WakeTrouble(desk: wake)
      }
      Hairline()
      HStack(spacing: Space.m) {
        words(
          "Quick question",
          options.isRecording ? "Press the new keys. Escape leaves the old ones." : "From any app.")
        Spacer(minLength: 0)
        Pill(.pale, size: .small, id: "mac.keys") {
          options.record(!options.isRecording)
        } words: {
          if options.isRecording {
            Text("Press keys…")
          } else {
            Text(verbatim: options.hotKey.words)
          }
        }
        .accessibilityLabel(Text("Keys of the quick question: \(options.hotKey.words)"))
        .accessibilityHint("Changes them")
      }
      if let problem = options.hotKeyProblem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("mac.keys.problem")
      }
    }
    .toggleStyle(.switch)
    .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading).ground(.card)
    .onAppear { options.readLogin() }
    .onDisappear { options.record(false) }
    .accessibilityElement(children: .contain).accessibilityIdentifier("mac.options")
  }

  private var loginLine: LocalizedStringKey {
    if options.loginProblem != nil { return "The system did not take it. Try again." }
    return options.login == .waitsForSystem
      ? "Allow it in System Settings first." : "So that notices come from the start."
  }

  private func words(_ title: LocalizedStringKey, _ line: LocalizedStringKey) -> some View {
    CardHead(Text(title), line: Text(line)).frame(maxWidth: .infinity, alignment: .leading)
  }
}
