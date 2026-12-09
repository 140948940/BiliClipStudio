use crate::models::schema::{BiliAuthStatus, BiliQrCodeSession, BiliQrPollResult};
use anyhow::{anyhow, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::Path;

const BILI_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const AUTH_MAGIC_HEADER: &[u8; 8] = b"BCSAUTH1";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedBiliAuth {
    cookie: String,
    uid: Option<u64>,
    uname: Option<String>,
    vip_status: u8,
}

#[derive(Deserialize)]
struct QrGenResp {
    code: i64,
    data: Option<QrGenData>,
}

#[derive(Deserialize)]
struct QrGenData {
    url: String,
    qrcode_key: String,
}

#[derive(Deserialize)]
struct QrPollResp {
    data: Option<QrPollData>,
}

#[derive(Deserialize)]
struct QrPollData {
    code: i64,
    #[serde(default)]
    message: String,
    #[serde(default)]
    url: String,
}

#[derive(Deserialize)]
struct NavResp {
    data: Option<NavData>,
}

#[derive(Deserialize)]
struct NavData {
    #[serde(rename = "isLogin", default)]
    is_login: bool,
    mid: Option<u64>,
    uname: Option<String>,
    #[serde(rename = "vipStatus", default)]
    vip_status: u8,
}

#[cfg(target_os = "windows")]
mod dpapi {
    use anyhow::{anyhow, Result};
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x01;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    /// 使用 Windows DPAPI（绑定当前系统登录用户密钥）加密敏感登录凭证。
    pub fn encrypt_bytes(plain: &[u8]) -> Result<Vec<u8>> {
        let mut input = plain.to_vec();
        let in_blob = DataBlob {
            cb_data: u32::try_from(input.len())
                .map_err(|_| anyhow!("登录凭证长度超限"))?,
            pb_data: input.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err(anyhow!("Windows DPAPI 加密登录凭证失败"));
        }
        let cipher = unsafe {
            std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec()
        };
        unsafe {
            LocalFree(out_blob.pb_data.cast::<c_void>());
        }
        Ok(cipher)
    }

    /// 使用 Windows DPAPI 解密当前系统登录用户加密的凭证密文。
    pub fn decrypt_bytes(cipher: &[u8]) -> Result<Vec<u8>> {
        let mut input = cipher.to_vec();
        let in_blob = DataBlob {
            cb_data: u32::try_from(input.len())
                .map_err(|_| anyhow!("密文长度超限"))?,
            pb_data: input.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err(anyhow!("Windows DPAPI 解密登录凭证失败"));
        }
        let plain = unsafe {
            std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec()
        };
        unsafe {
            LocalFree(out_blob.pb_data.cast::<c_void>());
        }
        Ok(plain)
    }
}

#[cfg(not(target_os = "windows"))]
mod dpapi {
    use anyhow::Result;

    fn derive_stream_byte(seed: &[u8], idx: usize) -> u8 {
        let mut acc: u64 = 0x9E37_79B9_7F4A_7C15 ^ (idx as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        for &b in seed {
            acc = acc.wrapping_mul(0x94D0_49BB_1331_11EB) ^ u64::from(b);
            acc ^= acc >> 30;
        }
        (acc & 0xFF) as u8
    }

    pub fn encrypt_bytes(plain: &[u8]) -> Result<Vec<u8>> {
        let nonce = *uuid::Uuid::new_v4().as_bytes();
        let mut seed = nonce.to_vec();
        seed.extend_from_slice(std::env::var("USER").unwrap_or_default().as_bytes());
        let mut out = Vec::with_capacity(nonce.len() + plain.len());
        out.extend_from_slice(&nonce);
        for (i, &b) in plain.iter().enumerate() {
            out.push(b ^ derive_stream_byte(&seed, i));
        }
        Ok(out)
    }

    pub fn decrypt_bytes(cipher: &[u8]) -> Result<Vec<u8>> {
        if cipher.len() < 16 {
            anyhow::bail!("加密凭证格式无效");
        }
        let nonce = &cipher[..16];
        let mut seed = nonce.to_vec();
        seed.extend_from_slice(std::env::var("USER").unwrap_or_default().as_bytes());
        let body = &cipher[16..];
        let mut out = Vec::with_capacity(body.len());
        for (i, &b) in body.iter().enumerate() {
            out.push(b ^ derive_stream_byte(&seed, i));
        }
        Ok(out)
    }
}

fn decode_encrypted_auth(raw: &[u8]) -> Option<PersistedBiliAuth> {
    let cipher = raw.strip_prefix(AUTH_MAGIC_HEADER)?;
    let plain = dpapi::decrypt_bytes(cipher).ok()?;
    serde_json::from_slice::<PersistedBiliAuth>(&plain).ok()
}

fn migrate_plaintext_if_present(auth_file: &Path) -> Option<PersistedBiliAuth> {
    let mut legacy_candidates = Vec::new();
    if let Some(work_root) = auth_file.parent() {
        legacy_candidates.push(work_root.join("bili_auth.json"));
        if let Some(legacy_root) = crate::core::workspace_store::find_legacy_work_root(work_root) {
            legacy_candidates.push(legacy_root.join("bili_auth.dat"));
            legacy_candidates.push(legacy_root.join("bili_auth.json"));
        }
    }

    for candidate in legacy_candidates {
        if !candidate.is_file() || candidate == auth_file {
            continue;
        }
        let Ok(bytes) = std::fs::read(&candidate) else {
            continue;
        };
        let parsed = if bytes.starts_with(AUTH_MAGIC_HEADER) {
            decode_encrypted_auth(&bytes)
        } else {
            serde_json::from_slice::<PersistedBiliAuth>(&bytes).ok()
        };
        if let Some(saved) = parsed {
            if !saved.cookie.trim().is_empty() {
                let status = BiliAuthStatus {
                    logged_in: true,
                    uid: saved.uid,
                    uname: saved.uname.clone(),
                    vip_status: saved.vip_status,
                };
                if persist_bili_auth(auth_file, &saved.cookie, &status).is_ok() {
                    // 迁移加密完成后立即删除旧明文 bili_auth.json，杜绝明文残留
                    if candidate
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.eq_ignore_ascii_case("json"))
                        .unwrap_or(false)
                    {
                        let _ = std::fs::remove_file(&candidate);
                    }
                }
                return Some(saved);
            }
        }
    }
    None
}

/// 从本地加密文件读取已保存的 B 站登录 Cookie 与用户信息（自动无感迁移并销毁旧明文 `bili_auth.json`）。
pub fn load_persisted_bili_auth(auth_file: &Path) -> (Option<String>, BiliAuthStatus) {
    let loaded = if auth_file.is_file() {
        std::fs::read(auth_file)
            .ok()
            .and_then(|bytes| {
                if bytes.starts_with(AUTH_MAGIC_HEADER) {
                    decode_encrypted_auth(&bytes)
                } else {
                    // 兼容历史明文内容：立即原地转为密文覆写
                    let plain = serde_json::from_slice::<PersistedBiliAuth>(&bytes).ok()?;
                    let status = BiliAuthStatus {
                        logged_in: true,
                        uid: plain.uid,
                        uname: plain.uname.clone(),
                        vip_status: plain.vip_status,
                    };
                    let _ = persist_bili_auth(auth_file, &plain.cookie, &status);
                    Some(plain)
                }
            })
    } else {
        migrate_plaintext_if_present(auth_file)
    };

    let Some(saved) = loaded else {
        return (None, logged_out_status());
    };
    if saved.cookie.trim().is_empty() {
        return (None, logged_out_status());
    }
    (
        Some(saved.cookie),
        BiliAuthStatus {
            logged_in: true,
            uid: saved.uid,
            uname: saved.uname,
            vip_status: saved.vip_status,
        },
    )
}

/// 返回未登录状态结构体。
pub fn logged_out_status() -> BiliAuthStatus {
    BiliAuthStatus {
        logged_in: false,
        uid: None,
        uname: None,
        vip_status: 0,
    }
}

/// 将 B 站登录 Cookie 与昵称信息加密（Windows DPAPI 用户密钥保护）后持久化落盘，不可直接明文查看。
pub fn persist_bili_auth(auth_file: &Path, cookie: &str, status: &BiliAuthStatus) -> Result<()> {
    if let Some(parent) = auth_file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let payload = PersistedBiliAuth {
        cookie: cookie.to_string(),
        uid: status.uid,
        uname: status.uname.clone(),
        vip_status: status.vip_status,
    };
    let plain_json = serde_json::to_vec(&payload)?;
    let cipher = dpapi::encrypt_bytes(&plain_json)?;
    let mut out = Vec::with_capacity(AUTH_MAGIC_HEADER.len() + cipher.len());
    out.extend_from_slice(AUTH_MAGIC_HEADER);
    out.extend_from_slice(&cipher);
    std::fs::write(auth_file, out)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(auth_file, std::fs::Permissions::from_mode(0o600));
    }

    // 若同目录下存在旧明文 bili_auth.json，一并清理
    if let Some(parent) = auth_file.parent() {
        let old_plain = parent.join("bili_auth.json");
        if old_plain != auth_file && old_plain.is_file() {
            let _ = std::fs::remove_file(old_plain);
        }
    }
    Ok(())
}

