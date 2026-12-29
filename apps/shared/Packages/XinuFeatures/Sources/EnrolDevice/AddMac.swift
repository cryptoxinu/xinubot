import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

extension EnvironmentValues {
  /// The camera, where this device has one for codes.
  @Entry var codeScanner: CodeScanner?
}

/// Lets a Mac in: its code is scanned here, and what it asks for is signed on the usual sheet (L35, rule 3).
struct AddMac: View {
  let workspace: Workspace
  let stage: Stage
  /// A Mac that only helps can be added too (R-683).
  var takesHelpers = false
  @Environment(\.codeScanner) private var scanner
  @State private var isOpen = false
  @State private var found: OfferCode?

  private struct Camera: Identifiable { let id = 0 }

  var body: some View {
    if Compat.isPhone, let scanner {
      Button {
        isOpen = true
      } label: {
        ListRow(
          Text("Add a Mac"),
          line: Text(
            takesHelpers
              ? "Open Xinu Bot on it, or Xinu Host when it should only help, then scan its code"
              : "Open Xinu Bot on it, then scan the code that it shows")
        ) {
          Tile("plus")
        }
      }
      .buttonStyle(RowStyle())
      .disabled(!workspace.canApprove || !workspace.link.isLive)
      .accessibilityIdentifier("device.add_mac")
      .cover(item: camera) { _ in
        OfferCamera(scanner: scanner, takesHelpers: takesHelpers) {
          found = $0
          isOpen = false
        } close: {
          isOpen = false
        }
        .tint(Tint.ink)
        // One thing goes before the next one comes: the sheet waits until the camera is gone.
        .onDisappear(perform: ask)
      }
    }
  }

  private var camera: Binding<Camera?> {
    Binding(get: { isOpen ? Camera() : nil }, set: { isOpen = $0 != nil })
  }

  private func ask() {
    guard let code = found else { return }
    found = nil
    Task { await stage.perform(.sign(.device(code)), card: nil) }
  }

  /// The words for this one route. Its refusals are about the new Mac and never about this device.
  static func problem(_ error: any Error) -> String {
    guard let body = (error as? DaemonError)?.body else { return Words.problem(error) }
    if case .string("too_many")? = body.details?["reason"] {
      return "Three Macs help already. Remove one of them first."
    }
    return switch body.code {
    case .approvalExpired,
      .conflict where body.details?["reason"] == nil:
      "That code no longer counts. Show a new one on the Mac and scan it."
    case .conflict:
      "Your bot’s computer has no way to call the new Mac. Open Xinu Host there and look at its connection."
    case .deviceRevoked: "That Mac was removed before. Show a new code on it and scan that."
    case .policyBlocked: "Xinu Host refused that Mac. Nothing was changed."
    default: Words.problem(error)
    }
  }
}

/// The camera for the code of a Mac. Anything else that it reads is no code, and the page says so.
struct OfferCamera: View {
  let scanner: CodeScanner
  var takesHelpers = false
  let found: (OfferCode) -> Void
  let close: () -> Void
  @State private var isRefused = false
  @State private var isOther = false
  /// As the menu of Xinu Host has it.
  private static let helping = "Help another Mac’s bots"

  var body: some View {
    Group { if isRefused { Color.clear } else { hint } }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .safeAreaBar(edge: .top, spacing: 0) {
        HeaderBar(isOverPicture: true) {
          RoundButton("Cancel", "xmark", id: "add_mac.cancel", action: close)
        }
        .environment(\.colorScheme, .dark)
      }
      .background {
        CodeCamera(scanner: scanner, isRefused: $isRefused, found: read).ignoresSafeArea()
          .accessibilityElement(children: .contain).accessibilityIdentifier("add_mac.scan")
      }
      .preferredColorScheme(.dark)
  }

  private func read(_ text: String) {
    guard let code = OfferCode(scanned: text) else {
      isOther = true
      return
    }
    found(code)
  }

  private var hint: some View {
    CameraHint(
      title: isOther ? "That is not the code of a Mac" : "Point at the code on the new Mac",
      line: isOther
        ? "Open Xinu Bot on the Mac that you want to add"
        : takesHelpers
          ? "Xinu Bot › Pair with your bots, or Xinu Host › \(Self.helping)"
          : "Xinu Bot › Pair with your bots"
    )
    .accessibilityIdentifier(isOther ? "add_mac.other" : "add_mac.hint")
  }
}
