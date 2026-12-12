import { useEffect, useState } from "react";
import { applyInventoryScope, fetchInventoryScope, previewInventoryScope } from "../../lib/api";
import { formatTimestamp } from "../../lib/dashboard";

export function InventoryScopeEditor({ onApplied }) {
  const [scope, setScope] = useState(null);
  const [ranges, setRanges] = useState("");
  const [review, setReview] = useState(null);
  const [authorizationDeclared, setAuthorizationDeclared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    fetchInventoryScope()
      .then((state) => {
        if (active) {
          setScope(state);
          setRanges(state.ranges.join("\n"));
        }
      })
      .catch((error) => {
        if (active) {
          setFeedback({ error: true, message: error.message });
        }
      });
    return () => { active = false; };
  }, [reload]);

  function editRanges(value) {
    setRanges(value);
    setReview(null);
    setAuthorizationDeclared(false);
    setFeedback(null);
  }

  async function reviewScope(event) {
    event.preventDefault();
    setBusy(true);
    setFeedback(null);
    setReview(null);
    setAuthorizationDeclared(false);
    try {
      setReview(await previewInventoryScope(ranges));
    } catch (error) {
      setFeedback({ error: true, message: error.message });
    } finally {
      setBusy(false);
    }
  }

  async function saveScope() {
    setBusy(true);
    try {
      const state = await applyInventoryScope(ranges, review.token, authorizationDeclared);
      setScope(state);
      setRanges(state.ranges.join("\n"));
      setFeedback({ message: "Escopo aplicado ao inventário." });
      onApplied?.();
    } catch (error) {
      setFeedback({ error: true, message: error.message });
    } finally {
      setReview(null);
      setBusy(false);
    }
  }

  const configured = Boolean(scope?.authorizedRanges.length);

  return (
    <section className="scope-editor">
      <header className="monitor-history__heading">
        <div>
          <p className="monitor-kicker">Administração</p>
          <h2>Escopo do inventário</h2>
        </div>
        {scope ? <span className="monitor-history__count">{scope.ranges.length} entradas ativas</span> : null}
      </header>

      {!scope ? (
        feedback ? (
          <div className="scope-editor__actions">
            <p className="scope-editor__feedback" role="alert">{feedback.message}</p>
            <button type="button" className="secondary-action" onClick={() => {
              setFeedback(null);
              setReload((count) => count + 1);
            }}>Tentar novamente</button>
          </div>
        ) : <p role="status">Carregando o escopo do servidor…</p>
      ) : !configured ? (
        <p>Defina <code>SCANNER_RANGES_FILE</code> no servidor para habilitar as verificações do inventário.</p>
      ) : (
        <>
          <p>Informe um IP ou uma faixa CIDR IPv4 por linha. Uma lista vazia pausa novas verificações e prévias.</p>
          {scope.authorizationDeclaredAt ? (
            <p>Autorização declarada em {formatTimestamp(scope.authorizationDeclaredAt)}.</p>
          ) : null}
          {scope.needsReview ? (
            <p className="scope-editor__feedback" role="alert">O escopo salvo precisa de revisão. Novas conexões estão bloqueadas.</p>
          ) : null}
          <details className="scope-editor__ceiling">
            <summary>Limite autorizado no servidor</summary>
            <ul>{scope.authorizedRanges.map((cidr) => <li key={cidr}><code>{cidr}</code></li>)}</ul>
          </details>
          <form onSubmit={reviewScope}>
            <label className="filter-field">
              <span>IPs e faixas ativos no inventário</span>
              <textarea
                value={ranges}
                rows={5}
                maxLength={16000}
                disabled={busy}
                spellCheck={false}
                onChange={(event) => editRanges(event.target.value)}
              />
            </label>
            <div className="scope-editor__actions">
              <button type="submit" className="primary-action" disabled={busy}>Revisar impacto</button>
              <button
                type="button"
                className="secondary-action"
                disabled={busy}
                onClick={() => editRanges(scope.authorizedRanges.join("\n"))}
              >
                Usar limite autorizado
              </button>
            </div>
          </form>
          {configured && feedback ? (
            <p className="scope-editor__feedback" role={feedback.error ? "alert" : "status"}>{feedback.message}</p>
          ) : null}
          {review ? (
            <div className="scope-editor__review" aria-label="Impacto da mudança">
              <h3>{review.devices.length} {review.devices.length === 1 ? "dispositivo afetado" : "dispositivos afetados"}</h3>
              {review.devices.length ? (
                <ul>
                  {review.devices.map(({ ip, streams, allowed }) => (
                    <li key={ip}>
                      <code>{ip}</code>
                      <span>{streams} {streams === 1 ? "stream" : "streams"} · {allowed ? "Liberado" : "Bloqueado"}</span>
                    </li>
                  ))}
                </ul>
              ) : <p>Nenhum dispositivo cadastrado muda de acesso.</p>}
              {review.ranges.length ? (
                <label className="scope-editor__consent">
                  <input
                    type="checkbox"
                    checked={authorizationDeclared}
                    disabled={busy}
                    onChange={(event) => setAuthorizationDeclared(event.target.checked)}
                  />
                  <span>Declaro que tenho autorização para testar todos os endereços deste escopo.</span>
                </label>
              ) : null}
              <button
                type="button"
                className="primary-action"
                disabled={busy || (review.ranges.length > 0 && !authorizationDeclared)}
                onClick={saveScope}
              >
                Aplicar escopo
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
