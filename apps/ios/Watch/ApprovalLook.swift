import SwiftUI
import UserNotifications
import WatchKit

/// The notice of an approval on the wrist. It says no more than on the locked iPhone, and where the answer is given.
final class ApprovalLook: WKUserNotificationHostingController<ApprovalNotice> {
  private var said: (title: String, body: String) = ("", "")

  override var body: ApprovalNotice { ApprovalNotice(title: said.title, words: said.body) }

  override func didReceive(_ notification: UNNotification) {
    let content = notification.request.content
    said = (content.title, content.body)
  }
}

struct ApprovalNotice: View {
  let title: String
  let words: String

  var body: some View {
    VStack(alignment: .leading, spacing: WristSize.notice) {
      Text(title).font(.headline)
      Text(words).font(.body)
      Label("Answer this on your iPhone", systemImage: "iphone").font(.footnote)
        .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
