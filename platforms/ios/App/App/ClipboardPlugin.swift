import UIKit
import UniformTypeIdentifiers
import Capacitor

/// Copying from the wallet. iOS clears an item with an expiry date by itself,
/// even while the app is suspended, which a timer in the page cannot do; and an
/// item that expires is kept off Universal Clipboard, so a copied recovery
/// phrase never reaches a nearby Mac or iPad.
@objc(ClipboardPlugin)
public class ClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ClipboardPlugin"
    public let jsName = "WalletClipboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "copy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ]

    /// `clearAfterSeconds` > 0: the item expires then, and stays on this device.
    @objc func copy(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else { return call.reject("Must provide text") }
        let seconds = call.getDouble("clearAfterSeconds") ?? 0
        var options: [UIPasteboard.OptionsKey: Any] = [:]
        if seconds > 0 {
            options[.expirationDate] = Date().addingTimeInterval(seconds)
            options[.localOnly] = true
        }
        UIPasteboard.general.setItems([[UTType.plainText.identifier: text]], options: options)
        call.resolve()
    }

    @objc func clear(_ call: CAPPluginCall) {
        UIPasteboard.general.items = []
        call.resolve()
    }
}
