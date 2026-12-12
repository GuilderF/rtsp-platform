import { useState } from "react";
import { getStatusLabel } from "../../lib/dashboard";
import { CameraHistoryChart, StatusFilters } from "./MonitoringPanels";

const DEVICES = [
  { id: "entry", channelLabel: "Portaria", ip: "192.0.2.10", status: "online" },
  { id: "hall", channelLabel: "Corredor", ip: "192.0.2.11", status: "online" },
  { id: "yard", channelLabel: "Pátio", ip: "192.0.2.12", status: "offline" },
  { id: "dock", channelLabel: "Docas", ip: "192.0.2.13", status: "checking" },
];

function createDemoHistory() {
  const now = Date.now();
  return Object.fromEntries(DEVICES.map((device, deviceIndex) => [
    device.id,
    device.status === "checking" ? [] : Array.from({ length: 12 }, (_, index) => {
      const status = index === 0 ? device.status : "online";
      return {
        checked_at: new Date(now - (index + 1) * 10 * 60 * 1000).toISOString(),
        status,
        response_time_ms: status === "online" ? 42 + (index * 23 + deviceIndex * 11) % 95 : null,
        error: status === "offline" ? "Tempo de resposta excedido no cenário de demonstração." : null,
      };
    }),
  ]));
}

export function DemoDashboard() {
  const [history, setHistory] = useState(createDemoHistory);
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState(DEVICES[0].id);
  const devices = DEVICES.map((device) => ({
    ...device,
    status: history[device.id][0]?.status || "checking",
  }));
  const filtered = devices.filter((device) => filter === "all" || device.status === filter);
  const camera = filtered.find((device) => device.id === selected) || filtered[0] || null;

  function simulate(status) {
    const time = Date.now();
    setHistory((current) => {
      const previous = current[camera.id];
      const lastTime = previous.length ? Date.parse(previous[0].checked_at) : 0;
      const timestamp = Math.max(time, lastTime + 1);
      return {
        ...current,
        [camera.id]: [
          {
            checked_at: new Date(timestamp).toISOString(),
            status,
            response_time_ms: status === "online" ? 76 : null,
            error: status === "offline" ? "Falha de conexão simulada." : null,
          },
          ...previous,
        ].slice(0, 24),
      };
    });
    setSelected(camera.id);
    setFilter("all");
  }

  return (
    <main className="app-shell">
      <div className="dashboard-frame demo-dashboard">
        <header className="demo-dashboard__header">
          <div>
            <p className="monitor-kicker">Demonstração interativa</p>
            <h1>Spectre</h1>
            <p>Simule uma falha e acompanhe a recuperação de um stream no histórico.</p>
          </div>
          <div className="scope-editor__actions">
            <button type="button" className="secondary-action" onClick={() => {
              setHistory(createDemoHistory());
              setFilter("all");
              setSelected(DEVICES[0].id);
            }}>Reiniciar cenário</button>
            <a className="secondary-action monitor-demo-link" href="?">Voltar ao painel</a>
          </div>
        </header>

        <StatusFilters devices={devices} status={filter} onSelect={setFilter} />

        <div className="demo-dashboard__content">
          <section className="demo-devices">
            <h2>Dispositivos simulados</h2>
            {filtered.map((device) => (
              <button
                type="button"
                key={device.id}
                aria-pressed={device.id === camera?.id}
                onClick={() => setSelected(device.id)}
                className={`demo-device monitor-tone--${device.status}`}
              >
                <span><strong>{device.channelLabel}</strong><small>{device.ip}</small></span>
                <span className="demo-device__status"><i aria-hidden="true" />{getStatusLabel(device.status)}</span>
              </button>
            ))}
            {filtered.length ? null : <p>Nenhum dispositivo neste filtro.</p>}
          </section>

          <div className="demo-dashboard__inspection">
            {camera ? (
              <div className="scope-editor__actions demo-dashboard__simulation">
                <button type="button" className="secondary-action" disabled={camera.status === "offline"} onClick={() => simulate("offline")}>Simular falha</button>
                <button type="button" className="primary-action" disabled={camera.status === "online"} onClick={() => simulate("online")}>Restaurar stream</button>
              </div>
            ) : null}
            <CameraHistoryChart key={camera?.id || "none"} camera={camera} items={camera ? history[camera.id] : []} />
          </div>
        </div>
      </div>
    </main>
  );
}
