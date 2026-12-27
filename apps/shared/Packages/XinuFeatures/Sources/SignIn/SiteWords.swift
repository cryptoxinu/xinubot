import Foundation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the app itself says of a sign-in at a site. What came of one is said by the Mac.
enum SiteWords {
  static let opening = "One moment. Your Mac gets the page ready."
  static let sending = "One moment. Your Mac gets it for this page alone."
  static let asking = "Your Mac typed it into the page and waits for the site."
  static let code = "The site wants a code. Type it here."
  static let over = "0:00 left"
  static let isNew = "You have not signed in on this page before. Look closely at its name."
  static let elsewhere =
    "The page is on another site than your bot asked for. Nothing went into it."
  static let otherFields = "This page asks for something else. Sign in on the page itself."
  static let timeOver = "The time ran out. Nothing went into the page."
  static let codeTimeOver = "The time for the code ran out."
  static let cut = "The connection was cut. Nothing went into the page."
  static let codeCut = "The code did not arrive. Type it once more."
  static let codeAgain = "The site asks for a code again. The last one may have been wrong."
  static let unknown =
    "Your Mac does not answer, so nobody knows yet whether the site signed you in."
  static let notSigned =
    "Your Mac waits for your yes. Nothing is in the page yet."
  static let notKept = "It was not kept. Next time you type it again."
  static let same = "Is this the same account as before?"
  static let sameLine =
    "The site shows no name. For another account, what you had allowed your bots there ends."

  // In Connections
  static let nobody = "Nobody is signed in here yet."
  static let signedIn = "You are signed in here."
  static let noAddress = "Type the address of the site, such as shop.example."
  static let saidByTheMac: Set<String> = ["no_chat", "paused"]
  static func connection(_ reason: String, _ site: String) -> String? {
    reason == "key_rejected" ? "\(site) did not take the last password. Sign in to carry on." : nil
  }

  /// The four reasons that come without a next step, and what helps after each.
  static func alone(_ reason: String) -> (words: String, offer: SiteSignInFlow.Offer)? {
    switch reason {
    case "under_way": ("Another sign-in to this site is under way.", .again)
    case "told_once": (cut, .again)
    case "no_code": ("The site waits for no code any more. Look at the page.", .page)
    case "sent": ("It was sent already. Look at the page.", .page)
    default: nil
    }
  }

  /// The sentence under the name on the card.
  static func card(_ reason: String) -> String {
    switch reason {
    case "expired", "revoked": "Your bot was signed out here."
    case "key_rejected": "The site did not take the last password."
    default: "Your bot needs you to sign in here."
    }
  }
}
