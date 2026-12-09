use anyhow::{bail, Result};

/// FLV 容器固定 9 字节头部 + 4 字节 PreviousTagSize0。
pub const FLV_HEADER_WITH_PREV0: [u8; 13] = [
    b'F', b'L', b'V', 0x01, 0x05, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00,
];

/// FLV Tag 类型常量。
pub const FLV_TAG_AUDIO: u8 = 8;
pub const FLV_TAG_VIDEO: u8 = 9;
pub const FLV_TAG_SCRIPT: u8 = 18;

/// 解析后的单条 FLV Tag 结构。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlvTag {
    pub tag_type: u8,
    pub timestamp_ms: u32,
    pub stream_id: [u8; 3],
    pub payload: Vec<u8>,
}

impl FlvTag {
    /// 将 Tag 编码为标准 FLV Tag 字节序列（含末尾 4 字节 PreviousTagSize）。
    pub fn to_bytes(&self) -> Vec<u8> {
        let data_size = self.payload.len() as u32;
        let tag_total_size = 11 + data_size;
        let mut out = Vec::with_capacity((tag_total_size + 4) as usize);

        out.push(self.tag_type);
        out.push(((data_size >> 16) & 0xFF) as u8);
        out.push(((data_size >> 8) & 0xFF) as u8);
        out.push((data_size & 0xFF) as u8);

        // 24-bit lower timestamp + 8-bit extended timestamp
        out.push(((self.timestamp_ms >> 16) & 0xFF) as u8);
        out.push(((self.timestamp_ms >> 8) & 0xFF) as u8);
        out.push((self.timestamp_ms & 0xFF) as u8);
        out.push(((self.timestamp_ms >> 24) & 0xFF) as u8);

        out.extend_from_slice(&self.stream_id);
        out.extend_from_slice(&self.payload);
        out.extend_from_slice(&tag_total_size.to_be_bytes());
        out
    }

    /// 判断是否为 AVC/HEVC 视频序列头（用于检测分辨率或编码参数变更）。
    pub fn is_video_sequence_header(&self) -> bool {
        if self.tag_type != FLV_TAG_VIDEO || self.payload.len() < 2 {
            return false;
        }
        let codec_id = self.payload[0] & 0x0F;
        let is_avc_or_hevc = codec_id == 7 || codec_id == 12;
        is_avc_or_hevc && self.payload[1] == 0x00
    }

    /// 判断是否为 AAC 音频序列头。
    pub fn is_audio_sequence_header(&self) -> bool {
        if self.tag_type != FLV_TAG_AUDIO || self.payload.len() < 2 {
            return false;
        }
        let sound_format = (self.payload[0] >> 4) & 0x0F;
        sound_format == 10 && self.payload[1] == 0x00
    }
}

/// FLV 时间戳修复器发出的输出事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FlvRepairOutput {
    /// 向当前分段追加已修复时间戳的合法 FLV 字节。
    SegmentBytes { segment_index: u32, bytes: Vec<u8> },
    /// 因推流端分辨率或编码参数变更触发无损新分段。
    NewSegmentStarted {
        segment_index: u32,
        header_bytes: Vec<u8>,
    },
}

/// FLV 实时流解析与时间戳单调修复器：
/// - 检测网络抖动造成的时间戳回退与正向大跳变，自动累加偏移量保持 DTS/PTS 单调递增；
/// - 检测 AVC/HEVC Sequence Header 变更，自动无损分段并补写完整头信息。
pub struct FlvTimestampRepairer {
    buffer: Vec<u8>,
    header_parsed: bool,
    jump_threshold_ms: i64,
    default_step_ms: i64,
    offset_ms: i64,
    last_output_ts: Option<i64>,
    repaired_timestamp_count: u64,
    segment_index: u32,
    last_script_tag: Option<FlvTag>,
    last_audio_seq_header: Option<FlvTag>,
    last_video_seq_header: Option<Vec<u8>>,
}

impl Default for FlvTimestampRepairer {
    fn default() -> Self {
        Self::new(5000, 33)
    }
}

impl FlvTimestampRepairer {
    /// 构造修复器：`jump_threshold_ms` 为判定异常正向跳变的阈值，`default_step_ms` 为修复步进（约 30fps=33ms）。
    pub fn new(jump_threshold_ms: i64, default_step_ms: i64) -> Self {
        Self {
            buffer: Vec::new(),
            header_parsed: false,
            jump_threshold_ms,
            default_step_ms,
            offset_ms: 0,
            last_output_ts: None,
            repaired_timestamp_count: 0,
            segment_index: 1,
            last_script_tag: None,
            last_audio_seq_header: None,
            last_video_seq_header: None,
        }
    }

    /// 累计修复时间戳异常（回退/跳变）次数。
    pub fn repaired_timestamp_count(&self) -> u64 {
        self.repaired_timestamp_count
    }

    /// 当前已切分的分段总数。
    pub fn segment_count(&self) -> u32 {
        self.segment_index
    }

