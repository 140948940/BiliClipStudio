use crate::models::schema::SystemFontItem;
use std::collections::{HashSet, VecDeque};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

fn read_u16_be(buf: &[u8], off: usize) -> Option<u16> {
    let b0 = *buf.get(off)?;
    let b1 = *buf.get(off + 1)?;
    Some(u16::from_be_bytes([b0, b1]))
}

fn read_u32_be(buf: &[u8], off: usize) -> Option<u32> {
    let b0 = *buf.get(off)?;
    let b1 = *buf.get(off + 1)?;
    let b2 = *buf.get(off + 2)?;
    let b3 = *buf.get(off + 3)?;
    Some(u32::from_be_bytes([b0, b1, b2, b3]))
}

fn decode_utf16_be(raw: &[u8]) -> Option<String> {
    if raw.len() < 2 || !raw.len().is_multiple_of(2) {
        return None;
    }
    let (chunks, _) = raw.as_chunks::<2>();
    let mut units = Vec::with_capacity(chunks.len());
    for &[b0, b1] in chunks {
        units.push(u16::from_be_bytes([b0, b1]));
    }
    String::from_utf16(&units).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// 通过精确 `Seek` 仅读取 SFNT/TTC 字体头与 `name` 表，提取中英文字体族名（避免将数十 MB 字体全量读入内存）。
pub fn extract_sfnt_family_names(path: &Path) -> Vec<String> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let mut header = [0u8; 12];
    if file.read_exact(&mut header).is_err() {
        return Vec::new();
    }

    let mut face_offsets: Vec<u64> = Vec::new();
    if &header[0..4] == b"ttcf" {
        let Some(num_fonts) = read_u32_be(&header, 8) else {
            return Vec::new();
        };
        let capped = (num_fonts as usize).min(32);
        let mut off_buf = vec![0u8; capped * 4];
        if file.read_exact(&mut off_buf).is_err() {
            return Vec::new();
        }
        for i in 0..capped {
            if let Some(off) = read_u32_be(&off_buf, i * 4) {
                face_offsets.push(u64::from(off));
            }
        }
    } else if matches!(
        &header[0..4],
        b"\x00\x01\x00\x00" | b"OTTO" | b"true" | b"typ1"
    ) {
        face_offsets.push(0);
    } else {
        return Vec::new();
    }

    let mut zh_names: Vec<String> = Vec::new();
    let mut en_names: Vec<String> = Vec::new();

    for face_off in face_offsets {
        if file.seek(SeekFrom::Start(face_off)).is_err() {
            continue;
        }
        let mut sfnt = [0u8; 12];
        if file.read_exact(&mut sfnt).is_err() {
            continue;
        }
        let Some(num_tables) = read_u16_be(&sfnt, 4) else {
            continue;
        };
        let dir_len = usize::from(num_tables).min(128) * 16;
        let mut dir_buf = vec![0u8; dir_len];
        if file.read_exact(&mut dir_buf).is_err() {
            continue;
        }

        let mut name_table_loc: Option<(u64, usize)> = None;
        for i in 0..(dir_len / 16) {
            let rec = i * 16;
            if dir_buf.get(rec..rec + 4) == Some(b"name") {
                let Some(t_off) = read_u32_be(&dir_buf, rec + 8) else {
                    continue;
                };
                let Some(t_len) = read_u32_be(&dir_buf, rec + 12) else {
                    continue;
                };
                name_table_loc = Some((u64::from(t_off), (t_len as usize).min(512 * 1024)));
                break;
            }
        }

        let Some((t_off, t_len)) = name_table_loc else {
            continue;
        };
        if t_len < 6 || file.seek(SeekFrom::Start(t_off)).is_err() {
            continue;
        }
        let mut name_buf = vec![0u8; t_len];
        if file.read_exact(&mut name_buf).is_err() {
            continue;
        }

        let Some(count) = read_u16_be(&name_buf, 2) else {
            continue;
        };
        let Some(str_storage_off) = read_u16_be(&name_buf, 4) else {
            continue;
        };
        let storage_base = usize::from(str_storage_off);

        for idx in 0..usize::from(count) {
            let rec = 6 + idx * 12;
            let Some(pid) = read_u16_be(&name_buf, rec) else {
                break;
            };
            let Some(lid) = read_u16_be(&name_buf, rec + 4) else {
                break;
            };
            let Some(nid) = read_u16_be(&name_buf, rec + 6) else {
                break;
            };
            let Some(str_len) = read_u16_be(&name_buf, rec + 8) else {
                break;
            };
            let Some(str_off) = read_u16_be(&name_buf, rec + 10) else {
                break;
            };

            // NameID 1 (Font Family) 与 NameID 4 (Full Font Name) 对应 Aegisub / GDI 识别名
            if pid != 3 || !matches!(nid, 1 | 4) {
                continue;
            }
            let start = storage_base.saturating_add(usize::from(str_off));
            let end = start.saturating_add(usize::from(str_len));
            let Some(raw_bytes) = name_buf.get(start..end) else {
                continue;
            };
            let Some(decoded) = decode_utf16_be(raw_bytes) else {
                continue;
            };
            if decoded.starts_with('@') {
                continue;
            }

            if matches!(lid, 0x0804 | 0x0404 | 0x0C04 | 0x1004) {
                if nid == 1 {
                    zh_names.push(decoded);
                }
            } else if lid == 0x0409 && nid == 1 {
                en_names.push(decoded);
            }
        }
    }

    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for name in zh_names.into_iter().chain(en_names) {
        if seen.insert(name.to_ascii_lowercase()) {
            result.push(name);
        }
    }
    result
}

