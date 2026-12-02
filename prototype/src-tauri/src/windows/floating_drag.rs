#[cfg(not(test))]
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};

#[cfg(not(test))]
use serde::Serialize;
#[cfg(not(test))]
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

#[cfg(not(test))]
use super::monitor::BALL_SIZE_DIP;
#[cfg(test)]
use super::monitor_tests::BALL_SIZE_DIP;

#[cfg(not(test))]
const DRAG_POLL_INTERVAL_MS: u64 = 4;
#[cfg(not(test))]
const UI_DISPATCH_TIMEOUT_MS: u64 = 500;

#[derive(Clone, Debug, PartialEq)]
pub struct DragMonitor {
    pub key: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: i32,
    pub work_height: i32,
    pub scale_factor: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl PhysicalRect {
    fn contains(self, (x, y): (i32, i32)) -> bool {
        (self.x..self.x + self.width).contains(&x) && (self.y..self.y + self.height).contains(&y)
    }
}

#[cfg(not(test))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingWorkAreaPayload {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[cfg(not(test))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingDragResult {
    pub moved: bool,
    pub cursor_on_ball: bool,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
    pub monitor_key: String,
    pub work_area: FloatingWorkAreaPayload,
}

#[cfg(any(test, windows))]
const MAX_FLOATING_DRAG_COORD_PX: i32 = 32_768;
#[cfg(any(test, windows))]
const GRAB_OFFSET_TOLERANCE_PX: i32 = 8;

/// 抓取点相对悬浮球左上角（物理像素），位移为相对抓取点的屏幕物理像素偏移。
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingDragHandoff {
    pub grab_offset_x: i32,
    pub grab_offset_y: i32,
    pub delta_x: i32,
    pub delta_y: i32,
    #[serde(default)]
    pub released: bool,
}

#[cfg(any(test, windows))]
#[derive(Clone, Copy)]
struct DragSnapshot {
    cursor: (i32, i32),
    primary_down: bool,
    rect: PhysicalRect,
    scale: f64,
}

#[cfg(any(test, windows))]
struct DragStart {
    anchor_ratio: (f64, f64),
    cursor: (i32, i32),
    rect: PhysicalRect,
    scale: f64,
    release_cursor: Option<(i32, i32)>,
}

#[cfg(any(test, windows))]
fn clamp_latest_to_monitors(
    point: (i32, i32),
    monitors: &[DragMonitor],
) -> Result<(i32, i32), String> {
    if monitors.is_empty() {
        return Ok(point);
    }
    if monitors.iter().any(|monitor| {
        (monitor.x..monitor.x + monitor.width).contains(&point.0)
            && (monitor.y..monitor.y + monitor.height).contains(&point.1)
    }) {
        return Ok(point);
    }
    if let Some(monitor) = monitors.iter().find(|monitor| {
        (monitor.x - GRAB_OFFSET_TOLERANCE_PX..monitor.x + monitor.width + GRAB_OFFSET_TOLERANCE_PX)
            .contains(&point.0)
            && (monitor.y - GRAB_OFFSET_TOLERANCE_PX
                ..monitor.y + monitor.height + GRAB_OFFSET_TOLERANCE_PX)
                .contains(&point.1)
    }) {
        let clamped_x = point
            .0
            .clamp(monitor.x, monitor.x + (monitor.width - 1).max(0));
        let clamped_y = point
            .1
            .clamp(monitor.y, monitor.y + (monitor.height - 1).max(0));
        return Ok((clamped_x, clamped_y));
    }
    Err("悬浮球拖动坐标无效".to_string())
}