    /// 当前分段最后输出的时间戳（毫秒），供断线重连后连续喂给本地 HLS 时移管道。
    pub fn last_output_ts_ms(&self) -> u32 {
        self.last_output_ts.unwrap_or(0).max(0) as u32
    }

    /// 断线重连切换至下一个独立分段时重置单连接解析缓冲，保留累计修复计数并推进分段序号。
    pub fn reset_for_reconnect(&mut self, next_segment_index: u32) {
        self.buffer.clear();
        self.header_parsed = false;
        self.offset_ms = 0;
        self.last_output_ts = None;
        self.segment_index = next_segment_index.max(1);
        self.last_script_tag = None;
        self.last_audio_seq_header = None;
        self.last_video_seq_header = None;
    }

    /// 推入一段原始 FLV 网络字节流，返回修复后的分段写入事件。
    pub fn push_bytes(&mut self, chunk: &[u8]) -> Result<Vec<FlvRepairOutput>> {
        self.buffer.extend_from_slice(chunk);
        let mut events = Vec::new();

        if !self.header_parsed {
            if self.buffer.len() < 13 {
                return Ok(events);
            }
            if &self.buffer[0..3] != b"FLV" {
                bail!("非法 FLV 流：缺少 FLV 魔数头");
            }
            let data_offset = u32::from_be_bytes([
                self.buffer[5],
                self.buffer[6],
                self.buffer[7],
                self.buffer[8],
            ]) as usize;
            let total_header = data_offset + 4;
            if self.buffer.len() < total_header {
                return Ok(events);
            }
            let header_bytes = self.buffer.drain(0..total_header).collect::<Vec<u8>>();
            self.header_parsed = true;
            events.push(FlvRepairOutput::SegmentBytes {
                segment_index: self.segment_index,
                bytes: header_bytes,
            });
        }

        loop {
            if self.buffer.len() < 11 {
                break;
            }
            let tag_type_peek = self.buffer[0];
            if !matches!(tag_type_peek, FLV_TAG_AUDIO | FLV_TAG_VIDEO | FLV_TAG_SCRIPT) {
                bail!("非法 FLV Tag 类型: {tag_type_peek}");
            }
            let data_size = ((self.buffer[1] as usize) << 16)
                | ((self.buffer[2] as usize) << 8)
                | (self.buffer[3] as usize);
            if data_size > 32 * 1024 * 1024 {
                bail!("异常 FLV Tag 体积 ({data_size} bytes)，触发断流重连");
            }
            let frame_len = 11 + data_size + 4;
            if self.buffer.len() < frame_len {
                break;
            }

            let raw = self.buffer.drain(0..frame_len).collect::<Vec<u8>>();
            let tag_type = raw[0];
            let ts_lower =
                ((raw[4] as u32) << 16) | ((raw[5] as u32) << 8) | (raw[6] as u32);
            let ts_ext = (raw[7] as u32) << 24;
            let raw_ts = ts_ext | ts_lower;
            let stream_id = [raw[8], raw[9], raw[10]];
            let payload = raw[11..(11 + data_size)].to_vec();

            let mut tag = FlvTag {
                tag_type,
                timestamp_ms: raw_ts,
                stream_id,
                payload,
            };

            if tag.tag_type == FLV_TAG_SCRIPT {
                tag.timestamp_ms = 0;
                self.last_script_tag = Some(tag.clone());
                events.push(FlvRepairOutput::SegmentBytes {
                    segment_index: self.segment_index,
                    bytes: tag.to_bytes(),
                });
                continue;
            }

            if tag.is_audio_sequence_header() {
                self.last_audio_seq_header = Some(tag.clone());
            }

            // 检测编码或分辨率变更（二次 AVC/HEVC Sequence Header 字节内容变化）
            if tag.is_video_sequence_header() {
                if let Some(prev_seq) = &self.last_video_seq_header {
                    if prev_seq != &tag.payload {
                        self.segment_index += 1;
                        self.last_video_seq_header = Some(tag.payload.clone());
                        // 新分段时间戳归零重算，保持单分段可独立播放
                        self.offset_ms = -(raw_ts as i64);
                        self.last_output_ts = Some(0);

                        let mut new_seg_header = FLV_HEADER_WITH_PREV0.to_vec();
                        if let Some(mut script) = self.last_script_tag.clone() {
                            script.timestamp_ms = 0;
                            new_seg_header.extend_from_slice(&script.to_bytes());
                        }
                        if let Some(mut audio_seq) = self.last_audio_seq_header.clone() {
                            audio_seq.timestamp_ms = 0;
                            new_seg_header.extend_from_slice(&audio_seq.to_bytes());
                        }
                        tag.timestamp_ms = 0;
                        new_seg_header.extend_from_slice(&tag.to_bytes());

                        events.push(FlvRepairOutput::NewSegmentStarted {
                            segment_index: self.segment_index,
                            header_bytes: new_seg_header,
                        });
                        continue;
                    }
                } else {
                    self.last_video_seq_header = Some(tag.payload.clone());
                }
            }

            let fixed_ts = self.repair_timestamp(raw_ts);
            tag.timestamp_ms = fixed_ts;
            events.push(FlvRepairOutput::SegmentBytes {
                segment_index: self.segment_index,
                bytes: tag.to_bytes(),
            });
        }

        Ok(events)
    }

