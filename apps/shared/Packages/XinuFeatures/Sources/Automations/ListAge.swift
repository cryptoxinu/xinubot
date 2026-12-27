import Foundation
import Look
import SwiftUI
import XinuCards
import XinuSync

/// When the Mac was asked for what stands on a page. A copy is what it said then, and not what it says now.
struct ListAge: Equatable {
  var readAt: Date?
  var isCopy = true

  /// Why nothing can be done here now, and from when it is. Nil: it is what the Mac says.
  func words(isLive: Bool, lastSeen: String?, problem: String?, now: Date) -> String? {
    guard !isLive || isCopy else { return nil }
    let from = readAt.map { "This is from \(Words.moment($0, now: now))." }
    let why =
      if !isLive {
        "Your Mac can’t be reached, so nothing can be changed here now."
      } else {
        problem ?? "Your Mac is asked for the newest."
      }
    return [why, isLive ? nil : lastSeen.map { "\($0)." }, from].compactMap(\.self)
      .joined(separator: " ")
  }
}

/// Why the controls of a page rest, and how old it is. What stands on the page can still be read.
struct OutOfReach: View {
  let host: any StageHost
  let age: ListAge
  let problem: String?
  let now: Date

  var body: some View {
    if let words = age.words(
      isLive: host.link.isLive, lastSeen: (host as? Workspace)?.lastSeen, problem: problem, now: now
    ) {
      Text(address: words)
        .font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.page).padding(.vertical, Space.s)
        .accessibilityIdentifier("out_of_reach")
    }
  }
}
