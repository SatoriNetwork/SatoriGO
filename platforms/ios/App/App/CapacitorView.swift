import SwiftUI
import Capacitor

/// The wallet's web view. A subclass of Capacitor's controller so the app's
/// own native code (plugins that live in this target instead of in an npm
/// package) can be registered with the bridge before the page loads.
class WalletViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SecureVaultPlugin())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        WalletViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
