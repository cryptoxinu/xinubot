import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// After a restore the Mac may not know the newest posts. So nothing goes out on X until the owner has looked at them
/// once and said that they are right (rule 5 of L44).
enum XLookSurface: Surface {
  nonisolated static let id = "x_look"

  static func open(_ account: String) -> ActionEffect { .open(surface: id, ["account": account]) }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let account = parameters["account"] {
      XLookPage(model: XLookModel(account: account, stage: context.stage)).id(account)
    }
  }
}

@MainActor @Observable
final class XLookModel {
  @ObservationIgnored let stage: Stage
  private let account: String
  private var handle: String?
  var accountName: String { handle ?? MarkedText.legible(account) }
  private(set) var seen: XLookedAnswer?
  private(set) var problem: String?
  private(set) var isBusy = false
  /// The drafts of which the owner says that they stand on X already.
  private(set) var there: Set<DraftId> = []

  init(account: String, stage: Stage) { (self.account, self.stage) = (account, stage) }

  /// Even a failed read may cost money. Only the first live link starts one by itself.
  func load() async {
    guard seen == nil, problem == nil, stage.host.link.isLive else { return }
    await ask(nil)
  }

  func refresh() async {
    guard seen == nil, problem != nil, !isBusy, stage.host.link.isLive else { return }
    problem = nil
    await ask(nil)
  }

  func mark(_ draft: DraftId) {
    guard !isBusy, let seen, !seen.looked, seen.drafts.contains(where: { $0.draftId == draft })
    else { return }
    if there.remove(draft) == nil { there.insert(draft) }
  }

  /// Confirm the account and restore epoch that the owner saw, even when no drafts were marked.
  func areRight() async {
    guard let seen, !seen.looked, !isBusy, stage.host.link.isLive else { return }
    guard let reviewId = seen.reviewId, !reviewId.isEmpty else {
      problem =
        "Update Xinu Bot on your Mac before confirming this account. Then reopen the review."
      return
    }
    let marked = seen.drafts.filter { there.contains($0.draftId) }
    let revs = marked.compactMap(\.rev)
    guard marked.count == there.count, revs.count == marked.count else {
      problem = "Update Xinu Bot on your Mac before marking drafts as posted."
      return
    }
    var right: JSONObject = [
      "epoch": .integer(Int64(seen.epoch)), "there": .array(marked.map { .string($0.draftId) }),
      "reviewId": .string(reviewId),
    ]
    if !marked.isEmpty { right["revs"] = .array(revs.map { .integer(Int64($0)) }) }
    await ask(right)
    if self.seen?.looked == true { stage.surface = nil }
  }

  func openX() async {
    guard let url = seen.flatMap({ URL(string: $0.url) }) else { return }
    _ = await stage.host.browse(url)
  }

  private func ask(_ right: JSONObject?) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      let said = try await stage.host.now(
        Mutation(
          kind: .other, route: "POST /accounts/\(account)/x-looked",
          body: right.map { ["right": .object($0)] } ?? [:]))
      let answer = try? JSONDecoder().decode(
        XLookedAnswer.self, from: JSONEncoder().encode(said))
      guard let answer else { throw DaemonError.unreadable }
      if right != nil {
        guard answer.looked, answer.epoch == seen?.epoch, answer.reviewId == seen?.reviewId else {
          throw DaemonError.unreadable
        }
      }
      // A bare X home page names nobody. The route still identifies the exact account.
      let profile = answer.url.wholeMatch(of: #/https://x\.com/([A-Za-z0-9_]{1,30})/#)
      handle = profile.map { "@\($0.1)" }
      (seen, problem) = (answer, nil)
      return
    } catch is CancellationError {
      problem = "The review was interrupted. Check the latest posts and drafts."
    } catch DaemonError.refused(let body) where body.code == .conflict {
      problem = "The review changed. Check the account and latest drafts before confirming."
    } catch DaemonError.refused(let body) where body.code == .staleEpoch {
      problem = "Your Mac was restored again. Check the latest posts and drafts."
    } catch {
      problem = Words.problem(error)
    }
    (seen, there, handle) = (nil, [], nil)
  }
}

struct XLookPage: View {
  @State private var model: XLookModel

  init(model: XLookModel) { _model = State(initialValue: model) }

  var body: some View {
    SidePage("Your newest posts", id: "x_look", isSheet: true) {
      XLookContent(model: model).padding(.horizontal, Space.page).padding(.top, Space.m)
    }
    .task(id: model.stage.host.link.isLive) { await model.load() }
  }
}

