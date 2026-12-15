use crate::models::schema::{
    DanmakuDensityPoint, LiveDanmakuEntry, LiveEventsSnapshot, LiveGiftEntry, LiveGuardEntry,
    LiveSuperChatEntry,
};
use anyhow::{bail, Result};
use flate2::read::ZlibDecoder;
use futures_util::{SinkExt, StreamExt};
use reqwest::Client;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use tokio_util::sync::CancellationToken;

const BILI_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const WBI_MIXIN_TAB: [usize; 32] = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
    28, 14, 39, 12, 38, 41, 13,
];

/// 单条实时弹幕记录。
#[derive(Debug, Clone, PartialEq)]
pub struct DanmakuItem {
    /// 距离录制起点的秒数偏移。
    pub offset_sec: f64,
    /// 弹幕模式（1=滚动，4=底部，5=顶部）。
    pub mode: u8,
    /// 字号（默认 25）。
    pub font_size: u8,
    /// RGB 整数色值（如 16777215 白色）。
    pub color: u32,
    /// 发送 Unix 秒级时间戳。
    pub send_timestamp: i64,
    /// 发送者哈希或 UID 标识。
    pub user_hash: String,
    /// 弹幕正文。
    pub text: String,
}

/// 直播弹幕、SC（醒目留言）、礼物与大航海录制器（参考 BililiveRecorder XML 规范并实时产出 JSON/前端快照）。
#[derive(Debug, Default, Clone)]
pub struct DanmakuRecorder {
    room_id: u64,
    bucket_sec: u64,
    items: Vec<DanmakuItem>,
    danmaku_entries: Vec<LiveDanmakuEntry>,
    super_chats: Vec<LiveSuperChatEntry>,
    gifts: Vec<LiveGiftEntry>,
    guards: Vec<LiveGuardEntry>,
    xml_path: Option<String>,
    events_json_path: Option<String>,
}

impl DanmakuRecorder {
    /// 创建绑定指定直播间的弹幕与互动事件录制器（默认 5 秒统计桶）。
    pub fn new(room_id: u64) -> Self {
        Self {
            room_id,
            bucket_sec: 5,
            items: Vec::new(),
            danmaku_entries: Vec::new(),
            super_chats: Vec::new(),
            gifts: Vec::new(),
            guards: Vec::new(),
            xml_path: None,
            events_json_path: None,
        }
    }

    /// 绑定落盘 XML 与 JSON 路径（用于前端实时展示与复制）。
    pub fn set_output_paths(&mut self, xml_path: String, events_json_path: String) {
        self.xml_path = Some(xml_path);
        self.events_json_path = Some(events_json_path);
    }

    /// 追加一条实时弹幕（兼容单测与纯弹幕写入）。
    pub fn push(&mut self, item: DanmakuItem) {
        let uid = item.user_hash.parse::<u64>().unwrap_or(0);
        self.danmaku_entries.push(LiveDanmakuEntry {
            offset_sec: item.offset_sec,
            timestamp: item.send_timestamp,
            uid,
            user_name: if item.user_hash.is_empty() {
                "观众".to_string()
            } else {
                item.user_hash.clone()
            },
            color: item.color,
            text: item.text.clone(),
        });
        self.items.push(item);
    }

    /// 追加带用户名的完整弹幕条目。
    pub fn push_danmaku_entry(&mut self, item: DanmakuItem, uid: u64, user_name: String) {
        self.danmaku_entries.push(LiveDanmakuEntry {
            offset_sec: item.offset_sec,
            timestamp: item.send_timestamp,
            uid,
            user_name,
            color: item.color,
            text: item.text.clone(),
        });
        self.items.push(item);
    }

    /// 追加一条醒目留言 (SuperChat / SC)。
    pub fn push_super_chat(&mut self, entry: LiveSuperChatEntry) {
        self.super_chats.push(entry);
    }

    /// 追加一条付费礼物记录。
    pub fn push_gift(&mut self, entry: LiveGiftEntry) {
        self.gifts.push(entry);
    }

