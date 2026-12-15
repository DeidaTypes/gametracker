import UIKit
import WebKit
import Capacitor

/// Bridges the native launch screen to the web content with no frame in
/// between that differs from it.
///
/// `CAPBridgeViewController` makes the WKWebView its own `view`. On a cold
/// start the first frame the app draws is that view: LaunchBackground navy
/// with a transparent web page and no mascot (index.html's splash image has
/// not decoded yet), and iOS cross-fades the launch screen into it. So a
/// native cover, identical to LaunchScreen.storyboard, sits on top of the web
/// view from its first frame. index.html's #boot-splash is the same picture
/// in web content; once it has painted, it posts "bootCover" and the cover
/// is removed at once. Nothing on screen changes at that moment.
///
/// The launch screen is in the saved theme, not always navy: the web app posts
/// its theme to "cpTheme" on every launch and change, this saves it, and
/// LaunchScreenCache repaints iOS's cached launch images in that base color.
/// The cover, root view, web view, and scroll view use the same saved base, so
/// the first frame the app draws equals the repainted launch image. Setting
/// them also keeps anything behind the web content from flashing white.
class ViewController: CAPBridgeViewController {
    private static let coverHandlerName = "bootCover"
    private static let themeHandlerName = "cpTheme"
    private static let swipeHandlerName = "cpSwipeBack"
    /// If the page never reports in (offline, a hung load), the cover goes anyway.
    private static let coverFailsafe: TimeInterval = 5

    /// The saved theme's base, or LaunchBackground (navy) before one is saved.
    /// Fixed for this launch: the cover must equal the launch image iOS showed.
    private let launchBackgroundColor: UIColor = {
        if let base = LaunchScreenCache.savedBase, let color = LaunchScreenCache.color(fromBase: base) {
            return color
        }
        return UIColor(named: "LaunchBackground")
            ?? UIColor(red: 0x0A / 255.0, green: 0x0F / 255.0, blue: 0x1F / 255.0, alpha: 1.0)
    }()

    private var launchCover: UIView?
    private var coverHandlerRegistered = false
    private var themeHandlerRegistered = false
    private var swipeHandlerRegistered = false

    /// Latest { enabled } from the page. Default false: no swipe until the page says so.
    fileprivate var swipeBackEnabled = false
    private var swipeSession: SwipeBackSession?
    private var edgePan: UIScreenEdgePanGestureRecognizer?

    override func viewDidLoad() {
        // Reading `view` builds the web view (CAPBridgeViewController.loadView).
        view.backgroundColor = launchBackgroundColor

        // First frame status bar text from the saved theme (dark text on the
        // light themes). The StatusBar plugin sets the same value once the app
        // runs, through the same property, so the two never fight.
        if let id = LaunchScreenCache.savedThemeId {
            setStatusBarStyle(LaunchScreenCache.lightThemeIds.contains(id) ? .darkContent : .lightContent)
        }

        // Registered before super.viewDidLoad() starts the page load, so the
        // page can never run its script ahead of a handler.
        registerCoverHandler()
        registerThemeHandler()
        registerSwipeBackHandler()

        super.viewDidLoad()

        webView?.isOpaque = false
        webView?.backgroundColor = launchBackgroundColor
        webView?.scrollView.backgroundColor = launchBackgroundColor

        installLaunchCover()
        installSwipeBackRecognizer()
    }

    /// A view that looks exactly like LaunchScreen.storyboard: the launch base
    /// over the full view, LaunchLogo 51x84 aspect fit with its center 24 pt
    /// above the view's center, and the wordmark 159x32 aspect fit with its
    /// center 50 pt below (the storyboard centers on the view, not the safe
    /// area). Light themes use the dark-ink wordmark.
    private func installLaunchCover() {
        guard launchCover == nil else { return }

        let cover = UIView()
        cover.translatesAutoresizingMaskIntoConstraints = false
        cover.backgroundColor = launchBackgroundColor
        cover.isUserInteractionEnabled = true

        let logo = UIImageView(image: UIImage(named: "LaunchLogo"))
        logo.translatesAutoresizingMaskIntoConstraints = false
        logo.contentMode = .scaleAspectFit
        logo.clipsToBounds = true
        logo.isUserInteractionEnabled = false
        cover.addSubview(logo)

        let lightTheme = LaunchScreenCache.lightThemeIds.contains(LaunchScreenCache.savedThemeId ?? "")
        let wordmark = UIImageView(image: UIImage(named: lightTheme ? "LaunchWordmarkLight" : "LaunchWordmark"))
        wordmark.translatesAutoresizingMaskIntoConstraints = false
        wordmark.contentMode = .scaleAspectFit
        wordmark.clipsToBounds = true
        wordmark.isUserInteractionEnabled = false
        cover.addSubview(wordmark)

        view.addSubview(cover)
        NSLayoutConstraint.activate([
            cover.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            cover.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            cover.topAnchor.constraint(equalTo: view.topAnchor),
            cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            logo.widthAnchor.constraint(equalToConstant: 51),
            logo.heightAnchor.constraint(equalToConstant: 84),
            logo.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            logo.centerYAnchor.constraint(equalTo: cover.centerYAnchor, constant: -24),
            wordmark.widthAnchor.constraint(equalToConstant: 159),
            wordmark.heightAnchor.constraint(equalToConstant: 32),
            wordmark.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            wordmark.centerYAnchor.constraint(equalTo: cover.centerYAnchor, constant: 50),
        ])
        launchCover = cover

        DispatchQueue.main.asyncAfter(deadline: .now() + Self.coverFailsafe) { [weak self] in
            self?.removeLaunchCover()
        }
    }

