import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// Keeps a secret that somebody else sent the owner (L84b). The Mac reads the message again and locks what the mask had
/// taken out of it; this sheet shows who sent it and what it is called now, and never the secret.
public enum VaultSent: Surface {
  public static let id = "vault.sent"
  /// It goes with `VAULT_SENT` of the Mac. On since 2027-01-01 by the owner's decision. Still owed: a made-up password was
  /// kept from a real mailbox and from a real Slack of a test, and the pictures of this sheet were looked at.
  public static let isOn = true

  static func route(_ sent: VaultGivenSent, from: String) -> SurfaceRoute {
    SurfaceRoute(
      surface: id, parameters: ["account": sent.account, "message": sent.message, "from": from])
  }

  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    SentSheet(
      sent: VaultGivenSent(
        account: parameters["account"] ?? "", message: parameters["message"] ?? ""),
      from: parameters["from"] ?? "")
  }
}

private struct SentSheet: View {
  let sent: VaultGivenSent
  let from: String
  @State private var kept: KeptNow?
  @State private var isSaving = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    FittedSheet(id: VaultSent.id) {
      SentView(from: from, kept: kept, problem: problem)
    } foot: { _ in
      SentFoot(isKept: kept != nil, isSaving: isSaving, save: save) { dismiss() }
    }
    .onChange(of: desk?.leaves) { dismiss() }
  }

  private func save() {
    guard let desk, !isSaving else { return }
    (isSaving, problem) = (true, nil)
    Task {
      defer { isSaving = false }
      do { kept = KeptNow(try await desk.add(sent)) } catch { problem = Words.problem(error) }
    }
  }
}

struct SentView: View {
  /// As the Mac wrote it down: an address, or the name that a person gave themselves.
  let from: String
  var kept: KeptNow?
  var problem: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(
        Text(verbatim: kept == nil ? "Keep it in your vault?" : "It is in your vault"),
        line: Text(verbatim: line))
      if let kept { KeptRow(its: kept) }
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("sent.problem")
      }
    }
  }

  private var line: String {
    if kept != nil { return "Bots ask you each time until you choose something else." }
    let what = from.isEmpty ? "the message" : "the message from \(from)"
    return "Your Mac reads \(what) again and locks the secret in it. No AI model sees it. "
      + "The message itself stays where it is."
  }
}

struct SentFoot: View {
  let isKept: Bool
  var isSaving = false
  let save: () -> Void
  let close: () -> Void

  var body: some View {
    Group {
      if isKept {
        Pill("Done", size: .large, id: "sent.done", action: close)
      } else {
        Pill("Put into the vault", size: .large, id: "sent.save", action: save).disabled(isSaving)
      }
    }
    .padding(.top, Space.page)
  }
}