    /// 追加一条大航海（舰长/提督/总督）记录。
    pub fn push_guard(&mut self, entry: LiveGuardEntry) {
        self.guards.push(entry);
    }

    /// 返回当前已记录弹幕总数。
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// 判断当前是否尚无弹幕记录。
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// 导出供前端实时面板与画布叠加预览展示的弹幕与 SC 快照（最近 400 条弹幕 + 全量 SC 与上舰）。
    pub fn snapshot(&self) -> LiveEventsSnapshot {
        let recent_start = self.danmaku_entries.len().saturating_sub(400);
        LiveEventsSnapshot {
            room_id: self.room_id,
            danmaku_xml_path: self.xml_path.clone(),
            events_json_path: self.events_json_path.clone(),
            danmaku_count: self.items.len(),
            super_chat_count: self.super_chats.len(),
            gift_count: self.gifts.len(),
            guard_count: self.guards.len(),
            recent_danmaku: self.danmaku_entries[recent_start..].to_vec(),
            super_chats: self.super_chats.clone(),
            guards: self.guards.clone(),
        }
    }

    /// 序列化为标准 BililiveRecorder 兼容 XML（同时包含 `<d>` 弹幕、`<sc>` 醒目留言、`<gift>` 礼物与 `<guard>` 上舰）。
    pub fn to_bilibili_xml(&self) -> String {
        let cap = 256
            + self.items.len() * 88
            + self.super_chats.len() * 140
            + self.gifts.len() * 110
            + self.guards.len() * 110;
        let mut xml = String::with_capacity(cap);
        xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        xml.push_str("<i>\n");
        xml.push_str("  <chatserver>chat.bilibili.com</chatserver>\n");
        xml.push_str(&format!("  <chatid>{}</chatid>\n", self.room_id));
        xml.push_str("  <mission>0</mission>\n");
        xml.push_str(&format!("  <maxlimit>{}</maxlimit>\n", self.items.len().max(1000)));
        xml.push_str("  <source>biliclip-studio</source>\n");

        for (idx, item) in self.items.iter().enumerate() {
            let escaped = escape_xml(&item.text);
            xml.push_str(&format!(
                "  <d p=\"{:.3},{},{},{},{},0,{},{}\">{}</d>\n",
                item.offset_sec.max(0.0),
                item.mode,
                item.font_size,
                item.color,
                item.send_timestamp,
                escape_xml(&item.user_hash),
                idx + 1,
                escaped
            ));
        }

        for sc in &self.super_chats {
            xml.push_str(&format!(
                "  <sc ts=\"{:.3}\" user=\"{}\" uid=\"{}\" price=\"{:.2}\" time=\"{}\">{}</sc>\n",
                sc.offset_sec.max(0.0),
                escape_xml(&sc.user_name),
                sc.uid,
                sc.price_cny,
                sc.duration_sec,
                escape_xml(&sc.message)
            ));
        }

        for gift in &self.gifts {
            xml.push_str(&format!(
                "  <gift ts=\"{:.3}\" user=\"{}\" uid=\"{}\" giftname=\"{}\" giftcount=\"{}\" cny=\"{:.2}\"/>\n",
                gift.offset_sec.max(0.0),
                escape_xml(&gift.user_name),
                gift.uid,
                escape_xml(&gift.gift_name),
                gift.count,
                gift.price_cny
            ));
        }

        for guard in &self.guards {
            xml.push_str(&format!(
                "  <guard ts=\"{:.3}\" user=\"{}\" uid=\"{}\" level=\"{}\" count=\"{}\" cny=\"{:.2}\"/>\n",
                guard.offset_sec.max(0.0),
                escape_xml(&guard.user_name),
                guard.uid,
                guard.guard_level,
                guard.count,
                guard.price_cny
            ));
        }

        xml.push_str("</i>\n");
        xml
    }

    /// 将完整弹幕、SC、礼物与上舰记录序列化为结构化 JSON（便于二创筛选高能 SC 与归档）。
    pub fn to_events_json(&self) -> Result<String> {
        let payload = serde_json::json!({
            "roomId": self.room_id,
            "danmakuCount": self.items.len(),
            "superChatCount": self.super_chats.len(),
            "giftCount": self.gifts.len(),
            "guardCount": self.guards.len(),
            "superChats": self.super_chats,
            "guards": self.guards,
            "gifts": self.gifts,
            "danmaku": self.danmaku_entries,
        });
        Ok(serde_json::to_string_pretty(&payload)?)
    }

