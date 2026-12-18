import Foundation
import Security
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
@objc(SecureVaultPlugin)
public class SecureVaultPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureVaultPlugin"
    public let jsName = "SecureVault"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keys", returnType: CAPPluginReturnPromise)
    ]

    /// Every item this app stores sits under this one Keychain service.
    private let service = "io.satorinet.go.vault"

    private func baseQuery(_ key: String? = nil) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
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
}
