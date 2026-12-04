//! MoE placement paths for `sweetspot`: when a mixture-of-experts GGUF is
//! given, the sweet spot is not only "how much context fits on the GPU" but
//! "where do the experts live". Each path below is planned from the GGUF byte
//! layout (`gguf_layout`) and the free VRAM, then MEASURED with the same
//! harness (llama-completion, fixed context, greedy, interleaved repeats), so
//! the winner is a measurement on this machine, never a formula.
//!
//! Paths (all `-ngl 99`; the attention and shared weights stay on the GPU):
//!
//! - `all-gpu`: every expert in VRAM, when it fits.
//! - `ncmoe-N`: experts of the first N layers stay in RAM (`--n-cpu-moe N`),
//!   N the smallest value that fits.
//! - `cpu-experts`: every expert in RAM (`-ot exps=CPU`). Finding F10: on
//!   4–8 GB GPUs it beat `--fit-target` by +51–57 %.
//! - `moe-cache-M`: every expert in RAM plus llama.cpp's VRAM expert cache
//!   (`--moe-cache-mib M`). moe-anywhere E3f measured it at 68.6 tok/s vs
//!   30.4 for cpu-experts on an RTX 3090 with a 35B-A3B (PCIe 3.0 x16, DDR4).
//!
//! Every RAM-side path assumes the GGUF sits on fast storage: measured
//! 2026-12-04, the same Qwen4-35B-A3B file read from a 6 TB HDD gave 1.26
//! tok/s with experts on CPU (and 9.8 tok/s in Strata with PLE on that disk).
//!
//! Models with per-layer token embeddings (PLE) get `--lazy-mode on`, which
//! leaves that table on disk and reads rows on demand, so PLE bytes are not
//! counted against VRAM or RAM.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::gguf_layout::GgufLayout;