#[cfg(any(test, windows))]
fn prepare_drag_start(
    snapshot: DragSnapshot,
    handoff: Option<FloatingDragHandoff>,
    monitors: &[DragMonitor],
) -> Result<DragStart, String> {
    let (start, cursor, release_cursor) = if let Some(handoff) = handoff {
        if handoff.grab_offset_x < -GRAB_OFFSET_TOLERANCE_PX
            || handoff.grab_offset_x > snapshot.rect.width + GRAB_OFFSET_TOLERANCE_PX
            || handoff.grab_offset_y < -GRAB_OFFSET_TOLERANCE_PX
            || handoff.grab_offset_y > snapshot.rect.height + GRAB_OFFSET_TOLERANCE_PX
            || handoff.delta_x.abs() > MAX_FLOATING_DRAG_COORD_PX
            || handoff.delta_y.abs() > MAX_FLOATING_DRAG_COORD_PX
        {
            return Err("悬浮球拖动坐标无效".to_string());
        }
        let grab_x = handoff
            .grab_offset_x
            .clamp(0, (snapshot.rect.width - 1).max(0));
        let grab_y = handoff
            .grab_offset_y
            .clamp(0, (snapshot.rect.height - 1).max(0));
        let start = (
            snapshot.rect.x.saturating_add(grab_x),
            snapshot.rect.y.saturating_add(grab_y),
        );
        let raw_latest = (
            start.0.saturating_add(handoff.delta_x),
            start.1.saturating_add(handoff.delta_y),
        );
        if !handoff.released && snapshot.primary_down {
            (start, snapshot.cursor, None)
        } else {
            let latest = clamp_latest_to_monitors(raw_latest, monitors)?;
            if handoff.released {
                (start, latest, Some(latest))
            } else {
                // 已经松手时只提交捕获到的位移，原生采样仅用于命中判断。
                (start, latest, Some(snapshot.cursor))
            }
        }
    } else {
        (
            snapshot.cursor,
            snapshot.cursor,
            (!snapshot.primary_down).then_some(snapshot.cursor),
        )
    };
    let anchor_ratio = compute_anchor_ratio(start, snapshot.rect);
    let (rect, scale) = if cursor == start {
        (snapshot.rect, snapshot.scale)
    } else {
        let (rect, scale, _) = compute_drag_step(
            cursor,
            anchor_ratio,
            snapshot.scale,
            monitors,
            BALL_SIZE_DIP,
        );
        (rect, scale)
    };
    Ok(DragStart {
        anchor_ratio,
        cursor,
        rect,
        scale,
        release_cursor,
    })
}

pub fn compute_anchor_ratio(cursor: (i32, i32), rect: PhysicalRect) -> (f64, f64) {
    let width = rect.width.max(1) as f64;
    let height = rect.height.max(1) as f64;
    let raw_x = (cursor.0 - rect.x) as f64 / width;
    let raw_y = (cursor.1 - rect.y) as f64 / height;
    let ratio_x = if (0.0..=1.0).contains(&raw_x) {
        raw_x
    } else {
        raw_x.clamp(0.2, 0.8)
    };
    let ratio_y = if (0.0..=1.0).contains(&raw_y) {
        raw_y
    } else {
        raw_y.clamp(0.2, 0.8)
    };
    (ratio_x, ratio_y)
}

pub fn rect_for_cursor(
    cursor: (i32, i32),
    anchor_ratio: (f64, f64),
    scale_factor: f64,
    ball_size_dip: f64,
) -> PhysicalRect {
    let factor = valid_scale(scale_factor);
    let width = (ball_size_dip * factor).round().max(1.0) as i32;
    let height = (ball_size_dip * factor).round().max(1.0) as i32;
    let x = cursor.0 - (anchor_ratio.0 * width as f64).round() as i32;
    let y = cursor.1 - (anchor_ratio.1 * height as f64).round() as i32;
    PhysicalRect {
        x,
        y,
        width,
        height,
    }
}

pub fn select_monitor_for_rect(
    rect: PhysicalRect,
    monitors: &[DragMonitor],
) -> Option<&DragMonitor> {
    if monitors.is_empty() {
        return None;
    }
    let mut best_overlap_monitor: Option<&DragMonitor> = None;
    let mut best_overlap_area: i64 = 0;
    for monitor in monitors {
        let area = intersection_area(rect, monitor);
        if area > best_overlap_area {
            best_overlap_area = area;
            best_overlap_monitor = Some(monitor);
        }
    }
    if best_overlap_monitor.is_some() {
        return best_overlap_monitor;
    }
    let center_x = rect.x as f64 + rect.width as f64 / 2.0;
    let center_y = rect.y as f64 + rect.height as f64 / 2.0;
    monitors.iter().min_by(|left, right| {
        let left_dist = distance_sq_to_monitor(center_x, center_y, left);
        let right_dist = distance_sq_to_monitor(center_x, center_y, right);
        left_dist
            .partial_cmp(&right_dist)
            .unwrap_or(std::cmp::Ordering::Equal)
    })
}

