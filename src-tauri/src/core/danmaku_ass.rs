use crate::core::danmaku::escape_xml;
use crate::models::schema::{
    DanmakuOverlayData, DanmakuXmlSummary, LiveDanmakuEntry, LiveSuperChatEntry,
};
use anyhow::Result;
use std::path::{Path, PathBuf};

/// 从 B 站 / BililiveRecorder XML 中解析出的单条弹幕。
#[derive(Debug, Clone, PartialEq)]
pub struct XmlDanmakuRow {
    pub offset_sec: f64,
    pub mode: u8,
    pub font_size: u8,
    pub color: u32,
    pub send_timestamp: i64,
    pub pool: u8,
    pub user_hash: String,
    pub row_id: String,
    pub text: String,
}

/// 从 BililiveRecorder / BiliClip XML 中解析出的单条醒目留言 (SC)。
#[derive(Debug, Clone, PartialEq)]
pub struct XmlSuperChatRow {
    pub offset_sec: f64,
    pub user_name: String,
    pub uid: String,
    pub price_cny: f64,
    pub duration_sec: u32,
    pub message: String,
}

/// 从 XML 中解析出的单条付费礼物记录。
#[derive(Debug, Clone, PartialEq)]
pub struct XmlGiftRow {
    pub offset_sec: f64,
    pub user_name: String,
    pub uid: String,
    pub gift_name: String,
    pub count: u32,
    pub price_cny: f64,
}

/// 从 XML 中解析出的单条大航海（上舰）记录。
#[derive(Debug, Clone, PartialEq)]
pub struct XmlGuardRow {
    pub offset_sec: f64,
    pub user_name: String,
    pub uid: String,
    pub level: u8,
    pub count: u32,
    pub price_cny: f64,
}

/// 完整解析后的 B 站/BililiveRecorder 弹幕与互动事件 XML 数据集。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedDanmakuXml {
    pub chat_id: String,
    pub danmaku: Vec<XmlDanmakuRow>,
    pub super_chats: Vec<XmlSuperChatRow>,
    pub gifts: Vec<XmlGiftRow>,
    pub guards: Vec<XmlGuardRow>,
}

