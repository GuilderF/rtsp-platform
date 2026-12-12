import { useState } from "react";
import { formatTimestamp, getStatusLabel } from "../../lib/dashboard";

const FILTERS = [
  { id: "all", label: "Todos os dispositivos", hint: "Inventário completo" },
  { id: "online", label: "Online", hint: "Stream disponível" },
  { id: "offline", label: "Offline", hint: "Stream indisponível" },
  { id: "checking", label: "Pendentes", hint: "Aguardando confirmação" },
];

export function StatusFilters({ devices, status, onSelect }) {
  const totals = { all: devices.length, online: 0, offline: 0, checking: 0 };
  for (const device of devices) {
    const current = ["online", "offline"].includes(device.status) ? device.status : "checking";
    totals[current] += 1;
  }

  return (
    <section className="monitor-filters" aria-label="Filtrar inventário por status">
      {FILTERS.map(({ id, label, hint }) => (
        <button
          key={id}
          type="button"
          className={`monitor-filter monitor-tone--${id}`}
          aria-pressed={id === status}
          onClick={() => onSelect(id)}
        >
          <span className="monitor-filter__label"><i aria-hidden="true" />{label}</span>
          <strong>{totals[id]}</strong>
          <span className="monitor-filter__hint">{hint}</span>
          <span className="monitor-filter__track" aria-hidden="true">
            <span style={{ width: `${devices.length ? totals[id] / devices.length * 100 : 0}%` }} />
          </span>
        </button>
      ))}
    </section>
  );
}

export function CameraHistoryChart({ camera, items, loading = false, historyError = "", lastFailure }) {
  const [selectedTime, setSelectedTime] = useState(null);
  const points = items.slice(0, 24).reverse();
  const completed = points.filter((point) => point.status === "online" || point.status === "offline");
  const online = completed.filter((point) => point.status === "online");
  const responseTimes = online
    .map((point) => point.response_time_ms)
    .filter((value) => Number.isFinite(value) && value >= 0);
  const max = Math.max(100, Math.ceil(Math.max(...responseTimes, 0) / 100) * 100);
  const mean = responseTimes.length
    ? Math.round(responseTimes.reduce((sum, value) => sum + value, 0) / responseTimes.length)
    : null;
  const active = points.find((point) => point.checked_at === selectedTime) || points.at(-1);
  const failure = lastFailure || items.find((point) => point.status === "offline");

  return (
    <section className="monitor-history" aria-label="Histórico do stream selecionado">
      <header className="monitor-history__heading">
        <div>
          <p className="monitor-kicker">Histórico de verificações</p>
          <h2>{camera?.channelLabel || camera?.ip || "Disponibilidade e latência"}</h2>
        </div>
        <span className="monitor-history__count">{points.length} verificações</span>
      </header>

      {!points.length ? (
        <div className="monitor-history__empty" role="status">
          {historyError || (loading
            ? "Carregando histórico…"
            : camera
              ? "A primeira verificação deste stream aparecerá aqui."
              : "Selecione um dispositivo no inventário.")}
        </div>
      ) : (
        <>
          <div className="monitor-history__metrics">
            <div><span>Disponibilidade na amostra</span><strong>{completed.length ? Math.round(online.length / completed.length * 100) + "%" : "—"}</strong></div>
            <div><span>Latência média online</span><strong>{mean === null ? "—" : `${mean} ms`}</strong></div>
          </div>
          <div className="monitor-plot">
            <div className="monitor-plot__axis" aria-hidden="true"><span>{max} ms</span><span>0 ms</span></div>
            <div className="monitor-plot__bars">
              {points.map((point) => {
                const latency = point.status === "online" && Number.isFinite(point.response_time_ms)
                  ? point.response_time_ms
                  : null;
                const label = `${formatTimestamp(point.checked_at)} · ${getStatusLabel(point.status)}${latency === null ? '' : ` · ${latency} ms`}`;
                return (
                  <button
                    key={point.checked_at}
                    type="button"
                    aria-label={label}
                    aria-pressed={active?.checked_at === point.checked_at}
                    title={label}
                    className={`monitor-plot__point monitor-tone--${point.status}`}
                    onClick={() => setSelectedTime(point.checked_at)}
                  >
                    <span className="monitor-plot__bar" style={{ height: `${latency === null ? 7 : Math.max(7, latency / max * 100)}%` }} />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="monitor-plot__legend" aria-label="Legenda do gráfico">
            <span className="monitor-tone--online"><i /> Online</span>
            <span className="monitor-tone--offline"><i /> Offline</span>
            <span className="monitor-tone--checking"><i /> Pendente</span>
          </div>
          {active ? (
            <p className="monitor-history__selection">
              {formatTimestamp(active.checked_at)} · {getStatusLabel(active.status)}
              {active.status === "online" && Number.isFinite(active.response_time_ms) ? ` · ${active.response_time_ms} ms` : ""}
            </p>
          ) : null}
        </>
      )}
      {failure ? (
        <div className="monitor-history__incident">
          <strong>Última falha</strong>
          <time dateTime={failure.checked_at}>{formatTimestamp(failure.checked_at)}</time>
          <span>{failure.error || "O stream não respondeu à verificação."}</span>
        </div>
      ) : null}
    </section>
  );
}