    private func registerCoverHandler() {
        guard !coverHandlerRegistered, let controller = webView?.configuration.userContentController else { return }
        controller.add(BootCoverMessageProxy(owner: self), name: Self.coverHandlerName)
        coverHandlerRegistered = true
    }

    private func unregisterCoverHandler() {
        guard coverHandlerRegistered else { return }
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.coverHandlerName)
        coverHandlerRegistered = false
    }

    private func registerThemeHandler() {
        guard !themeHandlerRegistered, let controller = webView?.configuration.userContentController else { return }
        controller.add(ThemeMessageProxy(owner: self), name: Self.themeHandlerName)
        themeHandlerRegistered = true
    }

    /// The web app's theme, posted on every launch and every change. Only a
    /// known id with a #RRGGBB base is accepted; anything else is ignored.
    fileprivate func receiveTheme(_ body: Any) {
        guard let message = body as? [String: Any],
              let id = message["id"] as? String, LaunchScreenCache.knownThemeIds.contains(id),
              let base = LaunchScreenCache.normalizedBase(message["base"]),
              let color = LaunchScreenCache.color(fromBase: base)
        else { return }

        UserDefaults.standard.set(id, forKey: LaunchScreenCache.themeIdKey)
        UserDefaults.standard.set(base, forKey: LaunchScreenCache.themeBaseKey)

        // Behind the web content (the scroll bounce area) follows the theme.
        // The launch cover is left alone: it holds the picture iOS showed.
        view.backgroundColor = color
        webView?.backgroundColor = color
        webView?.scrollView.backgroundColor = color

        // Repaint the cached launch images. Files already in this base are skipped.
        LaunchScreenCache.repaint(base: base)
    }

    /// No animation: the web splash under the cover is identical to it.
    fileprivate func removeLaunchCover() {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.removeLaunchCover() }
            return
        }
        launchCover?.removeFromSuperview()
        launchCover = nil
        unregisterCoverHandler()
    }

    // MARK: - Swipe back

    // The finger path of "swipe back from the left edge". The web view caps
    // finger-driven motion at 60 updates per second; this does not. Native owns
    // the gesture, the moving picture, the dim, the parallax and the finish
    // animation. The page owns what is under the picture, and navigation: it
    // gets window.__cpNativeBack('begin' | 'commit' | 'cancel') and posts
    // { enabled }, { ready } and { restored } to "cpSwipeBack".

    /// Same numbers the web reveal used: the screen underneath sits 30% of the
    /// width to the left at rest and is dimmed 12%.
    private static let swipeParallax: CGFloat = 0.3
    private static let swipeDim: CGFloat = 0.12
    private static let swipeCommitProgress: CGFloat = 0.35
    private static let swipeCommitVelocity: CGFloat = 500
    private static let swipeFinishDuration: TimeInterval = 0.35
    /// Longest the cover waits for the page's { ready } before lifting anyway.
    private static let swipeCoverFailsafe: TimeInterval = 0.15
    /// Longest a cancelled swipe waits for the page's { restored }.
    private static let swipeRestoreFailsafe: TimeInterval = 0.2

    private func registerSwipeBackHandler() {
        guard !swipeHandlerRegistered, let controller = webView?.configuration.userContentController else { return }
        controller.add(SwipeBackMessageProxy(owner: self), name: Self.swipeHandlerName)
        swipeHandlerRegistered = true
    }

    private func installSwipeBackRecognizer() {
        guard edgePan == nil, let web = webView else { return }
        let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleSwipeBack(_:)))
        pan.edges = .left
        pan.delegate = self
        view.addGestureRecognizer(pan)
        // A vertical scroll that starts near the left edge waits for the edge
        // pan to fail (it fails at once when the swipe is not allowed).
        web.scrollView.panGestureRecognizer.require(toFail: pan)
        edgePan = pan
    }

    fileprivate func receiveSwipeBack(_ body: Any) {
        guard let message = body as? [String: Any] else { return }
        if let enabled = message["enabled"] as? Bool {
            swipeBackEnabled = enabled
        }
        if message["ready"] as? Bool == true {
            swipeSession?.removeCover()
        }
        if message["restored"] as? Bool == true {
            finishRestore()
        }
    }

    @objc private func handleSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        switch gesture.state {
        case .began:
            beginSwipeBack(gesture)
        case .changed:
            updateSwipeBack(gesture)
        case .ended:
            endSwipeBack(gesture, cancelled: false)
        case .cancelled, .failed:
            endSwipeBack(gesture, cancelled: true)
        default:
            break
        }
    }

    private func callPage(_ phase: String) {
        webView?.evaluateJavaScript("window.__cpNativeBack&&window.__cpNativeBack('\(phase)')", completionHandler: nil)
    }

    private func beginSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard swipeSession == nil, let web = webView, let container = web.superview, web.bounds.width > 0,
              let picture = web.snapshotView(afterScreenUpdates: false)
        else {
            // Nothing to show: let go of the touch so the page keeps it.
            gesture.isEnabled = false
            gesture.isEnabled = true
            return
        }

        let frame = web.frame

        // Hides the web view until the page has put the previous screen under it.
        let cover = UIView(frame: frame)
        cover.backgroundColor = view.backgroundColor ?? launchBackgroundColor
        cover.isUserInteractionEnabled = false

        let dim = UIView(frame: frame)
        dim.backgroundColor = .black
        dim.alpha = Self.swipeDim
        dim.isUserInteractionEnabled = false

        picture.frame = frame
        picture.isUserInteractionEnabled = false
        // Soft shadow on the leading (left) edge, like the page edge it replaces.
        picture.layer.shadowColor = UIColor.black.cgColor
        picture.layer.shadowOpacity = 0.28
        picture.layer.shadowRadius = 15
        picture.layer.shadowOffset = CGSize(width: -10, height: 0)
        picture.layer.shadowPath = UIBezierPath(rect: picture.bounds).cgPath

        container.insertSubview(cover, aboveSubview: web)
        container.insertSubview(dim, aboveSubview: cover)
        container.insertSubview(picture, aboveSubview: dim)

        let session = SwipeBackSession(container: container, width: frame.width, snapshot: picture, dim: dim, cover: cover)
        swipeSession = session

        // The refresh rate comes from CADisableMinimumFrameDurationOnPhone in
        // Info.plist: with it, UIKit's animations and the direct writes above
        // run at the display's full rate. CALayer has no frame-rate-range
        // property, and UIViewPropertyAnimator does not expose its animations.

        session.interruption = NotificationCenter.default.addObserver(
            forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            self?.abortSwipeBack()
        }
        session.coverFailsafe = schedule(after: Self.swipeCoverFailsafe) { [weak session] in
            session?.removeCover()
        }

        callPage("begin")
    }

    private func updateSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard let session = swipeSession, !session.finishing else { return }
        let travel = gesture.translation(in: session.container).x
        session.progress = min(max(travel / session.width, 0), 1)
        applySwipe(progress: session.progress, session: session)
    }

    /// Set directly, in the gesture handler: no animation block, no display link.
    private func applySwipe(progress: CGFloat, session: SwipeBackSession) {
        session.snapshot.transform = CGAffineTransform(translationX: progress * session.width, y: 0)
        view.transform = CGAffineTransform(translationX: -Self.swipeParallax * (1 - progress) * session.width, y: 0)
        session.dim.alpha = Self.swipeDim * (1 - progress)
    }

    private func endSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer, cancelled: Bool) {
        guard let session = swipeSession, !session.finishing else { return }
        session.finishing = true
        let velocity = cancelled ? 0 : gesture.velocity(in: session.container).x
        let commit = !cancelled && (session.progress > Self.swipeCommitProgress || velocity > Self.swipeCommitVelocity)
        finishSwipeBack(session, commit: commit, velocity: velocity)
    }

    /// Spring with no bounce, leaving at the finger's own speed.
    private func finishSwipeBack(_ session: SwipeBackSession, commit: Bool, velocity: CGFloat) {
        let target: CGFloat = commit ? 1 : 0
        let distance = (target - session.progress) * session.width
        var initial = CGVector.zero
        if abs(distance) > 1 {
            // Relative to the distance still to travel, per second.
            initial = CGVector(dx: min(max(velocity / distance, -20), 20), dy: 0)
        }
        let timing = UISpringTimingParameters(dampingRatio: 1, initialVelocity: initial)
        let animator = UIViewPropertyAnimator(duration: Self.swipeFinishDuration, timingParameters: timing)
        animator.addAnimations { [weak self, weak session] in
            guard let self, let session else { return }
            self.applySwipe(progress: target, session: session)
        }
        animator.addCompletion { [weak self, weak session] _ in
            guard let self, let session else { return }
            session.animator = nil
            if commit {
                self.completeCommit(session)
            } else {
                self.completeCancel(session)
            }
        }
        session.animator = animator
        animator.startAnimation()
    }

    /// Picture, dim and cover go in the same turn the web view is put back,
    /// and the page takes over: the previous screen is already under them.
    private func completeCommit(_ session: SwipeBackSession) {
        session.webNotified = true
        view.transform = .identity
        endSwipe(session)
        callPage("commit")
    }

    /// The picture stays until the page confirms it is back at rest, so the
    /// screen underneath never shows at the end of a cancelled swipe.
    private func completeCancel(_ session: SwipeBackSession) {
        session.webNotified = true
        session.awaitingRestored = true
        view.transform = .identity
        callPage("cancel")
        session.restoreFailsafe = schedule(after: Self.swipeRestoreFailsafe) { [weak self] in
            self?.finishRestore()
        }
    }

    private func finishRestore() {
        guard let session = swipeSession, session.awaitingRestored else { return }
        endSwipe(session)
    }

    /// The app is leaving the foreground mid-swipe: drop everything now and, if
    /// the page was never told how it ended, tell it to put itself back.
    private func abortSwipeBack() {
        guard let session = swipeSession else { return }
        session.animator?.stopAnimation(true)
        session.animator = nil
        let needsCancel = !session.webNotified
        view.transform = .identity
        endSwipe(session)
        if needsCancel { callPage("cancel") }
    }

    private func endSwipe(_ session: SwipeBackSession) {
        session.tearDown()
        if swipeSession === session { swipeSession = nil }
    }

    private func schedule(after delay: TimeInterval, _ work: @escaping () -> Void) -> DispatchWorkItem {
        let item = DispatchWorkItem(block: work)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
        return item
    }
}

