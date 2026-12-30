mod hw_encoders;
mod logger;
mod paths;
mod proxy_tunnel;
mod recordings;
mod relay_hub;
mod stream_manager;
mod telewebion;

use axum::body::Body;
use axum::extract::{Multipart, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::Utc;
use futures_util::TryStreamExt;
use paths::AppPaths;
use rust_embed::RustEmbed;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use stream_manager::{ProxyTestReq, StreamManager};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

#[derive(RustEmbed)]
#[folder = "../public"]
#[exclude = "preview/*"]
struct PublicAssets;

#[derive(Clone)]
struct AppState {
    sm: Arc<StreamManager>,
}

async fn serve_embedded(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let rel = if raw.is_empty() { "index.html" } else { raw };

    if let Some(file) = PublicAssets::get(rel) {
        let mime = mime_guess::from_path(rel).first_or_octet_stream();
        let mut resp = Response::new(Body::from(file.data.into_owned()));
        let headers = resp.headers_mut();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream")),
        );
        if rel == "sw.js" || rel == "manifest.json" || rel == "index.html" {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache, no-store, must-revalidate"));
        } else {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
        }
        return resp;
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

async fn serve_disk_file(base_dir: &Path, filename: &str, headers: &HeaderMap, no_cache: bool, download: bool) -> Response {
    let safe_name = match Path::new(filename).file_name().and_then(|n| n.to_str()) {
        Some(n) => n,
        None => return (StatusCode::BAD_REQUEST, "Invalid filename").into_response(),
    };
    let full = base_dir.join(safe_name);
    let mut file = match File::open(&full).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::NOT_FOUND, "Not Found").into_response(),
    };
    let meta = match file.metadata().await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "Not Found").into_response(),
    };
    let total_len = meta.len();
    let mime = if safe_name.to_lowercase().ends_with(".m3u8") {
        "application/vnd.apple.mpegurl; charset=utf-8".to_string()
    } else if safe_name.to_lowercase().ends_with(".ts") {
        "video/mp2t".to_string()
    } else {
        mime_guess::from_path(safe_name).first_or_octet_stream().to_string()
    };

    // Support HTTP Range requests for smooth MP4 seeking inside the archive modal
    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            if let Some((start_s, end_s)) = spec.split_once('-') {
                let start = start_s.trim().parse::<u64>().unwrap_or(0);
                let end = end_s
                    .trim()
                    .parse::<u64>()
                    .ok()
                    .filter(|&e| e < total_len)
                    .unwrap_or_else(|| total_len.saturating_sub(1));
                if start <= end && start < total_len {
                    let chunk_len = end - start + 1;
                    if file.seek(std::io::SeekFrom::Start(start)).await.is_ok() {
                        let limited = file.take(chunk_len);
                        let body = Body::from_stream(ReaderStream::new(limited));
                        let mut resp = Response::builder()
                            .status(StatusCode::PARTIAL_CONTENT)
                            .header(header::CONTENT_TYPE, &mime)
                            .header(header::ACCEPT_RANGES, "bytes")
                            .header(header::CONTENT_LENGTH, chunk_len.to_string())
                            .header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, end, total_len))
                            .body(body)
                            .unwrap();
                        if no_cache {
                            resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache, no-store, must-revalidate"));
                        }
                        return resp;
                    }
                }
            }
        }
    }

    let body = Body::from_stream(ReaderStream::new(file));
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, &mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, total_len.to_string());
    if no_cache {
        builder = builder.header(header::CACHE_CONTROL, "no-cache, no-store, must-revalidate");
    }
    if download {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", safe_name),
        );
    }
    builder.body(body).unwrap()
}

async fn preview_handler(State(st): State<AppState>, AxumPath(name): AxumPath<String>, headers: HeaderMap) -> Response {
    serve_disk_file(&st.sm.paths.preview_dir, &name, &headers, true, false).await
}

async fn uploads_handler(State(st): State<AppState>, AxumPath(name): AxumPath<String>, headers: HeaderMap) -> Response {
    serve_disk_file(&st.sm.paths.uploads_dir, &name, &headers, false, false).await
}

async fn recordings_static_handler(State(st): State<AppState>, AxumPath(name): AxumPath<String>, headers: HeaderMap) -> Response {
    serve_disk_file(&st.sm.paths.recordings_dir, &name, &headers, false, false).await
}

async fn api_status(State(st): State<AppState>) -> Json<Value> {
    Json(st.sm.get_status_snapshot())
}

