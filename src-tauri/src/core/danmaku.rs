use crate::models::schema::DanmakuDensityPoint;
use anyhow::{bail, Result};
use flate2::read::ZlibDecoder;
use futures_util::{SinkExt, StreamExt};
use std::collections::BTreeMap;
use std::io::Read;
use std::sync::{Arc, Mutex};
use tokio_tungstenite::tungstenite::Message;
use tokio_util::sync::CancellationToken;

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
    /// 发送者哈希标识。
    pub user_hash: String,
    /// 弹幕正文。
    pub text: String,
}

/// 直播弹幕录制器：负责保存 B 站标准 XML 与实时计算每 5 秒弹幕高能密度曲线。
#[derive(Debug, Default, Clone)]
pub struct DanmakuRecorder {
    room_id: u64,
    bucket_sec: u64,
    items: Vec<DanmakuItem>,
}

impl DanmakuRecorder {
    /// 创建绑定指定直播间的弹幕录制器（默认 5 秒统计桶）。
    pub fn new(room_id: u64) -> Self {
        Self {
            room_id,
            bucket_sec: 5,
            items: Vec::new(),
        }
    }

    /// 追加一条实时弹幕。
    pub fn push(&mut self, item: DanmakuItem) {
        self.items.push(item);
    }

    /// 返回当前已记录弹幕总数。
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// 判断当前是否尚无弹幕记录。
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// 将所有弹幕序列化为标准 B 站 XML 格式（兼容弹幕压制工具与 Aegisub 转换脚本）。
    pub fn to_bilibili_xml(&self) -> String {
        let mut xml = String::with_capacity(256 + self.items.len() * 80);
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

        xml.push_str("</i>\n");
        xml
    }

    /// 按每 5 秒时间窗聚合弹幕数量并计算归一化高能曲线（0.0 ~ 1.0）。
    pub fn compute_density_curve(&self) -> Vec<DanmakuDensityPoint> {
        if self.items.is_empty() {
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

/// 转义 XML 文本保留字符。
pub fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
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

/// 构造 B 站直播 WebSocket 二进制协议帧（op=7 鉴权包、op=2 心跳包）。
pub fn encode_bilibili_ws_packet(op: u32, payload: &[u8]) -> Vec<u8> {
    let total_len = (16 + payload.len()) as u32;
    let mut buf = Vec::with_capacity(total_len as usize);
    buf.extend_from_slice(&total_len.to_be_bytes());
    buf.extend_from_slice(&16u16.to_be_bytes()); // header length
    buf.extend_from_slice(&1u16.to_be_bytes()); // protover
    buf.extend_from_slice(&op.to_be_bytes());
    buf.extend_from_slice(&1u32.to_be_bytes()); // sequence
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

/// 建立 B 站直播 WebSocket 弹幕长连接，自动发送鉴权与心跳包并将收到的弹幕写入 `DanmakuRecorder`。
pub async fn stream_bilibili_danmaku_ws(
    room_id: u64,
    recorder: Arc<Mutex<DanmakuRecorder>>,
    cancel: CancellationToken,
) -> Result<()> {
    let url = "wss://broadcastlv.chat.bilibili.com:443/sub";
    let (mut ws_stream, _) = tokio_tungstenite::connect_async(url).await?;
    let auth_body = serde_json::json!({
        "uid": 0,
        "roomid": room_id,
        "protover": 2,
        "platform": "web",
        "type": 2
    })
    .to_string();
    ws_stream
        .send(Message::Binary(encode_bilibili_ws_packet(7, auth_body.as_bytes()).into()))
        .await?;

    let started = std::time::Instant::now();
    let mut heartbeat = tokio::time::interval(std::time::Duration::from_secs(30));

    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                let _ = ws_stream.close(None).await;
                break;
            }
            _ = heartbeat.tick() => {
                let _ = ws_stream
                    .send(Message::Binary(encode_bilibili_ws_packet(2, b"[object Object]").into()))
                    .await;
            }
            incoming = ws_stream.next() => {
                let Some(Ok(Message::Binary(bytes))) = incoming else {
                    break;
                };
                if let Ok(json_messages) = decode_bilibili_ws_messages(&bytes) {
                    let offset_sec = started.elapsed().as_secs_f64();
                    for raw in json_messages {
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                            if val.get("cmd").and_then(|c| c.as_str()) == Some("DANMU_MSG") {
                                if let Some(text) = val.pointer("/info/1").and_then(|v| v.as_str()) {
                                    if let Ok(mut guard) = recorder.lock() {
                                        guard.push(DanmakuItem {
                                            offset_sec,
                                            mode: 1,
                                            font_size: 25,
                                            color: 16777215,
                                            send_timestamp: chrono::Utc::now().timestamp(),
                                            user_hash: "live".to_string(),
                                            text: text.to_string(),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(())
}