/// 清除本地加密登录凭证文件及任何历史明文残留。
pub fn clear_persisted_bili_auth(auth_file: &Path) {
    if auth_file.is_file() {
        let _ = std::fs::remove_file(auth_file);
    }
    if let Some(parent) = auth_file.parent() {
        let old_plain = parent.join("bili_auth.json");
        if old_plain.is_file() {
            let _ = std::fs::remove_file(old_plain);
        }
    }
}

/// 向 B 站官方接口申请 App 扫码登录二维码。
pub async fn generate_bili_qr(client: &Client) -> Result<BiliQrCodeSession> {
    let resp = client
        .get("https://passport.bilibili.com/x/passport-login/web/qrcode/generate")
        .header("User-Agent", BILI_UA)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?
        .json::<QrGenResp>()
        .await?;

    if resp.code != 0 {
        return Err(anyhow!("申请 B 站登录二维码失败 (code={})", resp.code));
    }
    let data = resp
        .data
        .ok_or_else(|| anyhow!("B 站登录二维码响应缺少 data"))?;
    Ok(BiliQrCodeSession {
        url: data.url,
        qrcode_key: data.qrcode_key,
    })
}

/// 校验 Cookie 有效性并查询当前 B 站登录账号昵称与大会员状态。
pub async fn verify_bili_cookie(client: &Client, cookie: &str) -> Result<BiliAuthStatus> {
    let clean = cookie.trim();
    if clean.is_empty() {
        return Ok(logged_out_status());
    }
    let resp = client
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header("User-Agent", BILI_UA)
        .header("Referer", "https://www.bilibili.com/")
        .header("Cookie", clean)
        .send()
        .await?
        .json::<NavResp>()
        .await?;

    let Some(data) = resp.data else {
        return Ok(logged_out_status());
    };
    if !data.is_login {
        return Ok(logged_out_status());
    }
    Ok(BiliAuthStatus {
        logged_in: true,
        uid: data.mid,
        uname: data.uname,
        vip_status: data.vip_status,
    })
}

