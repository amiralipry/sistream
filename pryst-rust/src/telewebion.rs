use once_cell::sync::Lazy;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Duration;
use url::Url;

pub const TELEWEBION_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
pub const TELEWEBION_FFMPEG_HEADERS: &str = "Referer: https://telewebion.ir/\r\nOrigin: https://telewebion.ir\r\n";

static ALLOWED_CUSTOM_ORIGINS: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));

pub static HTTP_CLIENT: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .user_agent(TELEWEBION_USER_AGENT)
        .timeout(Duration::from_secs(12))
        .danger_accept_invalid_certs(false)
        .build()
        .expect("reqwest client")
});

#[derive(Clone, Debug, Serialize)]
pub struct ChannelInfo {
    pub slug: String,
    pub name: String,
    pub category: String,
    #[serde(rename = "categoryLabel")]
    pub category_label: String,
    #[serde(rename = "pageUrl")]
    pub page_url: String,
    #[serde(rename = "playlistUrl")]
    pub playlist_url: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct VariantInfo {
    pub key: String,
    pub label: String,
    pub resolution: String,
    pub width: u32,
    pub height: u32,
    pub bandwidth: u64,
    pub url: String,
    #[serde(rename = "proxyUrl")]
    pub proxy_url: String,
}

pub fn category_label(cat: &str) -> &'static str {
    match cat {
        "all" => "همه شبکه‌ها",
        "national" => "سراسری",
        "sports" => "ورزشی",
        "entertainment" => "تفریحی و فیلم",
        "news" => "خبری",
        "culture" => "فرهنگی و آموزشی",
        "international" => "برون‌مرزی",
        "provincial" => "استانی",
        _ => "سایر",
    }
}

pub fn get_channels() -> Vec<ChannelInfo> {
    let raw: &[(&str, &str, &str)] = &[
        ("tv1", "شبکه یک", "national"),
        ("tv2", "شبکه دو", "national"),
        ("tv3", "شبکه سه", "national"),
        ("tv4", "شبکه چهار", "national"),
        ("tehran", "شبکه تهران (پنج)", "national"),
        ("ofogh", "شبکه افق", "national"),
        ("omid", "شبکه امید", "national"),
        ("sepehr", "شبکه سپهر", "national"),
        ("varzesh", "شبکه ورزش", "sports"),
        ("nasim", "شبکه نسیم", "entertainment"),
        ("hdtest", "شبکه تماشا", "entertainment"),
        ("ifilm", "آی‌فیلم فارسی", "entertainment"),
        ("namayesh", "شبکه نمایش", "entertainment"),
        ("pooya", "شبکه پویا و نهال", "entertainment"),
        ("irinn", "شبکه خبر", "news"),
        ("irinn2", "شبکه خبر ۲", "news"),
        ("mostanad", "شبکه مستند", "culture"),
        ("amouzesh", "شبکه آموزش", "culture"),
        ("salamat", "شبکه سلامت", "culture"),
        ("quran", "شبکه قرآن و معارف", "culture"),
        ("presstv", "پرس تی‌وی (Press TV)", "international"),
        ("alalam", "شبکه العالم", "international"),
        ("razavi", "خراسان رضوی", "provincial"),
        ("esfahan", "اصفهان", "provincial"),
        ("fars", "فارس", "provincial"),
        ("sahand", "سهند (آذربایجان شرقی)", "provincial"),
        ("sabalan", "سبلان (اردبیل)", "provincial"),
        ("baran", "باران (گیلان)", "provincial"),
        ("tabarestan", "طبرستان (مازندران)", "provincial"),
        ("khoozestan", "خوزستان", "provincial"),
        ("abadan", "آبادان", "provincial"),
        ("khalijefars", "خلیج فارس (هرمزگان)", "provincial"),
        ("bushehr", "بوشهر", "provincial"),
        ("kerman", "کرمان", "provincial"),
        ("hamoon", "هامون (سیستان و بلوچستان)", "provincial"),
        ("zagros", "زاگرس (کرمانشاه)", "provincial"),
        ("kordestan", "کردستان", "provincial"),
        ("mahabad", "مهاباد", "provincial"),
        ("ilam", "ایلام", "provincial"),
        ("aflak", "افلاک (لرستان)", "provincial"),
        ("aftab", "آفتاب (مرکزی)", "provincial"),
        ("alborz", "البرز", "provincial"),
        ("qazvin", "قزوین", "provincial"),
        ("noor", "نور (قم)", "provincial"),
        ("eshragh", "اشراق (زنجان)", "provincial"),
        ("semnan", "سمنان", "provincial"),
        ("taban", "تابان (یزد)", "provincial"),
        ("atrak", "اترک (خراسان شمالی)", "provincial"),
        ("kish", "کیش", "provincial"),
    ];
    raw.iter()
        .map(|(slug, name, cat)| ChannelInfo {
            slug: (*slug).to_string(),
            name: (*name).to_string(),
            category: (*cat).to_string(),
            category_label: category_label(cat).to_string(),
            page_url: format!("https://telewebion.ir/live/{}", slug),
            playlist_url: format!("https://ncdn.telewebion.ir/{}/live/playlist.m3u8", slug),
        })
        .collect()
}