    fn repair_timestamp(&mut self, raw_ts: u32) -> u32 {
        let raw_i64 = raw_ts as i64;
        let Some(prev) = self.last_output_ts else {
            self.offset_ms = -raw_i64;
            self.last_output_ts = Some(0);
            return 0;
        };

        let candidate = raw_i64 + self.offset_ms;
        let delta = candidate - prev;

        if delta < 0 || delta > self.jump_threshold_ms {
            let target = prev + self.default_step_ms;
            self.offset_ms = target - raw_i64;
            self.repaired_timestamp_count += 1;
            self.last_output_ts = Some(target);
            return target.max(0) as u32;
        }

        self.last_output_ts = Some(candidate);
        candidate.max(0) as u32
    }
}

/// 从单条 FLV Tag 字节序列中提取 32 位毫秒时间戳（若非 Tag 则返回 `None`）。
pub fn extract_flv_tag_timestamp_ms(bytes: &[u8]) -> Option<u32> {
    if bytes.len() < 15 || &bytes[0..3] == b"FLV" {
        return None;
    }
    let tag_type = bytes[0];
    if tag_type != FLV_TAG_AUDIO && tag_type != FLV_TAG_VIDEO {
        return None;
    }
    let ts_lower = ((bytes[4] as u32) << 16) | ((bytes[5] as u32) << 8) | (bytes[6] as u32);
    let ts_ext = (bytes[7] as u32) << 24;
    Some(ts_ext | ts_lower)
}

/// 将单条已修复的 FLV Tag 字节流平移时间戳，供断线重连后无中断续写至同一个本地 HLS 时移转封装管道。
/// 返回 `None` 表示该片段是重连后的重复 FLV 头或 Script 元数据，应跳过以免重置转封装时间轴。
pub fn rebase_flv_chunk_for_continuous_pipe(
    bytes: &[u8],
    ts_offset_ms: u32,
    skip_header_and_script: bool,
) -> Option<Vec<u8>> {
    if bytes.len() >= 3 && &bytes[0..3] == b"FLV" {
        return if skip_header_and_script {
            None
        } else {
            Some(bytes.to_vec())
        };
    }
    if bytes.len() < 15 {
        return Some(bytes.to_vec());
    }
    let tag_type = bytes[0];
    if skip_header_and_script && tag_type == FLV_TAG_SCRIPT {
        return None;
    }
    if ts_offset_ms == 0 {
        return Some(bytes.to_vec());
    }
    let mut out = bytes.to_vec();
    let ts_lower = ((out[4] as u32) << 16) | ((out[5] as u32) << 8) | (out[6] as u32);
    let ts_ext = (out[7] as u32) << 24;
    let rebased = (ts_ext | ts_lower).saturating_add(ts_offset_ms);
    out[4] = ((rebased >> 16) & 0xFF) as u8;
    out[5] = ((rebased >> 8) & 0xFF) as u8;
    out[6] = (rebased & 0xFF) as u8;
    out[7] = ((rebased >> 24) & 0xFF) as u8;
    Some(out)
}

/// 解析完整 FLV 字节切片中的所有 Tag（供校验与单测验证输出单调性）。
pub fn parse_flv_tags(bytes: &[u8]) -> Result<Vec<FlvTag>> {
    if bytes.len() < 13 || &bytes[0..3] != b"FLV" {
        bail!("非法 FLV 数据：长度不足或魔数不匹配");
    }
    let data_offset = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]) as usize;
    let mut cursor = data_offset + 4;
    let mut tags = Vec::new();

    while cursor + 11 <= bytes.len() {
        let tag_type = bytes[cursor];
        let data_size = ((bytes[cursor + 1] as usize) << 16)
            | ((bytes[cursor + 2] as usize) << 8)
            | (bytes[cursor + 3] as usize);
        let ts_lower = ((bytes[cursor + 4] as u32) << 16)
            | ((bytes[cursor + 5] as u32) << 8)
            | (bytes[cursor + 6] as u32);
        let ts_ext = (bytes[cursor + 7] as u32) << 24;
        let stream_id = [bytes[cursor + 8], bytes[cursor + 9], bytes[cursor + 10]];

        let payload_start = cursor + 11;
        let payload_end = payload_start + data_size;
        if payload_end + 4 > bytes.len() {
            break;
        }
        tags.push(FlvTag {
            tag_type,
            timestamp_ms: ts_ext | ts_lower,
            stream_id,
            payload: bytes[payload_start..payload_end].to_vec(),
        });
        cursor = payload_end + 4;
    }

    Ok(tags)
}