async fn api_start(State(st): State<AppState>, body: Option<Json<Value>>) -> Response {
    let cfg = body.map(|b| b.0).unwrap_or(json!({}));
    let res = st.sm.start_stream(cfg).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if ok {
        (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": res["message"],
                "encoder": res["encoder"],
                "encoderLabel": res["encoderLabel"]
            })),
        )
            .into_response()
    } else {
        let code = StatusCode::from_u16(res.get("status").and_then(|v| v.as_u64()).unwrap_or(400) as u16)
            .unwrap_or(StatusCode::BAD_REQUEST);
        (code, Json(json!({ "success": false, "message": res["message"] }))).into_response()
    }
}

async fn api_stop(State(st): State<AppState>) -> Json<Value> {
    let res = st.sm.stop_stream();
    Json(json!({ "success": true, "message": res["message"] }))
}

async fn api_restart(State(st): State<AppState>, body: Option<Json<Value>>) -> Response {
    let cfg = body.map(|b| b.0);
    let res = st.sm.restart_stream(cfg).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if ok {
        (StatusCode::OK, Json(json!({ "success": true, "message": res["message"] }))).into_response()
    } else {
        (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": res["message"] }))).into_response()
    }
}

async fn api_record_start(State(st): State<AppState>, body: Option<Json<Value>>) -> Response {
    let split = body
        .as_ref()
        .and_then(|b| b.get("autoSplitMinutes"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let res = st.sm.start_manual_recording_with_opts(split, "record");
    if res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        (StatusCode::OK, Json(json!({ "success": true, "message": res["message"], "filename": res["filename"] }))).into_response()
    } else {
        (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": res["message"] }))).into_response()
    }
}

async fn api_record_stop(State(st): State<AppState>) -> Response {
    let res = st.sm.stop_manual_recording();
    if res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        (StatusCode::OK, Json(json!({ "success": true, "message": res["message"], "filename": res["filename"] }))).into_response()
    } else {
        (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": res["message"] }))).into_response()
    }
}

async fn api_recordings(State(st): State<AppState>) -> Json<Value> {
    let items = recordings::list_recordings(&st.sm.paths.recordings_dir);
    Json(json!({ "success": true, "recordings": items }))
}

async fn api_recordings_download(State(st): State<AppState>, AxumPath(name): AxumPath<String>, headers: HeaderMap) -> Response {
    serve_disk_file(&st.sm.paths.recordings_dir, &name, &headers, false, true).await
}

async fn api_recordings_delete(State(st): State<AppState>, AxumPath(name): AxumPath<String>) -> Response {
    let Some(safe) = Path::new(&name).file_name() else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "نام فایل نامعتبر است." }))).into_response();
    };
    let full = st.sm.paths.recordings_dir.join(safe);
    if full.exists() {
        if fs::remove_file(&full).is_ok() {
            return (StatusCode::OK, Json(json!({ "success": true, "message": "فایل با موفقیت حذف شد." }))).into_response();
        }
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "success": false, "message": "خطا در حذف فایل." }))).into_response();
    }
    (StatusCode::NOT_FOUND, Json(json!({ "success": false, "message": "فایل یافت نشد." }))).into_response()
}

async fn api_upload_overlay(State(st): State<AppState>, mut multipart: Multipart) -> Response {
    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() != Some("overlay") {
            continue;
        }
        let orig = field.file_name().unwrap_or("overlay.png").to_string();
        let ext = Path::new(&orig)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| format!(".{}", s.to_lowercase()))
            .unwrap_or_default();
        if ![".png", ".jpg", ".jpeg", ".webp", ".gif", ".webm", ".mp4", ".mov", ".mkv"].contains(&ext.as_str()) {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "success": false, "message": "فرمت فایل مجاز نیست." })),
            )
                .into_response();
        }
        let bytes = match field.bytes().await {
            Ok(b) if b.len() <= 120 * 1024 * 1024 => b,
            _ => {
                return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "خطا در دریافت فایل." }))).into_response();
            }
        };
        let filename = format!("overlay_{}{}", Utc::now().timestamp_millis(), ext);
        let target = st.sm.paths.uploads_dir.join(&filename);
        if fs::write(&target, &bytes).is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "success": false, "message": "خطا در ذخیره فایل." }))).into_response();
        }
        logger::append_log(&format!("[سیستم] تصویر بارگذاری شد: {}", filename));
        return (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "message": "تصویر با موفقیت بارگذاری شد.",
                "filePath": format!("/uploads/{}", filename),
                "filename": filename,
                "originalName": orig
            })),
        )
            .into_response();
    }
    (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "فایلی ارسال نشده است." }))).into_response()
}

