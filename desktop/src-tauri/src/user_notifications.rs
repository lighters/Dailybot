// System notifications through UserNotifications rather than the notification plugin: it reports the real
// permission, takes a stable identifier per record, and its delegate still receives a click on an old
// notification after the client restarted (macOS relaunches the app and the delegate is set during setup).
// The Bot id rides in the thread identifier, which also groups a Bot's results in Notification Center.

use std::ptr::NonNull;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSettings,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::AppHandle;

use crate::notifications::{open_chat, Item, Permission, Posted};

/// macOS answers these calls in milliseconds; a missing answer is reported as such, not guessed.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);

static APP: OnceLock<AppHandle> = OnceLock::new();

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "DailybotNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        // Shown even while Dailybot is in front: the reader may be in another chat.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let options = UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound;
            handler.call((options,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            handler: &block2::DynBlock<dyn Fn()>,
        ) {
            let bot_id = response
                .notification()
                .request()
                .content()
                .threadIdentifier()
                .to_string();
            if let Some(app) = APP.get() {
                open_chat(app, &bot_id);
            }
            handler.call(());
        }
    }
);

/// The unbundled dev binary has no bundle identifier, and UserNotifications raises an exception without one.
fn supported() -> bool {
    NSBundle::mainBundle().bundleIdentifier().is_some()
}

/// Called from setup, before launch finishes, so a click that launched the app is delivered.
pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if !supported() {
        return;
    }
    let delegate: Retained<Delegate> = unsafe { msg_send![Delegate::alloc(), init] };
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center holds its delegate weakly; this one lives as long as the app.
    std::mem::forget(delegate);
}

pub fn permission() -> Option<Permission> {
    if !supported() {
        return Some(Permission::Unsupported);
    }
    let (sender, receiver) = mpsc::channel();
    let handler = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // SAFETY: macOS passes a valid settings object for the duration of the callback.
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        let _ = sender.send(status);
    });
    UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&handler);
    let status = receiver.recv_timeout(ANSWER_TIMEOUT).ok()?;
    Some(match status {
        UNAuthorizationStatus::NotDetermined => Permission::NotDetermined,
        UNAuthorizationStatus::Denied => Permission::Denied,
        _ => Permission::Granted,
    })
}

/// Shows the macOS prompt once; the answer is read on the next round.
pub fn request_permission() {
    let handler = RcBlock::new(|_granted: Bool, _error: *mut NSError| {});
    let options = UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound;
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(options, &handler);
}

pub fn post(item: &Item) -> Posted {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&item.title));
    content.setBody(&NSString::from_str(&item.body));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    content.setThreadIdentifier(&NSString::from_str(item.bot_id.as_deref().unwrap_or_default()));
    let request =
        UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&item.id), &content, None);
    let (sender, receiver) = mpsc::channel();
    let handler = RcBlock::new(move |error: *mut NSError| {
        let _ = sender.send(error.is_null());
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&handler));
    match receiver.recv_timeout(ANSWER_TIMEOUT) {
        Ok(true) => Posted::Accepted,
        Ok(false) => Posted::Refused,
        Err(_) => Posted::NoAnswer,
    }
}
