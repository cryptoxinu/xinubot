#if DEBUG
  import XinuProtocol

  extension AlarmsAnswer {
    /// Real alarms on one of two phones of nobody, as the Mac says them.
    public static func demo(at now: Millis) -> AlarmsAnswer {
      let minute: Millis = 60_000
      return AlarmsAnswer(
        on: true, phone: "dev_red",
        phones: [
          AlarmPhone(id: "dev_red", name: "Red phone", can: .allowed),
          AlarmPhone(id: "dev_old", name: "Old phone", can: .unasked),
        ],
        kinds: ["flights"],
        alarms: [
          AlarmView(
            firingId: "rem:poppy/r-train:1", bot: "poppy", slug: "r-train",
            text: "Leave for the train", at: now + 95 * minute, state: .set,
            line: "It is set as an alarm on “Red phone”.", mayRing: []),
          AlarmView(
            firingId: "rem:poppy/r-oven:1", bot: "poppy", slug: "r-oven",
            text: "Take the bread out of the oven", at: now + 26 * 60 * minute, state: .asked,
            line: "“Red phone” was asked to set it as an alarm. Until then it comes as a usual "
              + "reminder.", mayRing: []),
        ])
    }
  }
#endif