const MIB: u64 = 1024 * 1024;
/// Prompt for every path (same text as moe-anywhere's bench_decode.sh).
pub const BENCH_PROMPT: &str = "Explain how a hash map works, with an example in Python.";
/// Smallest cache worth measuring; below this the upload path loses (E3b).
const MIN_CACHE_MIB: u64 = 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PathPlan {
    pub label: String,
    pub args: Vec<String>,
    /// Planned VRAM for weights (dense + experts on GPU or cache), MiB.
    pub planned_vram_mib: u64,
    /// Expert bytes this path keeps in system RAM, MiB.
    pub cpu_expert_mib: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PathResult {
    pub label: String,
    pub args: Vec<String>,
    pub planned_vram_mib: u64,
    /// One entry per repeat; None = the run failed (OOM, crash, bad flag).
    pub decode_runs: Vec<Option<f64>>,
    pub decode_tok_s: Option<f64>,
    pub prefill_tok_s: Option<f64>,
    pub hit_rate: Option<f64>,
    /// Last error line of the first failed repeat (e.g. an OOM or an
    /// architecture this llama.cpp build does not know).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The line that explains a failed run: the last one mentioning an error.
pub fn failure_reason(log: &str) -> Option<String> {
    log.lines()
        .rev()
        .find(|l| {
            let lower = l.to_ascii_lowercase();
            lower.contains("error") || lower.contains("out of memory") || lower.contains("failed to")
        })
        .map(|l| l.trim().chars().take(200).collect())
}

#[derive(Debug, Clone, Serialize)]
pub struct MoeReport {
    pub layout: GgufLayout,
    pub free_vram_mib: u64,
    pub reserve_mib: u64,
    pub ctx: u64,
    pub lazy_ple: bool,
    pub paths: Vec<PathResult>,
    pub best: Option<String>,
    pub server_command: Option<String>,
}

/// Which optional llama.cpp flags this build understands (from `--help`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Support {
    pub n_cpu_moe: bool,
    pub moe_cache: bool,
    pub lazy_mode: bool,
}

pub fn parse_support(help: &str) -> Support {
    Support {
        n_cpu_moe: help.contains("--n-cpu-moe"),
        moe_cache: help.contains("--moe-cache-mib"),
        lazy_mode: help.contains("--lazy-mode"),
    }
}

fn mib(bytes: u64) -> u64 {
    bytes.div_ceil(MIB)
}

/// Plans the candidate paths. `reserve_mib` covers KV cache, compute buffers
/// and the CUDA context; it is deducted from the free VRAM before weights.
pub fn plan(layout: &GgufLayout, free_vram_mib: u64, reserve_mib: u64, support: Support) -> Vec<PathPlan> {
    let budget = free_vram_mib.saturating_sub(reserve_mib);
    let dense = mib(layout.dense_bytes);
    let experts = mib(layout.expert_bytes);
    let mut out = Vec::new();
    if dense > budget {
        return out; // not even attention fits: nothing here is a GPU path
    }
    let extra: Vec<String> = if layout.has_ple() && support.lazy_mode {
        vec!["--lazy-mode".into(), "on".into()]
    } else {
        Vec::new()
    };
    let with = |args: &[&str]| -> Vec<String> {
        args.iter().map(|s| s.to_string()).chain(extra.iter().cloned()).collect()
    };

    if dense + experts <= budget {
        out.push(PathPlan { label: "all-gpu".into(), args: with(&[]), planned_vram_mib: dense + experts, cpu_expert_mib: 0 });
    } else if support.n_cpu_moe {
        // --n-cpu-moe N keeps blocks 0..N on the CPU; smallest N that fits.
        let per_layer: Vec<u64> = layout.expert_bytes_per_layer.iter().map(|b| mib(*b)).collect();
        let layers = per_layer.len();
        let fits = |n: usize| dense + per_layer[n..].iter().sum::<u64>() <= budget;
        if let Some(n) = (1..layers).find(|&n| fits(n)) {
            out.push(PathPlan {
                label: format!("ncmoe-{n}"),
                args: with(&["--n-cpu-moe", &n.to_string()]),
                planned_vram_mib: dense + per_layer[n..].iter().sum::<u64>(),
                cpu_expert_mib: per_layer[..n].iter().sum::<u64>(),
            });
        }
    }

    out.push(PathPlan { label: "cpu-experts".into(), args: with(&["-ot", "exps=CPU"]), planned_vram_mib: dense, cpu_expert_mib: experts });

    if support.moe_cache {
        let room = budget - dense;
        let max_cache = room.min(experts) / 256 * 256;
        let mut sizes = vec![max_cache];
        if max_cache / 2 >= MIN_CACHE_MIB {
            sizes.push(max_cache / 2 / 256 * 256);
        }
        for m in sizes.into_iter().filter(|m| *m >= MIN_CACHE_MIB) {
            out.push(PathPlan {
                label: format!("moe-cache-{m}"),
                args: with(&["-ot", "exps=CPU", "--moe-cache-mib", &m.to_string()]),
                planned_vram_mib: dense + m,
                // working set read from RAM: the experts the cache does not hold
                cpu_expert_mib: experts.saturating_sub(m),
            });
        }
    }
    out
}

/// Pulls decode/prefill tok/s and the cache hit rate out of a llama-completion log.
pub fn parse_completion_log(log: &str) -> (Option<f64>, Option<f64>, Option<f64>) {
    let tok_s = |line: &str| -> Option<f64> {
        let before = line.split("tokens per second").next()?;
        before.rsplit([',', '(']).next()?.trim().parse().ok()
    };
    let mut decode = None;
    let mut prefill = None;
    let mut hit = None;
    for line in log.lines() {
        if line.contains("prompt eval time") {
            prefill = tok_s(line).or(prefill);
        } else if line.contains(" eval time") {
            decode = tok_s(line).or(decode);
        }
        if let Some(rest) = line.split("hit rate = ").nth(1) {
            // older builds print a fraction (0.833), newer ones a percentage (83.30%)
            let num: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
            let pct = rest[num.len()..].starts_with('%');
            hit = num.parse::<f64>().ok().map(|v| if pct { v / 100.0 } else { v });
        }
    }
    (decode, prefill, hit)
}

pub fn server_command(model: &str, path: &PathResult, ctx: u64) -> String {
    let mut parts = vec![format!("llama-server -m {model} -ngl 99 -c {ctx} -fa on")];
    if !path.args.is_empty() {
        parts.push(path.args.join(" "));
    }
    parts.push("-np 1 --jinja".into());
    parts.join(" ")
}

fn mean(xs: &[f64]) -> Option<f64> {
    if xs.is_empty() {
        None
    } else {
        Some(xs.iter().sum::<f64>() / xs.len() as f64)
    }
}

/// Picks the fastest measured decode. A path with any failed repeat is not
/// eligible: a configuration that OOMs one time in three is not a sweet spot.
pub fn choose_best(paths: &[PathResult]) -> Option<&PathResult> {
    paths
        .iter()
        .filter(|p| !p.decode_runs.is_empty() && p.decode_runs.iter().all(Option::is_some))
        .filter(|p| p.decode_tok_s.is_some())
        .max_by(|a, b| a.decode_tok_s.partial_cmp(&b.decode_tok_s).unwrap())
}

pub struct MoeRun<'a> {
    pub model: &'a Path,
    pub bin_dir: &'a Path,
    pub layout: GgufLayout,
    pub ctx: u64,
    pub reserve_mib: u64,
    pub reps: u32,
    pub ngen: u32,
    pub threads: Option<u32>,
}