/// What the page says, without its header, as the tests draw it.
struct XLookContent: View {
  let model: XLookModel

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      Text(exactly: "X account \(model.accountName)")
        .font(Letters.message.medium).fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("x_look.account")
      if let problem = model.problem { Banner(Text(verbatim: problem)) }
      if let seen = model.seen {
        if seen.looked {
          Text("You’ve already reviewed this account.").font(Letters.second)
        } else {
          look(seen)
        }
      } else if model.problem != nil {
        Text("X may charge for reading posts again.")
          .font(Letters.second).fixedSize(horizontal: false, vertical: true)
        Pill("Refresh posts and drafts", size: .large, id: "x_look.refresh") {
          Task { await model.refresh() }
        }
        .accessibilityHint("X may charge for reading posts again.")
        .disabled(model.isBusy || !model.stage.host.link.isLive)
      } else {
        ComingRows("Reading your newest posts")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func look(_ seen: XLookedAnswer) -> some View {
    Text(
      "Posting is paused after a restore. Check your recent posts so your bots don’t repeat them."
    )
    .font(Letters.second).foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
    Text("Recent posts on X").font(Letters.message.medium).accessibilityAddTraits(.isHeader)
    if let posts = seen.posts {
      if posts.isEmpty { Text("There is no post on this account.").font(Letters.message) }
      ForEach(posts, id: \.postId) { row($0) }
    } else {
      Text(verbatim: seen.why ?? "Open X and look at your newest posts there.").font(
        Letters.message
      )
      .fixedSize(horizontal: false, vertical: true)
    }
    QuietAction(to: Text("Open X"), id: "x_look.open") { Task { await model.openX() } }
    if !seen.drafts.isEmpty {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text("Drafts to check").font(Letters.message.medium).accessibilityAddTraits(.isHeader)
        Text("Mark each draft that’s already on X so it won’t be posted again.").font(Letters.small)
          .foregroundStyle(Tint.text2)
        ForEach(Array(seen.drafts.enumerated()), id: \.element.draftId) { index, draft in
          let title = Text(MarkedText.attributed(draft.text)).exactly()
          let line = Text(verbatim: details(draft, number: index + 1))
          AnswerRow(
            title, line: line,
            isPicked: model.there.contains(draft.draftId), id: "x_look.draft.\(draft.draftId)"
          ) { model.mark(draft.draftId) }
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityLabel(Text("\(title). \(line)"))
          .disabled(model.isBusy)
        }
        Text("\(model.there.count) of \(seen.drafts.count) marked as posted")
          .font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
    Text("This lifts the restore pause for this account only. It doesn’t publish a draft.")
      .font(Letters.second).fixedSize(horizontal: false, vertical: true)
    Pill("Confirm review", size: .large, id: "x_look.right") {
      Task { await model.areRight() }
    }
    .disabled(model.isBusy || !model.stage.host.link.isLive)
  }

  private func details(_ draft: XOpenDraft, number: Int) -> String {
    var parts = [destination(draft), "Draft \(number)"]
    if let rev = draft.rev { parts.append("Revision \(rev)") }
    parts.append(Date(millis: draft.at).formatted(date: .abbreviated, time: .standard))
    return parts.joined(separator: " · ")
  }

  private func destination(_ draft: XOpenDraft) -> String {
    if let id = draft.edits, id.wholeMatch(of: #/[0-9]{1,20}/#) != nil {
      return "Edit of post \(id)"
    }
    if let reply = draft.replyTo, reply.postId.wholeMatch(of: #/[0-9]{1,20}/#) != nil {
      if reply.author.wholeMatch(of: #/[A-Za-z0-9_]{1,30}/#) != nil {
        return "Reply to @\(reply.author) on post \(reply.postId)"
      }
      return "Reply to post \(reply.postId)"
    }
    return draft.newPost == true ? "New post" : "Destination unavailable"
  }

  private func row(_ post: XNewestPost) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(MarkedText.attributed(post.text)).font(Letters.message).exactly()
      if let id = post.replyToPostId, id.wholeMatch(of: #/[0-9]{1,20}/#) != nil {
        Text(verbatim: "Reply to post \(id)").font(Letters.small).foregroundStyle(Tint.text2)
      }
      if let at = post.at {
        Text(verbatim: Words.moment(Date(millis: at), now: Date())).font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine).accessibilityIdentifier("x_look.post.\(post.postId)")
  }
}