extension ViewController: UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === edgePan else { return true }
        return swipeBackEnabled && swipeSession == nil && launchCover == nil && view.superview != nil
    }
}

/// Everything one swipe puts on screen. Nothing outlives tearDown().
private final class SwipeBackSession {
    let container: UIView
    let width: CGFloat
    let snapshot: UIView
    let dim: UIView
    var cover: UIView?
    var progress: CGFloat = 0
    var finishing = false
    var webNotified = false
    var awaitingRestored = false
    var animator: UIViewPropertyAnimator?
    var coverFailsafe: DispatchWorkItem?
    var restoreFailsafe: DispatchWorkItem?
    var interruption: NSObjectProtocol?

    init(container: UIView, width: CGFloat, snapshot: UIView, dim: UIView, cover: UIView) {
        self.container = container
        self.width = width
        self.snapshot = snapshot
        self.dim = dim
        self.cover = cover
    }

    func removeCover() {
        coverFailsafe?.cancel()
        coverFailsafe = nil
        cover?.removeFromSuperview()
        cover = nil
    }

    func tearDown() {
        coverFailsafe?.cancel()
        restoreFailsafe?.cancel()
        coverFailsafe = nil
        restoreFailsafe = nil
        if let token = interruption {
            NotificationCenter.default.removeObserver(token)
            interruption = nil
        }
        animator = nil
        removeCover()
        dim.removeFromSuperview()
        snapshot.removeFromSuperview()
    }
}

/// WKUserContentController retains its handlers strongly; this keeps that from
/// retaining the view controller.
private final class BootCoverMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: ViewController?

    init(owner: ViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.removeLaunchCover()
    }
}

/// Same as BootCoverMessageProxy, for the saved-theme messages.
private final class ThemeMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: ViewController?

    init(owner: ViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveTheme(message.body)
    }
}

/// Same as BootCoverMessageProxy, for the swipe-back messages.
private final class SwipeBackMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: ViewController?

    init(owner: ViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveSwipeBack(message.body)
    }
}