pub fn free_vram_mib() -> Result<u64, String> {
    let out = Command::new("nvidia-smi")
        .args(["--query-gpu=memory.free", "--format=csv,noheader,nounits"])
        .output()
        .map_err(|e| format!("nvidia-smi: {e}"))?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .and_then(|l| l.trim().parse().ok())
        .ok_or_else(|| "nvidia-smi: no free-memory reading (MoE paths need an NVIDIA GPU)".to_string())
}

const SKIPPED: &str = "skipped:";
/// RAM kept free for the OS and the KV/compute host buffers.
const RAM_MARGIN_MIB: u64 = 2048;

/// MemAvailable from /proc/meminfo (None off Linux: no skip then).
pub fn available_ram_mib() -> Option<u64> {
    let info = std::fs::read_to_string("/proc/meminfo").ok()?;
    let kb: u64 = info.lines().find(|l| l.starts_with("MemAvailable:"))?.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb / 1024)
}

/// A path whose CPU-side experts do not fit in free RAM pages them from disk
/// on every token (measured 2026-12-04, Qwen4-35B-A3B IQ3_S, 16.4 GB of experts
/// on CPU with 16 GB available: 1.26 tok/s, 3 min to load). Not a sweet spot,
/// so it is reported as skipped instead of burning minutes per repeat.
pub fn ram_skip_reason(p: &PathPlan, available_ram_mib: Option<u64>) -> Option<String> {
    let avail = available_ram_mib?;
    (p.cpu_expert_mib + RAM_MARGIN_MIB > avail).then(|| {
        format!("{SKIPPED} keeps {} MiB of experts in RAM, {} MiB available (would page from disk)", p.cpu_expert_mib, avail)
    })
}

fn completion_bin(bin_dir: &Path) -> PathBuf {
    bin_dir.join("llama-completion")
}

pub fn run(cfg: &MoeRun) -> Result<MoeReport, String> {
    let bin = completion_bin(cfg.bin_dir);
    if !bin.is_file() {
        return Err(format!("llama-completion not found in {}", cfg.bin_dir.display()));
    }
    let help = Command::new(&bin).arg("--help").output().map_err(|e| format!("llama-completion: {e}"))?;
    let support = parse_support(&format!(
        "{}{}",
        String::from_utf8_lossy(&help.stdout),
        String::from_utf8_lossy(&help.stderr)
    ));
    let free = free_vram_mib()?;
    let ram = available_ram_mib();
    let plans = plan(&cfg.layout, free, cfg.reserve_mib, support);

    let mut results: Vec<PathResult> = plans
        .iter()
        .map(|p| PathResult {
            label: p.label.clone(),
            args: p.args.clone(),
            planned_vram_mib: p.planned_vram_mib,
            decode_runs: Vec::new(),
            decode_tok_s: None,
            prefill_tok_s: None,
            hit_rate: None,
            error: ram_skip_reason(p, ram),
        })
        .collect();
    let mut prefill: Vec<Vec<f64>> = vec![Vec::new(); results.len()];
    // Repeats interleaved across paths to spread thermal drift and the noise
    // of other processes (moe-anywhere benchmark hygiene).
    for _ in 0..cfg.reps {
        for (i, r) in results.iter_mut().enumerate() {
            if r.error.as_deref().is_some_and(|e| e.starts_with(SKIPPED)) {
                continue;
            }
            let mut cmd = Command::new(&bin);
            cmd.arg("-m").arg(cfg.model)
                .args(["-ngl", "99", "-c", &cfg.ctx.to_string(), "-fit", "off", "-fa", "on"])
                .args(["-p", BENCH_PROMPT, "-n", &cfg.ngen.to_string(), "-no-cnv", "--temp", "0", "-lv", "4"])
                .args(&r.args);
            if let Some(t) = cfg.threads {
                cmd.args(["-t", &t.to_string()]);
            }
            let out = cmd.output().map_err(|e| format!("llama-completion: {e}"))?;
            let log = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            let (dec, pre, hit) = if out.status.success() { parse_completion_log(&log) } else { (None, None, None) };
            if dec.is_none() && r.error.is_none() {
                r.error = failure_reason(&log).or_else(|| Some(format!("exit status {}", out.status)));
            }
            r.decode_runs.push(dec);
            if let Some(p) = pre {
                prefill[i].push(p);
            }
            if hit.is_some() {
                r.hit_rate = hit;
            }
        }
    }
    for (i, r) in results.iter_mut().enumerate() {
        let ok: Vec<f64> = r.decode_runs.iter().flatten().copied().collect();
        r.decode_tok_s = mean(&ok);
        r.prefill_tok_s = mean(&prefill[i]);
    }
    let model = cfg.model.display().to_string();
    let best = choose_best(&results).cloned();
    Ok(MoeReport {
        layout: cfg.layout.clone(),
        free_vram_mib: free,
        reserve_mib: cfg.reserve_mib,
        ctx: cfg.ctx,
        lazy_ple: cfg.layout.has_ple() && support.lazy_mode,
        best: best.as_ref().map(|b| b.label.clone()),
        server_command: best.as_ref().map(|b| server_command(&model, b, cfg.ctx)),
        paths: results,
    })
}

