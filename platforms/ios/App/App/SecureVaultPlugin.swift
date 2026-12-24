import Foundation
import Security
import LocalAuthentication
import Capacitor

/// The only code in the app that touches the iOS Keychain.
///
/// The web side (src/platform/native.ts) reaches it as the `SecureVault`
/// plugin and uses it for one thing: the wallet's ENCRYPTED vault, the same
/// blob the browser extension keeps in chrome.storage.local. Keys never reach
/// this file unencrypted. What the Keychain adds on a phone is protection at
/// rest for that blob:
///
///   - readable only while the device is unlocked
///     (kSecAttrAccessibleWhenUnlockedThisDeviceOnly),
///   - never synced to iCloud Keychain and never restored onto another device
///     ("ThisDeviceOnly", and kSecAttrSynchronizable is false).
///
/// One rule the web side depends on: a read that FAILS rejects. Only "there is
/// no such item" answers with a null value. Mixing the two up would make the
/// wallet look empty when it is not.
///
/// Face ID unlock adds a second kind of item, under its own service so the
/// vault list never includes it and reading the vault never shows a prompt:
/// the user's PASSWORD, readable only after Face ID or Touch ID on this device
/// (biometryCurrentSet: enrolling another face or finger makes it unreadable),
/// and only while the device has a passcode. The web side keeps it only when
/// the user turns the feature on, and deletes it on any password change.
@objc(SecureVaultPlugin)
public class SecureVaultPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureVaultPlugin"
    public let jsName = "SecureVault"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keys", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "biometry", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBiometric", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hasBiometric", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getBiometric", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepWalletBiometric", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeAllBiometric", returnType: CAPPluginReturnPromise)
    ]

    /// Every item this app stores sits under this one Keychain service.
    private let service = "io.satorinet.go.vault"
    /// The Face ID items (passwords), apart from the vault.
    private let biometricService = "io.satorinet.go.biometric"

    /// True while our own Face ID prompt is up. The app goes inactive under a
    /// system prompt, and WalletViewController must not cover the wallet for
    /// that: the user would see the prompt on a black screen.
    static var promptShowing = false

    private func baseQuery(_ key: String? = nil, service: String? = nil) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service ?? self.service,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any
        ]
        if let key = key { query[kSecAttrAccount as String] = key }
        return query
    }

    private func failure(_ what: String, _ status: OSStatus) -> String {
        let text = SecCopyErrorMessageString(status, nil) as String? ?? "unknown error"
        return "Keychain \(what) failed (\(status)): \(text)"
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Must provide key") }
        var query = baseQuery(key)
        query[kSecReturnData as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return call.resolve(["value": NSNull()]) }
        guard status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
            return call.reject(failure("read", status))
        }
        call.resolve(["value": value])
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Must provide key") }
        guard let value = call.getString("value") else { return call.reject("Must provide value") }
        let data = Data(value.utf8)
        // Update in place when the item exists, so there is never a moment with
        // no vault stored; add it otherwise.
        var status = SecItemUpdate(baseQuery(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var item = baseQuery(key)
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { return call.reject(failure("write", status)) }
        call.resolve()
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Must provide key") }
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { return call.reject(failure("delete", status)) }
        call.resolve()
    }

    @objc func keys(_ call: CAPPluginCall) {
        var query = baseQuery()
        query[kSecReturnAttributes as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var items: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &items)
        if status == errSecItemNotFound { return call.resolve(["keys": []]) }
        guard status == errSecSuccess, let rows = items as? [[String: Any]] else {
            return call.reject(failure("list", status))
        }
        call.resolve(["keys": rows.compactMap { $0[kSecAttrAccount as String] as? String }])
    }

    // MARK: Face ID unlock

    /// Which biometry this device has AND has enrolled: "faceID", "touchID",
    /// "opticID", or "none" (none enrolled, no passcode, or no hardware).
    @objc func biometry(_ call: CAPPluginCall) {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return call.resolve(["type": "none"])
        }
        switch context.biometryType {
        case .faceID: call.resolve(["type": "faceID"])
        case .touchID: call.resolve(["type": "touchID"])
        default:
            if #available(iOS 17.0, *), context.biometryType == .opticID { return call.resolve(["type": "opticID"]) }
            call.resolve(["type": "none"])
        }
    }

    @objc func setBiometric(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Must provide key") }
        guard let value = call.getString("value") else { return call.reject("Must provide value") }
        var accessError: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, &accessError
        ) else {
            return call.reject("Keychain access control failed: \(String(describing: accessError?.takeRetainedValue()))")
        }
        // Replace, never update: an update would keep the old item's access rule.
        SecItemDelete(baseQuery(key, service: biometricService) as CFDictionary)
        var item = baseQuery(key, service: biometricService)
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessControl as String] = access
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { return call.reject(failure("write", status)) }
        call.resolve()
    }

    /// Whether a Face ID item exists, WITHOUT asking for Face ID: the read is
    /// told not to show any prompt, so an existing item answers "interaction
    /// not allowed" and a missing one "not found".
    @objc func hasBiometric(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Must provide key") }
        let context = LAContext()
        context.interactionNotAllowed = true
        var query = baseQuery(key, service: biometricService)
        query[kSecUseAuthenticationContext as String] = context
        query[kSecReturnAttributes as String] = kCFBooleanTrue
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        call.resolve(["exists": status == errSecSuccess || status == errSecInteractionNotAllowed])
    }

    /// Reads a Face ID item, showing the system prompt with `reason`. With no
    /// value it says why: "cancelled" (the user closed the prompt), "failed"
    /// (the face did not match; the item stays), or "gone" (no item, or one
    /// that can no longer be read because faces or fingers changed; it is
    /// deleted, so the next unlock with the password can save it again).
    @objc func getBiometric(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { return call.reject("Must provide key") }
        let reason = call.getString("reason") ?? "Unlock your wallet"
        let gone = {
            SecItemDelete(self.baseQuery(key, service: self.biometricService) as CFDictionary)
            call.resolve(["value": NSNull(), "outcome": "gone"])
        }
        // Face ID first, through LocalAuthentication, so the prompt and its
        // answers are the same on every device; then the item is read with
        // that already approved context, which the Keychain checks again
        // against the item's own biometry rule.
        let context = LAContext()
        context.localizedFallbackTitle = ""
        SecureVaultPlugin.promptShowing = true
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { approved, error in
            DispatchQueue.main.async { SecureVaultPlugin.promptShowing = false }
            guard approved else {
                switch (error as? LAError)?.code {
                case .userCancel?, .appCancel?, .systemCancel?, .userFallback?:
                    return call.resolve(["value": NSNull(), "outcome": "cancelled"])
                case .biometryNotEnrolled?, .passcodeNotSet?:
                    return gone()
                default:
                    return call.resolve(["value": NSNull(), "outcome": "failed"])
                }
            }
            var query = self.baseQuery(key, service: self.biometricService)
            query[kSecUseAuthenticationContext as String] = context
            query[kSecReturnData as String] = kCFBooleanTrue
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) {
                return call.resolve(["value": value])
            }
            if status == errSecUserCanceled { return call.resolve(["value": NSNull(), "outcome": "cancelled"]) }
            if status == errSecAuthFailed { return call.resolve(["value": NSNull(), "outcome": "failed"]) }
            gone()
        }
    }

    /// Deletes the saved password of every wallet (`wallet:` items) whose slot is not in `keys`: a wallet that
    /// is gone, or moved to the app password, has none of its own. The app's stays. Lists attributes only, so
    /// no Face ID prompt is shown.
    @objc func keepWalletBiometric(_ call: CAPPluginCall) {
        guard let keys = call.getArray("keys", String.self) else { return call.reject("Must provide keys") }
        let context = LAContext()
        context.interactionNotAllowed = true
        var query = baseQuery(nil, service: biometricService)
        query[kSecUseAuthenticationContext as String] = context
        query[kSecReturnAttributes as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var items: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &items)
        if status == errSecItemNotFound { return call.resolve() }
        guard status == errSecSuccess, let rows = items as? [[String: Any]] else {
            return call.reject(failure("list", status))
        }
        for account in rows.compactMap({ $0[kSecAttrAccount as String] as? String })
        where account.hasPrefix("wallet:") && !keys.contains(account) {
            SecItemDelete(baseQuery(account, service: biometricService) as CFDictionary)
        }
        call.resolve()
    }

    @objc func removeAllBiometric(_ call: CAPPluginCall) {
        let status = SecItemDelete(baseQuery(nil, service: biometricService) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { return call.reject(failure("delete", status)) }
        call.resolve()
    }
}
