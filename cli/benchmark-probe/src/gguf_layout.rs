//! Byte layout of a GGUF file, read from its header only (no weights loaded).
//!
//! The sweet-spot MoE paths need three numbers that llama.cpp does not print
//! before loading: how many bytes are routed experts (`*_exps` tensors), how
//! many are per-layer token embeddings (PLE, `per_layer_token_embd`, which
//! llama.cpp can leave on disk with `--lazy-mode on`), and how many are
//! everything else (attention, shared experts, norms, output). Tensor sizes
//! come from consecutive data offsets, so no quant-type table is needed and
//! new quant types never break the reader.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use serde::Serialize;

const GGUF_MAGIC: &[u8; 4] = b"GGUF";
const DEFAULT_ALIGNMENT: u64 = 32;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GgufLayout {
    pub architecture: String,
    /// `<arch>.expert_count`; 0 for dense models.
    pub expert_count: u64,
    /// `<arch>.expert_used_count`; 0 for dense models.
    pub expert_used_count: u64,
    pub block_count: u64,
    pub file_bytes: u64,
    pub expert_bytes: u64,
    pub ple_bytes: u64,
    /// Everything that is neither a routed expert nor PLE.
    pub dense_bytes: u64,
    /// Routed-expert bytes per block index (blk.N), ascending.
    pub expert_bytes_per_layer: Vec<u64>,
}

impl GgufLayout {
    pub fn is_moe(&self) -> bool {
        self.expert_count > 1 && self.expert_bytes > 0
    }
    pub fn has_ple(&self) -> bool {
        self.ple_bytes > 0
    }
}

struct Cursor<R: Read> {
    inner: R,
    pos: u64,
}