pub fn compute_drag_step(
    cursor: (i32, i32),
    anchor_ratio: (f64, f64),
    current_scale: f64,
    monitors: &[DragMonitor],
    ball_size_dip: f64,
) -> (PhysicalRect, f64, Option<&DragMonitor>) {
    let safe_current_scale = valid_scale(current_scale);
    let candidate_current =
        rect_for_cursor(cursor, anchor_ratio, safe_current_scale, ball_size_dip);
    let Some(owner_current) = select_monitor_for_rect(candidate_current, monitors) else {
        return (candidate_current, safe_current_scale, None);
    };
    let target_scale = valid_scale(owner_current.scale_factor);
    if (target_scale - safe_current_scale).abs() < 1e-4 {
        return (candidate_current, safe_current_scale, Some(owner_current));
    }

    // Crossing into a monitor with a different DPI: only switch scale once the
    // resized rectangle would also be owned by the target monitor. This
    // eliminates boundary ping-pong jumps when dragging across mixed-DPI screens.
    let candidate_next = rect_for_cursor(cursor, anchor_ratio, target_scale, ball_size_dip);
    if let Some(owner_next) = select_monitor_for_rect(candidate_next, monitors) {
        if owner_next.key == owner_current.key {
            return (candidate_next, target_scale, Some(owner_next));
        }
    }
    (candidate_current, safe_current_scale, Some(owner_current))
}

fn intersection_area(rect: PhysicalRect, monitor: &DragMonitor) -> i64 {
    let left = rect.x.max(monitor.x);
    let top = rect.y.max(monitor.y);
    let right = (rect.x + rect.width).min(monitor.x + monitor.width);
    let bottom = (rect.y + rect.height).min(monitor.y + monitor.height);
    if right <= left || bottom <= top {
        return 0;
    }
    (right - left) as i64 * (bottom - top) as i64
}

fn distance_sq_to_monitor(px: f64, py: f64, monitor: &DragMonitor) -> f64 {
    let min_x = monitor.x as f64;
    let max_x = (monitor.x + monitor.width) as f64;
    let min_y = monitor.y as f64;
    let max_y = (monitor.y + monitor.height) as f64;
    let dx = if px < min_x {
        min_x - px
    } else if px > max_x {
        px - max_x
    } else {
        0.0
    };
    let dy = if py < min_y {
        min_y - py
    } else if py > max_y {
        py - max_y
    } else {
        0.0
    };
    dx * dx + dy * dy
}

fn valid_scale(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value
    } else {
        1.0
    }
}

#[cfg(not(test))]
pub fn set_window_bounds_atomic<R: Runtime>(
    window: &WebviewWindow<R>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<(), String> {
    apply_window_bounds_atomic(
        window,
        PhysicalRect {
            x,
            y,
            width: width.max(1) as i32,
            height: height.max(1) as i32,
        },
    )
}

#[cfg(not(test))]
fn apply_window_bounds_atomic<R: Runtime>(
    window: &WebviewWindow<R>,
    target: PhysicalRect,
) -> Result<(), String> {
    let win = window.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let result = apply_window_bounds_on_ui_thread(&win, target);
            let _ = tx.send(result);
        })
        .map_err(|_| "无法调度悬浮球窗口位置更新".to_string())?;
    rx.recv_timeout(Duration::from_millis(UI_DISPATCH_TIMEOUT_MS))
        .map_err(|_| "悬浮球窗口位置更新超时".to_string())?
}

#[cfg(all(not(test), windows))]
fn apply_window_bounds_on_ui_thread<R: Runtime>(
    window: &WebviewWindow<R>,
    target: PhysicalRect,
) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
    };

    let hwnd = window
        .hwnd()
        .map_err(|_| "无法获取悬浮球窗口句柄".to_string())?
        .0 as HWND;
    let target_w = target.width.max(1);
    let target_h = target.height.max(1);
    let flags = SWP_NOZORDER | SWP_NOACTIVATE;

    // Move and resize atomically in one Win32 call. If crossing a DPI boundary
    // triggers WM_DPICHANGED and tao applies Windows' suggested_rect, an
    // immediate follow-up pass on the same UI turn pins the exact target bounds
    // before DWM presents, eliminating any visible jump.
    for _ in 0..2 {
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                target.x,
                target.y,
                target_w,
                target_h,
                flags,
            );
            let mut actual = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(hwnd, &mut actual) != 0
                && actual.left == target.x
                && actual.top == target.y
                && (actual.right - actual.left) == target_w
                && (actual.bottom - actual.top) == target_h
            {
                break;
            }
        }
    }
    Ok(())
}

