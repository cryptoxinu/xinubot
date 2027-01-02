#if DEBUG
  import XinuProtocol

  /// The trackers behind the invented cards.
  extension Samples {
    /// Behind the card "Deals". Its first two rows are those of the card.
    public static let deals = tracker(
      "pipeline", writers: ["poppy"], key: ["firm"],
      fields: [
        TrackerField(name: "firm", type: .text),
        TrackerField(
          name: "stage", type: .select, options: ["Lead", "Contacted", "Meeting", "Passed"]),
        TrackerField(name: "amount", type: .money),
        TrackerField(name: "next_step", type: .text),
        TrackerField(name: "next_step_due", type: .date),
      ],
      rows: [
        row(
          records[0], rev: 2,
          [
            "firm": .string("Alder Partners"), "stage": .string("Meeting"),
            "amount": euros(25_000_000), "next_step": .string("Send it"),
            "next_step_due": .string("2027-03-12"),
          ]),
        row(
          records[1], rev: 2,
          [
            "firm": .string("Lantern Fund"), "stage": .string("Lead"),
            "amount": euros(10_000_000),
          ], .untrusted),
        row(
          "rec_01JZ0000000000000000000003",
          [
            "firm": .string("Old Mill"), "stage": .string("Lead"), "amount": euros(4_250_000),
            "next_step_due": .string("2027-02-26"),
          ], .imported),
      ])

    /// A journey over an ocean, with a night that has no bed.
    public static let journey: TrackerPage = {
      let (york, lisbon) = ("America/New_York", "Europe/Lisbon")
      func part(
        _ number: Int, _ kind: String, _ provider: String, _ service: String,
        _ start: JSONValue, _ end: JSONValue, _ from: String, _ to: String,
        _ origin: Origin = .agent
      ) -> TrackerRow {
        row(
          "rec_01JZ000000000000000000001\(number)",
          [
            "trip": .string("Lisbon in May"), "kind": .string(kind), "provider": .string(provider),
            "service": .string(service), "start": start, "end": end,
            "start_place": .string(from), "end_place": .string(to), "status": .string("booked"),
          ], origin)
      }
      var page = tracker(
        "trips", writers: ["atlas"], key: ["trip", "provider", "service"],
        fields: ["trip", "kind", "provider", "service"].map { TrackerField(name: $0, type: .text) }
          + ["start", "end"].map { TrackerField(name: $0, type: .datetime) }
          + ["start_place", "end_place"].map { TrackerField(name: $0, type: .text) }
          + [
            TrackerField(
              name: "status", type: .select, options: ["booked", "changed", "cancelled"])
          ],
        rows: [
          part(
            1, "flight", "Example Air", "EX 412", at("2027-05-03T21:30", york),
            at("2027-05-04T09:30", lisbon), "New York", "Lisbon"),
          part(
            2, "hotel", "Pension Alder", "Room to the garden", at("2027-05-04T15:00", lisbon),
            at("2027-05-06T11:00", lisbon), "Lisbon", "Lisbon", .untrusted),
          part(
            3, "flight", "Example Air", "EX 415", at("2027-05-07T12:00", lisbon),
            at("2027-05-07T15:10", york), "Lisbon", "New York"),
        ])
      page.gaps = [
        TripGaps(
          trip: "Lisbon in May",
          gaps: [TripGap(date: "6 May", problem: "No room for the night in Lisbon")])
      ]
      return page
    }()

    /// The same journey as a card. Its times name their places, so it leads to the whole trip.
    public static let placedTrip: CardRecord.Body = {
      func text(_ row: TrackerRow, _ field: String) -> String {
        if case .string(let text)? = row.data[field] { text } else { "" }
      }
      var card = TripCard(
        trip: "Lisbon in May",
        segments: journey.rows.map { row in
          TripSegment(
            recordId: row.id, kind: text(row, "kind") == "hotel" ? .hotel : .flight,
            provider: text(row, "provider"), reference: "", service: text(row, "service"),
            start: row.data["start"] ?? .null, end: row.data["end"] ?? .null,
            startPlace: text(row, "start_place"), endPlace: text(row, "end_place"),
            status: .booked)
        }, gaps: journey.gaps?.first?.gaps ?? [])
      card.space = "personal"
      return .trip(card)
    }()

    private static func tracker(
      _ slug: Slug, writers: [Slug], key: [String], fields: [TrackerField], rows: [TrackerRow]
    ) -> TrackerPage {
      TrackerPage(
        space: "personal", slug: slug, fields: fields, key: key, protected: [], ownerOnly: [],
        writers: writers, private: false, views: [], columns: fields.map(\.name), rows: rows,
        total: rows.count)
    }

    private static func row(
      _ id: RecordId, rev: Int = 1, _ data: JSONObject, _ origin: Origin = .owner
    ) -> TrackerRow {
      TrackerRow(id: id, rev: rev, data: data, shown: [:], origin: origin, updatedAt: 1)
    }

    private static func euros(_ minor: Int64) -> JSONValue {
      .object(["minor": .integer(minor), "currency": .string("EUR")])
    }

    private static func at(_ time: String, _ zone: String) -> JSONValue {
      .object(["local": .string(time), "timeZone": .string(zone)])
    }
  }
#endif