pub fn get_channels_catalog() -> Value {
    let channels = get_channels();
    let cats: Vec<Value> = ["all", "national", "sports", "entertainment", "news", "culture", "international", "provincial"]
        .iter()
        .map(|id| json!({ "id": id, "label": category_label(id) }))
        .collect();
    json!({
        "channels": channels,
        "categories": cats
    })
}

fn is_telewebion_host(host: &str) -> bool {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^(?:[a-z0-9-]+\.)*telewebion\.(?:ir|com)$").unwrap());
    RE.is_match(host.trim())
}

fn is_private_host(host: &str) -> bool {
    let h = host.trim().to_lowercase().trim_matches(|c| c == '[' || c == ']').to_string();
    if h.is_empty() || h == "localhost" || h.ends_with(".local") || h.ends_with(".internal") || h == "0.0.0.0" || h == "::1" {
        return true;
    }
    if let Ok(ip) = h.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
            IpAddr::V6(v6) => v6.is_loopback(),
        };
    }
    false
}

pub fn is_allowed_proxy_url(raw: &str) -> bool {
    let Ok(u) = Url::parse(raw) else { return false; };
    if u.scheme() != "http" && u.scheme() != "https" {
        return false;
    }
    let Some(host) = u.host_str() else { return false; };
    if is_private_host(host) {
        return false;
    }
    if is_telewebion_host(host) {
        return true;
    }
    let origin = u.origin().ascii_serialization();
    ALLOWED_CUSTOM_ORIGINS
        .lock()
        .map(|s| s.contains(&origin))
        .unwrap_or(false)
}

pub fn make_proxy_url(target_url: &str) -> String {
    let enc = utf8_percent_encode(target_url, NON_ALPHANUMERIC).to_string();
    format!("/api/telewebion/proxy?url={}", enc)
}