#[cfg(all(not(test), not(windows)))]
fn apply_window_bounds_on_ui_thread<R: Runtime>(
    window: &WebviewWindow<R>,
    target: PhysicalRect,
) -> Result<(), String> {
    use tauri::{PhysicalPosition, PhysicalSize};

    window
        .set_position(PhysicalPosition::new(target.x, target.y))
        .map_err(|_| "无法设置悬浮球窗口位置".to_string())?;
    window
        .set_size(PhysicalSize::new(
            target.width.max(1) as u32,
            target.height.max(1) as u32,
        ))
        .map_err(|_| "无法设置悬浮球窗口尺寸".to_string())?;
    Ok(())
}

#[cfg(all(not(test), windows))]
fn get_cursor_position_windows() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetPhysicalCursorPos;

    let mut point = POINT { x: 0, y: 0 };
    unsafe {
        if GetPhysicalCursorPos(&mut point) != 0 {
            Some((point.x, point.y))
        } else {
            None
        }
    }
}

#[cfg(all(not(test), windows))]
fn is_primary_mouse_button_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};

    unsafe {
        let primary_vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
            VK_RBUTTON as i32
        } else {
            VK_LBUTTON as i32
        };
        (GetAsyncKeyState(primary_vk) as u16 & 0x8000) != 0
    }
}

#[cfg(all(not(test), windows))]
fn snapshot_initial_drag_state<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<DragSnapshot, String> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let win = window.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let result = (|| {
                unsafe {
                    let _ = ReleaseCapture();
                }
                let hwnd = win
                    .hwnd()
                    .map_err(|_| "无法获取悬浮球窗口句柄".to_string())?
                    .0 as HWND;
                let mut rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                let ok = unsafe { GetWindowRect(hwnd, &mut rect) != 0 };
                if !ok {
                    return Err("无法读取悬浮球窗口区域".to_string());
                }
                let scale = valid_scale(win.scale_factor().unwrap_or(1.0));
                let primary_down = is_primary_mouse_button_down();
                let cursor =
                    get_cursor_position_windows().ok_or_else(|| "无法读取鼠标位置".to_string())?;
                Ok(DragSnapshot {
                    cursor,
                    primary_down,
                    rect: PhysicalRect {
                        x: rect.left,
                        y: rect.top,
                        width: (rect.right - rect.left).max(1),
                        height: (rect.bottom - rect.top).max(1),
                    },
                    scale,
                })
            })();
            let _ = tx.send(result);
        })
        .map_err(|_| "无法启动悬浮球拖动".to_string())?;
    rx.recv_timeout(Duration::from_millis(UI_DISPATCH_TIMEOUT_MS))
        .map_err(|_| "悬浮球拖动初始化超时".to_string())?
}

#[cfg(not(test))]
fn collect_drag_monitors<R: Runtime>(app: &AppHandle<R>) -> Vec<DragMonitor> {
    app.available_monitors()
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .map(|(index, monitor)| {
            let key = monitor
                .name()
                .cloned()
                .unwrap_or_else(|| format!("display-{index}"));
            let pos = monitor.position();
            let size = monitor.size();
            let work = monitor.work_area();
            DragMonitor {
                key,
                x: pos.x,
                y: pos.y,
                width: size.width as i32,
                height: size.height as i32,
                work_x: work.position.x,
                work_y: work.position.y,
                work_width: work.size.width as i32,
                work_height: work.size.height as i32,
                scale_factor: valid_scale(monitor.scale_factor()),
            }
        })
        .collect()
}

