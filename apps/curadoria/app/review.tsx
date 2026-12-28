"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { gpuName, inCatalog, modelName, quantName, type Catalog } from "../lib/catalog.ts";
import { ratioLabel } from "../lib/compare.ts";
import type { Card } from "../lib/data.ts";
import { safeHref, sourceHost } from "../lib/novidades.ts";
import type { DecisionInput } from "../lib/queue.ts";
import { decideCells, type ActionResult } from "./actions.ts";

type Draft = {
  model_release_id: string;
  quantization_profile_id: string;
  inference_runtime_id: string;
  context_tokens: string;
  note: string;
};

function draftFor(card: Card): Draft {
  return {
    model_release_id: card.cell.model_release_id,
    quantization_profile_id: card.cell.quantization_profile_id ?? "",
    inference_runtime_id: card.cell.inference_runtime_id ?? "",
    context_tokens: card.cell.context_tokens ? String(card.cell.context_tokens) : "",
    note: "",
  };
}

function formatValue(value: number): string {
  return value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
}

export function Review({
  cards,
  catalog,
  poolSnapshotAt,
  latestNovidades,
}: {
  cards: Card[];
  catalog: Catalog;
  poolSnapshotAt: string | null;
  latestNovidades: string | null;
}) {
  const router = useRouter();
  const [activeId, setActiveId] = useState<string | null>(cards[0]?.cell.cell_id ?? null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"view" | "edit" | "reject">("view");
  const [draft, setDraft] = useState<Draft | null>(cards[0] ? draftFor(cards[0]) : null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [isPending, startTransition] = useTransition();

  const active = useMemo(() => cards.find((card) => card.cell.cell_id === activeId) ?? cards[0] ?? null, [cards, activeId]);

  useEffect(() => {
    // the list changes after every decision: keep a valid selection
    const ids = new Set(cards.map((card) => card.cell.cell_id));
    setSelected((current) => new Set([...current].filter((id) => ids.has(id))));
    if (!activeId || !ids.has(activeId)) setActiveId(cards[0]?.cell.cell_id ?? null);
  }, [cards, activeId]);

  useEffect(() => {
    if (active) setDraft(draftFor(active));
    setMode("view");
  }, [active?.cell.cell_id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), result.ok ? 9000 : 15000);
    return () => clearTimeout(timer);
  }, [result]);

  const submit = useCallback(
    (inputs: DecisionInput[]) => {
      if (!inputs.length || isPending) return;
      startTransition(async () => {
        const outcome = await decideCells(inputs);
        setResult(outcome);
        if (outcome.ok) {
          setSelected(new Set());
          setMode("view");
          router.refresh();
        }
      });
    },
    [isPending, router],
  );

  const approveActive = useCallback(
    (withEdits: boolean) => {
      if (!active || !draft) return;
      const input: DecisionInput = { cell_id: active.cell.cell_id, decision: "approved" };
      if (withEdits) {
        input.model_release_id = draft.model_release_id;
        input.quantization_profile_id = draft.quantization_profile_id || undefined;
        input.inference_runtime_id = draft.inference_runtime_id || undefined;
        input.context_tokens = draft.context_tokens ? Number(draft.context_tokens) : null;
        input.note = draft.note;
      }
      submit([input]);
    },
    [active, draft, submit],
  );

  const rejectActive = useCallback(() => {
    if (!active || !draft) return;
    submit([{ cell_id: active.cell.cell_id, decision: "rejected", note: draft.note }]);
  }, [active, draft, submit]);

  const move = useCallback(
    (step: number) => {
      if (!cards.length) return;
      const index = Math.max(0, cards.findIndex((card) => card.cell.cell_id === active?.cell.cell_id));
      const next = cards[Math.min(cards.length - 1, Math.max(0, index + step))];
      setActiveId(next.cell.cell_id);
      document.getElementById(`row-${next.cell.cell_id}`)?.scrollIntoView({ block: "nearest" });
    },
    [cards, active],
  );

  const toggle = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select") || event.metaKey || event.ctrlKey || event.altKey) {
        if (event.key === "Escape") (target as HTMLElement).blur?.();
        return;
      }
      if (event.key === "j" || event.key === "ArrowDown") { event.preventDefault(); move(1); }
      else if (event.key === "k" || event.key === "ArrowUp") { event.preventDefault(); move(-1); }
      else if (event.key === "x" && active) toggle(active.cell.cell_id);
      else if (event.key === "a" && mode === "view") approveActive(false);
      else if (event.key === "e") setMode("edit");
      else if (event.key === "r") setMode("reject");
      else if (event.key === "Escape") setMode("view");
      else if (event.key === "o" && active) {
        const href = safeHref(active.cell.source_url);
        if (href) window.open(href, "_blank", "noopener,noreferrer");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, toggle, approveActive, active, mode]);

  if (!cards.length) {
    return (
      <>
        <div className="empty">
          <strong>Nada esperando você.</strong>
          A fila está vazia. Quando o curador achar medições novas, elas aparecem aqui sozinhas.
          {latestNovidades ? (
            <>
              {" "}Enquanto isso, as <Link href="/novidades">novidades de {latestNovidades}</Link> estão à mão.
            </>
          ) : null}
        </div>
        {result ? <Toast result={result} /> : null}
      </>
    );
  }

  const allSelected = selected.size === cards.length;
  const selectedInputs = (decision: "approved" | "rejected"): DecisionInput[] =>
    [...selected].map((cell_id) => ({ cell_id, decision }));

  return (
    <>
      <div className="review">
        <div>
          <div className="list-tools">
            <span>{cards.length} esperando</span>
            <button
              type="button"
              className="link-button"
              onClick={() => setSelected(allSelected ? new Set() : new Set(cards.map((card) => card.cell.cell_id)))}
            >
              {allSelected ? "Limpar seleção" : "Selecionar todas"}
            </button>
          </div>
          <div className="list" role="listbox" aria-label="Medições na fila">
            {cards.map((card) => {
              const tone = ratioLabel(card.comparison.ratio);
              const on = card.cell.cell_id === active?.cell.cell_id;
              return (
                <div
                  key={card.cell.cell_id}
                  id={`row-${card.cell.cell_id}`}
                  role="option"
                  aria-selected={on}
                  tabIndex={0}
                  className={on ? "row on" : "row"}
                  onClick={() => setActiveId(card.cell.cell_id)}
                  onKeyDown={(event) => event.key === "Enter" && setActiveId(card.cell.cell_id)}
                >
                  <input
                    type="checkbox"
                    aria-label="Selecionar"
                    checked={selected.has(card.cell.cell_id)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggle(card.cell.cell_id)}
                  />
                  <div className="row-main">
                    <div className="row-title">{modelName(catalog, card.cell.model_release_id)}</div>
                    <div className="row-sub">
                      {gpuName(catalog, card.cell.gpu_model_id)} · {quantName(catalog, card.cell.quantization_profile_id)} ·{" "}
                      {sourceHost(card.cell.source_url)}
                    </div>
                  </div>
                  <div className="row-value">
                    {formatValue(card.cell.value)}
                    <small className={tone ? `tone-${tone.tone}` : undefined}>{tone ? tone.text.split(" da ")[0] : card.cell.unit}</small>
                  </div>
                </div>
              );
            })}
          </div>
          {selected.size > 0 ? (
            <div className="bulk">
              <span>{selected.size} selecionada(s)</span>
              <button type="button" className="btn approve" disabled={isPending} onClick={() => submit(selectedInputs("approved"))}>
                Aprovar {selected.size}
              </button>
              <button type="button" className="btn reject" disabled={isPending} onClick={() => submit(selectedInputs("rejected"))}>
                Rejeitar {selected.size}
              </button>
            </div>
          ) : null}
          <p className="help">j/k navegar · x selecionar · a aprovar · e editar · r rejeitar · o abrir a fonte</p>
        </div>

        {active && draft ? (
          <Detail
            card={active}
            catalog={catalog}
            draft={draft}
            setDraft={setDraft}
            mode={mode}
            setMode={setMode}
            busy={isPending}
            poolSnapshotAt={poolSnapshotAt}
            onApprove={approveActive}
            onReject={rejectActive}
          />
        ) : null}
      </div>
      {result ? <Toast result={result} /> : null}
    </>
  );
}