async fn api_delete_overlay(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let Some(fname) = body.get("filename").and_then(|v| v.as_str()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "نام فایل الزامی است." }))).into_response();
    };
    if let Some(safe) = Path::new(fname).file_name() {
        let target = st.sm.paths.uploads_dir.join(safe);
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
    }
    (StatusCode::OK, Json(json!({ "success": true, "message": "تصویر با موفقیت حذف شد." }))).into_response()
}

async fn api_overlay_live_update(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    st.sm.update_active_overlays(body.get("overlays").cloned());
    Json(json!({ "success": true, "message": "مشخصات لایه‌ها ثبت شد." }))
}

async fn api_upload_media(State(st): State<AppState>, mut multipart: Multipart) -> Response {
    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() != Some("media") {
            continue;
        }
        let orig = field.file_name().unwrap_or("media.mp4").to_string();
        let ext = Path::new(&orig)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| format!(".{}", s.to_lowercase()))
            .unwrap_or_default();
        if ![".mp4", ".mkv", ".mov", ".webm", ".avi", ".flv", ".ts", ".gif"].contains(&ext.as_str()) {
            return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "فرمت ویدیو مجاز نیست." }))).into_response();
        }
        let bytes = match field.bytes().await {
            Ok(b) if b.len() <= 500 * 1024 * 1024 => b,
            _ => return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "حجم فایل بیش از حد مجاز است." }))).into_response(),
        };
        let filename = format!("media_{}{}", Utc::now().timestamp_millis(), ext);
        let target = st.sm.paths.uploads_dir.join(&filename);
        if fs::write(&target, &bytes).is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "success": false, "message": "خطا در ذخیره فایل." }))).into_response();
        }
        let size_mb = format!("{:.2}", (bytes.len() as f64) / 1_048_576.0);
        logger::append_log(&format!("[سیستم] ویدیوی محلی بارگذاری شد: {}", filename));
        return (
            StatusCode::OK,
            Json(json!({
                "success": true,
                "filename": filename,
                "originalName": orig,
                "sizeMb": size_mb,
                "message": "فایل ویدیو با موفقیت بارگذاری شد."
            })),
        )
            .into_response();
    }
    (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "فایلی ارسال نشده است." }))).into_response()
}

async fn api_encoders(State(st): State<AppState>) -> Json<Value> {
    let mut v = st.sm.get_encoders_info();
    if let Some(obj) = v.as_object_mut() { obj.insert("success".into(), json!(true)); }
    Json(v)
}

async fn api_devices(State(st): State<AppState>) -> Json<Value> {
    let mut v = st.sm.get_capture_devices_info();
    if let Some(obj) = v.as_object_mut() { obj.insert("success".into(), json!(true)); }
    Json(v)
}

async fn api_destination_toggle(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let mut res = st.sm.toggle_destination_live(body).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(obj) = res.as_object_mut() { obj.insert("success".into(), json!(ok)); }
    if ok {
        (StatusCode::OK, Json(res)).into_response()
    } else {
        (StatusCode::BAD_REQUEST, Json(res)).into_response()
    }
}

async fn api_audio_update(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let mut res = st.sm.set_live_audio_state(body).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(obj) = res.as_object_mut() { obj.insert("success".into(), json!(ok)); }
    (StatusCode::OK, Json(res)).into_response()
}

async fn api_replay_save(State(st): State<AppState>, body: Option<Json<Value>>) -> Response {
    let secs = body
        .as_ref()
        .and_then(|b| b.get("seconds"))
        .and_then(|v| v.as_u64())
        .unwrap_or(30);
    let mut res = st.sm.save_replay_buffer(secs);
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(obj) = res.as_object_mut() { obj.insert("success".into(), json!(ok)); }
    if ok {
        (StatusCode::OK, Json(res)).into_response()
    } else {
        let code = StatusCode::from_u16(res.get("status").and_then(|v| v.as_u64()).unwrap_or(400) as u16)
            .unwrap_or(StatusCode::BAD_REQUEST);
        (code, Json(res)).into_response()
    }
}

async fn api_tw_build_zone_mask(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let mut res = st.sm.build_custom_zone_mask(body).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(obj) = res.as_object_mut() { obj.insert("success".into(), json!(ok)); }
    if ok {
        (StatusCode::OK, Json(res)).into_response()
    } else {
        let code = StatusCode::from_u16(res.get("status").and_then(|v| v.as_u64()).unwrap_or(400) as u16)
            .unwrap_or(StatusCode::BAD_REQUEST);
        (code, Json(res)).into_response()
    }
}

