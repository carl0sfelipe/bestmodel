//! Sweet-spot finder for llama.cpp: the largest context that keeps EVERY
//! layer on the GPU, per KV-cache type, then measured decode/prefill at
//! several context depths.
//!
//! Why "fully on GPU" is the hard constraint (measured 2026-10-17, RTX 5050
//! 8 GB, Bonsai 2 27B PTQ1_0, llama-bench tg64): ngl 99 -> 42.1 tok/s,
//! 2 layers on CPU -> 23.4, 4 layers -> 19.0. A spilled layer costs ~9 ms per
//! token there, far more than its RAM bandwidth explains (low-bit CPU kernels
//! are compute-bound). So context is the knob that bends, never layers.
//!
//! Sources stay honest: `max_gpu_ctx` is llama.cpp's own memory model
//! (llama-fit-params, a formula); every tok/s number is a llama-bench
//! measurement on this machine. Nothing is extrapolated.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

/// Preference order when several KV types reach the requested context.
pub const KV_TYPES_BY_QUALITY: [&str; 3] = ["f16", "q8_0", "q4_0"];

const BENCH_PROMPT_TOKENS: u64 = 512;
const BENCH_GEN_TOKENS: u64 = 64;
/// Headroom kept between the deepest measured depth and the fitted context.
const DEPTH_HEADROOM_TOKENS: u64 = 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DepthPoint {
    pub depth: u64,
    pub prefill_tok_s: Option<f64>,
    pub decode_tok_s: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct KvCandidate {
    pub kv_type: String,
    /// None = not even the minimum fit context keeps every layer on the GPU.
    pub max_gpu_ctx: Option<u64>,
    pub points: Vec<DepthPoint>,
    /// Set when the fit said "fits" but the measurement failed (the fit is then dropped).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bench_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Recommendation {
    pub kv_type: String,
    pub ctx: u64,
    pub reason: String,
    pub server_command: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SweetSpotReport {
    pub model: String,
    pub ubatch: u32,
    pub fit_margin_mib: u32,
    pub min_ctx: u64,
    pub candidates: Vec<KvCandidate>,
    pub recommended: Option<Recommendation>,
    /// Mixture-of-experts GGUF: measured expert placements (see moe_paths).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moe: Option<crate::moe_paths::MoeReport>,
}

pub struct SweetSpotRun {
    pub model: PathBuf,
    pub bin_dir: PathBuf,
    pub kv_types: Vec<String>,
    pub ubatch: u32,
    pub fit_margin_mib: u32,
    pub min_ctx: u64,
    pub threads: Option<u32>,
    pub measure: bool,
    /// VRAM kept for KV cache + compute buffers when planning MoE paths.
    pub moe_reserve_mib: u64,
    /// Interleaved repeats per MoE path.
    pub moe_reps: u32,
}

/// `llama-fit-params` prints the fitted CLI arguments as its last stdout
/// line, e.g. `-c 93952 -ngl 99`. A fit only counts when every layer stayed
/// on the GPU (`-ngl 99` as requested, or `-1` = all).
pub fn parse_fit_ctx(stdout: &str) -> Option<u64> {
    let line = stdout.lines().rev().find(|l| l.trim_start().starts_with("-c "))?;
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let value_after = |flag: &str| {
        tokens
            .iter()
            .position(|t| *t == flag)
            .and_then(|i| tokens.get(i + 1))
            .copied()
    };
    match value_after("-ngl") {
        Some("99") | Some("-1") | None => {}
        Some(_) => return None,
    }
    value_after("-c")?.parse().ok()
}

/// llama-bench `-o jsonl`: one object per test; prefill rows have
/// `n_gen == 0`, decode rows have `n_prompt == 0`. Grouped by `n_depth`.
pub fn parse_bench_jsonl(raw: &str) -> Vec<DepthPoint> {
    let mut points: Vec<DepthPoint> = Vec::new();
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(row) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let (Some(depth), Some(n_prompt), Some(n_gen), Some(ts)) = (
            row["n_depth"].as_u64(),
            row["n_prompt"].as_u64(),
            row["n_gen"].as_u64(),
            row["avg_ts"].as_f64(),
        ) else {
            continue;
        };
        let idx = match points.iter().position(|p| p.depth == depth) {
            Some(i) => i,
            None => {
                points.push(DepthPoint { depth, prefill_tok_s: None, decode_tok_s: None });
                points.len() - 1
            }
        };
        if n_gen == 0 && n_prompt > 0 {
            points[idx].prefill_tok_s = Some(ts);
        } else if n_prompt == 0 && n_gen > 0 {
            points[idx].decode_tok_s = Some(ts);
        }
    }
    points.sort_by_key(|p| p.depth);
    points
}

/// Depths 0, 1/4, 1/2 and 3/4 of the fitted context (rounded down to 1024),
/// never deeper than the context minus the bench prompt/gen and headroom.
pub fn depth_plan(max_ctx: u64) -> Vec<u64> {
    let ceiling = max_ctx.saturating_sub(BENCH_PROMPT_TOKENS + BENCH_GEN_TOKENS + DEPTH_HEADROOM_TOKENS);
    let mut depths: Vec<u64> = [0u64, max_ctx / 4, max_ctx / 2, max_ctx * 3 / 4]
        .iter()
        .map(|d| (d / 1024 * 1024).min(ceiling))
        .collect();
    depths.dedup();
    depths
}

pub fn server_command(model: &str, kv_type: &str, ctx: u64, ubatch: u32) -> String {
    format!(
        "llama-server -m {model} -c {ctx} -ngl 99 -fa on -ctk {kv_type} -ctv {kv_type} -ub {ubatch} -np 1 --jinja"
    )
}

/// Highest-precision KV type whose fully-on-GPU context reaches `min_ctx`,
/// run at that type's maximum context. When none reaches it, the largest
/// context wins and the reason says so — the CLI never pretends.
pub fn choose(
    candidates: &[KvCandidate],
    min_ctx: u64,
    model: &str,
    ubatch: u32,
) -> Option<Recommendation> {
    let rank = |kv: &str| KV_TYPES_BY_QUALITY.iter().position(|k| *k == kv).unwrap_or(usize::MAX);
    let mut fitted: Vec<(&KvCandidate, u64)> = candidates
        .iter()
        .filter_map(|c| c.max_gpu_ctx.map(|ctx| (c, ctx)))
        .collect();
    fitted.sort_by_key(|(c, _)| rank(&c.kv_type));

    let (pick, reason) = match fitted.iter().find(|(_, ctx)| *ctx >= min_ctx) {
        Some(&(c, ctx)) => (
            (c, ctx),
            format!("highest-precision KV cache whose fully-on-GPU context ({ctx}) reaches --min-ctx {min_ctx}"),
        ),
        None => {
            let &(c, ctx) = fitted.iter().max_by_key(|(_, ctx)| *ctx)?;
            (
                (c, ctx),
                format!(
                    "no KV type reaches --min-ctx {min_ctx} fully on GPU; largest is {ctx}. \
                     Spilling layers to CPU is measured at ~9 ms/token per layer on low-bit models — \
                     lower --min-ctx, use a smaller quant, or accept the spill knowingly"
                ),
            )
        }
    };
    Some(Recommendation {
        kv_type: pick.0.kv_type.clone(),
        ctx: pick.1,
        reason,
        server_command: server_command(model, &pick.0.kv_type, pick.1, ubatch),
    })
}

pub fn render_text(report: &SweetSpotReport) -> String {
    let mut out = String::new();
    out.push_str(&format!("sweet spot for {} (ubatch {}, fit margin {} MiB)\n", report.model, report.ubatch, report.fit_margin_mib));
    out.push_str("max_gpu_ctx: llama-fit-params (formula) · tok/s: llama-bench (measured here)\n\n");
    for c in &report.candidates {
        match c.max_gpu_ctx {
            Some(ctx) => out.push_str(&format!("KV {:<5} max context fully on GPU: {ctx}\n", c.kv_type)),
            None => out.push_str(&format!("KV {:<5} does not fit fully on GPU\n", c.kv_type)),
        }
        if let Some(e) = &c.bench_error {
            out.push_str(&format!("  fit said yes, measurement failed: {e}\n"));
        }
        for p in &c.points {
            let fmt = |v: Option<f64>| v.map(|x| format!("{x:>7.1}")).unwrap_or_else(|| "      -".to_string());
            out.push_str(&format!(
                "  depth {:>7}   prefill {} tok/s   decode {} tok/s\n",
                p.depth,
                fmt(p.prefill_tok_s),
                fmt(p.decode_tok_s)
            ));
        }
    }
    if let Some(m) = &report.moe {
        out.push_str(&crate::moe_paths::render_text(m));
    }
    match &report.recommended {
        Some(r) => out.push_str(&format!(
            "\nrecommended: KV {} at context {}\n  why: {}\n  run: {}\n",
            r.kv_type, r.ctx, r.reason, r.server_command
        )),
        None => out.push_str("\nno configuration keeps every layer on the GPU (honest no-data)\n"),
    }
    out
}

/// Locates the llama.cpp tools: an explicit directory, else the directory
/// of `llama-bench` on PATH.
pub fn resolve_bin_dir(explicit: Option<&Path>) -> Result<PathBuf, String> {
    let dir = match explicit {
        Some(d) => d.to_path_buf(),
        None => std::env::var_os("PATH")
            .and_then(|path| {
                std::env::split_paths(&path).find(|d| d.join("llama-bench").is_file())
            })
            .ok_or_else(|| "llama-bench not found on PATH; pass --llama-bin <dir>".to_string())?,
    };
    for tool in ["llama-fit-params", "llama-bench"] {
        if !dir.join(tool).is_file() {
            return Err(format!("{tool} not found in {}", dir.display()));
        }
    }
    Ok(dir)
}

pub fn run(cfg: &SweetSpotRun) -> Result<SweetSpotReport, String> {
    let model = cfg.model.display().to_string();
    let layout = crate::gguf_layout::read_layout(&cfg.model).ok();
    let mut candidates = Vec::new();
    for kv in &cfg.kv_types {
        let max_gpu_ctx = fit_ctx(cfg, kv)?;
        let (points, bench_error) = match (cfg.measure, max_gpu_ctx) {
            (true, Some(ctx)) => match bench_depths(cfg, kv, &depth_plan(ctx)) {
                Ok(p) => (p, None),
                // llama-fit-params can be optimistic (measured 2026-12-04: Qwen4-35B-A3B
                // "fits" at 17,408 tokens on 18 GB free, llama-bench then hits a CUDA OOM).
                // A failed bench drops that fit instead of aborting the whole report.
                Err(e) => (Vec::new(), Some(e)),
            },
            _ => (Vec::new(), None),
        };
        let max_gpu_ctx = if bench_error.is_some() { None } else { max_gpu_ctx };
        candidates.push(KvCandidate { kv_type: kv.clone(), max_gpu_ctx, points, bench_error });
    }
    let mut recommended = choose(&candidates, cfg.min_ctx, &model, cfg.ubatch);

    let moe = match layout {
        Some(l) if l.is_moe() && cfg.measure => Some(crate::moe_paths::run(&crate::moe_paths::MoeRun {
            model: &cfg.model,
            bin_dir: &cfg.bin_dir,
            layout: l,
            ctx: cfg.min_ctx,
            reserve_mib: cfg.moe_reserve_mib,
            reps: cfg.moe_reps,
            ngen: MOE_GEN_TOKENS,
            threads: cfg.threads,
        })?),
        _ => None,
    };
    if let Some(m) = &moe {
        recommended = merge_moe_recommendation(recommended, &candidates, cfg.min_ctx, m);
    }
    Ok(SweetSpotReport {
        model,
        ubatch: cfg.ubatch,
        fit_margin_mib: cfg.fit_margin_mib,
        min_ctx: cfg.min_ctx,
        candidates,
        recommended,
        moe,
    })
}

const MOE_GEN_TOKENS: u32 = 128;

/// For a MoE model two measurements compete: the KV pick (every layer on the
/// GPU, llama-bench at depth 0) and the fastest MoE placement (llama-completion
/// at `--min-ctx`). The KV pick wins when it reaches `--min-ctx` and decodes at
/// least as fast. Otherwise the MoE placement wins, and the reason still names
/// the all-on-GPU alternative with its context ceiling, so the trade (speed vs
/// context) is visible instead of silent. Measured 2026-12-04, RTX 3090 with
/// another server holding 5.5 GB: Qwen4-35B-A3B fits fully on the GPU up to
/// 14,336 tokens at ~95 tok/s, while at 32,768 the best placement is
/// moe-cache at 60 tok/s.
pub fn merge_moe_recommendation(
    kv_pick: Option<Recommendation>,
    candidates: &[KvCandidate],
    min_ctx: u64,
    moe: &crate::moe_paths::MoeReport,
) -> Option<Recommendation> {
    let (Some(best), Some(cmd)) = (&moe.best, &moe.server_command) else {
        return kv_pick;
    };
    let path = moe.paths.iter().find(|p| &p.label == best)?;
    let moe_tok_s = path.decode_tok_s.unwrap_or(0.0);
    let kv_tok_s = kv_pick.as_ref().and_then(|k| {
        candidates
            .iter()
            .find(|c| c.kv_type == k.kv_type)
            .and_then(|c| c.points.iter().find(|p| p.depth == 0))
            .and_then(|p| p.decode_tok_s)
    });
    if let (Some(k), Some(kv_t)) = (&kv_pick, kv_tok_s) {
        if k.ctx >= min_ctx && kv_t >= moe_tok_s {
            let mut k = k.clone();
            k.reason = format!(
                "{}; every layer on the GPU decodes {kv_t:.1} tok/s, faster than the best MoE placement ({best} {moe_tok_s:.1})",
                k.reason
            );
            return Some(k);
        }
    }
    let others: Vec<String> = moe
        .paths
        .iter()
        .filter(|p| &p.label != best)
        .map(|p| match p.decode_tok_s {
            Some(t) => format!("{} {t:.1}", p.label),
            None => format!("{} failed", p.label),
        })
        .collect();
    let alternative = match (&kv_pick, kv_tok_s) {
        (Some(k), Some(kv_t)) if k.ctx < min_ctx => format!(
            ". If {} tokens of context are enough, every layer fits on the GPU at {kv_t:.1} tok/s: {}",
            k.ctx, k.server_command
        ),
        _ => String::new(),
    };
    Some(Recommendation {
        kv_type: "f16".into(),
        ctx: moe.ctx,
        reason: format!(
            "MoE model: fastest measured expert placement at --min-ctx {} is {best} at {moe_tok_s:.1} tok/s decode (others: {}){alternative}",
            moe.ctx,
            if others.is_empty() { "none".into() } else { others.join(", ") }
        ),
        server_command: cmd.clone(),
    })
}

fn fit_ctx(cfg: &SweetSpotRun, kv: &str) -> Result<Option<u64>, String> {
    let output = Command::new(cfg.bin_dir.join("llama-fit-params"))
        .arg("-m").arg(&cfg.model)
        .args(["-ngl", "99", "-fa", "on", "-np", "1", "-ctk", kv, "-ctv", kv])
        .args(["-ub", &cfg.ubatch.to_string(), "-fitt", &cfg.fit_margin_mib.to_string()])
        .output()
        .map_err(|e| format!("llama-fit-params: {e}"))?;
    Ok(parse_fit_ctx(&String::from_utf8_lossy(&output.stdout)))
}

fn bench_depths(cfg: &SweetSpotRun, kv: &str, depths: &[u64]) -> Result<Vec<DepthPoint>, String> {
    let depth_list: Vec<String> = depths.iter().map(u64::to_string).collect();
    let mut cmd = Command::new(cfg.bin_dir.join("llama-bench"));
    cmd.arg("-m").arg(&cfg.model)
        .args(["-ngl", "99", "-fa", "1", "-r", "1", "-o", "jsonl", "-ctk", kv, "-ctv", kv])
        .args(["-ub", &cfg.ubatch.to_string()])
        .args(["-p", &BENCH_PROMPT_TOKENS.to_string(), "-n", &BENCH_GEN_TOKENS.to_string()])
        .args(["-d", &depth_list.join(",")]);
    if let Some(t) = cfg.threads {
        cmd.args(["-t", &t.to_string()]);
    }
    let output = cmd.output().map_err(|e| format!("llama-bench: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "llama-bench failed for KV {kv}: {}",
            String::from_utf8_lossy(&output.stderr).lines().last().unwrap_or("")
        ));
    }
    Ok(parse_bench_jsonl(&String::from_utf8_lossy(&output.stdout)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_ctx_requires_every_layer_on_gpu() {
        assert_eq!(parse_fit_ctx("noise\n-c 93952 -ngl 99\n"), Some(93952));
        assert_eq!(parse_fit_ctx("-c 93952 -ngl -1 -ot \"blk\\.64\\.=CPU\"\n"), Some(93952));
        // fit had to drop layers: that is a spill, not a fit
        assert_eq!(parse_fit_ctx("-c 114688 -ngl 44\n"), None);
        assert_eq!(parse_fit_ctx("no fitted line\n"), None);
    }

    #[test]
    fn bench_rows_group_by_depth() {
        let raw = concat!(
            r#"{"n_prompt":512,"n_gen":0,"n_depth":0,"avg_ts":617.9}"#, "\n",
            r#"{"n_prompt":0,"n_gen":64,"n_depth":0,"avg_ts":41.4}"#, "\n",
            r#"{"n_prompt":0,"n_gen":64,"n_depth":8192,"avg_ts":37.1}"#, "\n",
            "not json\n",
        );
        let points = parse_bench_jsonl(raw);
        assert_eq!(points.len(), 2);
        assert_eq!(points[0], DepthPoint { depth: 0, prefill_tok_s: Some(617.9), decode_tok_s: Some(41.4) });
        assert_eq!(points[1].prefill_tok_s, None);
        assert_eq!(points[1].decode_tok_s, Some(37.1));
    }

    #[test]
    fn depth_plan_stays_inside_the_fitted_context() {
        assert_eq!(depth_plan(93952), vec![0, 23488 / 1024 * 1024, 46976 / 1024 * 1024, 70464 / 1024 * 1024]);
        for d in depth_plan(4096) {
            assert!(d + 512 + 64 <= 4096);
        }
    }

    fn moe_report(best: &str, tok_s: f64) -> crate::moe_paths::MoeReport {
        let layout = crate::gguf_layout::GgufLayout {
            architecture: "qwen4exp".into(), expert_count: 256, expert_used_count: 8, block_count: 40,
            file_bytes: 0, expert_bytes: 1, ple_bytes: 0, dense_bytes: 1, expert_bytes_per_layer: vec![],
        };
        crate::moe_paths::MoeReport {
            layout, free_vram_mib: 18_204, reserve_mib: 2048, ctx: 32_768, lazy_ple: true,
            paths: vec![crate::moe_paths::PathResult {
                label: best.into(), args: vec![], planned_vram_mib: 0, decode_runs: vec![Some(tok_s)],
                decode_tok_s: Some(tok_s), prefill_tok_s: None, hit_rate: None, error: None,
            }],
            best: Some(best.into()),
            server_command: Some(format!("llama-server --{best}")),
        }
    }

    fn measured(kv: &str, ctx: u64, d0: f64) -> KvCandidate {
        KvCandidate {
            kv_type: kv.into(), max_gpu_ctx: Some(ctx),
            points: vec![DepthPoint { depth: 0, prefill_tok_s: None, decode_tok_s: Some(d0) }], bench_error: None,
        }
    }

    #[test]
    fn moe_wins_below_min_ctx_but_names_the_gpu_alternative() {
        // measured 2026-12-04: 14,336 tokens fully on GPU at ~95 tok/s vs moe-cache 60 at 32,768
        let cands = vec![measured("f16", 14_336, 94.8)];
        let kv = choose(&cands, 32_768, "m.gguf", 128);
        let r = merge_moe_recommendation(kv, &cands, 32_768, &moe_report("moe-cache-13056", 60.1)).unwrap();
        assert_eq!(r.server_command, "llama-server --moe-cache-13056");
        assert!(r.reason.contains("14336 tokens of context are enough"), "{}", r.reason);
        assert!(r.reason.contains("94.8"));
    }

    #[test]
    fn gpu_wins_when_it_reaches_min_ctx_and_is_faster() {
        let cands = vec![measured("f16", 236_032, 103.4)];
        let kv = choose(&cands, 32_768, "m.gguf", 128);
        let r = merge_moe_recommendation(kv, &cands, 32_768, &moe_report("moe-cache-15616", 66.2)).unwrap();
        assert!(r.server_command.starts_with("llama-server -m m.gguf"), "{}", r.server_command);
        assert!(r.reason.contains("faster than the best MoE placement"));
    }

    #[test]
    fn moe_wins_when_faster_even_if_gpu_reaches_min_ctx() {
        let cands = vec![measured("f16", 65_536, 50.0)];
        let kv = choose(&cands, 32_768, "m.gguf", 128);
        let r = merge_moe_recommendation(kv, &cands, 32_768, &moe_report("all-gpu", 109.0)).unwrap();
        assert_eq!(r.server_command, "llama-server --all-gpu");
        assert!(!r.reason.contains("tokens of context are enough"));
    }

    fn cand(kv: &str, ctx: Option<u64>) -> KvCandidate {
        KvCandidate { kv_type: kv.to_string(), max_gpu_ctx: ctx, points: vec![], bench_error: None }
    }

    #[test]
    fn choose_prefers_precision_then_falls_back_to_largest_context() {
        let cands = [cand("q4_0", Some(93952)), cand("q8_0", Some(52224)), cand("f16", Some(27648))];
        let r = choose(&cands, 32768, "m.gguf", 128).unwrap();
        assert_eq!((r.kv_type.as_str(), r.ctx), ("q8_0", 52224));

        let r = choose(&cands, 86000, "m.gguf", 128).unwrap();
        assert_eq!((r.kv_type.as_str(), r.ctx), ("q4_0", 93952));
        assert!(r.server_command.contains("-c 93952") && r.server_command.contains("-ctk q4_0"));

        let r = choose(&cands, 200000, "m.gguf", 128).unwrap();
        assert_eq!(r.kv_type, "q4_0");
        assert!(r.reason.contains("no KV type reaches"));

        assert!(choose(&[cand("f16", None)], 4096, "m.gguf", 128).is_none());
    }
}
