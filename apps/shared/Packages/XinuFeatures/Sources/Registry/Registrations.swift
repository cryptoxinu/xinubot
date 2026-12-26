import XinuCards
import XinuReminders

/// Every card, part and screen of both apps, one line each. A lane adds its line here and changes nothing else.
@MainActor
public let registrations: [Registration] = [
  .card(TextModule.self),
  .card(QuestionModule.self),
  .card(DraftModule.self),
  .card(ApprovalModule.self),
  .card(FileModule.self),
  .card(ProgressModule.self),
  .card(TableModule.self),
  .card(TripModule.self),
  .card(ViewModule.self),
  .card(ChallengeModule.self),
  .card(SignInModule.self),
  .card(ProposalModule.self),
  .card(GrantRenewalModule.self),
  .card(NoticeModule.self),
  .card(PickerModule.self),
  .surface(PurgeSurface.self),
  .card(HouseModule.self),
  .card(MandateModule.self),
  .card(ReminderModule.self),
  .surface(MandatesSurface.self),
  .surface(ReminderSurface.self),
  .notices(ApprovalNotices.self),
  .notices(ReminderNotices.self),
  .wake(HeldReminders.self),
  .surface(UpdateSurface.self),
  .part(SignInPart.self),
  .part(ConnectorPart.self),
  .surface(ConnectionsSurface.self),
  .surface(CanDoSurface.self),
  .surface(PickerSurface.self),
  .surface(SignInsSurface.self),
  .surface(PutBackSurface.self),
]
