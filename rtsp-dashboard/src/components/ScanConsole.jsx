const DISPLAY_TIME_ZONE = "America/Sao_Paulo";

function formatScanMoment(value) {
  if (!value) {
    return "Sem registro";
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: DISPLAY_TIME_ZONE,
  }).format(parsed);
}

function getStatusLabel(status) {
  if (status === "running") {
    return "Em andamento";
  }

  if (status === "completed") {
    return "Concluido";
  }

  if (status === "stopped") {
    return "Interrompido";
  }

  if (status === "stopping") {
    return "Parando";
  }

  if (status === "error") {
    return "Erro";
  }

  return "Aguardando";
}

function getPhaseLabel(status) {
  if (status === "active") {
    return "Ativa";
  }

  if (status === "completed") {
    return "Concluida";
  }

  if (status === "error") {
    return "Erro";
  }

  return "Pendente";
}

export function ScanConsole({ scan, source }) {
  const scanState = scan || {
    status: "idle",
    currentPhaseLabel: "Aguardando scan",
    mode: null,
    startedAt: null,
    finishedAt: null,
    progress: {},
    phases: [],
    recentEntries: [],
  };

  return (
    <section className="scan-panel">
      <div className="scan-panel__header">
        <div>
          <p className="eyebrow">Scanner telemetry</p>
          <h2>Log do scan em tempo real</h2>
        </div>

        <div className={`scan-status-badge scan-status-badge--${scanState.status}`}>
          <span className="scan-status-badge__dot" />
          {getStatusLabel(scanState.status)}
        </div>
      </div>

      <div className="scan-overview">
        <article className="scan-metric">
          <span>Fase atual</span>
          <strong>{scanState.currentPhaseLabel}</strong>
        </article>
        <article className="scan-metric">
          <span>Modo</span>
          <strong>{scanState.mode || "Indefinido"}</strong>
        </article>
        <article className="scan-metric">
          <span>Descobertos</span>
          <strong>{scanState.progress.discoveredIps || scanState.progress.discoveryFound || 0}</strong>
        </article>
        <article className="scan-metric">
          <span>Validados</span>
          <strong>
            {scanState.progress.validationCurrent || 0}
            {scanState.progress.validationTotal
              ? ` / ${scanState.progress.validationTotal}`
              : ""}
          </strong>
        </article>
        <article className="scan-metric">
          <span>Streams OK</span>
          <strong>{scanState.progress.validStreams || 0}</strong>
        </article>
        <article className="scan-metric">
          <span>Backend</span>
          <strong>{source === "backend" ? "Online" : "Fallback"}</strong>
        </article>
      </div>

      <div className="scan-progress-grid">
        {(scanState.phases || []).map((phase) => (
          <article
            key={phase.key}
            className={`scan-phase-card scan-phase-card--${phase.status}`}
          >
            <span>{phase.label}</span>
            <strong>{getPhaseLabel(phase.status)}</strong>
            <small>{phase.detail}</small>
          </article>
        ))}
      </div>

      <div className="scan-meta">
        <span>Inicio: {formatScanMoment(scanState.startedAt)}</span>
        <span>Fim: {formatScanMoment(scanState.finishedAt)}</span>
        <span>
          Ultimo alvo: {scanState.progress.validationLastIp || "Sem alvo recente"}
        </span>
      </div>

      <div className="scan-log">
        {(scanState.recentEntries || []).length ? (
          scanState.recentEntries
            .slice()
            .reverse()
            .map((entry) => (
              <div
                key={entry.id}
                className={`scan-log__entry scan-log__entry--${entry.level}`}
              >
                <span className="scan-log__phase">{entry.phase || "scan"}</span>
                <code>{entry.message}</code>
                <small>{entry.source}</small>
              </div>
            ))
        ) : (
          <div className="scan-log__empty">
            <strong>Nenhum evento de scan recebido</strong>
            <span>Quando o scanner iniciar, as fases e o log vao aparecer aqui.</span>
          </div>
        )}
      </div>
    </section>
  );
}