    /// 原子化将预序列化好的 XML 与 JSON 文本刷写至磁盘（完全无锁执行磁盘 I/O，严禁持锁落盘）。
    pub fn write_serialized_to_disk(
        xml_path: &Path,
        json_path: &Path,
        xml_content: &str,
        json_content: &str,
    ) -> Result<()> {
        if let Some(parent) = xml_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let xml_tmp = xml_path.with_extension("xml.tmp");
        std::fs::write(&xml_tmp, xml_content)?;
        let _ = std::fs::rename(&xml_tmp, xml_path).or_else(|_| {
            std::fs::write(xml_path, xml_content)?;
            let _ = std::fs::remove_file(&xml_tmp);
            Ok::<(), std::io::Error>(())
        });

        let json_tmp = json_path.with_extension("json.tmp");
        std::fs::write(&json_tmp, json_content)?;
        let _ = std::fs::rename(&json_tmp, json_path).or_else(|_| {
            std::fs::write(json_path, json_content)?;
            let _ = std::fs::remove_file(&json_tmp);
            Ok::<(), std::io::Error>(())
        });
        Ok(())
    }

    /// 生成刷盘所需的 `(xml, json, 弹幕密度曲线)` 内存快照，供调用方在释放锁后安全写入磁盘。
    pub fn prepare_flush_bundle(&self) -> Result<(String, String, Vec<DanmakuDensityPoint>)> {
        Ok((
            self.to_bilibili_xml(),
            self.to_events_json()?,
            self.compute_density_curve(),
        ))
    }

    /// 原子化将 `_danmaku.xml` 与 `_events.json` 刷写至磁盘（便捷入口，单测与收尾复用）。
    pub fn flush_to_disk(&self, xml_path: &Path, json_path: &Path) -> Result<()> {
        let xml = self.to_bilibili_xml();
        let json = self.to_events_json()?;
        Self::write_serialized_to_disk(xml_path, json_path, &xml, &json)
    }

    /// 按每 5 秒时间窗聚合弹幕数量并计算归一化高能曲线（0.0 ~ 1.0）。
    pub fn compute_density_curve(&self) -> Vec<DanmakuDensityPoint> {
        if self.items.is_empty() && self.super_chats.is_empty() {
            return Vec::new();
        }
        let mut counts: BTreeMap<u64, u32> = BTreeMap::new();
        let mut max_bucket: u64 = 0;

        for item in &self.items {
            let sec = item.offset_sec.max(0.0).floor() as u64;
            let bucket = (sec / self.bucket_sec) * self.bucket_sec;
            max_bucket = max_bucket.max(bucket);
            *counts.entry(bucket).or_insert(0) += 1;
        }
        for sc in &self.super_chats {
            let sec = sc.offset_sec.max(0.0).floor() as u64;
            let bucket = (sec / self.bucket_sec) * self.bucket_sec;
            max_bucket = max_bucket.max(bucket);
            *counts.entry(bucket).or_insert(0) += 5;
        }

        let peak = counts.values().copied().max().unwrap_or(1).max(1) as f64;
        let mut points = Vec::new();
        let mut cursor = 0u64;
        while cursor <= max_bucket {
            let count = counts.get(&cursor).copied().unwrap_or(0);
            points.push(DanmakuDensityPoint {
                offset_sec: cursor,
                count,
                intensity: (count as f64) / peak,
            });
            cursor += self.bucket_sec;
        }
        points
    }
}

