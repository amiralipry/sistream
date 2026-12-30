use crate::logger::append_log;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use once_cell::sync::Lazy;
use regex::Regex;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, SignatureScheme};
use serde::Serialize;
use std::collections::HashSet;
use std::env;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_rustls::TlsConnector;
use url::Url;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug)]
struct AcceptAnyCert;

impl ServerCertVerifier for AcceptAnyCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ED25519,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
        ]
    }
}

static TLS_CONNECTOR: Lazy<TlsConnector> = Lazy::new(|| {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cfg = ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptAnyCert))
        .with_no_client_auth();
    TlsConnector::from(Arc::new(cfg))
});

#[derive(Clone, Debug)]
pub struct ProxyConfig {
    pub ptype: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub normalized: String,
    pub source: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct DetectResult {
    pub found: bool,
    pub url: Option<String>,
    #[serde(rename = "type")]
    pub ptype: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub source: Option<String>,
    #[serde(rename = "latencyMs")]
    pub latency_ms: Option<u64>,
}

pub struct ProxyBridge {
    pub label: String,
    pub target_host: String,
    pub target_port: u16,
    pub use_tls: bool,
    pub local_url: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl ProxyBridge {
    pub fn close(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for ProxyBridge {
    fn drop(&mut self) {
        self.close();
    }
}

pub fn parse_proxy_url(raw: &str, source: &str) -> Result<ProxyConfig, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("آدرس پروکسی خالی است.".to_string());
    }
    let has_scheme = trimmed.contains("://");
    let normalized_in = if has_scheme {
        trimmed.to_string()
    } else {
        format!("socks5://{}", trimmed)
    };
    let parsed = Url::parse(&normalized_in)
        .map_err(|_| "فرمت آدرس پروکسی نامعتبر است (مثال: socks5://127.0.0.1:20808).".to_string())?;
    let scheme = parsed.scheme().to_lowercase();
    let ptype = match scheme.as_str() {
        "socks5" | "socks5h" | "socks" => "socks5".to_string(),
        "http" | "https" => "http".to_string(),
        _ => return Err(format!("پروتکل پروکسی پشتیبانی نمی‌شود: {}", scheme)),
    };
    let host = parsed.host_str().ok_or_else(|| "هاست پروکسی نامعتبر است.".to_string())?.to_string();
    let default_port = if ptype == "socks5" { 1080 } else { 8080 };
    let port = parsed.port().unwrap_or(default_port);
    let username = percent_encoding::percent_decode_str(parsed.username())
        .decode_utf8_lossy()
        .to_string();
    let password = percent_encoding::percent_decode_str(parsed.password().unwrap_or(""))
        .decode_utf8_lossy()
        .to_string();
    let normalized = format!("{}://{}:{}", ptype, host, port);
    Ok(ProxyConfig {
        ptype,
        host,
        port,
        username,
        password,
        normalized,
        source: source.to_string(),
    })
}

async fn open_socks5(cfg: &ProxyConfig, target_host: &str, target_port: u16, timeout_ms: u64) -> Result<TcpStream, String> {
    let addr = format!("{}:{}", cfg.host, cfg.port);
    let mut stream = tokio::time::timeout(Duration::from_millis(timeout_ms), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("عدم پاسخ از پروکسی SOCKS5 ({})", addr))?
        .map_err(|e| format!("خطا در اتصال به پروکسی SOCKS5: {}", e))?;
    let _ = stream.set_nodelay(true);

    let has_auth = !cfg.username.is_empty() || !cfg.password.is_empty();
    let greeting: &[u8] = if has_auth { &[0x05, 0x02, 0x00, 0x02] } else { &[0x05, 0x01, 0x00] };
    tokio::time::timeout(Duration::from_millis(timeout_ms), stream.write_all(greeting))
        .await
        .map_err(|_| "زمان انتظار ارسال به SOCKS5 تمام شد.".to_string())?
        .map_err(|e| e.to_string())?;

    let mut rep = [0u8; 2];
    tokio::time::timeout(Duration::from_millis(timeout_ms), stream.read_exact(&mut rep))
        .await
        .map_err(|_| "زمان انتظار پاسخ SOCKS5 تمام شد.".to_string())?
        .map_err(|e| e.to_string())?;
    if rep[0] != 0x05 {
        return Err("پاسخ نامعتبر از سرور SOCKS5.".to_string());
    }
    if rep[1] == 0x02 {
        let ub = cfg.username.as_bytes();
        let pb = cfg.password.as_bytes();
        let mut req = Vec::with_capacity(3 + ub.len() + pb.len());
        req.push(0x01);
        req.push(ub.len() as u8);
        req.extend_from_slice(ub);
        req.push(pb.len() as u8);
        req.extend_from_slice(pb);
        stream.write_all(&req).await.map_err(|e| e.to_string())?;
        let mut auth_rep = [0u8; 2];
        stream.read_exact(&mut auth_rep).await.map_err(|e| e.to_string())?;
        if auth_rep[1] != 0x00 {
            return Err("احراز هویت SOCKS5 رد شد.".to_string());
        }
    } else if rep[1] != 0x00 {
        return Err("روش احراز هویت SOCKS5 پذیرفته نشد.".to_string());
    }

    let hb = target_host.as_bytes();
    if hb.len() > 255 {
        return Err("نام هاست مقصد بیش از حد طولانی است.".to_string());
    }
    let mut creq = Vec::with_capacity(7 + hb.len());
    creq.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, hb.len() as u8]);
    creq.extend_from_slice(hb);
    creq.extend_from_slice(&target_port.to_be_bytes());
    stream.write_all(&creq).await.map_err(|e| e.to_string())?;