/// 递归枚举给定字体目录下的所有字体文件（支持子目录）。
pub fn collect_font_files(font_dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut queue: VecDeque<PathBuf> = font_dirs.iter().cloned().collect();
    while let Some(dir) = queue.pop_front() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                queue.push_back(path);
                continue;
            }
            if !path.is_file() {
                continue;
            }
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };
            if matches!(
                ext.to_ascii_lowercase().as_str(),
                "ttf" | "otf" | "ttc" | "woff2"
            ) {
                files.push(path);
            }
        }
    }
    files
}

fn percent_encode_font_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for byte in name.as_bytes() {
        let is_unreserved =
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(char::from(*byte));
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// 扫描本机全部系统/用户字体目录，通过 SFNT/TTC `name` 表提取真实中英文字体家族名并去重排序。
pub fn scan_all_system_fonts(font_dirs: &[PathBuf], base_url: &str) -> Vec<SystemFontItem> {
    let mut items = Vec::new();
    let mut seen_family = HashSet::new();

    for path in collect_font_files(font_dirs) {
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let encoded_name = percent_encode_font_filename(file_name);
        let url = format!("{base_url}/fonts/{encoded_name}");

        let extracted = extract_sfnt_family_names(&path);
        if extracted.is_empty() {
            let fallback = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(file_name)
                .to_string();
            if seen_family.insert(fallback.to_ascii_lowercase()) {
                items.push(SystemFontItem {
                    family_name: fallback,
                    file_name: file_name.to_string(),
                    url,
                });
            }
        } else {
            for family in extracted {
                if seen_family.insert(family.to_ascii_lowercase()) {
                    items.push(SystemFontItem {
                        family_name: family,
                        file_name: file_name.to_string(),
                        url: url.clone(),
                    });
                }
            }
        }
    }

    // 中文字体优先排前，其余按字母序排列，方便搜索与浏览
    items.sort_by(|a, b| {
        let a_cjk = a.family_name.chars().any(|c| c as u32 >= 0x4E00);
        let b_cjk = b.family_name.chars().any(|c| c as u32 >= 0x4E00);
        b_cjk
            .cmp(&a_cjk)
            .then_with(|| a.family_name.to_ascii_lowercase().cmp(&b.family_name.to_ascii_lowercase()))
    });
    items
}

/// 在已配置的系统字体目录（含子目录）中按安全文件名查找真实字体文件路径。
pub fn find_font_file_by_name(font_dirs: &[PathBuf], file_name: &str) -> Option<PathBuf> {
    let target_lower = file_name.to_ascii_lowercase();
    for dir in font_dirs {
        let direct = dir.join(file_name);
        if direct.is_file() {
            return Some(direct);
        }
    }
    collect_font_files(font_dirs).into_iter().find(|p| {
        p.file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.to_ascii_lowercase() == target_lower)
            .unwrap_or(false)
    })
}