pub fn render_text(r: &MoeReport) -> String {
    let gb = |b: u64| b as f64 / 1e9;
    let mut out = format!(
        "\nMoE paths ({} · {} experts, top-{} · experts {:.1} GB, dense {:.1} GB, PLE {:.1} GB{})\n",
        r.layout.architecture,
        r.layout.expert_count,
        r.layout.expert_used_count,
        gb(r.layout.expert_bytes),
        gb(r.layout.dense_bytes),
        gb(r.layout.ple_bytes),
        if r.lazy_ple { " kept on disk with --lazy-mode on" } else { "" },
    );
    out.push_str(&format!(
        "free VRAM {} MiB, reserve {} MiB for KV/compute, context {} · tok/s: llama-completion (measured here)\n",
        r.free_vram_mib, r.reserve_mib, r.ctx
    ));
    let fmt = |v: Option<f64>| v.map(|x| format!("{x:>7.1}")).unwrap_or_else(|| "      -".to_string());
    for p in &r.paths {
        let failed = p.decode_runs.iter().filter(|d| d.is_none()).count();
        if p.decode_runs.is_empty() {
            out.push_str(&format!("  {:<18} {}\n", p.label, p.error.as_deref().unwrap_or("not run")));
            continue;
        }
        out.push_str(&format!(
            "  {:<18} VRAM ~{:>6} MiB   decode {} tok/s   prefill {} tok/s{}{}\n",
            p.label,
            p.planned_vram_mib,
            fmt(p.decode_tok_s),
            fmt(p.prefill_tok_s),
            p.hit_rate.map(|h| format!("   cache hit {:.0}%", h * 100.0)).unwrap_or_default(),
            if failed > 0 { format!("   ({failed}/{} runs failed)", p.decode_runs.len()) } else { String::new() },
        ));
        if let Some(e) = &p.error {
            out.push_str(&format!("      failed: {e}\n"));
        }
    }
    match (&r.best, &r.server_command) {
        (Some(b), Some(cmd)) => out.push_str(&format!("\nbest MoE path: {b}\n  run: {cmd}\n")),
        _ => out.push_str("\nno MoE path ran cleanly on every repeat (honest no-data)\n"),
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(dense_gb: f64, expert_gb: f64, ple_gb: f64, layers: usize) -> GgufLayout {
        let e = (expert_gb * 1e9) as u64;
        GgufLayout {
            architecture: "qwen4exp".into(),
            expert_count: 256,
            expert_used_count: 8,
            block_count: layers as u64,
            file_bytes: 0,
            expert_bytes: e,
            ple_bytes: (ple_gb * 1e9) as u64,
            dense_bytes: (dense_gb * 1e9) as u64,
            expert_bytes_per_layer: vec![e / layers as u64; layers],
        }
    }
    const ALL: Support = Support { n_cpu_moe: true, moe_cache: true, lazy_mode: true };

    #[test]
    fn everything_fits_gives_all_gpu_first() {
        let p = plan(&layout(5.8, 13.8, 11.5, 40), 23_500, 1536, ALL);
        assert_eq!(p[0].label, "all-gpu");
        assert!(p.iter().all(|x| x.args.ends_with(&["--lazy-mode".to_string(), "on".to_string()])));
        assert!(p.iter().any(|x| x.label == "cpu-experts"));
    }

    #[test]
    fn partial_fit_gives_smallest_ncmoe_and_caches() {
        // 18 GB free (another server on the card): experts do not all fit.
        let p = plan(&layout(5.8, 13.8, 11.5, 40), 18_000, 1536, ALL);
        let labels: Vec<&str> = p.iter().map(|x| x.label.as_str()).collect();
        assert!(!labels.contains(&"all-gpu"));
        let nc = p.iter().find(|x| x.label.starts_with("ncmoe-")).unwrap();
        let n: usize = nc.label["ncmoe-".len()..].parse().unwrap();
        assert!(n > 0 && n < 40);
        assert!(nc.planned_vram_mib <= 18_000 - 1536);
        assert!(labels.iter().filter(|l| l.starts_with("moe-cache-")).count() == 2);
        assert!(p.iter().all(|x| x.planned_vram_mib <= 18_000 - 1536));
    }

    #[test]
    fn flags_missing_from_build_are_not_planned() {
        let none = Support::default();
        let p = plan(&layout(5.8, 13.8, 11.5, 40), 18_000, 1536, none);
        assert_eq!(p.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), vec!["cpu-experts"]);
        assert!(p[0].args.iter().all(|a| a != "--lazy-mode"));
    }

    #[test]
    fn dense_part_too_big_plans_nothing() {
        assert!(plan(&layout(9.0, 20.0, 0.0, 40), 8_000, 1536, ALL).is_empty());
    }

    #[test]
    fn parses_completion_log() {
        let log = "\
llama_perf_context_print: prompt eval time =     150.00 ms /    14 tokens (   10.71 ms per token,    93.33 tokens per second)
llama_perf_context_print:        eval time =    2900.00 ms /   199 runs   (   14.57 ms per token,    68.62 tokens per second)
moe cache (ubatch <= 8): hits = 100, misses = 20, hit rate = 0.833, uploaded = 512.0 MiB";
        let (d, p, h) = parse_completion_log(log);
        assert_eq!(d, Some(68.62));
        assert_eq!(p, Some(93.33));
        assert_eq!(h, Some(0.833));
        let (_, _, h) = parse_completion_log(
            "llama_moe_cache: ubatch <= 8: hits = 10, misses = 70 (70 on the CPU), hit rate = 12.51%, uploaded = 1.00 MiB",
        );
        assert!((h.unwrap() - 0.1251).abs() < 1e-9);
    }

    fn result(label: &str, runs: &[Option<f64>]) -> PathResult {
        let ok: Vec<f64> = runs.iter().flatten().copied().collect();
        PathResult {
            label: label.into(),
            args: vec![],
            planned_vram_mib: 0,
            decode_runs: runs.to_vec(),
            decode_tok_s: mean(&ok),
            prefill_tok_s: None,
            hit_rate: None,
            error: None,
        }
    }

    #[test]
    fn paths_that_page_experts_from_disk_are_skipped() {
        let p = plan(&layout(3.1, 16.4, 11.5, 40), 18_000, 2048, ALL);
        let cpu = p.iter().find(|x| x.label == "cpu-experts").unwrap();
        assert!(ram_skip_reason(cpu, Some(16_000)).unwrap().starts_with("skipped:"));
        assert!(ram_skip_reason(cpu, Some(64_000)).is_none());
        assert!(ram_skip_reason(cpu, None).is_none());
        let nc = p.iter().find(|x| x.label.starts_with("ncmoe-")).unwrap();
        assert!(ram_skip_reason(nc, Some(16_000)).is_none());
    }

    #[test]
    fn failure_reason_is_last_error_line() {
        let log = "load ok\nE llama_model_load: error loading model vocabulary: unknown pre-tokenizer type: 'qwen4'\nE llama_completion: error: unable to create context\n";
        assert_eq!(failure_reason(log).unwrap(), "E llama_completion: error: unable to create context");
        assert!(failure_reason("all good\n").is_none());
    }

    #[test]
    fn best_is_fastest_clean_path() {
        let paths = vec![
            result("cpu-experts", &[Some(30.0), Some(31.0)]),
            result("moe-cache-10240", &[Some(90.0), None]), // flaky: never wins
            result("ncmoe-12", &[Some(55.0), Some(57.0)]),
        ];
        assert_eq!(choose_best(&paths).unwrap().label, "ncmoe-12");
    }

    #[test]
    fn server_command_carries_path_args() {
        let mut r = result("moe-cache-8192", &[Some(1.0)]);
        r.args = vec!["-ot".into(), "exps=CPU".into(), "--moe-cache-mib".into(), "8192".into()];
        assert_eq!(
            server_command("m.gguf", &r, 32768),
            "llama-server -m m.gguf -ngl 99 -c 32768 -fa on -ot exps=CPU --moe-cache-mib 8192 -np 1 --jinja"
        );
    }
}
