import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the one who runs the computer could do, in the words of the app. It is the same before the pairing, where it is
/// signed, and on the page about that computer.
struct HostedNoticeText: View {
  let notice: HostedNotice

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      ForEach(notice.lines, id: \.self) { line in
        Text(verbatim: line).fixedSize(horizontal: false, vertical: true)
      }
    }
    .font(Letters.message).foregroundStyle(Tint.ink).multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.notice")
  }
}

/// While a device joins: whose computer it is comes before the camera and before the six digits.
struct JoiningNotice: View {
  let notice: HostedNotice
  let goOn: () -> Void

  var body: some View {
    Steps {
      Hero(.app, state: .needs, title: Text(verbatim: notice.title))
      HostedNoticeText(notice: notice)
    } buttons: {
      Pill("I have read this", size: .large, id: "hosted.read", action: goOn)
    }
  }
}

/// The only page there is until the notice is signed: no talk, no field and no file (R-247).
struct NoticeGate: View {
  let workspace: Workspace
  let leave: ([WhoseDevice]) async -> [OpenDevice]
  @State private var view: InstallationView?
  @State private var problem: String?
  @State private var isBusy = false

  var body: some View {
    Steps {
      if let notice {
        Hero(.app, state: .needs, title: Text(verbatim: notice.title))
        HostedNoticeText(notice: notice)
        if let problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("hosted.problem")
        }
        if view?.noticeVersion ?? 0 > HostedNotice.version {
          Text("There are newer words than this app knows. Update it, then sign.")
            .font(Letters.second).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("hosted.old_app")
        }
      } else {
        Hero(.app, state: .working, title: Text("Asking who runs this computer"))
        if let link = LinkWords(workspace) {
          Text(link.title).font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
    } buttons: {
      if let notice {
        Pill(isBusy ? "One moment" : "Sign and go on", size: .large, id: "hosted.sign") {
          sign(notice)
        }
        .disabled(isBusy || workspace.link != .noticeWaits)
      }
      Unpair(id: "hosted.unpair", leave: leave)
    }
    .task(id: workspace.link) { await read() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.gate")
  }

  private var notice: HostedNotice? {
    (view?.operatorName ?? workspace.hostedBy).map(HostedNotice.init(host:))
  }

  private func read() async {
    guard workspace.link == .noticeWaits else { return }
    do { view = try await workspace.installation() } catch is CancellationError {} catch {
      problem = Words.problem(error)
    }
  }

  private func sign(_ notice: HostedNotice) {
    isBusy = true
    problem = nil
    Task {
      do {
        try await workspace.sign(
          notice, reason: "Sign that you know who runs the computer of your bot")
      } catch { problem = Words.problem(error) }
      isBusy = false
    }
  }
}
