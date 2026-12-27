import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The folders that bots may use, and what they may always do. Each is changed with one signature and taken back with
/// one tap.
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
      let late = grants.filter { Self.isLate($0, now: now) }
      let good = grants.filter { !Self.isLate($0, now: now) }
      if !good.isEmpty {
        GroupLabel("Always allowed")
        ForEach(good) { grant in
          if let body = grant.body { allowed(grant, body) }
        }
      }
      if !late.isEmpty {
        GroupLabel("Ended, or ending soon")
        if let renewal {
          Pill("Renew them", .pale, id: "access.renew") {
            Task { await stage.perform(.sign(.renewal(renewal)), card: renewal) }
          }
          .padding(.horizontal, Space.page).padding(.vertical, Space.s)
        }
        ForEach(late) { grant in
          if let body = grant.body { allowed(grant, body) }
        }
      }
      if bot == nil, only == nil { apart }
    }
    .padding(.top, Space.m)
  }

  /// One that stopped, or that ends within the week in which the Mac offers it again.
  static func isLate(_ grant: Rules.Grant, now: Date) -> Bool {
    guard grant.counts, let body = grant.body else { return true }
    return Date(millis: body.notAfter) < now.addingTimeInterval(7 * 24 * 60 * 60)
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
          WordButton("End it", id: "access.grant.\(grant.id).end") {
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
          Text("In \(Words.space(folder.space)), bots may")
          InlinePill(
            folder.mayWrite ? "read and change" : "only read", id: "access.folder.\(folder.id).may"
          ) {
            Button(folder.mayWrite ? "only read" : "read and change") {
              act { try await access.change(folder, mayWrite: !folder.mayWrite) }
            }
          }
        } end: {
          WordButton("Take back", id: "access.folder.\(folder.id).close") {
            act { try await access.close(folder) }
          }
        }
      }
      WordButton("Share a folder", .ink, id: "access.share") { go(.folder) }
        .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    }
  }

  // MARK: Permissions

  private func allowed(_ grant: Rules.Grant, _ body: GrantBody) -> some View {
    let name = Self.name(of: body.bot, in: bots)
    return row(
      Text(address: MarkedText.attributed(GrantWords.what(body))),
      Text(
        address: MarkedText.attributed(
          "\(name), \(place(grant, body.subject)). \(Self.end(grant, body, now: now))")),
      id: "access.grant.\(grant.id)"
    ) {
      if grant.counts {
        Text("Without asking")
        if !Self.canChange(body) {
          Text(verbatim: Self.covers(body))
        } else {
          InlinePill(Self.covers(body), id: "access.grant.\(grant.id).covers") {
            Button(
              body.coversTainted ? "Ask after text from outside" : "Also after text from outside"
            ) { act { try await access.change(body, tainted: !body.coversTainted) } }
            Button(
              body.coversDisclosure
                ? "Ask with private information" : "Also with private information"
            ) { act { try await access.change(body, disclosure: !body.coversDisclosure) } }
          }
        }
      } else {
        Text(Self.why(grant)).foregroundStyle(Tint.text2)
      }
    } end: {
      if let now = grant.folder?.now {
        WordButton("Turn it on again", id: "access.grant.\(grant.id).again") {
          act { try await access.change(body, folder: now) }
        }
      }
      WordButton(grant.counts ? "Take back" : "Remove", id: "access.grant.\(grant.id).end") {
        act { try await access.end(grant) }
      }
    }
  }

  /// Of a bot that is gone only the short name is left. It is written as a name all the same.
  static func name(of bot: Slug, in bots: [BotFace]) -> String {
    bots.first { $0.slug == bot }?.name ?? Words.space(bot)
  }

  /// "Until 12 Mar, 9:12", and how often it can still be used where that was limited.
  static func end(_ grant: Rules.Grant, _ body: GrantBody, now: Date) -> String {
    let until = "Until \(Words.moment(Date(millis: body.notAfter), now: now))"
    guard let most = body.maxUses else { return until }
    let left = max(0, most - (grant.uses ?? 0))
    return "\(until), \(left == 1 ? "once" : "\(left) times") more at most"
  }

  static func why(_ grant: Rules.Grant) -> String {
    if grant.state == "suspended" { return "This waits for a new signature. Until then it asks." }
    return whyEnded(grant)
  }

  private static func whyEnded(_ grant: Rules.Grant) -> String {
    switch grant.folder {
    case nil: "This has ended. It asks first."
    case let folder? where folder.now != nil:
      "You shared this folder again since, so this stopped. It asks first."
    case _?:
      "This folder is not shared as it was, so this stopped. Share it again, then turn this on here."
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

  private static func covers(_ body: GrantBody) -> String {
    switch (body.coversTainted, body.coversDisclosure) {
    case (false, false): "in plain cases"
    case (true, false): "also after text from outside"
    case (false, true): "also with private information"
    case (true, true): "in every case"
    }
  }

  private func row(
    _ title: Text, _ line: Text, id: String, @ViewBuilder says: () -> some View,
    @ViewBuilder end: () -> some View
  ) -> some View {
    let (says, end) = (says(), end())
    return VStack(alignment: .leading, spacing: Space.xs) {
      title.exactly().font(Letters.message.medium).foregroundStyle(Tint.ink)
      line.exactly().font(Letters.second).foregroundStyle(Tint.text2)
      Sentence { says }.font(Letters.second).foregroundStyle(Tint.ink)
      ActRow { end }.padding(.top, Space.xs)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(id)
  }
}
