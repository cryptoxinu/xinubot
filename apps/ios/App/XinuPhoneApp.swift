import SwiftUI
import XinuCards
import XinuFeatures
import XinuLink
import XinuPlatform
import XinuSecurity
import XinuSync

@main
struct XinuPhoneApp: App {
  static let title = "Xinu Bot"
  @UIApplicationDelegateAdaptor(PhoneDelegate.self) private var phone

  var body: some Scene {
    WindowGroup {
      #if DEBUG
        if let start = DemoStart.asked {
          DemoRoot(start: start)
        } else {
          root
        }
      #else
        root
      #endif
    }
  }

  private var root: some View {
    AppView(client: phone.client, scanner: scanner)
  }

  private var scanner: CodeScanner {
    #if DEBUG && targetEnvironment(simulator)
      // The simulator has no camera, so `pnpm try` hands over the text of its code.
      if let code = ProcessInfo.processInfo.environment["XINU_CODE"] {
        return CodeScanner { found in Color.clear.task { found(code) } }
      }
    #endif
    return CodeScanner { CodeCamera(found: $0) }
  }
}

/// Lives from the start of the app, also when the system only woke it for a notice and no screen is there.
@MainActor
final class PhoneDelegate: NSObject, UIApplicationDelegate {
  let client: Client
  private let notifier: PhoneNotifier
  private let reader: PushReader
  private let desk: NoticeDesk

  override init() {
    #if DEBUG && targetEnvironment(simulator)
      // An unsigned build has no Keychain of its own, and only a development daemon accepts its software keys.
      let identities: any IdentityStore = MemoryIdentityStore()
      let keys: any KeyVault = SoftwareVault()
    #else
      let identities: any IdentityStore = KeychainIdentityStore(
        service: PhoneKeychain.service, group: PhoneKeychain.shared)
      let keys: any KeyVault = EnclaveVault(
        service: PhoneKeychain.service, shared: PhoneKeychain.shared)
    #endif
    reader = PushReader(identities: identities, keys: keys)
    notifier = PhoneNotifier(reader: reader)
    client = Client(
      platform: Platform(
        keys: keys, mirror: PhoneVault(folder: PhoneVault.standard), notifier: notifier,
        links: PhoneLinks(), session: PhoneSession(), buildEnds: BuildPaper.ends(of: .main)),
      identities: identities, transport: AppWays.standard)
    let catalog = Catalog(registrations)
    desk = NoticeDesk(client: client, catalog: catalog)
    super.init()
  }

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    desk.open()
    return true
  }

  func application(
    _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
  ) { notifier.registered(.success(token)) }

  func application(
    _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error
  ) { notifier.registered(.failure(error)) }

  /// A push without words: notices that were answered elsewhere go.
  func application(
    _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
  ) async -> UIBackgroundFetchResult {
    guard let body = try? reader.open(userInfo) else { return .noData }
    await client.tookBack(body)
    return .newData
  }
}
