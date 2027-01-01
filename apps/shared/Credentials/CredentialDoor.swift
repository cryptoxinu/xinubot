import AuthenticationServices

/// What the app Passwords looks for before it offers Xinu Bot in "Export Data to Another App" (L52b): an extension that
/// declares the exchange. It gives no login to anybody. Whoever asks it for one hears that there is none, so the vault has
/// no second way out here. The logins themselves arrive in the app (`PasswordsTransfer`), never in this process.
@objc(CredentialDoor)
final class CredentialDoor: ASCredentialProviderViewController {
  override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
    hasNone()
  }

  override func provideCredentialWithoutUserInteraction(
    for credentialRequest: any ASCredentialRequest
  ) { hasNone() }

  override func prepareInterfaceToProvideCredential(for credentialRequest: any ASCredentialRequest)
  { hasNone() }

  override func prepareInterfaceForExtensionConfiguration() {
    extensionContext.completeExtensionConfigurationRequest()
  }

  private func hasNone() {
    extensionContext.cancelRequest(withError: ASExtensionError(.credentialIdentityNotFound))
  }
}