/// 转义 XML 文本保留字符（同时剔除非法 XML 1.0 控制字符）。
pub fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if ch.is_control() && !matches!(ch, '\t' | '\n' | '\r') {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 纯 Rust RFC-1321 MD5（供 B 站 WBI 签名 `w_rid` 计算，零额外依赖）。
pub fn md5_hex(input: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0) = (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
    for chunk in msg.as_chunks::<64>().0 {
        let mut m = [0u32; 16];
        for (i, w) in m.iter_mut().enumerate() {
            let off = i * 4;
            *w = u32::from_le_bytes([chunk[off], chunk[off + 1], chunk[off + 2], chunk[off + 3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(temp.rotate_left(S[i]));
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = String::with_capacity(32);
    for word in [a0, b0, c0, d0] {
        for byte in word.to_le_bytes() {
            out.push_str(&format!("{byte:02x}"));
        }
    }
    out
}

/// 根据 B 站 WBI `img_key` + `sub_key` 派生 32 位 `mixin_key`。
pub fn derive_wbi_mixin_key(img_key: &str, sub_key: &str) -> String {
    let raw: Vec<char> = format!("{img_key}{sub_key}").chars().collect();
    WBI_MIXIN_TAB
        .iter()
        .filter_map(|&idx| raw.get(idx).copied())
        .collect()
}

/// 解析单条 B 站弹幕/SC/礼物/上舰 JSON 消息并写入 `DanmakuRecorder`。
pub fn ingest_bilibili_json_message(
    raw_json: &str,
    offset_sec: f64,
    recorder: &mut DanmakuRecorder,
) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_json) else {
        return;
    };
    let Some(cmd) = val.get("cmd").and_then(|c| c.as_str()) else {
        return;
    };
    let now_ts = chrono::Utc::now().timestamp();

    if cmd == "DANMU_MSG" || cmd.starts_with("DANMU_MSG:") {
        let Some(text) = val.pointer("/info/1").and_then(|v| v.as_str()) else {
            return;
        };
        if text.trim().is_empty() {
            return;
        }
        let mode = val.pointer("/info/0/1").and_then(|v| v.as_u64()).unwrap_or(1) as u8;
        let font_size = val.pointer("/info/0/2").and_then(|v| v.as_u64()).unwrap_or(25) as u8;
        let color = val
            .pointer("/info/0/3")
            .and_then(|v| v.as_u64())
            .unwrap_or(16_777_215) as u32;
        let ts_ms = val.pointer("/info/0/4").and_then(|v| v.as_i64()).unwrap_or(0);
        let send_ts = if ts_ms > 1_000_000_000_000 {
            ts_ms / 1000
        } else if ts_ms > 0 {
            ts_ms
        } else {
            now_ts
        };
        let uid = val.pointer("/info/2/0").and_then(|v| v.as_u64()).unwrap_or(0);
        let uname = val
            .pointer("/info/2/1")
            .and_then(|v| v.as_str())
            .unwrap_or("观众")
            .to_string();
        recorder.push_danmaku_entry(
            DanmakuItem {
                offset_sec,
                mode,
                font_size,
                color,
                send_timestamp: send_ts,
                user_hash: uid.to_string(),
                text: text.to_string(),
            },
            uid,
            uname,
        );
    } else if cmd == "SUPER_CHAT_MESSAGE" || cmd == "SUPER_CHAT_MESSAGE_JPN" {
        let message = val
            .pointer("/data/message")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if message.is_empty() {
            return;
        }
        let uid = val.pointer("/data/uid").and_then(|v| v.as_u64()).unwrap_or(0);
        let user_name = val
            .pointer("/data/user_info/uname")
            .and_then(|v| v.as_str())
            .unwrap_or("SC观众")
            .to_string();
        let price_cny = val.pointer("/data/price").and_then(|v| v.as_f64()).unwrap_or(30.0);
        let duration_sec = val.pointer("/data/time").and_then(|v| v.as_u64()).unwrap_or(60) as u32;
        let ts = val.pointer("/data/ts").and_then(|v| v.as_i64()).unwrap_or(now_ts);
        recorder.push_super_chat(LiveSuperChatEntry {
            offset_sec,
            timestamp: ts,
            uid,
            user_name,
            price_cny,
            duration_sec,
            message,
        });
    } else if cmd == "SEND_GIFT" {
        let coin_type = val
            .pointer("/data/coin_type")
            .and_then(|v| v.as_str())
            .unwrap_or("silver");
        if coin_type != "gold" {
            return;
        }
        let uid = val.pointer("/data/uid").and_then(|v| v.as_u64()).unwrap_or(0);
        let user_name = val
            .pointer("/data/uname")
            .and_then(|v| v.as_str())
            .unwrap_or("观众")
            .to_string();
        let gift_name = val
            .pointer("/data/giftName")
            .and_then(|v| v.as_str())
            .unwrap_or("礼物")
            .to_string();
        let count = val.pointer("/data/num").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
        let total_coin = val.pointer("/data/total_coin").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let ts = val.pointer("/data/timestamp").and_then(|v| v.as_i64()).unwrap_or(now_ts);
        recorder.push_gift(LiveGiftEntry {
            offset_sec,
            timestamp: ts,
            uid,
            user_name,
            gift_name,
            count,
            price_cny: (total_coin / 1000.0 * 100.0).round() / 100.0,
        });
    } else if cmd == "GUARD_BUY" {
        let uid = val.pointer("/data/uid").and_then(|v| v.as_u64()).unwrap_or(0);
        let user_name = val
            .pointer("/data/username")
            .and_then(|v| v.as_str())
            .unwrap_or("大航海")
            .to_string();
        let guard_level = val
            .pointer("/data/guard_level")
            .and_then(|v| v.as_u64())
            .unwrap_or(3) as u8;
        let guard_name = match guard_level {
            1 => "总督",
            2 => "提督",
            _ => "舰长",
        }
        .to_string();
        let count = val.pointer("/data/num").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
        let price = val.pointer("/data/price").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let ts = val.pointer("/data/start_time").and_then(|v| v.as_i64()).unwrap_or(now_ts);
        recorder.push_guard(LiveGuardEntry {
            offset_sec,
            timestamp: ts,
            uid,
            user_name,
            guard_level,
            guard_name,
            count,
            price_cny: (price / 1000.0 * 100.0).round() / 100.0,
        });
    }
}

/// 构造 B 站直播 WebSocket 二进制协议帧（op=7 鉴权包、op=2 心跳包）。
pub fn encode_bilibili_ws_packet(op: u32, payload: &[u8]) -> Vec<u8> {
    let total_len = (16 + payload.len()) as u32;
    let mut buf = Vec::with_capacity(total_len as usize);
    buf.extend_from_slice(&total_len.to_be_bytes());
    buf.extend_from_slice(&16u16.to_be_bytes());
    buf.extend_from_slice(&1u16.to_be_bytes());
    buf.extend_from_slice(&op.to_be_bytes());
    buf.extend_from_slice(&1u32.to_be_bytes());
    buf.extend_from_slice(payload);
    buf
}

/// 解码 B 站直播 WebSocket 二进制帧（自动递归解包 protover=2 的 zlib 压缩聚合帧），提取所有 JSON 消息体。
pub fn decode_bilibili_ws_messages(frame: &[u8]) -> Result<Vec<String>> {
    let mut messages = Vec::new();
    let mut offset = 0usize;

    while offset + 16 <= frame.len() {
        let packet_len = u32::from_be_bytes([
            frame[offset],
            frame[offset + 1],
            frame[offset + 2],
            frame[offset + 3],
        ]) as usize;
        let header_len = u16::from_be_bytes([frame[offset + 4], frame[offset + 5]]) as usize;
        let protover = u16::from_be_bytes([frame[offset + 6], frame[offset + 7]]);
        let op = u32::from_be_bytes([
            frame[offset + 8],
            frame[offset + 9],
            frame[offset + 10],
            frame[offset + 11],
        ]);

        if packet_len < header_len || offset + packet_len > frame.len() {
            bail!("非法 B 站 WebSocket 帧长度: packet_len={packet_len}");
        }
        let body = &frame[(offset + header_len)..(offset + packet_len)];

        if protover == 2 {
            let mut decoder = ZlibDecoder::new(body);
            let mut decompressed = Vec::new();
            decoder.read_to_end(&mut decompressed)?;
            let nested = decode_bilibili_ws_messages(&decompressed)?;
            messages.extend(nested);
        } else if op == 5 {
            if let Ok(text) = String::from_utf8(body.to_vec()) {
                messages.push(text);
            }
        }

        offset += packet_len;
    }

    Ok(messages)
}

#[derive(Deserialize)]
struct SpiResp {
    data: Option<SpiData>,
}
#[derive(Deserialize)]
struct SpiData {
    b_3: Option<String>,
}
#[derive(Deserialize)]
struct NavWbiResp {
    data: Option<NavWbiData>,
}
#[derive(Deserialize)]
struct NavWbiData {
    wbi_img: Option<NavWbiImg>,
}
#[derive(Deserialize)]
struct NavWbiImg {
    img_url: String,
    sub_url: String,
}
#[derive(Deserialize)]
struct DanmuInfoResp {
    data: Option<DanmuInfoData>,
}
#[derive(Deserialize)]
struct DanmuInfoData {
    token: String,
    host_list: Vec<DanmuHostItem>,
}
#[derive(Deserialize)]
struct DanmuHostItem {
    host: String,
    wss_port: u16,
}

fn extract_cookie_value(cookie: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}=");
    for part in cookie.split(';') {
        let trimmed = part.trim();
        if let Some(val) = trimmed.strip_prefix(&prefix) {
            let clean = val.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn url_stem(url: &str) -> String {
    url.rsplit('/')
        .next()
        .unwrap_or("")
        .split('.')
        .next()
        .unwrap_or("")
        .to_string()
}

struct DanmuWsAuthInfo {
    ws_urls: Vec<String>,
    token: String,
    buvid: String,
    uid: u64,
}

async fn fetch_danmu_ws_auth(
    client: &Client,
    room_id: u64,
    cookie: Option<&str>,
) -> Result<DanmuWsAuthInfo> {
    let mut cookie_str = cookie.unwrap_or("").trim().to_string();
    let uid = extract_cookie_value(&cookie_str, "DedeUserID")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);

    let mut buvid = extract_cookie_value(&cookie_str, "buvid3").unwrap_or_default();
    if buvid.is_empty() {
        if let Ok(resp) = client
            .get("https://api.bilibili.com/x/frontend/finger/spi")
            .header("User-Agent", BILI_UA)
            .header("Referer", "https://live.bilibili.com/")
            .send()
            .await
        {
            if let Ok(parsed) = resp.json::<SpiResp>().await {
                if let Some(b3) = parsed.data.and_then(|d| d.b_3) {
                    buvid = b3;
                }
            }
        }
    }
    if !buvid.is_empty() && !cookie_str.contains("buvid3=") {
        if !cookie_str.is_empty() {
            cookie_str.push_str("; ");
        }
        cookie_str.push_str(&format!("buvid3={buvid}"));
    }

    let mut nav_req = client
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header("User-Agent", BILI_UA)
        .header("Referer", "https://live.bilibili.com/");
    if !cookie_str.is_empty() {
        nav_req = nav_req.header("Cookie", &cookie_str);
    }
    let nav_resp = nav_req.send().await?.json::<NavWbiResp>().await?;
    let wbi_img = nav_resp
        .data
        .and_then(|d| d.wbi_img)
        .ok_or_else(|| anyhow::anyhow!("获取 B 站 WBI 签名密钥失败"))?;
    let mixin_key = derive_wbi_mixin_key(&url_stem(&wbi_img.img_url), &url_stem(&wbi_img.sub_url));
    let wts = chrono::Utc::now().timestamp();
    let query = format!("id={room_id}&type=0&wts={wts}");
    let w_rid = md5_hex(format!("{query}{mixin_key}").as_bytes());
    let dm_url = format!(
        "https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?{query}&w_rid={w_rid}"
    );

    let mut dm_req = client
        .get(&dm_url)
        .header("User-Agent", BILI_UA)
        .header("Referer", "https://live.bilibili.com/");
    if !cookie_str.is_empty() {
        dm_req = dm_req.header("Cookie", &cookie_str);
    }
    let dm_resp = dm_req.send().await?.json::<DanmuInfoResp>().await?;
    let data = dm_resp
        .data
        .ok_or_else(|| anyhow::anyhow!("获取 B 站弹幕服务器令牌失败"))?;

    let mut ws_urls: Vec<String> = data
        .host_list
        .into_iter()
        .map(|h| format!("wss://{}:{}/sub", h.host, h.wss_port))
        .collect();
    if ws_urls.is_empty() {
        ws_urls.push("wss://broadcastlv.chat.bilibili.com:443/sub".to_string());
    }

    Ok(DanmuWsAuthInfo {
        ws_urls,
        token: data.token,
        buvid,
        uid,
    })
}

/// 建立 B 站直播弹幕长连接（默认无 Cookie 入口，兼容旧调用）。
pub async fn stream_bilibili_danmaku_ws(
    room_id: u64,
    recorder: Arc<Mutex<DanmakuRecorder>>,
    cancel: CancellationToken,
) -> Result<()> {
    stream_bilibili_danmaku_ws_with_cookie(Client::new(), room_id, None, recorder, cancel).await
}

/// 建立带 WBI 鉴权令牌与自动断线重连的 B 站直播弹幕/SC/礼物/上舰 WebSocket 长连接。
pub async fn stream_bilibili_danmaku_ws_with_cookie(
    client: Client,
    room_id: u64,
    cookie: Option<String>,
    recorder: Arc<Mutex<DanmakuRecorder>>,
    cancel: CancellationToken,
) -> Result<()> {
    let started = std::time::Instant::now();
    let mut attempt: usize = 0;

    while !cancel.is_cancelled() {
        let auth_info = match fetch_danmu_ws_auth(&client, room_id, cookie.as_deref()).await {
            Ok(info) => info,
            Err(_) => {
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(std::time::Duration::from_secs(4)) => continue,
                }
            }
        };

        let ws_url = &auth_info.ws_urls[attempt % auth_info.ws_urls.len()];
        attempt = attempt.wrapping_add(1);

        let Ok(mut ws_req) = ws_url.into_client_request() else {
            break;
        };
        if let Ok(ua_val) = HeaderValue::from_str(BILI_UA) {
            ws_req.headers_mut().insert("User-Agent", ua_val);
        }
        ws_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("https://live.bilibili.com"));

        let Ok(Ok((mut ws_stream, _))) = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            tokio_tungstenite::connect_async(ws_req),
        )
        .await
        else {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => continue,
            }
        };

        let auth_body = serde_json::json!({
            "uid": auth_info.uid,
            "roomid": room_id,
            "protover": 2,
            "buvid": auth_info.buvid,
            "platform": "web",
            "type": 2,
            "key": auth_info.token,
        })
        .to_string();

        if ws_stream
            .send(Message::Binary(encode_bilibili_ws_packet(7, auth_body.as_bytes()).into()))
            .await
            .is_err()
        {
            continue;
        }

        let mut heartbeat = tokio::time::interval(std::time::Duration::from_secs(30));

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = ws_stream.close(None).await;
                    return Ok(());
                }
                _ = heartbeat.tick() => {
                    if ws_stream
                        .send(Message::Binary(encode_bilibili_ws_packet(2, b"[object Object]").into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                incoming = tokio::time::timeout(std::time::Duration::from_secs(70), ws_stream.next()) => {
                    match incoming {
                        Ok(Some(Ok(Message::Binary(bytes)))) => {
                            if let Ok(json_messages) = decode_bilibili_ws_messages(&bytes) {
                                let offset_sec = started.elapsed().as_secs_f64();
                                if let Ok(mut guard) = recorder.lock() {
                                    for raw in json_messages {
                                        ingest_bilibili_json_message(&raw, offset_sec, &mut guard);
                                    }
                                }
                            }
                        }
                        Ok(Some(Ok(Message::Ping(p)))) => {
                            let _ = ws_stream.send(Message::Pong(p)).await;
                        }
                        Ok(Some(Ok(Message::Close(_)))) | Ok(Some(Err(_))) | Ok(None) | Err(_) => break,
                        _ => {}
                    }
                }
            }
        }

        if cancel.is_cancelled() {
            break;
        }
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {}
        }
    }

    Ok(())
}