impl<R: Read> Cursor<R> {
    fn bytes(&mut self, n: usize) -> Result<Vec<u8>, String> {
        let mut buf = vec![0u8; n];
        self.inner.read_exact(&mut buf).map_err(|e| format!("gguf: truncated header ({e})"))?;
        self.pos += n as u64;
        Ok(buf)
    }
    fn u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.bytes(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.bytes(8)?.try_into().unwrap()))
    }
    fn string(&mut self) -> Result<String, String> {
        let len = self.u64()?;
        if len > 1 << 20 {
            return Err(format!("gguf: implausible string length {len}"));
        }
        Ok(String::from_utf8_lossy(&self.bytes(len as usize)?).into_owned())
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Value {
    Uint(u64),
    Str(String),
    Other,
}

fn scalar_size(ty: u32) -> Option<usize> {
    match ty {
        0 | 1 | 7 => Some(1),
        2 | 3 => Some(2),
        4..=6 => Some(4),
        10..=12 => Some(8),
        _ => None,
    }
}

fn read_value<R: Read>(c: &mut Cursor<R>, ty: u32) -> Result<Value, String> {
    match ty {
        8 => Ok(Value::Str(c.string()?)),
        9 => {
            let item_ty = c.u32()?;
            let count = c.u64()?;
            for _ in 0..count {
                read_value(c, item_ty)?;
            }
            Ok(Value::Other)
        }
        _ => {
            let n = scalar_size(ty).ok_or_else(|| format!("gguf: unknown value type {ty}"))?;
            let raw = c.bytes(n)?;
            Ok(match ty {
                0 => Value::Uint(raw[0] as u64),
                2 => Value::Uint(u16::from_le_bytes([raw[0], raw[1]]) as u64),
                4 => Value::Uint(u32::from_le_bytes(raw.try_into().unwrap()) as u64),
                5 => Value::Uint(i32::from_le_bytes(raw.try_into().unwrap()).max(0) as u64),
                10 => Value::Uint(u64::from_le_bytes(raw.try_into().unwrap())),
                11 => Value::Uint(i64::from_le_bytes(raw.try_into().unwrap()).max(0) as u64),
                _ => Value::Other,
            })
        }
    }
}

/// Block index of a tensor named `blk.<N>.…`.
fn block_index(name: &str) -> Option<usize> {
    name.strip_prefix("blk.")?.split('.').next()?.parse().ok()
}

pub fn is_expert_tensor(name: &str) -> bool {
    // ffn_{up,gate,down,gate_up}_exps (+ .weight/.bias/.scale); shared experts are `_shexp`.
    name.contains("_exps")
}

pub fn is_ple_tensor(name: &str) -> bool {
    name.starts_with("per_layer_token_embd")
}

pub fn read_layout(path: &Path) -> Result<GgufLayout, String> {
    let file = File::open(path).map_err(|e| format!("gguf: {}: {e}", path.display()))?;
    let file_bytes = file.metadata().map_err(|e| format!("gguf: {e}"))?.len();
    parse_layout(BufReader::new(file), file_bytes)
}

pub fn parse_layout<R: Read>(reader: R, file_bytes: u64) -> Result<GgufLayout, String> {
    let mut c = Cursor { inner: reader, pos: 0 };
    if c.bytes(4)? != GGUF_MAGIC {
        return Err("gguf: bad magic (not a GGUF file)".into());
    }
    let version = c.u32()?;
    if version < 2 {
        return Err(format!("gguf: version {version} not supported"));
    }
    let tensor_count = c.u64()?;
    let kv_count = c.u64()?;

    let mut kv: BTreeMap<String, Value> = BTreeMap::new();
    for _ in 0..kv_count {
        let key = c.string()?;
        let ty = c.u32()?;
        kv.insert(key, read_value(&mut c, ty)?);
    }

    let mut tensors: Vec<(String, u64)> = Vec::with_capacity(tensor_count as usize);
    for _ in 0..tensor_count {
        let name = c.string()?;
        let n_dims = c.u32()?;
        for _ in 0..n_dims {
            c.u64()?;
        }
        c.u32()?; // ggml type
        let offset = c.u64()?;
        tensors.push((name, offset));
    }

    let uint = |k: &str| match kv.get(k) {
        Some(Value::Uint(v)) => *v,
        _ => 0,
    };
    let alignment = match uint("general.alignment") {
        0 => DEFAULT_ALIGNMENT,
        a => a,
    };
    let data_start = c.pos.div_ceil(alignment) * alignment;
    let architecture = match kv.get("general.architecture") {
        Some(Value::Str(s)) => s.clone(),
        _ => String::new(),
    };

    let mut order: Vec<usize> = (0..tensors.len()).collect();
    order.sort_by_key(|&i| tensors[i].1);
    let data_bytes = file_bytes.saturating_sub(data_start);
    let (mut expert_bytes, mut ple_bytes, mut dense_bytes) = (0u64, 0u64, 0u64);
    let mut per_layer: BTreeMap<usize, u64> = BTreeMap::new();
    for (rank, &i) in order.iter().enumerate() {
        let start = tensors[i].1;
        let end = order.get(rank + 1).map(|&j| tensors[j].1).unwrap_or(data_bytes);
        let size = end.saturating_sub(start);
        let name = &tensors[i].0;
        if is_expert_tensor(name) {
            expert_bytes += size;
            if let Some(b) = block_index(name) {
                *per_layer.entry(b).or_default() += size;
            }
        } else if is_ple_tensor(name) {
            ple_bytes += size;
        } else {
            dense_bytes += size;
        }
    }
    let block_count = uint(&format!("{architecture}.block_count"));
    let mut expert_bytes_per_layer = vec![0u64; block_count.max(per_layer.keys().max().map_or(0, |m| *m as u64 + 1)) as usize];
    for (b, bytes) in per_layer {
        expert_bytes_per_layer[b] = bytes;
    }

    Ok(GgufLayout {
        expert_count: uint(&format!("{architecture}.expert_count")),
        expert_used_count: uint(&format!("{architecture}.expert_used_count")),
        block_count,
        architecture,
        file_bytes,
        expert_bytes,
        ple_bytes,
        dense_bytes,
        expert_bytes_per_layer,
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    fn s(buf: &mut Vec<u8>, v: &str) {
        buf.extend((v.len() as u64).to_le_bytes());
        buf.extend(v.as_bytes());
    }

    /// Minimal GGUF v3: architecture + expert counts + tensors at the given offsets.
    pub fn synthetic(arch: &str, experts: u32, tensors: &[(&str, u64)], data_bytes: u64) -> (Vec<u8>, u64) {
        let mut b = Vec::new();
        b.extend(GGUF_MAGIC);
        b.extend(3u32.to_le_bytes());
        b.extend((tensors.len() as u64).to_le_bytes());
        b.extend(5u64.to_le_bytes());
        s(&mut b, "general.architecture");
        b.extend(8u32.to_le_bytes());
        s(&mut b, arch);
        s(&mut b, &format!("{arch}.expert_count"));
        b.extend(4u32.to_le_bytes());
        b.extend(experts.to_le_bytes());
        s(&mut b, &format!("{arch}.expert_used_count"));
        b.extend(4u32.to_le_bytes());
        b.extend(8u32.to_le_bytes());
        s(&mut b, &format!("{arch}.block_count"));
        b.extend(4u32.to_le_bytes());
        b.extend(2u32.to_le_bytes());
        // an array value must be skipped correctly
        s(&mut b, "tokenizer.ggml.tokens");
        b.extend(9u32.to_le_bytes());
        b.extend(8u32.to_le_bytes());
        b.extend(2u64.to_le_bytes());
        s(&mut b, "a");
        s(&mut b, "bc");
        for (name, offset) in tensors {
            s(&mut b, name);
            b.extend(1u32.to_le_bytes());
            b.extend(16u64.to_le_bytes());
            b.extend(0u32.to_le_bytes());
            b.extend(offset.to_le_bytes());
        }
        let data_start = (b.len() as u64).div_ceil(32) * 32;
        (b, data_start + data_bytes)
    }

    #[test]
    fn splits_experts_ple_and_dense() {
        let tensors = [
            ("token_embd.weight", 0),
            ("per_layer_token_embd.weight", 100),
            ("blk.0.attn_q.weight", 1100),
            ("blk.0.ffn_up_exps.weight", 1200),
            ("blk.0.ffn_down_shexp.weight", 1500),
            ("blk.1.ffn_down_exps.weight", 1600),
        ];
        let (bytes, file_bytes) = synthetic("qwen4exp", 256, &tensors, 2000);
        let l = parse_layout(&bytes[..], file_bytes).unwrap();
        assert_eq!(l.architecture, "qwen4exp");
        assert_eq!((l.expert_count, l.expert_used_count, l.block_count), (256, 8, 2));
        assert_eq!(l.ple_bytes, 1000);
        assert_eq!(l.expert_bytes, 300 + 400);
        assert_eq!(l.dense_bytes, 100 + 100 + 100);
        assert_eq!(l.expert_bytes_per_layer, vec![300, 400]);
        assert!(l.is_moe() && l.has_ple());
    }

    #[test]
    fn dense_model_is_not_moe() {
        let (bytes, file_bytes) = synthetic("llama", 0, &[("token_embd.weight", 0), ("blk.0.ffn_up.weight", 64)], 128);
        let l = parse_layout(&bytes[..], file_bytes).unwrap();
        assert!(!l.is_moe() && !l.has_ple());
        assert_eq!(l.dense_bytes, 128);
    }

    #[test]
    fn rejects_non_gguf() {
        assert!(parse_layout(&b"NOPE0000"[..], 8).is_err());
    }
}

#[cfg(test)]
mod real_file {
    /// `GGUF_LAYOUT_PATH=<file> cargo test --lib real_gguf -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_gguf() {
        let p = std::env::var("GGUF_LAYOUT_PATH").expect("GGUF_LAYOUT_PATH");
        let l = super::read_layout(std::path::Path::new(&p)).unwrap();
        println!("{}", serde_json::to_string(&l).unwrap());
    }
}
