#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSync

  /// What the invented bots know about their invented owner.
  enum DemoMemory {
    static func facts(now: Date) -> [FakeFact] {
      let ago = { (days: Double) in (now - days * 24 * 60 * 60).millis }
      var dentist = FakeFact(
        "fct_dentist", "promised", "send the X-ray to the dentist", since: ago(0.01))
      dentist.kind = "promise"
      dentist.due = LocalDay.words(now + 3 * 24 * 60 * 60)
      var nuts = FakeFact("fct_nuts", "allergic to", "walnuts", since: ago(1))
      nuts.sensitive = true
      nuts.reason = "You said so when Pantry planned the dinner."
      var seat = FakeFact("fct_seat", "prefers", "an aisle seat on the train", since: ago(35))
      (seat.kind, seat.knownTo) = ("preference", ["atlas"])
      var mara = FakeFact("fct_mara", "works at", "a guest house by the lake", since: ago(36))
      (mara.subject, mara.origin, mara.unsure) = ("Mara Lind", .untrusted, true)
      var home = FakeFact("fct_home", "lives in", "Alder Street", since: ago(400))
      (home.closed, home.until) = (true, ago(60))
      var gym = FakeFact(
        "fct_gym", "said", "Never plan anything on Thursday evenings.", since: ago(37))
      gym.scope = "owner"
      let paper = FakeFact(
        "fct_paper", "invoices go to", "accounts@studio.example", since: ago(2), in: "work")
      return [dentist, nuts, paper, seat, mara, gym, home]
    }

    private enum LocalDay {
      static func words(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
      }
    }
  }
#endif