#[cfg(all(not(test), windows))]
pub fn run_native_drag<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    dragging_flag: Arc<AtomicBool>,
    handoff: Option<FloatingDragHandoff>,
) -> Result<FloatingDragResult, String> {
    struct DragResetGuard(Arc<AtomicBool>);
    impl Drop for DragResetGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    if dragging_flag
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("悬浮球正在移动中".to_string());
    }
    let _guard = DragResetGuard(dragging_flag);

    let monitors = collect_drag_monitors(app);
    let snapshot = snapshot_initial_drag_state(window)?;
    let start = prepare_drag_start(snapshot, handoff, &monitors)?;
    let mut last_cursor = start.cursor;
    let mut last_rect = start.rect;
    let mut current_scale = start.scale;
    let mut moved = last_rect != snapshot.rect;
    if moved && start.release_cursor.is_none() {
        apply_window_bounds_atomic(window, last_rect)?;
    }

    let latest_target: Arc<Mutex<Option<PhysicalRect>>> = Arc::new(Mutex::new(None));
    let dispatch_scheduled = Arc::new(AtomicBool::new(false));

    let mut release_cursor = loop {
        if start.release_cursor.is_some() {
            break start.release_cursor;
        }
        if app.get_webview_window(super::FLOATING_BALL_LABEL).is_none() {
            break None;
        }
        if !is_primary_mouse_button_down() {
            // 松手位置只用于命中判断，不参与窗口移动。
            break get_cursor_position_windows();
        }
        if let Some(cursor) = get_cursor_position_windows() {
            if cursor != last_cursor {
                last_cursor = cursor;
                let (next_rect, next_scale, _) = compute_drag_step(
                    cursor,
                    start.anchor_ratio,
                    current_scale,
                    &monitors,
                    BALL_SIZE_DIP,
                );
                current_scale = next_scale;
                if next_rect != last_rect {
                    last_rect = next_rect;
                    moved = true;
                    if let Ok(mut slot) = latest_target.lock() {
                        *slot = Some(next_rect);
                    }
                    if dispatch_scheduled
                        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                        .is_ok()
                    {
                        let win = window.clone();
                        let target_ref = Arc::clone(&latest_target);
                        let scheduled_ref = Arc::clone(&dispatch_scheduled);
                        if window
                            .run_on_main_thread(move || {
                                scheduled_ref.store(false, Ordering::Release);
                                let next = target_ref.lock().ok().and_then(|mut slot| slot.take());
                                if let Some(rect) = next {
                                    let _ = apply_window_bounds_on_ui_thread(&win, rect);
                                }
                            })
                            .is_err()
                        {
                            dispatch_scheduled.store(false, Ordering::Release);
                            break None;
                        }
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(DRAG_POLL_INTERVAL_MS));
    };

    // Clear any coalesced pending frame and apply the final drag rectangle
    // synchronously on the UI thread before reading back the resting position.
    if let Ok(mut slot) = latest_target.lock() {
        *slot = None;
    }
    if moved && apply_window_bounds_atomic(window, last_rect).is_err() {
        release_cursor = None;
    }

    build_drag_result(
        window,
        &monitors,
        last_rect,
        current_scale,
        moved,
        release_cursor,
    )
}

#[cfg(all(not(test), not(windows)))]
pub fn run_native_drag<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    dragging_flag: Arc<AtomicBool>,
    _handoff: Option<FloatingDragHandoff>,
) -> Result<FloatingDragResult, String> {
    let _ = dragging_flag;
    let monitors = collect_drag_monitors(app);
    window
        .start_dragging()
        .map_err(|_| "悬浮球无法移动，请重试".to_string())?;
    let pos = window
        .outer_position()
        .map_err(|_| "无法读取悬浮球窗口位置".to_string())?;
    let size = window
        .outer_size()
        .map_err(|_| "无法读取悬浮球窗口尺寸".to_string())?;
    let scale = valid_scale(window.scale_factor().unwrap_or(1.0));
    build_drag_result(
        window,
        &monitors,
        PhysicalRect {
            x: pos.x,
            y: pos.y,
            width: size.width as i32,
            height: size.height as i32,
        },
        scale,
        true,
        None,
    )
}

#[cfg(not(test))]
fn build_drag_result<R: Runtime>(
    window: &WebviewWindow<R>,
    monitors: &[DragMonitor],
    fallback_rect: PhysicalRect,
    fallback_scale: f64,
    moved: bool,
    release_cursor: Option<(i32, i32)>,
) -> Result<FloatingDragResult, String> {
    let position = window.outer_position().ok();
    let size = window.outer_size().ok();
    let final_rect = PhysicalRect {
        x: position.map(|p| p.x).unwrap_or(fallback_rect.x),
        y: position.map(|p| p.y).unwrap_or(fallback_rect.y),
        width: size
            .map(|s| s.width as i32)
            .unwrap_or(fallback_rect.width)
            .max(1),
        height: size
            .map(|s| s.height as i32)
            .unwrap_or(fallback_rect.height)
            .max(1),
    };
    let cursor_on_ball = position.is_some()
        && size.is_some()
        && release_cursor.is_some_and(|cursor| final_rect.contains(cursor));
    let current_monitor = window.current_monitor().ok().flatten();
    if let Some(monitor) = current_monitor {
        let work = monitor.work_area();
        let scale_factor = valid_scale(monitor.scale_factor());
        let monitor_key = monitor
            .name()
            .cloned()
            .or_else(|| select_monitor_for_rect(final_rect, monitors).map(|m| m.key.clone()))
            .unwrap_or_else(|| "primary".to_string());
        return Ok(FloatingDragResult {
            moved,
            cursor_on_ball,
            x: final_rect.x,
            y: final_rect.y,
            scale_factor,
            monitor_key,
            work_area: FloatingWorkAreaPayload {
                x: work.position.x,
                y: work.position.y,
                width: work.size.width,
                height: work.size.height,
            },
        });
    }
    if let Some(monitor) = select_monitor_for_rect(final_rect, monitors) {
        return Ok(FloatingDragResult {
            moved,
            cursor_on_ball,
            x: final_rect.x,
            y: final_rect.y,
            scale_factor: valid_scale(monitor.scale_factor),
            monitor_key: monitor.key.clone(),
            work_area: FloatingWorkAreaPayload {
                x: monitor.work_x,
                y: monitor.work_y,
                width: monitor.work_width.max(0) as u32,
                height: monitor.work_height.max(0) as u32,
            },
        });
    }
    Ok(FloatingDragResult {
        moved,
        cursor_on_ball,
        x: final_rect.x,
        y: final_rect.y,
        scale_factor: valid_scale(window.scale_factor().unwrap_or(fallback_scale)),
        monitor_key: "primary".to_string(),
        work_area: FloatingWorkAreaPayload {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::{
        compute_anchor_ratio, compute_drag_step, prepare_drag_start, select_monitor_for_rect,
        DragMonitor, DragSnapshot, FloatingDragHandoff, PhysicalRect, BALL_SIZE_DIP,
    };

    #[test]
    fn release_cursor_hit_respects_ball_slot_edges_on_negative_screen_coordinates() {
        let rect = PhysicalRect {
            x: -128,
            y: -120,
            width: 96,
            height: 96,
        };
        assert!(rect.contains((-128, -120)));
        assert!(rect.contains((-33, -25)));
        assert!(!rect.contains((-32, -25)));
        assert!(!rect.contains((-33, -24)));
        assert!(!rect.contains((-129, -72)));
    }

    fn mixed_dpi_monitors() -> Vec<DragMonitor> {
        vec![
            DragMonitor {
                key: "DISPLAY1".to_string(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                work_x: 0,
                work_y: 0,
                work_width: 1920,
                work_height: 1040,
                scale_factor: 1.5,
            },
            DragMonitor {
                key: "DISPLAY2".to_string(),
                x: 1920,
                y: 0,
                width: 2560,
                height: 1440,
                work_x: 1920,
                work_y: 0,
                work_width: 2560,
                work_height: 1400,
                scale_factor: 1.0,
            },
        ]
    }

    #[test]
    fn preserves_exact_grab_point_inside_window_and_clamps_outside() {
        let rect = PhysicalRect {
            x: 100,
            y: 200,
            width: 96,
            height: 96,
        };
        assert_eq!(compute_anchor_ratio((148, 248), rect), (0.5, 0.5));
        assert_eq!(compute_anchor_ratio((124, 272), rect), (0.25, 0.75));
        assert_eq!(compute_anchor_ratio((300, 100), rect), (0.8, 0.2));
    }

    #[test]
    fn released_handoff_commits_short_drag_without_following_later_cursor_motion() {
        let monitors = mixed_dpi_monitors();
        let snapshot = DragSnapshot {
            cursor: (950, 600),
            primary_down: false,
            rect: PhysicalRect {
                x: 100,
                y: 200,
                width: 96,
                height: 96,
            },
            scale: 1.5,
        };
        let handoff: FloatingDragHandoff = serde_json::from_value(serde_json::json!({
            "grabOffsetX": 24,
            "grabOffsetY": 72,
            "deltaX": 11,
            "deltaY": 8
        }))
        .unwrap();

        let drag = prepare_drag_start(snapshot, Some(handoff), &monitors).unwrap();
        assert_eq!((drag.rect.x, drag.rect.y), (111, 208));
        assert_eq!(drag.cursor, (135, 280));
        assert_eq!(drag.release_cursor, Some(snapshot.cursor));

        let released: FloatingDragHandoff = serde_json::from_value(serde_json::json!({
            "grabOffsetX": 24,
            "grabOffsetY": 72,
            "deltaX": 11,
            "deltaY": 8,
            "released": true
        }))
        .unwrap();
        let drag = prepare_drag_start(snapshot, Some(released), &monitors).unwrap();
        assert_eq!((drag.rect.x, drag.rect.y), (111, 208));
        assert_eq!(drag.release_cursor, Some((135, 280)));

        let legacy = prepare_drag_start(snapshot, None, &monitors).unwrap();
        assert_eq!(legacy.rect, snapshot.rect);
    }

    #[test]
    fn held_handoff_positions_first_frame_across_dpi_boundary_at_original_grab_point() {
        let monitors = mixed_dpi_monitors();
        let snapshot = DragSnapshot {
            cursor: (1940, 544),
            primary_down: true,
            rect: PhysicalRect {
                x: 1842,
                y: 472,
                width: 96,
                height: 96,
            },
            scale: 1.5,
        };
        let handoff = FloatingDragHandoff {
            grab_offset_x: 24,
            grab_offset_y: 48,
            delta_x: 34,
            delta_y: 10,
            released: false,
        };

        let drag = prepare_drag_start(snapshot, Some(handoff), &monitors).unwrap();
        assert_eq!(drag.anchor_ratio, (0.25, 0.5));
        assert_eq!(drag.cursor, snapshot.cursor);
        assert_eq!(drag.release_cursor, None);
        assert_eq!(drag.scale, 1.0);
        assert_eq!(
            drag.rect,
            PhysicalRect {
                x: 1924,
                y: 512,
                width: 64,
                height: 64,
            }
        );
    }

    #[test]
    fn handoff_accepts_border_rounding_and_rejects_out_of_bounds_coordinates() {
        let monitors = mixed_dpi_monitors();
        let snapshot = DragSnapshot {
            cursor: (1915, 500),
            primary_down: false,
            rect: PhysicalRect {
                x: 1824,
                y: 450,
                width: 96,
                height: 96,
            },
            scale: 1.5,
        };

        // 边缘点击（grab_offset 略微超出 [0, width) 1px）与显示器外边缘取整偏差均应被安全钳制。
        let edge_handoff = FloatingDragHandoff {
            grab_offset_x: 96,
            grab_offset_y: -1,
            delta_x: 3,
            delta_y: 4,
            released: true,
        };
        let drag = prepare_drag_start(snapshot, Some(edge_handoff), &monitors).unwrap();
        assert_eq!(drag.cursor, (1922, 454));

        let left_edge_snapshot = DragSnapshot {
            cursor: (2, 100),
            primary_down: false,
            rect: PhysicalRect {
                x: 0,
                y: 100,
                width: 96,
                height: 96,
            },
            scale: 1.5,
        };
        let left_edge_handoff = FloatingDragHandoff {
            grab_offset_x: 0,
            grab_offset_y: 48,
            delta_x: -2,
            delta_y: 0,
            released: true,
        };
        let drag =
            prepare_drag_start(left_edge_snapshot, Some(left_edge_handoff), &monitors).unwrap();
        assert_eq!(drag.cursor, (0, 148));

        let bad_grab = FloatingDragHandoff {
            grab_offset_x: 200,
            grab_offset_y: 48,
            delta_x: 10,
            delta_y: 0,
            released: false,
        };
        assert!(prepare_drag_start(snapshot, Some(bad_grab), &monitors).is_err());

        let bad_released_delta = FloatingDragHandoff {
            grab_offset_x: 48,
            grab_offset_y: 48,
            delta_x: 10_000,
            delta_y: 0,
            released: true,
        };
        assert!(prepare_drag_start(snapshot, Some(bad_released_delta), &monitors).is_err());
    }

    #[test]
    fn cross_monitor_drag_across_mixed_dpi_is_monotonic_and_never_jumps() {
        let monitors = mixed_dpi_monitors();
        let anchor = (0.5, 0.5);
        let mut current_scale = 1.5;
        let mut previous_center_x: Option<f64> = None;
        let mut scale_transitions = 0;

        for cursor_x in 1820..=2020 {
            let (rect, next_scale, _) = compute_drag_step(
                (cursor_x, 540),
                anchor,
                current_scale,
                &monitors,
                BALL_SIZE_DIP,
            );
            if (next_scale - current_scale).abs() > 1e-4 {
                scale_transitions += 1;
                current_scale = next_scale;
            }
            let center_x = rect.x as f64 + rect.width as f64 / 2.0;
            // Center must remain locked to the cursor within 1px across the DPI boundary.
            assert!(
                (center_x - cursor_x as f64).abs() <= 1.0,
                "cursor_x={cursor_x}, center_x={center_x}, rect={rect:?}"
            );
            if let Some(prev) = previous_center_x {
                assert!(
                    (center_x - prev).abs() <= 2.0,
                    "unexpected jump from {prev} to {center_x} at cursor_x={cursor_x}"
                );
            }
            previous_center_x = Some(center_x);
        }

        // Crossing once from 150% to 100% must transition DPI exactly once (zero ping-pong).
        assert_eq!(scale_transitions, 1);
        assert!((current_scale - 1.0).abs() < 1e-4);
    }

    #[test]
    fn edge_grab_hysteresis_prevents_boundary_ping_pong() {
        let monitors = mixed_dpi_monitors();
        let anchor = (0.1, 0.5);
        let mut current_scale = 1.5;
        let mut scale_transitions = 0;
        let mut previous_anchor_x: Option<f64> = None;

        for cursor_x in 1840..=2000 {
            let (rect, next_scale, _) = compute_drag_step(
                (cursor_x, 540),
                anchor,
                current_scale,
                &monitors,
                BALL_SIZE_DIP,
            );
            if (next_scale - current_scale).abs() > 1e-4 {
                scale_transitions += 1;
                current_scale = next_scale;
            }
            let anchor_x = rect.x as f64 + anchor.0 * rect.width as f64;
            assert!(
                (anchor_x - cursor_x as f64).abs() <= 1.5,
                "anchor drifted: cursor_x={cursor_x}, anchor_x={anchor_x}, rect={rect:?}"
            );
            if let Some(prev) = previous_anchor_x {
                assert!((anchor_x - prev).abs() <= 2.5);
            }
            previous_anchor_x = Some(anchor_x);
        }

        assert_eq!(scale_transitions, 1);
        assert!((current_scale - 1.0).abs() < 1e-4);
    }

    #[test]
    fn supports_negative_coordinate_secondary_monitors() {
        let monitors = vec![
            DragMonitor {
                key: "LEFT".to_string(),
                x: -1920,
                y: -120,
                width: 1920,
                height: 1080,
                work_x: -1920,
                work_y: -120,
                work_width: 1920,
                work_height: 1040,
                scale_factor: 1.0,
            },
            DragMonitor {
                key: "PRIMARY".to_string(),
                x: 0,
                y: 0,
                width: 2560,
                height: 1440,
                work_x: 0,
                work_y: 0,
                work_width: 2560,
                work_height: 1400,
                scale_factor: 1.25,
            },
        ];

        let mut scale = 1.25;
        let mut transitions = 0;
        for cursor_x in (-120..=120).rev() {
            let (rect, next_scale, owner) =
                compute_drag_step((cursor_x, 400), (0.5, 0.5), scale, &monitors, BALL_SIZE_DIP);
            if (next_scale - scale).abs() > 1e-4 {
                transitions += 1;
                scale = next_scale;
            }
            assert!(owner.is_some());
            assert!((rect.x as f64 + rect.width as f64 / 2.0 - cursor_x as f64).abs() <= 1.0);
        }
        assert_eq!(transitions, 1);
        assert!((scale - 1.0).abs() < 1e-4);
        let final_owner = select_monitor_for_rect(
            PhysicalRect {
                x: -152,
                y: 368,
                width: 64,
                height: 64,
            },
            &monitors,
        );
        assert_eq!(final_owner.map(|m| m.key.as_str()), Some("LEFT"));
    }
}