    let mut head = [0u8; 4];
    tokio::time::timeout(Duration::from_millis(timeout_ms), stream.read_exact(&mut head))
        .await
        .map_err(|_| "زمان انتظار اتصال SOCKS5 تمام شد.".to_string())?
        .map_err(|e| e.to_string())?;
    if head[0] != 0x05 || head[1] != 0x00 {
        return Err(format!("پروکسی SOCKS5 اتصال را رد کرد (کد: {}).", head[1]));
    }
    match head[3] {
        0x01 => {
            let mut rest = [0u8; 6];
            stream.read_exact(&mut rest).await.map_err(|e| e.to_string())?;
        }
        0x03 => {
            let mut l = [0u8; 1];
            stream.read_exact(&mut l).await.map_err(|e| e.to_string())?;
            let mut rest = vec![0u8; l[0] as usize + 2];
            stream.read_exact(&mut rest).await.map_err(|e| e.to_string())?;
        }
        0x04 => {
            let mut rest = [0u8; 18];
            stream.read_exact(&mut rest).await.map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    Ok(stream)
}

async fn open_http_connect(cfg: &ProxyConfig, target_host: &str, target_port: u16, timeout_ms: u64) -> Result<TcpStream, String> {
    let addr = format!("{}:{}", cfg.host, cfg.port);
    let mut stream = tokio::time::timeout(Duration::from_millis(timeout_ms), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("عدم پاسخ از پروکسی HTTP ({})", addr))?
        .map_err(|e| format!("خطا در اتصال به پروکسی HTTP: {}", e))?;
    let _ = stream.set_nodelay(true);

    let mut req = format!("CONNECT {}:{} HTTP/1.1\r\nHost: {}:{}\r\n", target_host, target_port, target_host, target_port);
    if !cfg.username.is_empty() || !cfg.password.is_empty() {
        let token = BASE64.encode(format!("{}:{}", cfg.username, cfg.password));
        req.push_str(&format!("Proxy-Authorization: Basic {}\r\n", token));
    }
    req.push_str("Proxy-Connection: keep-alive\r\n\r\n");

    tokio::time::timeout(Duration::from_millis(timeout_ms), stream.write_all(req.as_bytes()))
        .await
        .map_err(|_| "زمان انتظار ارسال به HTTP Proxy تمام شد.".to_string())?
        .map_err(|e| e.to_string())?;

    let mut buf = Vec::with_capacity(1024);
    let mut byte = [0u8; 1];
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    while buf.len() < 8192 {
        let remain = deadline.saturating_duration_since(Instant::now());
        if remain.is_zero() {
            return Err("زمان انتظار پاسخ HTTP Proxy تمام شد.".to_string());
        }
        let n = tokio::time::timeout(remain, stream.read(&mut byte))
            .await
            .map_err(|_| "زمان انتظار پاسخ HTTP Proxy تمام شد.".to_string())?
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("اتصال به HTTP Proxy بسته شد.".to_string());
        }
        buf.push(byte[0]);
        if buf.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let header = String::from_utf8_lossy(&buf);
    let status_line = header.lines().next().unwrap_or("");
    if !status_line.contains(" 200") {
        return Err(format!("پروکسی HTTP اتصال را رد کرد ({}).", status_line));
    }
    Ok(stream)
}

async fn open_raw_via_proxy(cfg: &ProxyConfig, target_host: &str, target_port: u16, timeout_ms: u64) -> Result<TcpStream, String> {
    if cfg.ptype == "socks5" {
        open_socks5(cfg, target_host, target_port, timeout_ms).await
    } else {
        open_http_connect(cfg, target_host, target_port, timeout_ms).await
    }
}

pub async fn create_rtmp_proxy_bridge(target_rtmp_url: &str, raw_proxy_url: &str, label: &str) -> Result<ProxyBridge, String> {
    let proxy_cfg = parse_proxy_url(raw_proxy_url, "bridge")?;
    let target = Url::parse(target_rtmp_url)
        .map_err(|_| format!("آدرس مقصد {} برای ایجاد تونل نامعتبر است.", label))?;
    let proto = target.scheme().to_lowercase();
    if proto != "rtmp" && proto != "rtmps" {
        return Err(format!("پروتکل {} پشتیبانی نمی‌شود.", proto));
    }
    let use_tls = proto == "rtmps";
    let target_host = target.host_str().ok_or_else(|| "هاست مقصد نامعتبر است.".to_string())?.to_string();
    let target_port = target.port().unwrap_or(if use_tls { 443 } else { 1935 });
    let mut path_and_query = target.path().to_string();
    if let Some(q) = target.query() {
        path_and_query.push('?');
        path_and_query.push_str(q);
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("خطا در ایجاد پورت محلی تونل: {}", e))?;
    let local_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let local_url = format!("rtmp://127.0.0.1:{}{}", local_port, path_and_query);

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let label_owned = label.to_string();
    let host_owned = target_host.clone();

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                accept_res = listener.accept() => {
                    let (mut client, _) = match accept_res {
                        Ok(pair) => pair,
                        Err(_) => break,
                    };
                    let _ = client.set_nodelay(true);
                    let cfg_c = proxy_cfg.clone();
                    let th = host_owned.clone();
                    let lbl = label_owned.clone();
                    tokio::spawn(async move {
                        let raw = match open_raw_via_proxy(&cfg_c, &th, target_port, 12_000).await {
                            Ok(s) => s,
                            Err(e) => {
                                append_log(&format!("[تونل پروکسی {}] {}", lbl, e));
                                return;
                            }
                        };
                        if use_tls {
                            let sni = match ServerName::try_from(th.clone()) {
                                Ok(s) => s,
                                Err(_) => {
                                    append_log(&format!("[تونل پروکسی {}] SNI نامعتبر: {}", lbl, th));
                                    return;
                                }
                            };
                            match tokio::time::timeout(Duration::from_secs(12), TLS_CONNECTOR.connect(sni, raw)).await {
                                Ok(Ok(mut tls_stream)) => {
                                    let _ = tokio::io::copy_bidirectional(&mut client, &mut tls_stream).await;
                                }
                                Ok(Err(e)) => append_log(&format!("[تونل پروکسی {}] خطای TLS: {}", lbl, e)),
                                Err(_) => append_log(&format!("[تونل پروکسی {}] Timeout در TLS Handshake", lbl)),
                            }
                        } else {
                            let mut raw = raw;
                            let _ = tokio::io::copy_bidirectional(&mut client, &mut raw).await;
                        }
                    });
                }
            }
        }
    });

    Ok(ProxyBridge {
        label: label.to_string(),
        target_host,
        target_port,
        use_tls,
        local_url,
        shutdown_tx: Some(shutdown_tx),
    })
}