async fn api_scene_switch(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let scene = body.get("scene").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if scene.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "نام سکانس الزامی است." }))).into_response();
    }
    let cfg = body.get("config").cloned();
    let transition = body.get("transition").and_then(|v| v.as_str()).unwrap_or("cut");
    let res = st.sm.switch_scene(scene, cfg, transition).await;
    (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "message": res["message"],
            "currentScene": res["currentScene"],
            "appliedLive": res["appliedLive"]
        })),
    )
        .into_response()
}

async fn api_proxy_detect() -> Json<Value> {
    let det = proxy_tunnel::detect_system_proxy("www.instagram.com", 443).await;
    let mut v = serde_json::to_value(det).unwrap_or(json!({ "found": false }));
    if let Some(obj) = v.as_object_mut() {
        obj.insert("success".to_string(), json!(true));
    }
    Json(v)
}

async fn api_proxy_test(body: Option<Json<ProxyTestReq>>) -> Response {
    let req = body.map(|b| b.0).unwrap_or(ProxyTestReq { url: None, host: None, port: None });
    let host = req.host.unwrap_or_else(|| "www.instagram.com".to_string());
    let port = req.port.unwrap_or(443);

    match req.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => {
            let det = proxy_tunnel::detect_system_proxy(&host, port).await;
            if !det.found {
                return (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": "هیچ پروکسی محلی فعالی پیدا نشد." }))).into_response();
            }
            let u = det.url.clone().unwrap_or_default();
            let lat = det.latency_ms.unwrap_or(0);
            (
                StatusCode::OK,
                Json(json!({
                    "success": true,
                    "message": format!("پروکسی سیستم خودکار شناسایی و متصل شد ({} • {}ms).", u, lat),
                    "proxy": u,
                    "url": u,
                    "latencyMs": lat,
                    "type": det.ptype,
                    "source": det.source
                })),
            )
                .into_response()
        }
        Some(url) => match proxy_tunnel::test_proxy_connection(url, &host, port).await {
            Ok((norm, ptype, lat)) => (
                StatusCode::OK,
                Json(json!({
                    "success": true,
                    "message": format!("اتصال پروکسی برقرار شد ({} • {}ms).", norm, lat),
                    "proxy": norm,
                    "type": ptype,
                    "latencyMs": lat
                })),
            )
                .into_response(),
            Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "success": false, "message": e }))).into_response(),
        },
    }
}

async fn api_tw_channels() -> Json<Value> {
    let mut cat = telewebion::get_channels_catalog();
    if let Some(obj) = cat.as_object_mut() {
        obj.insert("success".to_string(), json!(true));
    }
    Json(cat)
}

async fn api_tw_resolve(Json(body): Json<Value>) -> Response {
    let input = body.get("input").and_then(|v| v.as_str()).unwrap_or("");
    let quality = body.get("quality").and_then(|v| v.as_str()).unwrap_or("720p");
    let mut res = telewebion::resolve_telewebion_stream(input, quality).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(obj) = res.as_object_mut() {
        obj.insert("success".to_string(), json!(ok));
    }
    if ok {
        (StatusCode::OK, Json(res)).into_response()
    } else {
        let code = StatusCode::from_u16(res.get("status").and_then(|v| v.as_u64()).unwrap_or(400) as u16)
            .unwrap_or(StatusCode::BAD_REQUEST);
        (code, Json(res)).into_response()
    }
}

async fn api_tw_preview_start(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let mut res = st.sm.start_telewebion_preview(body).await;
    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(obj) = res.as_object_mut() {
        obj.insert("success".to_string(), json!(ok));
    }
    if ok {
        (StatusCode::OK, Json(res)).into_response()
    } else {
        let code = StatusCode::from_u16(res.get("status").and_then(|v| v.as_u64()).unwrap_or(400) as u16)
            .unwrap_or(StatusCode::BAD_REQUEST);
        (code, Json(res)).into_response()
    }
}

async fn api_tw_preview_stop(State(st): State<AppState>) -> Json<Value> {
    let res = st.sm.stop_telewebion_preview();
    Json(json!({ "success": true, "message": res["message"] }))
}