pub fn rewrite_and_trim_playlist(text: &str, base_url: &str, keep_segments: usize) -> String {
    let Ok(base) = Url::parse(base_url) else { return text.to_string(); };
    let resolve_uri = |raw_uri: &str| -> String {
        base.join(raw_uri.trim())
            .map(|u| make_proxy_url(u.as_str()))
            .unwrap_or_else(|_| raw_uri.to_string())
    };
    static URI_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"URI="([^"]+)""#).unwrap());

    let lines: Vec<&str> = text.lines().collect();
    let is_media = text.contains("#EXTINF");

    let mut headers = Vec::new();
    let mut segments: Vec<Vec<String>> = Vec::new();
    let mut current_seg: Vec<String> = Vec::new();

    for line in &lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let rewritten = if trimmed.starts_with('#') {
            URI_RE
                .replace_all(trimmed, |caps: &regex::Captures| format!("URI=\"{}\"", resolve_uri(&caps[1])))
                .to_string()
        } else {
            resolve_uri(trimmed)
        };

        if !is_media {
            headers.push(rewritten);
            continue;
        }

        if trimmed.starts_with("#EXTINF") {
            if !current_seg.is_empty() {
                segments.push(std::mem::take(&mut current_seg));
            }
            current_seg.push(rewritten);
        } else if !current_seg.is_empty() {
            current_seg.push(rewritten);
            if !trimmed.starts_with('#') {
                segments.push(std::mem::take(&mut current_seg));
            }
        } else {
            headers.push(rewritten);
        }
    }
    if !current_seg.is_empty() {
        segments.push(current_seg);
    }

    if is_media && segments.len() > keep_segments && keep_segments > 0 {
        let drop_n = segments.len() - keep_segments;
        segments.drain(0..drop_n);
    }

    let mut out = headers;
    for seg in segments {
        out.extend(seg);
    }
    out.join("\n")
}

pub async fn resolve_telewebion_stream(input: &str, preferred_quality: &str) -> Value {
    let raw = input.trim();
    if raw.is_empty() {
        return json!({ "ok": false, "status": 400, "message": "لینک تلوبیون یا شناسه شبکه الزامی است." });
    }

    let channels = get_channels();
    let mut channel_name = "کانال تلوبیون".to_string();
    let mut slug = String::new();
    let playlist_url = if raw.starts_with("http://") || raw.starts_with("https://") {
        let Ok(u) = Url::parse(raw) else {
            return json!({ "ok": false, "status": 400, "message": "آدرس URL نامعتبر است." });
        };
        let host = u.host_str().unwrap_or("");
        if is_private_host(host) {
            return json!({ "ok": false, "status": 403, "message": "آدرس محلی/خصوصی مجاز نیست." });
        }
        if raw.contains(".m3u8") {
            let origin = u.origin().ascii_serialization();
            if let Ok(mut set) = ALLOWED_CUSTOM_ORIGINS.lock() {
                set.insert(origin);
            }
            channel_name = "جریان مستقیم HLS".to_string();
            raw.to_string()
        } else {
            static SLUG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/live/([a-z0-9_-]+)").unwrap());
            if let Some(c) = SLUG_RE.captures(&raw.to_lowercase()) {
                slug = c[1].to_string();
                if let Some(ch) = channels.iter().find(|x| x.slug == slug) {
                    channel_name = ch.name.clone();
                }
                format!("https://ncdn.telewebion.ir/{}/live/playlist.m3u8", slug)
            } else {
                return json!({ "ok": false, "status": 400, "message": "لینک تلوبیون یا m3u8 معتبر نیست." });
            }
        }
    } else {
        slug = raw.to_lowercase();
        if let Some(ch) = channels.iter().find(|x| x.slug == slug) {
            channel_name = ch.name.clone();
            ch.playlist_url.clone()
        } else {
            format!("https://ncdn.telewebion.ir/{}/live/playlist.m3u8", slug)
        }
    };

    let resp = HTTP_CLIENT
        .get(&playlist_url)
        .header("Referer", "https://telewebion.ir/")
        .header("Origin", "https://telewebion.ir")
        .send()
        .await;

    let resp = match resp {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "status": 502, "message": format!("خطا در ارتباط با سرور تلوبیون: {}", e) }),
    };

    if !resp.status().is_success() {
        return json!({
            "ok": false,
            "status": 502,
            "message": format!("پاسخ نامعتبر از تلوبیون (کد {}).", resp.status().as_u16())
        });
    }

    let final_url = resp.url().to_string();
    let text = match resp.text().await {
        Ok(t) => t,
        Err(e) => return json!({ "ok": false, "status": 502, "message": format!("خطا در خواندن پلی‌لیست: {}", e) }),
    };

    if !text.contains("#EXTM3U") {
        return json!({ "ok": false, "status": 502, "message": "فهرست پخش HLS تلوبیون معتبر نیست." });
    }

    let base = Url::parse(&final_url).unwrap_or_else(|_| Url::parse(&playlist_url).unwrap());
    let mut variants = Vec::new();
    static BW_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"BANDWIDTH=(\d+)").unwrap());
    static RES_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"RESOLUTION=(\d+)x(\d+)").unwrap());

    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let mut i = 0;
    while i < lines.len() {
        if lines[i].starts_with("#EXT-X-STREAM-INF:") {
            let meta = lines[i];
            let bw = BW_RE.captures(meta).and_then(|c| c[1].parse::<u64>().ok()).unwrap_or(0);
            let (w, h) = RES_RE
                .captures(meta)
                .map(|c| (c[1].parse::<u32>().unwrap_or(0), c[2].parse::<u32>().unwrap_or(0)))
                .unwrap_or((0, 0));
            if let Some(next_uri) = lines.get(i + 1) {
                if !next_uri.starts_with('#') {
                    let abs = base.join(next_uri).map(|u| u.to_string()).unwrap_or_else(|_| (*next_uri).to_string());
                    let key = if h >= 1000 {
                        "1080p".to_string()
                    } else if h >= 700 {
                        "720p".to_string()
                    } else if h >= 450 {
                        "480p".to_string()
                    } else if h > 0 {
                        format!("{}p", h)
                    } else {
                        "auto".to_string()
                    };
                    let res_str = if w > 0 && h > 0 { format!("{}x{}", w, h) } else { key.clone() };
                    variants.push(VariantInfo {
                        label: if h > 0 { format!("{}p ({})", h, res_str) } else { "Auto".to_string() },
                        key,
                        resolution: res_str,
                        width: w,
                        height: h,
                        bandwidth: bw,
                        proxy_url: make_proxy_url(&abs),
                        url: abs,
                    });
                    i += 1;
                }
            }
        }
        i += 1;
    }

    if variants.is_empty() {
        variants.push(VariantInfo {
            key: "best".to_string(),
            label: "پخش مستقیم".to_string(),
            resolution: "720p".to_string(),
            width: 1280,
            height: 720,
            bandwidth: 0,
            proxy_url: make_proxy_url(&final_url),
            url: final_url.clone(),
        });
    } else {
        variants.sort_by(|a, b| b.height.cmp(&a.height).then(b.bandwidth.cmp(&a.bandwidth)));
    }

    let pref = preferred_quality.trim().to_lowercase();
    let selected = match pref.as_str() {
        "best" => variants.first().cloned().unwrap(),
        "lowest" => variants.last().cloned().unwrap(),
        "1080p" | "1080p50" => variants
            .iter()
            .find(|v| v.height >= 1000)
            .or_else(|| variants.first())
            .cloned()
            .unwrap(),
        "480p" => variants
            .iter()
            .find(|v| v.height <= 500 && v.height >= 400)
            .or_else(|| variants.last())
            .cloned()
            .unwrap(),
        "240p" => variants
            .iter()
            .find(|v| v.height <= 300)
            .or_else(|| variants.last())
            .cloned()
            .unwrap(),
        _ => variants
            .iter()
            .find(|v| v.height >= 700 && v.height < 1000)
            .or_else(|| variants.first())
            .cloned()
            .unwrap(),
    };

    json!({
        "ok": true,
        "slug": slug,
        "channelName": channel_name,
        "playlistUrl": final_url,
        "selectedVariant": selected,
        "variants": variants,
        "proxyUrl": selected.proxy_url
    })
}
