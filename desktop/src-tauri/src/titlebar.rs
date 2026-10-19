// The window uses an overlay title bar, so the web content reaches the top edge and no longer drags the window.
// A transparent native strip across the top band restores dragging without giving the remote page any IPC:
// the page only keeps that band free of controls (it is told so by `?shell=desktop`).

use objc2::rc::Retained;
use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSEvent, NSView, NSWindow, NSWindowOrderingMode};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use tauri::WebviewWindow;

/// Height of the standard macOS title bar, which the overlay style hides.
const STRIP_HEIGHT: f64 = 28.0;

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "DailybotDragStrip"]
    struct DragStrip;

    impl DragStrip {
        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let Some(window) = self.window() else { return };
            // A double-click zooms, as on a normal title bar.
            if event.clickCount() == 2 {
                window.performZoom(None);
            } else {
                window.performWindowDragWithEvent(event);
            }
        }

        #[unsafe(method(mouseDownCanMoveWindow))]
        fn mouse_down_can_move_window(&self) -> bool {
            true
        }
    }
);

pub fn install_drag_strip(window: &WebviewWindow) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let Ok(pointer) = window.ns_window() else { return };
    // SAFETY: Tauri hands out the live NSWindow of this webview window; it is only used on the main thread here.
    let ns_window: &NSWindow = unsafe { &*pointer.cast::<NSWindow>() };
    let Some(content) = ns_window.contentView() else { return };
    let bounds = content.bounds();
    let flipped = content.isFlipped();
    let y = if flipped {
        0.0
    } else {
        bounds.size.height - STRIP_HEIGHT
    };
    let frame = NSRect::new(NSPoint::new(0.0, y), NSSize::new(bounds.size.width, STRIP_HEIGHT));
    let strip: Retained<DragStrip> = unsafe { msg_send![DragStrip::alloc(mtm), initWithFrame: frame] };
    let edge = if flipped {
        NSAutoresizingMaskOptions::ViewMaxYMargin
    } else {
        NSAutoresizingMaskOptions::ViewMinYMargin
    };
    strip.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | edge);
    content.addSubview_positioned_relativeTo(&strip, NSWindowOrderingMode::Above, None);
}
