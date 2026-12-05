import Foundation
import AuthenticationServices
import Capacitor

/// Opens a web sign-in page in iOS's own sign-in sheet and hands back the
/// callback URL. https pages only; the sheet closes itself when the page
/// redirects to `<callbackScheme>://…`.
@objc(WebAuthPlugin)
public class WebAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "WebAuthPlugin"
    public let jsName = "WebAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise)
    ]

    private static let defaultScheme = "checkpoint"

    // iOS releases the session as soon as nothing holds it, which would
    // dismiss the sheet. Held until the completion handler runs.
    private var session: ASWebAuthenticationSession?

    @objc func start(_ call: CAPPluginCall) {
        guard let rawUrl = call.getString("url"),
              let url = URL(string: rawUrl),
              url.scheme?.lowercased() == "https",
              let host = url.host, !host.isEmpty else {
            call.reject("Only https URLs can be opened.", "invalid_url")
            return
        }

        let scheme = (call.getString("callbackScheme") ?? Self.defaultScheme)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.isValidScheme(scheme) else {
            call.reject("Invalid callback scheme.", "invalid_scheme")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }

            if self.session != nil {
                call.reject("A sign-in sheet is already open.", "busy")
                return
            }

            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callbackUrl, error in
                // The completion handler is delivered on the main thread.
                self?.session = nil

                if let error = error {
                    if let authError = error as? ASWebAuthenticationSessionError,
                       authError.code == .canceledLogin {
                        call.resolve(["cancelled": true])
                    } else {
                        call.reject(error.localizedDescription, "auth_failed")
                    }
                    return
                }
                guard let callbackUrl = callbackUrl else {
                    call.reject("The sign-in sheet returned nothing.", "auth_failed")
                    return
                }
                call.resolve(["url": callbackUrl.absoluteString])
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.session = session

            if !session.start() {
                self.session = nil
                call.reject("Could not open the sign-in sheet.", "start_failed")
            }
        }
    }

    // MARK: - ASWebAuthenticationPresentationContextProviding

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        return self.bridge?.webView?.window ?? ASPresentationAnchor()
    }

    // MARK: - Helpers

    /// RFC 3986 scheme: a letter, then letters, digits, "+", "-" or ".".
    private static func isValidScheme(_ scheme: String) -> Bool {
        guard let first = scheme.unicodeScalars.first,
              CharacterSet.letters.contains(first), first.isASCII else { return false }
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+-.")
        return scheme.unicodeScalars.allSatisfy { allowed.contains($0) }
    }
}
