import AVFAudio
import CallKit
import Flutter
import PushKit
import UIKit
import flutter_callkit_incoming

// NOT BUILT OR RUN: this sample was prepared on Windows (no Xcode). The PushKit to CallKit wiring below follows the
// flutter_callkit_incoming documentation; it must be compiled and tested on a real iPhone with your Apple team,
// the VoIP Services entitlement and a VoIP-enabled bundle id.
@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate, PKPushRegistryDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // PushKit VoIP pushes must be registered at launch, before any Flutter code runs.
    let registry = PKPushRegistry(queue: DispatchQueue.main)
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
  }

  // The VoIP token is what the app registers with its backend as push kind "apns_voip".
  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    let token = credentials.token.map { String(format: "%02x", $0) }.joined()
    SwiftFlutterCallkitIncomingPlugin.sharedInstance?.setDevicePushTokenVoIP(token)
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    SwiftFlutterCallkitIncomingPlugin.sharedInstance?.setDevicePushTokenVoIP("")
  }

  // iOS 13+ requires EVERY VoIP push to report a new incoming call to CallKit before the completion handler runs.
  // Otherwise the system terminates the app and may stop delivering VoIP pushes.
  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
    guard type == .voIP else { completion(); return }
    let bz = payload.dictionaryPayload["bz"] as? [String: Any] ?? [:]
    let callId = (bz["callId"] as? String) ?? UUID().uuidString
    let from = (bz["from"] as? String) ?? "Unknown"
    let data = flutter_callkit_incoming.Data(id: callId, nameCaller: from, handle: from, type: 0)
    data.extra = ["applicationId": bz["applicationId"] ?? "", "voiceAccountId": bz["voiceAccountId"] ?? ""]
    SwiftFlutterCallkitIncomingPlugin.sharedInstance?.showCallkitIncoming(data, fromPushKit: true)
    completion()
  }
}