function Detail({
  card,
  catalog,
  draft,
  setDraft,
  mode,
  setMode,
  busy,
  poolSnapshotAt,
  onApprove,
  onReject,
}: {
  card: Card;
  catalog: Catalog;
  draft: Draft;
  setDraft: (draft: Draft) => void;
  mode: "view" | "edit" | "reject";
  setMode: (mode: "view" | "edit" | "reject") => void;
  busy: boolean;
  poolSnapshotAt: string | null;
  onApprove: (withEdits: boolean) => void;
  onReject: () => void;
}) {
  const { cell, comparison } = card;
  const href = safeHref(cell.source_url);
  const tone = ratioLabel(comparison.ratio);
  const missing = !inCatalog(catalog, draft.model_release_id);
  const changed = (field: keyof Draft, original: string) => (draft[field] || "") !== original;

  return (
    <article className="detail" aria-live="polite">
      <div className="detail-head">
        <div>
          <div className="big">
            {formatValue(cell.value)}
            <small>{cell.unit}</small>
          </div>
          <div className="dim mono" style={{ fontSize: 12, marginTop: 6 }}>
            {cell.metric} · achado em {cell.harvested_at ?? "data não informada"} · {cell.cell_id.slice(0, 8)}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {tone ? <span className={`badge ${tone.tone === "ok" ? "ok" : tone.tone === "bad" ? "bad" : "warn"}`}>{tone.text}</span> : null}
          {comparison.sameSource.length ? <span className="badge bad">essa fonte já está publicada</span> : null}
          {!inCatalog(catalog, cell.model_release_id) ? <span className="badge warn">modelo fora do catálogo</span> : null}
        </div>
      </div>

      <dl className="facts">
        <div>
          <dt>Modelo</dt>
          <dd>{modelName(catalog, cell.model_release_id)}</dd>
        </div>
        <div>
          <dt>Placa</dt>
          <dd>{gpuName(catalog, cell.gpu_model_id)}</dd>
        </div>
        <div>
          <dt>Quantização</dt>
          <dd>{quantName(catalog, cell.quantization_profile_id)}</dd>
        </div>
        <div>
          <dt>Programa</dt>
          <dd>{cell.inference_runtime_id ?? "não informado"}</dd>
        </div>
        <div>
          <dt>Contexto</dt>
          <dd>{cell.context_tokens ? `${cell.context_tokens.toLocaleString("pt-BR")} tokens` : "não informado"}</dd>
        </div>
      </dl>

      <div className="source">
        <span className="url">{cell.source_url}</span>
        {href ? (
          <a className="btn" href={href} target="_blank" rel="noopener noreferrer">
            Abrir a fonte ↗
          </a>
        ) : null}
      </div>
      {card.notes?.cellNote || card.notes?.sourceNote || card.notes?.excerpt ? (
        <>
          {card.notes.excerpt ? (
            <p className="note">
              <span>trecho da fonte, copiado pelo curador</span>
              {card.notes.excerpt}
            </p>
          ) : null}
          {card.notes.cellNote || card.notes.sourceNote ? (
            <p className="note">
              <span>nota do curador</span>
              {card.notes.cellNote ?? card.notes.sourceNote}
            </p>
          ) : null}
        </>
      ) : null}

      <section className="block">
        <h2>No site hoje{poolSnapshotAt ? ` · snapshot de ${poolSnapshotAt.slice(0, 10)}` : ""}</h2>
        {comparison.pool.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Máquina</th>
                  <th>Modelo no pool</th>
                  <th>Bits</th>
                  <th>Runs</th>
                  <th style={{ textAlign: "right" }}>tok/s mediana</th>
                </tr>
              </thead>
              <tbody>
                {comparison.pool.map((row) => (
                  <tr key={`${row.rigKey}-${row.modelSlug}-${row.bits}`} className={row.sameRig && row.sameBits ? "match" : undefined}>
                    <td>{row.rigKey}</td>
                    <td>{row.modelSlug}</td>
                    <td>{row.bits ?? "?"}</td>
                    <td>{row.n}</td>
                    <td className="num">{row.tokSOutMedian ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty-note">Nenhuma medição parecida no snapshot: esse número seria novo para o site.</p>
        )}
        {comparison.claims.length ? (
          <div className="table-wrap" style={{ marginTop: 16 }}>
            <table>
              <thead>
                <tr>
                  <th>Claim publicada</th>
                  <th>Quantização</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>tok/s</th>
                </tr>
              </thead>
              <tbody>
                {comparison.claims.map((claim) => (
                  <tr key={claim.id}>
                    <td>
                      <a href={`https://bestmodel.run/claim/${encodeURIComponent(claim.id)}`} target="_blank" rel="noreferrer">
                        {claim.created_at?.slice(0, 10) ?? claim.id.slice(0, 8)}
                      </a>
                    </td>
                    <td>{quantName(catalog, claim.quantization_profile_id ?? undefined)}</td>
                    <td>{claim.status ?? ""}</td>
                    <td className="num">{claim.claimed_metrics?.decode_tok_s ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      {mode === "edit" ? (
        <section className="block">
          <h2>Editar antes de aprovar</h2>
          <div className="edit">
            <label>
              <span className={changed("model_release_id", cell.model_release_id) ? "changed" : undefined}>Modelo</span>
              <select value={draft.model_release_id} onChange={(event) => setDraft({ ...draft, model_release_id: event.target.value })}>
                {!inCatalog(catalog, cell.model_release_id) ? <option value={cell.model_release_id}>{cell.model_release_id} (fora do catálogo)</option> : null}
                {catalog.models
                  .slice()
                  .sort((a, b) => a.release_name.localeCompare(b.release_name))
                  .map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.release_name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              <span className={changed("quantization_profile_id", cell.quantization_profile_id ?? "") ? "changed" : undefined}>Quantização</span>
              <select value={draft.quantization_profile_id} onChange={(event) => setDraft({ ...draft, quantization_profile_id: event.target.value })}>
                <option value="">não informada</option>
                {catalog.quants.map((quant) => (
                  <option key={quant.id} value={quant.id}>
                    {quant.display_name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className={changed("inference_runtime_id", cell.inference_runtime_id ?? "") ? "changed" : undefined}>Programa</span>
              <select value={draft.inference_runtime_id} onChange={(event) => setDraft({ ...draft, inference_runtime_id: event.target.value })}>
                <option value="">não informado</option>
                {catalog.runtimes.map((runtime) => (
                  <option key={runtime.id} value={runtime.id}>
                    {runtime.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className={changed("context_tokens", cell.context_tokens ? String(cell.context_tokens) : "") ? "changed" : undefined}>Contexto (tokens)</span>
              <input
                inputMode="numeric"
                value={draft.context_tokens}
                onChange={(event) => setDraft({ ...draft, context_tokens: event.target.value.replace(/\D/g, "") })}
              />
            </label>
            <label className="wide">
              Nota (fica gravada na decisão)
              <textarea value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} maxLength={500} />
            </label>
          </div>
          {missing ? <p className="goes tone-warn">Esse modelo não está no catálogo: aprovado, ele vai para catalog-missing.jsonl em vez de virar claim.</p> : null}
          <p className="goes">A placa e o número vêm da fonte e não mudam aqui. Se estiverem errados, rejeite com uma nota.</p>
        </section>
      ) : null}

      {mode === "reject" ? (
        <section className="block">
          <h2>Rejeitar</h2>
          <div className="edit">
            <label className="wide">
              Motivo (opcional, fica gravado na decisão)
              <textarea
                autoFocus
                value={draft.note}
                placeholder="ex.: número de prompt, não de geração"
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                maxLength={500}
              />
            </label>
          </div>
        </section>
      ) : null}

      <div className="actions">
        {mode === "view" ? (
          <>
            <button type="button" className="btn approve" disabled={busy} onClick={() => onApprove(false)}>
              Aprovar <span className="kbd">a</span>
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setMode("edit")}>
              Editar <span className="kbd">e</span>
            </button>
            <button type="button" className="btn reject" disabled={busy} onClick={() => setMode("reject")}>
              Rejeitar <span className="kbd">r</span>
            </button>
          </>
        ) : mode === "edit" ? (
          <>
            <button type="button" className="btn approve" disabled={busy} onClick={() => onApprove(true)}>
              Aprovar com estas mudanças
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setMode("view")}>
              Cancelar
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn reject" disabled={busy} onClick={onReject}>
              Confirmar rejeição
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setMode("view")}>
              Cancelar
            </button>
          </>
        )}
      </div>
      <p className="goes">Vai para: {card.target}</p>
    </article>
  );
}

function Toast({ result }: { result: ActionResult }) {
  return (
    <div className={result.ok ? "toast" : "toast fail"} role="status">
      {result.message}
      {result.links.map((link) => (
        <a key={link.url} href={link.url} target="_blank" rel="noreferrer">
          {link.label} ↗
        </a>
      ))}
    </div>
  );
}