pub async fn test_proxy_connection(raw_url: &str, test_host: &str, test_port: u16) -> Result<(String, String, u64), String> {
    let cfg = parse_proxy_url(raw_url, "manual")?;
    let start = Instant::now();
    let sock = open_raw_via_proxy(&cfg, test_host, test_port, 8000).await?;
    let latency = start.elapsed().as_millis() as u64;
    drop(sock);
    Ok((cfg.normalized, cfg.ptype, latency))
}

fn parse_windows_proxy_server(text: &str) -> Vec<ProxyConfig> {
    let mut out = Vec::new();
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return out;
    }
    if !trimmed.contains('=') {
        let cleaned = trimmed
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .trim_start_matches("socks5://")
            .trim_start_matches("socks://");
        if let Some((h, p_str)) = cleaned.rsplit_once(':') {
            if let Ok(port) = p_str.trim().parse::<u16>() {
                for ptype in ["http", "socks5"] {
                    out.push(ProxyConfig {
                        ptype: ptype.to_string(),
                        host: h.trim().to_string(),
                        port,
                        username: String::new(),
                        password: String::new(),
                        normalized: format!("{}://{}:{}", ptype, h.trim(), port),
                        source: "windows-registry".to_string(),
                    });
                }
            }
        }
        return out;
    }
    for part in trimmed.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            let ptype = if k.trim().to_lowercase().starts_with("socks") { "socks5" } else { "http" };
            if let Some((h, p_str)) = v.trim().rsplit_once(':') {
                if let Ok(port) = p_str.trim().parse::<u16>() {
                    out.push(ProxyConfig {
                        ptype: ptype.to_string(),
                        host: h.trim().to_string(),
                        port,
                        username: String::new(),
                        password: String::new(),
                        normalized: format!("{}://{}:{}", ptype, h.trim(), port),
                        source: "windows-registry".to_string(),
                    });
                }
            }
        }
    }
    out
}

