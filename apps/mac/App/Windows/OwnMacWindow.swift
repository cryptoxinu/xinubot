import DaemonHost
import HelperCore
import MacCore
import SwiftUI
import XinuProtocol

/// "The Bot's Mac": a Mac of its own for the bot, made, set back and deleted at this Mac alone.
struct OwnMacWindow: View {
  @Bindable var model: OwnMacModel
  @State private var asks: Loss?

  private enum Loss: String, Identifiable {
    case reset, rewind, delete
    var id: String { rawValue }
    var title: String { self == .delete ? "Delete the bot’s Mac?" : "Set the bot’s Mac back?" }
    var words: String {
      switch self {
      case .delete:
        "Everything in it is lost: its files, its apps and every sign-in. You can make a new one later."
      case .reset:
        "Everything since it was made is lost: its files, its apps and every sign-in. It is then as it was on the first day."
      case .rewind:
        "Everything since it last began to run code of others is lost. Take out what you need first."
      }
    }
  }

  var body: some View {
    Form {
      if let trouble = model.trouble {
        Section { Label(trouble, systemImage: "exclamationmark.circle") }
      }
      if let details = model.details, model.progress == nil {
        if details.pending {
          Section {
            Text("Cleanup is pending. Xinu Bot will retry removing the files and password.")
          }
        }
        if let warning = details.warning { Section { Text(warning) } }
        if let step = details.interrupted {
          Section("Last Setup") {
            Text("Setup stopped during “\(step.words)”.")
            Text(
              details.fault.map { OwnMacModel.words($0) }
                ?? "Setup was interrupted. The next attempt downloads macOS again.")
          }
        }
      }
      if let progress = model.progress {
        making(progress)
      } else if let seen = model.seen {
        if let space = model.there { standing(seen, space) } else { offer(seen) }
      } else if model.trouble == nil {
        Text("Checking…").foregroundStyle(.secondary)
      }
    }
    .formStyle(.grouped)
    .frame(minWidth: 500, minHeight: 480)
    .task { await model.follow() }
    .onChange(of: model.choice) { Task { await model.look() } }
    .confirmationDialog(
      asks?.title ?? "",
      isPresented: Binding(get: { asks != nil }, set: { if !$0 { asks = nil } }), presenting: asks
    ) { loss in
      Button(loss == .delete ? "Delete" : "Set Back", role: .destructive) {
        Task {
          switch loss {
          case .delete: await model.delete()
          case .reset: await model.reset()
          case .rewind: await model.reset(to: .beforeRun)
          }
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: { loss in
      Text(loss.words)
    }
  }

  // MARK: There is none yet

  @ViewBuilder private func offer(_ seen: MacSeen) -> some View {
    Section {
      Text(
        "The bot gets a macOS of its own that runs on this Mac. What happens in it stays in it: it holds none of your files "
          + "or passwords, reaches the internet only through Xinu Bot, and never your home network."
      )
      if model.isClosed {
        Label(
          "This version of Xinu Bot does not make one yet, whatever you have signed. The last tests are still under way. "
            + "You have nothing to do.", systemImage: "lock")
      } else {
        Picker("Works for", selection: $model.space) {
          Text("Personal").tag("personal")
          Text("Work").tag("work")
        }
      }
    }
    if !model.isClosed { making(from: seen) }
  }

  @ViewBuilder private func making(from seen: MacSeen) -> some View {
    Section("Before You Sign") {
      // What the volume keeps for itself is gone from the free room of the startup disk already.
      Text(
        model.details?.volumeFree == nil
          ? "Allow 173 GB free on the startup disk, including 54 GB for the guest and download."
          : "Allow 119 GB free on the startup disk. The guest and the download have a volume of their own."
      )
      if let free = model.details?.startFree {
        LabeledContent("Startup disk available", value: diskSize(free))
      }
      if let free = model.details?.volumeFree {
        LabeledContent("Guest volume available", value: "\(diskSize(free)) of 54 GB needed")
      }
      Text(
        "The 27 GB download takes about 36 minutes at 100 Mbps, or 6 hours at 10 Mbps. Allow up to 8 hours for the download and 2 hours for installation. Both run unattended."
      )
      Text("When the window opens, you have 4 hours to finish setup and open the installer.")
      if model.mayLookForImage && seen.checks.contains(where: { $0.name == .os && !$0.ok }) {
        Button("Retry") { Task { await model.retryImage() } }
      }
    }
    readiness(seen)
    Section("Apple’s Terms") {
      Text("“\(seen.terms)”").font(.callout).textSelection(.enabled)
      Text("With your signature you confirm that you use it within these terms.")
        .foregroundStyle(.secondary)
    }
    signature(seen)
    Section {
      if model.isCurrent {
        ForEach(seen.checks, id: \.name.rawValue) { CheckLine(check: $0) }
      } else {
        Text("Checking…").foregroundStyle(.secondary)
      }
      Button("Make the Bot’s Mac…") { Task { await model.make() } }.disabled(!model.mayMake)
    } header: {
      Text("Is This Mac Ready?")
    } footer: {
      Text("Stopping setup discards the download.")
    }
  }

  // MARK: Settings that the phone signs

  private func readiness(_ seen: MacSeen) -> some View {
    Section {
      Picker("Kept ready", selection: $model.memoryMb) {
        Text("Only when it is needed").tag(Int?.none)
        ForEach(seen.sizes, id: \.memoryMb) { size in
          Text("Always, with \(gb(size.memoryMb)) of memory").tag(Int?.some(size.memoryMb))
        }
      }
    } footer: {
      if let size = seen.sizes.first(where: { $0.memoryMb == model.memoryMb }) {
        Text("It wakes at once, and holds \(gb(size.holdsMb)) of this Mac’s memory for good.")
      } else {
        Text("It takes up to a minute to start, and holds no memory in between.")
      }
    }
  }

  @ViewBuilder private func signature(_ seen: MacSeen) -> some View {
    Section {
      if seen.asked {
        Label("Open Xinu Bot on your phone and sign.", systemImage: "iphone")
      } else if model.isSigned {
        Label("You have signed this.", systemImage: "checkmark.circle")
      }
      if !model.isSigned {
        Button(seen.asked ? "Ask Again on My Phone" : "Ask on My Phone") {
          Task { await model.ask() }
        }.disabled(model.isBusy || !model.isCurrent)
      }
    }
  }

  // MARK: It is being made

  private func making(_ progress: MakingView) -> some View {
    Section("Making the Bot’s Mac") {
      ForEach(MakingStep.allCases, id: \.self) { line(of: $0, progress) }
      Text("Stopping setup discards the download.")
      Button("Stop and Delete", role: .destructive) { Task { await model.stopMaking() } }
    }
  }

  private func line(of step: MakingStep, _ progress: MakingView) -> some View {
    let isNow = step == progress.step
    return LabeledContent(step.words) {
      if isNow {
        if let percent = progress.percent {
          Text("\(percent) %").monospacedDigit()
        } else {
          Text("Now")
        }
      } else if step.isBefore(progress.step) {
        Image(systemName: "checkmark").accessibilityLabel("Done")
      }
    }
    .foregroundStyle(isNow ? Color.primary : Color.secondary)
  }

  // MARK: It stands

  @ViewBuilder private func standing(_ seen: MacSeen, _ space: String) -> some View {
    Section {
      LabeledContent("Works for", value: space == "work" ? "Work" : "Personal")
      if model.details?.damaged == true {
        Text(
          "Files are missing. Use Set Back if the setup copy is intact, or Delete to remove what remains."
        )
      } else {
        LabeledContent("Now", value: seen.state.words)
      }
      if let size = model.details?.running {
        LabeledContent("Running with", value: "\(gb(Int(size.memoryMb))), \(size.cpus) CPUs")
      }
      if let held = model.details?.held {
        LabeledContent("Live files", value: diskSize(held))
        LabeledContent(
          "Estimated copy growth", value: model.details?.copies.map(diskSize) ?? "Unknown")
      }
      ForEach(model.acts, id: \.self) { act in
        Button(act.words) { Task { await model.act(act) } }.disabled(!model.may(act))
      }
    }
    if seen.state == .off || seen.state == .failed {
      let failed = seen.checks.filter { !$0.ok }
      if !failed.isEmpty {
        Section("Why It Does Not Start") {
          ForEach(failed, id: \.name.rawValue) { CheckLine(check: $0) }
        }
      }
    }
    readiness(seen)
    signature(seen)
    Section {
      if model.details?.hasRunCopy == true {
        if let date = model.details?.runCopyDate {
          LabeledContent("Copy made", value: date.formatted(date: .abbreviated, time: .shortened))
        }
        Button("Set Back to Before Code of Others…", role: .destructive) { asks = .rewind }
      }
      Button("Set Back…", role: .destructive) { asks = .reset }
        .disabled(model.details?.hasSetup == false)
      Button("Delete…", role: .destructive) { asks = .delete }
    } footer: {
      Text("Shut it down first. Both are done at this Mac alone.")
    }
    .disabled(
      model.isBusy
        || (seen.state != .off && seen.state != .failed
          && !(seen.state == .notConfigured && model.details?.damaged == true))
    )
  }
}

private func diskSize(_ bytes: Int) -> String {
  "\((Double(bytes) / 1_000_000_000).formatted(.number.precision(.fractionLength(1)))) GB"
}

private struct CheckLine: View {
  let check: MacCheckRow

  var body: some View {
    Label {
      Text(check.name.words)
      if !check.ok {
        Text(
          [check.have.map { "Now: \($0)." }, check.need.map { "Needed: \($0)." }]
            .compactMap { $0 }.joined(separator: " ")
        ).foregroundStyle(.secondary)
      }
    } icon: {
      Image(systemName: check.ok ? "checkmark.circle" : "exclamationmark.circle")
        .foregroundStyle(check.ok ? Color.green : Color.orange)
        .accessibilityLabel(check.ok ? "Fine" : "Missing")
    }
  }
}

/// As people say it: "4 GB", "4.5 GB".
private func gb(_ mb: Int) -> String {
  "\((Double(mb) / 1024).formatted(.number.precision(.fractionLength(0...1)))) GB"
}

extension MakingStep {
  var words: String {
    switch self {
    case .image: "Ask Apple for macOS"
    case .download: "Load macOS from Apple"
    case .install: "Install it"
    case .setUp: "Your part, in the window that opens"
    case .shutDown: "Shut down and keep a copy"
    }
  }
  func isBefore(_ other: MakingStep) -> Bool {
    let all = Self.allCases
    return all.firstIndex(of: self)! < all.firstIndex(of: other)!
  }
}

extension OwnMacModel.Act {
  var words: String {
    switch self {
    case .start: "Start"
    case .wake: "Wake"
    case .shutDown: "Shut Down"
    }
  }
}

extension MacSeen.State {
  var words: String {
    switch self {
    case .notConfigured: "Not made"
    case .off: "Off"
    case .starting: "Starting"
    case .awake: "On"
    case .resting: "Ready, standing still"
    case .stopping: "Shutting down"
    case .failed: "It did not start three times in a row"
    case .unknown(let other): other
    }
  }
}

extension MacCheckRow.Name {
  var words: String {
    switch self {
    case .version: "This version can make one"
    case .role: "Xinu Bot is yours on this Mac"
    case .licence: "Apple’s terms are signed"
    case .count: "There is no other one"
    case .enabled: "You have switched it on"
    case .memory: "This Mac is large enough"
    case .room: "There is memory for it now"
    case .volume: "Its disk is open"
    case .disk: "There is room on the disk"
    case .os: "The macOS fits this Mac"
    case .link: "Its only way out is ready"
    case .home: "It is kept away from your home’s own address"
    case .shares: "It shares nothing with this Mac"
    case .unknown(let other): other
    }
  }
}
