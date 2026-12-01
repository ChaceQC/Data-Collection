use tauri::{AppHandle, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::monitor::BALL_SIZE_DIP;
use super::FLOATING_BALL_LABEL;

pub fn build_window<R: Runtime>(app: &AppHandle<R>) -> Result<WebviewWindow<R>, String> {
    let window = WebviewWindowBuilder::new(
        app,
        FLOATING_BALL_LABEL,
        WebviewUrl::App("index.html?window=floating-ball".into()),
    )
    .title("本地资料工作台悬浮球")
    .inner_size(BALL_SIZE_DIP, BALL_SIZE_DIP)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .focused(false)
    .visible(false)
    .build()
    .map_err(|_| "悬浮球窗口无法创建，请重试".to_string())?;
    disable_windows_frame_chrome(&window);
    Ok(window)
}

#[cfg(windows)]
fn disable_windows_frame_chrome<R: Runtime>(window: &WebviewWindow<R>) {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0 as HWND;
    unsafe {
        let corner_preference = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner_preference as *const _ as *const c_void,
            size_of::<i32>() as u32,
        );
        let border_color = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_BORDER_COLOR as u32,
            &border_color as *const _ as *const c_void,
            size_of::<u32>() as u32,
        );
    }
}

#[cfg(not(windows))]
fn disable_windows_frame_chrome<R: Runtime>(_window: &WebviewWindow<R>) {}