/// 自动探测视频文件同目录下的伴随弹幕/SC XML 文件（兼容 BiliClip Studio 单段/分段与 BililiveRecorder 原生 `.xml` 命名）。
pub fn detect_sidecar_danmaku_xml(video_path: &Path) -> Option<PathBuf> {
    let parent = video_path.parent()?;
    let stem = video_path.file_stem()?.to_str()?;

    let mut candidates = vec![
        parent.join(format!("{stem}_danmaku.xml")),
        parent.join(format!("{stem}.xml")),
    ];

    // 兼容 BiliClip Studio 断流重连分段文件名：`标题_时间_part002.flv` -> `标题_时间_danmaku.xml`
    if let Some(idx) = stem.rfind("_part") {
        let suffix = &stem[idx + 5..];
        if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()) {
            let base = &stem[..idx];
            candidates.push(parent.join(format!("{base}_danmaku.xml")));
            candidates.push(parent.join(format!("{base}.xml")));
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

/// 还原常见 XML 实体字符。
pub fn unescape_xml(raw: &str) -> String {
    raw.replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn extract_attr(attrs: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = attrs.find(&needle)? + needle.len();
    let rest = &attrs[start..];
    let end = rest.find('"')?;
    Some(unescape_xml(&rest[..end]))
}

/// 解析 B 站 / BililiveRecorder 标准 XML 文件中的 `<d>`、`<sc>`、`<gift>`、`<guard>` 记录。
pub fn parse_bilibili_xml(xml_content: &str) -> ParsedDanmakuXml {
    let mut parsed = ParsedDanmakuXml::default();

    if let Some(s) = xml_content.find("<chatid>") {
        let rest = &xml_content[s + 8..];
        if let Some(e) = rest.find("</chatid>") {
            parsed.chat_id = rest[..e].trim().to_string();
        }
    }

    let mut cursor = 0usize;
    let bytes = xml_content.as_bytes();
    while cursor < bytes.len() {
        let Some(rel_lt) = xml_content[cursor..].find('<') else {
            break;
        };
        let tag_start = cursor + rel_lt;
        let rest = &xml_content[tag_start..];

        if rest.starts_with("<d ") {
            if let Some(gt_rel) = rest.find('>') {
                let attrs = &rest[3..gt_rel];
                let body_rest = &rest[gt_rel + 1..];
                if let Some(close_rel) = body_rest.find("</d>") {
                    let body = unescape_xml(&body_rest[..close_rel]);
                    if let Some(p_val) = extract_attr(attrs, "p") {
                        let parts: Vec<&str> = p_val.split(',').collect();
                        if parts.len() >= 5 {
                            let offset_sec = parts[0].trim().parse::<f64>().unwrap_or(0.0);
                            let mode = parts[1].trim().parse::<u8>().unwrap_or(1);
                            let font_size = parts[2].trim().parse::<u8>().unwrap_or(25);
                            let color = parts[3].trim().parse::<u32>().unwrap_or(16_777_215);
                            let send_timestamp = parts[4].trim().parse::<i64>().unwrap_or(0);
                            let pool = parts
                                .get(5)
                                .and_then(|v| v.trim().parse::<u8>().ok())
                                .unwrap_or(0);
                            let user_hash = parts.get(6).copied().unwrap_or("0").to_string();
                            let row_id = parts.get(7).copied().unwrap_or("0").to_string();
                            if !body.trim().is_empty() {
                                parsed.danmaku.push(XmlDanmakuRow {
                                    offset_sec,
                                    mode,
                                    font_size,
                                    color,
                                    send_timestamp,
                                    pool,
                                    user_hash,
                                    row_id,
                                    text: body,
                                });
                            }
                        }
                    }
                    cursor = tag_start + gt_rel + 1 + close_rel + 4;
                    continue;
                }
            }
        } else if rest.starts_with("<sc ") {
            if let Some(gt_rel) = rest.find('>') {
                let attrs = &rest[4..gt_rel];
                let body_rest = &rest[gt_rel + 1..];
                if let Some(close_rel) = body_rest.find("</sc>") {
                    let message = unescape_xml(&body_rest[..close_rel]);
                    let offset_sec = extract_attr(attrs, "ts")
                        .and_then(|v| v.parse::<f64>().ok())
                        .unwrap_or(0.0);
                    let user_name = extract_attr(attrs, "user").unwrap_or_else(|| "观众".to_string());
                    let uid = extract_attr(attrs, "uid").unwrap_or_else(|| "0".to_string());
                    let price_cny = extract_attr(attrs, "price")
                        .and_then(|v| v.parse::<f64>().ok())
                        .unwrap_or(30.0);
                    let duration_sec = extract_attr(attrs, "time")
                        .and_then(|v| v.parse::<u32>().ok())
                        .unwrap_or(60)
                        .max(5);
                    parsed.super_chats.push(XmlSuperChatRow {
                        offset_sec,
                        user_name,
                        uid,
                        price_cny,
                        duration_sec,
                        message,
                    });
                    cursor = tag_start + gt_rel + 1 + close_rel + 5;
                    continue;
                }
            }
        } else if rest.starts_with("<gift ") {
            if let Some(gt_rel) = rest.find('>') {
                let attrs = &rest[6..gt_rel];
                let offset_sec = extract_attr(attrs, "ts")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(0.0);
                let user_name = extract_attr(attrs, "user").unwrap_or_else(|| "观众".to_string());
                let uid = extract_attr(attrs, "uid").unwrap_or_else(|| "0".to_string());
                let gift_name = extract_attr(attrs, "giftname").unwrap_or_else(|| "礼物".to_string());
                let count = extract_attr(attrs, "giftcount")
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(1);
                let price_cny = extract_attr(attrs, "cny")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(0.0);
                parsed.gifts.push(XmlGiftRow {
                    offset_sec,
                    user_name,
                    uid,
                    gift_name,
                    count,
                    price_cny,
                });
                cursor = tag_start + gt_rel + 1;
                continue;
            }
        } else if rest.starts_with("<guard ") {
            if let Some(gt_rel) = rest.find('>') {
                let attrs = &rest[7..gt_rel];
                let offset_sec = extract_attr(attrs, "ts")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(0.0);
                let user_name = extract_attr(attrs, "user").unwrap_or_else(|| "舰长".to_string());
                let uid = extract_attr(attrs, "uid").unwrap_or_else(|| "0".to_string());
                let level = extract_attr(attrs, "level")
                    .and_then(|v| v.parse::<u8>().ok())
                    .unwrap_or(3);
                let count = extract_attr(attrs, "count")
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(1);
                let price_cny = extract_attr(attrs, "cny")
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or(198.0);
                parsed.guards.push(XmlGuardRow {
                    offset_sec,
                    user_name,
                    uid,
                    level,
                    count,
                    price_cny,
                });
                cursor = tag_start + gt_rel + 1;
                continue;
            }
        }

        cursor = tag_start + 1;
    }

    parsed
}

/// 统计指定 XML 文件中包含的弹幕、SC、礼物与上舰数量。
pub fn inspect_danmaku_xml_file(xml_path: &Path) -> Result<DanmakuXmlSummary> {
    let raw = std::fs::read_to_string(xml_path)?;
    let parsed = parse_bilibili_xml(&raw);
    Ok(DanmakuXmlSummary {
        xml_path: xml_path.to_string_lossy().to_string(),
        danmaku_count: parsed.danmaku.len(),
        super_chat_count: parsed.super_chats.len(),
        gift_count: parsed.gifts.len(),
        guard_count: parsed.guards.len(),
    })
}

/// 读取指定弹幕/SC XML 文件并转换为前端画布实时预览所需的弹幕与 SC 列表。
pub fn load_danmaku_xml_overlay_data(xml_path: &Path) -> Result<DanmakuOverlayData> {
    let raw = std::fs::read_to_string(xml_path)?;
    let parsed = parse_bilibili_xml(&raw);
    let danmaku = parsed
        .danmaku
        .into_iter()
        .map(|d| LiveDanmakuEntry {
            offset_sec: d.offset_sec,
            timestamp: d.send_timestamp,
            uid: d.user_hash.parse::<u64>().unwrap_or(0),
            user_name: if d.user_hash.is_empty() {
                "观众".to_string()
            } else {
                d.user_hash
            },
            color: d.color,
            text: d.text,
        })
        .collect();
    let super_chats = parsed
        .super_chats
        .into_iter()
        .map(|sc| LiveSuperChatEntry {
            offset_sec: sc.offset_sec,
            timestamp: 0,
            uid: sc.uid.parse::<u64>().unwrap_or(0),
            user_name: sc.user_name,
            price_cny: sc.price_cny,
            duration_sec: sc.duration_sec,
            message: sc.message,
        })
        .collect();
    Ok(DanmakuOverlayData {
        xml_path: xml_path.to_string_lossy().to_string(),
        danmaku,
        super_chats,
    })
}

/// 将 `ParsedDanmakuXml` 序列化为 BililiveRecorder 兼容 XML。
pub fn serialize_parsed_danmaku_xml(parsed: &ParsedDanmakuXml) -> String {
    let mut xml = String::with_capacity(
        256 + parsed.danmaku.len() * 88
            + parsed.super_chats.len() * 140
            + parsed.gifts.len() * 110
            + parsed.guards.len() * 110,
    );
    let chat_id = if parsed.chat_id.is_empty() {
        "0"
    } else {
        parsed.chat_id.as_str()
    };
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<i>\n");
    xml.push_str("  <chatserver>chat.bilibili.com</chatserver>\n");
    xml.push_str(&format!("  <chatid>{}</chatid>\n", escape_xml(chat_id)));
    xml.push_str("  <mission>0</mission>\n");
    xml.push_str(&format!(
        "  <maxlimit>{}</maxlimit>\n",
        parsed.danmaku.len().max(1000)
    ));
    xml.push_str("  <source>biliclip-studio</source>\n");

    for (idx, item) in parsed.danmaku.iter().enumerate() {
        xml.push_str(&format!(
            "  <d p=\"{:.3},{},{},{},{},{},{},{}\">{}</d>\n",
            item.offset_sec.max(0.0),
            item.mode,
            item.font_size,
            item.color,
            item.send_timestamp,
            item.pool,
            escape_xml(&item.user_hash),
            if item.row_id.is_empty() {
                (idx + 1).to_string()
            } else {
                escape_xml(&item.row_id)
            },
            escape_xml(&item.text)
        ));
    }

    for sc in &parsed.super_chats {
        xml.push_str(&format!(
            "  <sc ts=\"{:.3}\" user=\"{}\" uid=\"{}\" price=\"{:.2}\" time=\"{}\">{}</sc>\n",
            sc.offset_sec.max(0.0),
            escape_xml(&sc.user_name),
            escape_xml(&sc.uid),
            sc.price_cny,
            sc.duration_sec,
            escape_xml(&sc.message)
        ));
    }

    for gift in &parsed.gifts {
        xml.push_str(&format!(
            "  <gift ts=\"{:.3}\" user=\"{}\" uid=\"{}\" giftname=\"{}\" giftcount=\"{}\" cny=\"{:.2}\"/>\n",
            gift.offset_sec.max(0.0),
            escape_xml(&gift.user_name),
            escape_xml(&gift.uid),
            escape_xml(&gift.gift_name),
            gift.count,
            gift.price_cny
        ));
    }

    for guard in &parsed.guards {
        xml.push_str(&format!(
            "  <guard ts=\"{:.3}\" user=\"{}\" uid=\"{}\" level=\"{}\" count=\"{}\" cny=\"{:.2}\"/>\n",
            guard.offset_sec.max(0.0),
            escape_xml(&guard.user_name),
            escape_xml(&guard.uid),
            guard.level,
            guard.count,
            guard.price_cny
        ));
    }

    xml.push_str("</i>\n");
    xml
}

/// 按视频裁剪区间 `[start_sec, end_sec]` 同步裁切弹幕、SC、礼物与上舰 XML，并将全部时间戳归零对齐至切片起点 `0.000s`。
/// 对于在 `start_sec` 之前发送但仍在切片期间停留的 SC，会自动保留并截断为从 `0.000s` 起显示剩余时长。
pub fn slice_danmaku_xml_file(
    source_xml: &Path,
    start_sec: f64,
    end_sec: f64,
    dest_xml: &Path,
) -> Result<DanmakuXmlSummary> {
    let raw = std::fs::read_to_string(source_xml)?;
    let parsed = parse_bilibili_xml(&raw);
    let clip_len = (end_sec - start_sec).max(0.05);

    let mut sliced = ParsedDanmakuXml {
        chat_id: parsed.chat_id,
        ..Default::default()
    };

    for mut dm in parsed.danmaku {
        if dm.offset_sec >= start_sec && dm.offset_sec <= end_sec {
            dm.offset_sec = (dm.offset_sec - start_sec).max(0.0);
            sliced.danmaku.push(dm);
        }
    }

    for mut sc in parsed.super_chats {
        let sc_start = sc.offset_sec;
        let sc_end = sc.offset_sec + (sc.duration_sec as f64);
        if sc_end >= start_sec && sc_start <= end_sec {
            let new_start = (sc_start - start_sec).max(0.0);
            let new_end = (sc_end - start_sec).min(clip_len);
            let rem_dur = (new_end - new_start).ceil().max(1.0) as u32;
            sc.offset_sec = new_start;
            sc.duration_sec = rem_dur;
            sliced.super_chats.push(sc);
        }
    }

    for mut gift in parsed.gifts {
        if gift.offset_sec >= start_sec && gift.offset_sec <= end_sec {
            gift.offset_sec = (gift.offset_sec - start_sec).max(0.0);
            sliced.gifts.push(gift);
        }
    }

    for mut guard in parsed.guards {
        if guard.offset_sec >= start_sec && guard.offset_sec <= end_sec {
            guard.offset_sec = (guard.offset_sec - start_sec).max(0.0);
            sliced.guards.push(guard);
        }
    }

    if let Some(parent) = dest_xml.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let out_xml = serialize_parsed_danmaku_xml(&sliced);
    std::fs::write(dest_xml, out_xml)?;

    Ok(DanmakuXmlSummary {
        xml_path: dest_xml.to_string_lossy().to_string(),
        danmaku_count: sliced.danmaku.len(),
        super_chat_count: sliced.super_chats.len(),
        gift_count: sliced.gifts.len(),
        guard_count: sliced.guards.len(),
    })
}

fn format_ass_time(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_cs = (clamped * 100.0).round() as u64;
    let cs = total_cs % 100;
    let total_s = total_cs / 100;
    let s = total_s % 60;
    let total_m = total_s / 60;
    let m = total_m % 60;
    let h = total_m / 60;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

fn rgb_int_to_ass_bgr(color: u32) -> String {
    let r = (color >> 16) & 0xFF;
    let g = (color >> 8) & 0xFF;
    let b = color & 0xFF;
    format!("&H{b:02X}{g:02X}{r:02X}&")
}

fn sc_tier_ass_bg_bgr(price_cny: f64) -> &'static str {
    if price_cny >= 2000.0 {
        "&H321AAB&" // #AB1A32 深红
    } else if price_cny >= 1000.0 {
        "&H4D4DE5&" // #E54D4D 绯红
    } else if price_cny >= 500.0 {
        "&H4394E0&" // #E09443 橙金
    } else if price_cny >= 100.0 {
        "&H2BB5E2&" // #E2B52B 琥珀黄
    } else if price_cny >= 50.0 {
        "&H9E7D42&" // #427D9E 湖蓝
    } else {
        "&HB2602A&" // #2A60B2 经典蓝
    }
}

fn escape_ass_text(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace('{', "\\{")
        .replace('}', "\\}")
        .replace('\r', "")
        .replace('\n', "\\N")
}

fn estimate_text_width_px(text: &str, font_size: f64) -> f64 {
    let units: f64 = text
        .chars()
        .map(|c| if c.is_ascii() { 0.56 } else { 1.02 })
        .sum();
    (units * font_size).max(font_size)
}

/// 参考 DanmakuFactory 渲染算法将弹幕与 SC 转换为标准 ASS v4+ 样式与事件行（防重叠多轨排布 + SC 左侧卡片堆叠）。
pub fn render_danmaku_sc_ass_overlay(
    parsed: &ParsedDanmakuXml,
    play_res_x: u32,
    play_res_y: u32,
    include_danmaku: bool,
    include_sc: bool,
) -> (Vec<String>, Vec<String>) {
    let res_x = play_res_x.max(640) as f64;
    let res_y = play_res_y.max(360) as f64;
    let scale = (res_y / 1080.0).clamp(0.45, 2.5);
    let dm_font_px = (36.0 * scale).round().max(18.0);
    let sc_font_px = (28.0 * scale).round().max(15.0);

    let mut styles = Vec::new();
    let mut dialogues = Vec::new();

    if include_danmaku {
        styles.push(format!(
            "Style: BiliDM_Scroll,Microsoft YaHei,{:.0},&H1AFFFFFF,&H000000FF,&H28000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,5,10,10,10,1",
            dm_font_px
        ));
        styles.push(format!(
            "Style: BiliDM_Fixed,Microsoft YaHei,{:.0},&H1AFFFFFF,&H000000FF,&H28000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,10,10,10,1",
            dm_font_px
        ));

        let mut sorted_dm = parsed.danmaku.clone();
        sorted_dm.sort_by(|a, b| a.offset_sec.total_cmp(&b.offset_sec));

        let lane_height = dm_font_px + 8.0 * scale;
        let scroll_lanes = ((res_y * 0.48) / lane_height).floor().clamp(4.0, 14.0) as usize;
        let fixed_lanes = 5usize;
        let scroll_dur = 10.0_f64;
        let fixed_dur = 4.0_f64;

        // 每条滚动轨道记录 (上一条弹幕的尾部离开右边缘的时间, 上一条弹幕的结束时间)
        let mut scroll_track_free_at = vec![0.0_f64; scroll_lanes];
        let mut top_track_free_at = vec![0.0_f64; fixed_lanes];
        let mut bottom_track_free_at = vec![0.0_f64; fixed_lanes];

        for item in sorted_dm {
            let start = item.offset_sec.max(0.0);
            let text_w = estimate_text_width_px(&item.text, dm_font_px);
            let color_tag = rgb_int_to_ass_bgr(item.color);
            let safe_text = escape_ass_text(&item.text);

            if item.mode == 5 {
                let (lane_idx, _) = top_track_free_at
                    .iter()
                    .enumerate()
                    .min_by(|a, b| a.1.total_cmp(b.1))
                    .unwrap_or((0, &0.0));
                top_track_free_at[lane_idx] = start + fixed_dur;
                let y = (16.0 * scale) + (lane_idx as f64) * lane_height;
                dialogues.push(format!(
                    "Dialogue: 0,{},{},BiliDM_Fixed,,0,0,0,,{{\\an8\\pos({:.0},{:.0})\\c{}}}{}",
                    format_ass_time(start),
                    format_ass_time(start + fixed_dur),
                    res_x / 2.0,
                    y,
                    color_tag,
                    safe_text
                ));
            } else if item.mode == 4 {
                let (lane_idx, _) = bottom_track_free_at
                    .iter()
                    .enumerate()
                    .min_by(|a, b| a.1.total_cmp(b.1))
                    .unwrap_or((0, &0.0));
                bottom_track_free_at[lane_idx] = start + fixed_dur;
                let y = res_y - (110.0 * scale) - (lane_idx as f64) * lane_height;
                dialogues.push(format!(
                    "Dialogue: 0,{},{},BiliDM_Fixed,,0,0,0,,{{\\an2\\pos({:.0},{:.0})\\c{}}}{}",
                    format_ass_time(start),
                    format_ass_time(start + fixed_dur),
                    res_x / 2.0,
                    y,
                    color_tag,
                    safe_text
                ));
            } else {
                // 滚动弹幕：优先找当前时刻已空闲的轨道，否则挑最早空闲轨道
                let lane_idx = scroll_track_free_at
                    .iter()
                    .position(|&free_at| free_at <= start)
                    .unwrap_or_else(|| {
                        scroll_track_free_at
                            .iter()
                            .enumerate()
                            .min_by(|a, b| a.1.total_cmp(b.1))
                            .map(|(i, _)| i)
                            .unwrap_or(0)
                    });
                let speed = (res_x + text_w) / scroll_dur;
                let enter_clear_sec = (text_w + 36.0 * scale) / speed.max(1.0);
                scroll_track_free_at[lane_idx] = start + enter_clear_sec;

                let y = (24.0 * scale) + (lane_idx as f64 + 0.5) * lane_height;
                let x_start = res_x + text_w / 2.0 + 12.0;
                let x_end = -(text_w / 2.0) - 12.0;
                dialogues.push(format!(
                    "Dialogue: 0,{},{},BiliDM_Scroll,,0,0,0,,{{\\move({:.0},{:.0},{:.0},{:.0})\\c{}}}{}",
                    format_ass_time(start),
                    format_ass_time(start + scroll_dur),
                    x_start,
                    y,
                    x_end,
                    y,
                    color_tag,
                    safe_text
                ));
            }
        }
    }

    if include_sc {
        // 使用 BorderStyle=3 生成醒目留言不透明底框卡片，固定于画面左下安全区上方
        styles.push(format!(
            "Style: BiliSC_Card,Microsoft YaHei,{:.0},&H00FFFFFF,&H000000FF,&H20B2602A,&H20B2602A,-1,0,0,0,100,100,0,0,3,8,0,7,18,18,18,1",
            sc_font_px
        ));

        let mut sorted_sc = parsed.super_chats.clone();
        sorted_sc.sort_by(|a, b| a.offset_sec.total_cmp(&b.offset_sec));

        let max_slots = 4usize;
        let mut slot_free_at = vec![0.0_f64; max_slots];
        let slot_gap = 88.0 * scale;
        let left_x = 28.0 * scale;
        let base_bottom_y = res_y - 220.0 * scale;

        for sc in sorted_sc {
            let start = sc.offset_sec.max(0.0);
            let dur = sc.duration_sec.clamp(5, 120) as f64;
            let end = start + dur;

            let slot_idx = slot_free_at
                .iter()
                .position(|&free_at| free_at <= start)
                .unwrap_or_else(|| {
                    slot_free_at
                        .iter()
                        .enumerate()
                        .min_by(|a, b| a.1.total_cmp(b.1))
                        .map(|(i, _)| i)
                        .unwrap_or(0)
                });
            slot_free_at[slot_idx] = end;

            let y = (base_bottom_y - (slot_idx as f64) * slot_gap).max(80.0 * scale);
            let bg_bgr = sc_tier_ass_bg_bgr(sc.price_cny);
            let header = format!("¥{:.0} {}", sc.price_cny, escape_ass_text(&sc.user_name));
            let body = escape_ass_text(&sc.message);

            dialogues.push(format!(
                "Dialogue: 1,{},{},BiliSC_Card,,0,0,0,,{{\\an7\\pos({:.0},{:.0})\\3c{}\\4c{}\\fad(200,250)}}{{\\b1}}{}{{\\b0}}\\N{}",
                format_ass_time(start),
                format_ass_time(end),
                left_x,
                y,
                bg_bgr,
                bg_bgr,
                header,
                body
            ));
        }
    }

    (styles, dialogues)
}

/// 将用户 Aegisub 语音字幕 ASS 与可选的弹幕/SC XML 渲染层合并为一份标准 UTF-8 BOM ASS v4+ 文档。
/// - 弹幕位于 Layer 0，SC 位于 Layer 1，语音字幕自动保持在 Layer >= 2 以避免被弹幕遮挡。
pub fn merge_ass_with_danmaku_sc(
    base_ass: &str,
    danmaku_xml_path: Option<&Path>,
    include_subtitles: bool,
    include_danmaku: bool,
    include_sc: bool,
    play_res_x: u32,
    play_res_y: u32,
) -> Result<String> {
    let (extra_styles, extra_dialogues) = if (include_danmaku || include_sc)
        && danmaku_xml_path.map(|p| p.is_file()).unwrap_or(false)
    {
        if let Some(xml_path) = danmaku_xml_path {
            let raw_xml = std::fs::read_to_string(xml_path)?;
            let parsed = parse_bilibili_xml(&raw_xml);
            render_danmaku_sc_ass_overlay(
                &parsed,
                play_res_x,
                play_res_y,
                include_danmaku,
                include_sc,
            )
        } else {
            (Vec::new(), Vec::new())
        }
    } else {
        (Vec::new(), Vec::new())
    };

    let clean_base = base_ass.trim_start_matches('\u{feff}');
    let has_base_ass = include_subtitles && clean_base.contains("[V4+ Styles]") && clean_base.contains("[Events]");

    if !has_base_ass {
        let mut out = String::from("\u{feff}[Script Info]\n");
        out.push_str("Title: BiliClip Studio Multi-Variant Export\n");
        out.push_str("ScriptType: v4.00+\n");
        out.push_str(&format!("PlayResX: {}\n", play_res_x.max(640)));
        out.push_str(&format!("PlayResY: {}\n", play_res_y.max(360)));
        out.push_str("ScaledBorderAndShadow: yes\n\n");
        out.push_str("[V4+ Styles]\n");
        out.push_str("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n");
        out.push_str("Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1\n");
        for st in &extra_styles {
            out.push_str(st);
            out.push('\n');
        }
        out.push_str("\n[Events]\n");
        out.push_str("Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");
        for dl in &extra_dialogues {
            out.push_str(dl);
            out.push('\n');
        }
        return Ok(out);
    }

    // 在现有 ASS 文档中注入弹幕/SC Style 与 Event，并将原有字幕 Layer +2 置顶防遮挡
    let mut lines: Vec<String> = Vec::new();
    let mut in_events = false;
    let mut styles_injected = false;

    for raw_line in clean_base.lines() {
        let trimmed = raw_line.trim();
        if trimmed.eq_ignore_ascii_case("[Events]") {
            if !styles_injected && !extra_styles.is_empty() {
                for st in &extra_styles {
                    lines.push(st.clone());
                }
                styles_injected = true;
                lines.push(String::new());
            }
            in_events = true;
            lines.push(raw_line.to_string());
            continue;
        }
        if in_events && trimmed.starts_with("Dialogue:") {
            let after_kw = trimmed.trim_start_matches("Dialogue:").trim_start();
            if let Some((layer_str, rest)) = after_kw.split_once(',') {
                let layer = layer_str.trim().parse::<u32>().unwrap_or(0) + 2;
                lines.push(format!("Dialogue: {layer},{rest}"));
                continue;
            }
        }
        lines.push(raw_line.to_string());
    }

    for dl in &extra_dialogues {
        lines.push(dl.clone());
    }

    let mut out = String::from("\u{feff}");
    out.push_str(&lines.join("\n"));
    out.push('\n');
    Ok(out)
}