async fn api_tw_proxy(Query(params): Query<HashMap<String, String>>) -> Response {
    let target = params.get("url").map(|s| s.trim()).unwrap_or("");
    if target.is_empty() || !telewebion::is_allowed_proxy_url(target) {
        return (StatusCode::FORBIDDEN, "آدرس درخواست‌شده مجاز نیست.").into_response();
    }
    let upstream = match telewebion::HTTP_CLIENT
        .get(target)
        .header("Referer", "https://telewebion.ir/")
        .header("Origin", "https://telewebion.ir")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("خطای ارتباط با تلوبیون: {}", e)).into_response(),
    };
    if !upstream.status().is_success() && upstream.status().as_u16() != 206 {
        return (upstream.status(), "پاسخ نامعتبر از تلوبیون").into_response();
    }
    let final_url = upstream.url().to_string();
    let ctype = upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    let is_playlist = ctype.contains("mpegurl") || ctype.contains("m3u") || final_url.to_lowercase().contains(".m3u8");

    if is_playlist {
        let text = match upstream.text().await {
            Ok(t) => t,
            Err(e) => return (StatusCode::BAD_GATEWAY, e.to_string()).into_response(),
        };
        if !text.contains("#EXTM3U") {
            return (StatusCode::BAD_GATEWAY, "پلی‌لیست HLS نامعتبر است.").into_response();
        }
        let rewritten = telewebion::rewrite_and_trim_playlist(&text, &final_url, 10);
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache, no-store, must-revalidate, max-age=0")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Body::from(rewritten))
            .unwrap();
    }

    let status = upstream.status();
    let mime = if !ctype.is_empty() {
        ctype
    } else if final_url.to_lowercase().contains(".ts") {
        "video/mp2t".to_string()
    } else {
        "application/octet-stream".to_string()
    };
    let stream = upstream.bytes_stream().map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=30")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Body::from_stream(stream))
        .unwrap()
}

#[tokio::main]
async fn main() {
    let paths = AppPaths::init();
    paths.clean_preview_files();
    let sm = Arc::new(StreamManager::new(paths.clone()));
    let state = AppState { sm: Arc::clone(&sm) };

    let port: u16 = env::var("PORT").ok().and_then(|s| s.parse().ok()).unwrap_or(3000);
    let host_str = env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let addr: SocketAddr = format!("{}:{}", host_str, port)
        .parse()
        .unwrap_or_else(|_| SocketAddr::from(([127, 0, 0, 1], port)));

    let app = Router::new()
        .route("/preview/:name", get(preview_handler))
        .route("/uploads/:name", get(uploads_handler))
        .route("/recordings/:name", get(recordings_static_handler))
        .route("/api/status", get(api_status))
        .route("/api/start", post(api_start))
        .route("/api/stop", post(api_stop))
        .route("/api/restart", post(api_restart))
        .route("/api/record/start", post(api_record_start))
        .route("/api/record/stop", post(api_record_stop))
        .route("/api/recordings", get(api_recordings))
        .route("/api/recordings/download/:name", get(api_recordings_download))
        .route("/api/recordings/:name", delete(api_recordings_delete))
        .route("/api/upload-overlay", post(api_upload_overlay))
        .route("/api/upload-media", post(api_upload_media))
        .route("/api/delete-overlay", post(api_delete_overlay))
        .route("/api/overlay/live-update", post(api_overlay_live_update))
        .route("/api/scene/switch", post(api_scene_switch))
        .route("/api/encoders", get(api_encoders))
        .route("/api/devices", get(api_devices))
        .route("/api/destination/toggle", post(api_destination_toggle))
        .route("/api/audio/update", post(api_audio_update))
        .route("/api/replay/save", post(api_replay_save))
        .route("/api/proxy/detect", get(api_proxy_detect))
        .route("/api/proxy/test", post(api_proxy_test))
        .route("/api/telewebion/channels", get(api_tw_channels))
        .route("/api/telewebion/resolve", post(api_tw_resolve))
        .route("/api/telewebion/preview-start", post(api_tw_preview_start))
        .route("/api/telewebion/preview-stop", post(api_tw_preview_stop))
        .route("/api/telewebion/build-zone-mask", post(api_tw_build_zone_mask))
        .route("/api/telewebion/proxy", get(api_tw_proxy))
        .fallback(serve_embedded)
        .with_state(state);

    println!("====================================================");
    println!("PrySt Rust Studio Server running at http://{}", addr);
    if let Some(ff) = paths.find_ffmpeg() {
        println!("FFmpeg engine active: {}", ff.display());
    }
    println!("Ultra-light native Rust + Embedded Assets Ready.");
    println!("====================================================");

    let listener = tokio::net::TcpListener::bind(addr).await.expect("Failed to bind port");
    let sm_shutdown = Arc::clone(&sm);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            sm_shutdown.cleanup_on_exit();
        })
        .await
        .expect("Server error");
}
