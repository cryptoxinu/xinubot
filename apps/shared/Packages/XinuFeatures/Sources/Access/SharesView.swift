import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// Shared folders and permissions to act without asking. Changes need a signature. Taking back access takes one tap.
struct SharesView: View {
  let bot: Slug?
  let access: AccessModel
  let bots: [BotFace]
  let now: Date
  /// The card that offers to sign those again that end soon, all with one signature.
  var renewal: CardRecord?
  /// Only these permissions, and no folders. Nil: everything.
  var only: ((Rules.Grant) -> Bool)?
  let stage: Stage
  let go: (Place) -> Void
  let act: (@escaping @MainActor () async throws -> SigningRequest?) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if bot == nil, only == nil { folders }
      let grants = access.grants(of: bot).filter { only?($0) ?? true }
      let groups = Dictionary(grouping: grants.compactMap { Permission($0, now: now) }, by: \.group)
      if let active = groups[.active] {
        GroupLabel("Automatic actions")
        ForEach(active) { allowed($0) }
      }
      if let expiring = groups[.expiring] {
        GroupLabel("Expiring within a week")
        ForEach(expiring) { allowed($0) }
      }
      if let inactive = groups[.inactive] {
        GroupLabel("Inactive permissions")
        ForEach(inactive) { allowed($0) }
      }
      if let renewal, groups[.expiring] != nil || groups[.inactive] != nil {
        Pill("Review renewals", .pale, id: "access.renew") {
          Task { await stage.perform(.sign(.renewal(renewal)), card: renewal) }
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.s)
      }
      if bot == nil, only == nil { apart }
    }
    .padding(.top, Space.m)
  }

  /// Those of a talk that is private to another device, or of a kind that nobody here knows. They can still be ended.
  @ViewBuilder private var apart: some View {
    let hidden = access.hiddenGrants
    if !hidden.isEmpty {
      GroupLabel("Not shown on this device")
      ForEach(hidden) { grant in
        row(
          Text("A permission"), Text("Another of your devices may say what it allows."),
          id: "access.grant.\(grant.id)"
        ) {
          EmptyView()
        } end: {
          Pill("End permission", .pale, id: "access.grant.\(grant.id).end") {
            act { try await access.end(grant) }
          }
        }
      }
    }
  }

  // MARK: Folders

  private var folders: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Folders of your Mac")
      if access.folders.isEmpty {
        Text("Your bots see none of them.").font(Letters.second).foregroundStyle(Tint.text2)
          .padding(.horizontal, Space.page)
      }
      ForEach(access.folders) { folder in
        row(
          Text(MarkedText.attributed(folder.label)), Text(MarkedText.attributed(folder.path)),
          id: "access.folder.\(folder.id)"
        ) {
          Sentence {
            Text("In \(Words.space(folder.space)), bots may")
            InlinePill(
              folder.mayWrite ? "read and change" : "only read",
              id: "access.folder.\(folder.id).may"
            ) {
              Button(folder.mayWrite ? "only read" : "read and change") {
                act { try await access.change(folder, mayWrite: !folder.mayWrite) }
              }
            }
          }
        } end: {
          Pill("Stop sharing", .pale, id: "access.folder.\(folder.id).close") {
            act { try await access.close(folder) }
          }
          .accessibilityLabel(Text("Stop sharing \(MarkedText.legible(folder.label))"))
        }
      }
      WordButton("Share a folder", .ink, id: "access.share") { go(.folder) }
        .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    }
  }

  // MARK: Permissions

  private func allowed(_ permission: Permission) -> some View {
    let grant = permission.grant
    let body = permission.body
    let name = Self.name(of: body.bot, in: bots)
    let action = GrantWords.what(body)
    let who = "\(name), \(place(grant, body.subject))"
    let revoke = permission.group == .inactive ? "End permission" : "Take back permission"
    return row(
      Text(address: MarkedText.attributed(action)), Text(address: MarkedText.attributed(who)),
      status: permission.status, id: "access.grant.\(grant.id)"
    ) {
      if permission.group != .inactive {
        Text(verbatim: Self.conditions(body)).fixedSize(horizontal: false, vertical: true)
        if Self.canChange(body) {
          InlinePill("Outside text and privacy", id: "access.grant.\(grant.id).covers") {
            Button(
              body.coversTainted
                ? "Ask after reading outside text" : "Allow after reading outside text"
            ) { act { try await access.change(body, tainted: !body.coversTainted) } }
            Button(
              body.coversDisclosure
                ? "Ask before sharing private information" : "Allow sharing private information"
            ) { act { try await access.change(body, disclosure: !body.coversDisclosure) } }
          }
          .frame(minHeight: Size.touch)
        }
      }
    } end: {
      if let now = grant.folder?.now {
        WordButton("Review and sign", .ink, id: "access.grant.\(grant.id).again") {
          act { try await access.change(body, folder: now) }
        }
        .accessibilityLabel(
          Text(verbatim: MarkedText.legible("Review and sign. \(action). \(who)"))
        )
        .padding(.trailing, Space.xs)
      }
      Pill(.pale, id: "access.grant.\(grant.id).end") {
        act { try await access.end(grant) }
      } words: {
        Text(verbatim: revoke)
      }
      .accessibilityLabel(Text(verbatim: MarkedText.legible("\(revoke). \(action). \(who)")))
    }
  }

  /// Of a bot that is gone only the short name is left. It is written as a name all the same.
  static func name(of bot: Slug, in bots: [BotFace]) -> String {
    bots.first { $0.slug == bot }?.name ?? Words.space(bot)
  }

  /// The Mac can have sent the list just before a permission expired.
  struct Permission: Identifiable {
    enum Group: Hashable { case active, expiring, inactive }
    let grant: Rules.Grant
    let body: GrantBody
    let group: Group
    let status: String
    var id: String { grant.id }

    init?(_ grant: Rules.Grant, now: Date) {
      guard let body = grant.body else { return nil }
      self.grant = grant
      self.body = body
      let end = Date(millis: body.notAfter)
      if end <= now {
        group = .inactive
        status = "Expired \(Words.at(end, now: now))"
      } else if let most = body.maxUses, let used = grant.uses, used >= most {
        group = .inactive
        status = "No uses left"
      } else if !grant.counts || grant.state == "suspended" {
        group = .inactive
        if let folder = grant.folder {
          status =
            folder.now == nil
            ? "Folder access changed. Share it again, then sign to restart this permission."
            : "Off since you shared this folder again. You can sign again to restore this permission or end it for good."
        } else {
          status = grant.state == "suspended" ? "Paused until you sign again" : "Stopped"
        }
      } else {
        group = end <= now.addingTimeInterval(7 * 86_400) ? .expiring : .active
        let until = "Allowed until \(Words.moment(end, now: now))"
        if let most = body.maxUses, let used = grant.uses {
          let left = most - max(0, used)
          status = "\(until) · \(left) \(left == 1 ? "use" : "uses") left"
        } else if let most = body.maxUses {
          status = "\(until) · \(most) \(most == 1 ? "use" : "uses") in total"
        } else {
          status = until
        }
      }
    }
  }

  /// A folder has a name that the owner knows. Its id says nothing to them.
  private func place(_ grant: Rules.Grant, _ subject: Subject) -> String {
    if let folder = grant.folder { return "in the folder “\(folder.label)”" }
    if case .folder(let part) = subject,
      let folder = access.folders.first(where: { $0.folderId == part.folderId })
    {
      return "in the folder “\(folder.label)”"
    }
    return GrantWords.subject(subject)
  }

  /// Only a term of a sheet can be drawn anew, and one with a number of uses keeps what is left of them.
  private static func canChange(_ body: GrantBody) -> Bool {
    body.mandateId != nil && body.maxUses == nil
  }

  static func conditions(_ body: GrantBody) -> String {
    var lines: [String] = []
    if body.tool == "calendar", body.operation == "create" {
      let covers = body.covers ?? []
      if !covers.contains(.sharedCalendar) {
        lines.append("The calendar must be visible only to you.")
      }
      if !covers.contains(.invitation) { lines.append("The event must have no guests.") }
    }
    if let most = body.perDay { lines.append("Up to \(most) a day.") }
    switch (body.coversTainted, body.coversDisclosure) {
    case (false, false):
      lines.append(
        "Only if the bot hasn’t read outside text, such as email or a web page, and won’t share private information."
      )
    case (true, false):
      lines.append(
        "Allowed even after reading outside text if the bot won’t share private information.")
    case (false, true):
      lines.append("The bot may share private information if it hasn’t read outside text.")
    case (true, true):
      lines.append("The bot may share private information even after reading outside text.")
    }
    return lines.joined(separator: " ")
  }

  private func row(
    _ title: Text, _ line: Text, status: String? = nil, id: String,
    @ViewBuilder says: () -> some View,
    @ViewBuilder end: () -> some View
  ) -> some View {
    let (says, end) = (says(), end())
    return VStack(alignment: .leading, spacing: Space.xs) {
      VStack(alignment: .leading, spacing: Space.xs) {
        title.exactly().font(Letters.message.medium).foregroundStyle(Tint.ink)
        line.exactly().font(Letters.second).foregroundStyle(Tint.text2)
        if let status {
          Text(verbatim: status).font(Letters.second.medium).foregroundStyle(Tint.ink)
        }
      }
      .accessibilityElement(children: .combine)
      says.font(Letters.second).foregroundStyle(Tint.ink)
      ActRow { end }.frame(minHeight: Size.touch).padding(.top, Space.xs)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.top, Space.s).padding(.bottom, Space.l)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(id)
  }
}