fn extract_cookies_from_headers_and_url(
    headers: &reqwest::header::HeaderMap,
    redirect_url: &str,
) -> String {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for val in headers.get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = val.to_str() {
            if let Some(first) = s.split(';').next() {
                if let Some((k, v)) = first.split_once('=') {
                    let key = k.trim().to_string();
                    let val_str = v.trim().to_string();
                    if !key.is_empty() && !pairs.iter().any(|(ek, _)| ek == &key) {
                        pairs.push((key, val_str));
                    }
                }
            }
        }
    }
    if let Some((_, query)) = redirect_url.split_once('?') {
        for kv in query.split('&') {
            if let Some((k, v)) = kv.split_once('=') {
                let key = k.trim();
                if matches!(
                    key,
                    "SESSDATA" | "bili_jct" | "DedeUserID" | "DedeUserID__ckMd5" | "sid"
                ) && !pairs.iter().any(|(ek, _)| ek == key)
                {
                    pairs.push((key.to_string(), v.trim().to_string()));
                }
            }
        }
    }
    pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

/// 轮询 B 站扫码登录状态；扫码确认后返回完整 Cookie 与账号信息。
pub async fn poll_bili_qr(
    client: &Client,
    qrcode_key: &str,
) -> Result<(BiliQrPollResult, Option<String>)> {
    let url = format!(
        "https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key={qrcode_key}"
    );
    let resp = client
        .get(&url)
        .header("User-Agent", BILI_UA)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await?;

    let headers = resp.headers().clone();
    let parsed = resp.json::<QrPollResp>().await?;
    let data = parsed
        .data
        .ok_or_else(|| anyhow!("扫码轮询响应缺少 data"))?;

    match data.code {
        86101 => Ok((
            BiliQrPollResult {
                status: "waiting".to_string(),
                message: "请使用哔哩哔哩手机 App 扫描二维码".to_string(),
                auth: None,
            },
            None,
        )),
        86090 => Ok((
            BiliQrPollResult {
                status: "scanned".to_string(),
                message: "已扫码，请在手机端点击确认登录".to_string(),
                auth: None,
            },
            None,
        )),
        86038 => Ok((
            BiliQrPollResult {
                status: "expired".to_string(),
                message: "二维码已过期，请刷新重新扫码".to_string(),
                auth: None,
            },
            None,
        )),
        0 => {
            let cookie = extract_cookies_from_headers_and_url(&headers, &data.url);
            if cookie.is_empty() {
                return Err(anyhow!("扫码成功但未能提取有效 SESSDATA Cookie"));
            }
            let auth = verify_bili_cookie(client, &cookie).await?;
            Ok((
                BiliQrPollResult {
                    status: "confirmed".to_string(),
                    message: format!(
                        "登录成功：{}",
                        auth.uname.as_deref().unwrap_or("B站用户")
                    ),
                    auth: Some(auth),
                },
                Some(cookie),
            ))
        }
        other => Ok((
            BiliQrPollResult {
                status: "waiting".to_string(),
                message: format!("等待确认 ({other}: {})", data.message),
                auth: None,
            },
            None,
        )),
    }
}