fn read_windows_system_proxy() -> Vec<ProxyConfig> {
    let output = Command::new("reg")
        .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(out) = output else { return Vec::new(); };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    static RE_ENABLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)").unwrap());
    static RE_SERVER: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)ProxyServer\s+REG_SZ\s+(.+)").unwrap());
    let enabled = RE_ENABLE
        .captures(&text)
        .and_then(|c| u32::from_str_radix(&c[1], 16).ok())
        .map(|v| v == 1)
        .unwrap_or(false);
    if !enabled {
        return Vec::new();
    }
    match RE_SERVER.captures(&text) {
        Some(c) => parse_windows_proxy_server(c[1].trim()),
        None => Vec::new(),
    }
}

fn read_env_proxies() -> Vec<ProxyConfig> {
    let keys = ["ALL_PROXY", "all_proxy", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "SOCKS_PROXY", "socks_proxy"];
    let mut out = Vec::new();
    for k in keys {
        if let Ok(v) = env::var(k) {
            if let Ok(cfg) = parse_proxy_url(&v, &format!("env:{}", k)) {
                out.push(cfg);
            }
        }
    }
    out
}

async fn is_port_open(host: &str, port: u16) -> bool {
    matches!(
        tokio::time::timeout(Duration::from_millis(450), TcpStream::connect(format!("{}:{}", host, port))).await,
        Ok(Ok(_))
    )
}

pub async fn detect_system_proxy(test_host: &str, test_port: u16) -> DetectResult {
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    for c in read_windows_system_proxy() {
        if seen.insert(c.normalized.clone()) {
            candidates.push(c);
        }
    }
    for c in read_env_proxies() {
        if seen.insert(c.normalized.clone()) {
            candidates.push(c);
        }
    }

    if candidates.is_empty() {
        let common_ports: &[u16] = &[20808, 10808, 10809, 2080, 2081, 7890, 7891, 12334];
        for &port in common_ports {
            if is_port_open("127.0.0.1", port).await {
                for ptype in ["http", "socks5"] {
                    let c = ProxyConfig {
                        ptype: ptype.to_string(),
                        host: "127.0.0.1".to_string(),
                        port,
                        username: String::new(),
                        password: String::new(),
                        normalized: format!("{}://127.0.0.1:{}", ptype, port),
                        source: "port-scan".to_string(),
                    };
                    if seen.insert(c.normalized.clone()) {
                        candidates.push(c);
                    }
                }
            }
        }
    }

    for c in candidates {
        if !is_port_open(&c.host, c.port).await {
            continue;
        }
        let start = Instant::now();
        if let Ok(sock) = open_raw_via_proxy(&c, test_host, test_port, 4500).await {
            let latency = start.elapsed().as_millis() as u64;
            drop(sock);
            return DetectResult {
                found: true,
                url: Some(c.normalized),
                ptype: Some(c.ptype),
                host: Some(c.host),
                port: Some(c.port),
                source: Some(c.source),
                latency_ms: Some(latency),
            };
        }
    }

    DetectResult {
        found: false,
        url: None,
        ptype: None,
        host: None,
        port: None,
        source: None,
        latency_ms: None,
    }
}
