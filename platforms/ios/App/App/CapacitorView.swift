import SwiftUI
import Capacitor

/// The wallet's web view. A subclass of Capacitor's controller so the app's
/// own native code (plugins that live in this target instead of in an npm
/// package) can be registered with the bridge before the page loads.
class WalletViewController: CAPBridgeViewController {
    /// Covers the wallet while the app is not active, so the app switcher's
    /// snapshot (and anyone glancing at it) shows no balance, address or phrase.
    private let privacyCover: UIView = {
        let cover = UIView()
        cover.backgroundColor = UIColor(red: 13 / 255, green: 13 / 255, blue: 13 / 255, alpha: 1)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        return cover
    }()

    override func capacitorDidLoad() {
        // The launch animation, over the web view from the first frame.
        let launch = LaunchView(frame: view.bounds)
        view.addSubview(launch)
        let launchPlugin = LaunchPlugin()
        launchPlugin.launchView = launch
        bridge?.registerPluginInstance(launchPlugin)
        bridge?.registerPluginInstance(SecureVaultPlugin())
        bridge?.registerPluginInstance(FileSharePlugin())
        bridge?.registerPluginInstance(ClipboardPlugin())
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(coverWallet), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(uncoverWallet), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func coverWallet() {
        // Our own Face ID prompt makes the app inactive too; the wallet stays
        // visible behind it (the prompt is the system's, over our lock screen).
        if SecureVaultPlugin.promptShowing { return }
        privacyCover.frame = view.bounds
        view.addSubview(privacyCover)
    }

    @objc private func uncoverWallet() {
        privacyCover.removeFromSuperview()
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        WalletViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
