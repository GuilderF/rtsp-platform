import { formatCompactNumber, formatPercent, formatResponseTime, formatTimestamp, getStatusLabel } from "../../lib/dashboard";

function StatCard({ label, value, accent }) {
  return (
    <article className="stat-card">
      <span className={`stat-card__accent stat-card__accent--${accent}`} />
      <p>{label}</p>
      <strong>{value}</strong>
    </article>
  );
}

function HistoryBars({ items }) {
  const maxTotal = Math.max(...items.map((item) => item.total || 0), 1);

  return (
    <div className="history-bars">
      {items.map((item) => (
        <article key={item.day} className="history-bar">
          <div className="history-bar__meta">
            <span>{item.day.slice(5)}</span>
            <strong>{item.online}</strong>
          </div>
          <div className="history-bar__track">
            <span
              className="history-bar__fill history-bar__fill--online"
              style={{ width: `${((item.online || 0) / maxTotal) * 100}%` }}
            />
            <span
              className="history-bar__fill history-bar__fill--offline"
              style={{ width: `${((item.offline || 0) / maxTotal) * 100}%` }}
            />
          </div>
        </article>
      ))}
    </div>
  );
}

function formatGrowthDelta(value) {
  if (typeof value !== "number") {
    return "-";
  }

  const prefix = value >= 0 ? "+" : "";
  return `${prefix}${formatCompactNumber(value)}`;
}

function formatRatio(value) {
  return typeof value === "number" ? value.toFixed(2) : "-";
}

function RecentRunsList({ items }) {
  return (
    <div className="analytics-run-list">
      {items.length ? (
        items.map((item) => (
          <article key={item.runId} className="analytics-run-item">
            <div>
              <strong>{item.mode?.toUpperCase() || "SCAN"}</strong>
              <span>{formatTimestamp(item.startedAt)}</span>
            </div>
            <div>
              <strong>{formatCompactNumber(item.validStreams)}</strong>
              <span>{formatPercent(item.yieldRate)} de yield</span>
            </div>
            <div>
              <strong>{formatCompactNumber(item.newAssetsTotal)}</strong>
              <span>{formatCompactNumber(item.discoveredIps)} IPs descobertos</span>
            </div>
          </article>
        ))
      ) : (
        <div className="analytics-empty">Ainda nao ha relatorios de rodada suficientes.</div>
      )}
    </div>
  );
}

export function CameraHistoryList({ items }) {
  return (
    <div className="camera-history">
      {items.map((item) => (
        <article key={`${item.checked_at}-${item.status}`} className="camera-history__item">
          <div>
            <strong>{getStatusLabel(item.status)}</strong>
            <span>{formatTimestamp(item.checked_at)}</span>
          </div>
          <div>
            <strong>{formatResponseTime(item.response_time_ms)}</strong>
            <span>{item.source || "sync"}</span>
          </div>
        </article>
      ))}
    </div>
  );
}

export function RankingList({ title, items, kind, onSelect }) {
  return (
    <div className="ranking-card">
      <p className="eyebrow">{title}</p>
      <div className="ranking-list">
        {items.length ? (
          items.map((item) => (
            <button
              key={item.cameraId}
              type="button"
              className="ranking-list__item"
              onClick={() => onSelect(item.cameraId)}
            >
              <div>
                <strong>{item.ip}</strong>
                <span>
                  {item.city}, {item.country}
                </span>
              </div>
              <div>
                <strong>
                  {kind === "stability"
                    ? formatPercent(item.stabilityScore)
                    : formatResponseTime(item.responseTimeMs)}
                </strong>
                <span>{kind === "stability" ? `${item.checks} checks` : getStatusLabel(item.status)}</span>
              </div>
            </button>
          ))
        ) : (
          <div className="analytics-empty">Sem itens suficientes.</div>
        )}
      </div>
    </div>
  );
}

export function OverviewPanels({
  analyticsCountries,
  analyticsGrowth,
  analyticsHistory,
  derivedStats,
  overview,
  source,
}) {
  const growthSummary = analyticsGrowth?.summary || null;
  const latestRun = analyticsGrowth?.latestRun || null;
  const recentRuns = analyticsGrowth?.recentRuns || [];
  const streamsPerIp =
    typeof overview?.total === "number" && typeof overview?.uniqueIps === "number" && overview.uniqueIps > 0
      ? overview.total / overview.uniqueIps
      : null;
  const recentCoverageRate =
    typeof overview?.seenLast24h === "number" && typeof overview?.total === "number" && overview.total > 0
      ? (overview.seenLast24h / overview.total) * 100
      : null;
  const geolocationCoverage =
    typeof derivedStats?.geolocated === "number" && typeof derivedStats?.total === "number" && derivedStats.total > 0
      ? (derivedStats.geolocated / derivedStats.total) * 100
      : null;
  const latestHistory = analyticsHistory[analyticsHistory.length - 1] || null;
  const previousHistory =
    analyticsHistory.length > 1 ? analyticsHistory[analyticsHistory.length - 2] : null;
  const dailyGrowth =
    latestHistory && previousHistory
      ? (latestHistory.total || 0) - (previousHistory.total || 0)
      : null;
  const onlineGrowth =
    latestHistory && previousHistory
      ? (latestHistory.online || 0) - (previousHistory.online || 0)
      : null;

  return (
    <>
      <section className="stats-grid">
        <StatCard label="Streams catalogados" value={overview?.total ?? derivedStats.total ?? 0} accent="cyan" />
        <StatCard label="IPs unicos" value={overview?.uniqueIps ?? 0} accent="emerald" />
        <StatCard label="Novos nas ultimas 24h" value={overview?.newLast24h ?? 0} accent="amber" />
        <StatCard label="Yield medio do scanner" value={formatPercent(growthSummary?.avgYieldRate)} accent="sky" />
        <StatCard label="Streams por IP" value={streamsPerIp ? streamsPerIp.toFixed(2) : "-"} accent="slate" />
        <StatCard
          label="Novos ativos na ultima rodada"
          value={latestRun ? formatCompactNumber(latestRun.newAssetsTotal) : "-"}
          accent="rose"
        />
      </section>

      <section className="analytics-grid">
        <article className="insight-card analytics-card analytics-card--overview">
          <div className="analytics-card__header">
            <div>
              <p className="eyebrow">Growth engine</p>
              <h2>Desempenho recente da aquisicao</h2>
            </div>
            <span className="legend-chip">
              {source === "backend" ? "SQLite live" : "Indisponivel em fallback"}
            </span>
          </div>

          <div className="analytics-kpis">
            <article>
              <span>Yield medio</span>
              <strong>{formatPercent(growthSummary?.avgYieldRate)}</strong>
            </article>
            <article>
              <span>Melhor yield recente</span>
              <strong>{formatPercent(growthSummary?.bestYieldRate)}</strong>
            </article>
            <article>
              <span>Streams validos nas ultimas rodadas</span>
              <strong>{formatCompactNumber(growthSummary?.totalValidStreams)}</strong>
            </article>
            <article>
              <span>Novos ativos acumulados</span>
              <strong>{formatCompactNumber(growthSummary?.totalNewAssets)}</strong>
            </article>
          </div>
        </article>

        <article className="insight-card analytics-card">
          <div className="analytics-card__header">
            <div>
              <p className="eyebrow">Latest scan</p>
              <h2>Ultima rodada de aquisicao</h2>
            </div>
          </div>

          {latestRun ? (
            <div className="analytics-kpis">
              <article>
                <span>IPs descobertos</span>
                <strong>{formatCompactNumber(latestRun.discoveredIps)}</strong>
              </article>
              <article>
                <span>IPs validados</span>
                <strong>{formatCompactNumber(latestRun.validatedIps)}</strong>
              </article>
              <article>
                <span>Streams validos</span>
                <strong>{formatCompactNumber(latestRun.validStreams)}</strong>
              </article>
              <article>
                <span>Yield da rodada</span>
                <strong>{formatPercent(latestRun.yieldRate)}</strong>
              </article>
              <article>
                <span>Novos ativos</span>
                <strong>{formatCompactNumber(latestRun.newAssetsTotal)}</strong>
              </article>
              <article>
                <span>Dedupe</span>
                <strong>{formatPercent(latestRun.duplicateRate)}</strong>
              </article>
              <article>
                <span>Cobertura do bloco</span>
                <strong>{formatPercent(latestRun.coverageRate)}</strong>
              </article>
              <article>
                <span>Modo</span>
                <strong>{latestRun.mode?.toUpperCase() || "-"}</strong>
              </article>
            </div>
          ) : (
            <div className="analytics-empty">Ainda nao ha rodada consolidada para exibir.</div>
          )}
        </article>

        <article className="insight-card analytics-card">
          <div className="analytics-card__header">
            <div>
              <p className="eyebrow">Acquisition hotspots</p>
              <h2>Mercados mais produtivos</h2>
            </div>
          </div>

          <div className="analytics-list">
            {analyticsCountries.length ? (
              analyticsCountries.map((item) => (
                <div key={item.country} className="analytics-list__row">
                  <div>
                    <strong>{item.country}</strong>
                    <span>{item.uniqueIps} IPs unicos</span>
                  </div>
                  <div>
                    <strong>{item.total}</strong>
                    <span>
                      {formatPercent(item.shareOfTotal)} da base |{" "}
                      {formatRatio(item.total / Math.max(item.uniqueIps || 1, 1))} streams/IP
                    </span>
                  </div>
                </div>
              ))
            ) : (
              <div className="analytics-empty">Analytics indisponivel no momento.</div>
            )}
          </div>
        </article>
      </section>

      <section className="analytics-secondary-grid">
        <article className="insight-card analytics-card">
          <div className="analytics-card__header">
            <div>
              <p className="eyebrow">Base acceleration</p>
              <h2>Evolucao dos ultimos 7 dias</h2>
            </div>
          </div>

          {analyticsHistory.length ? (
            <>
              <div className="analytics-kpis analytics-kpis--compact">
                <article>
                  <span>Crescimento mais recente</span>
                  <strong>{formatGrowthDelta(dailyGrowth)}</strong>
                </article>
                <article>
                  <span>Online no ultimo ciclo</span>
                  <strong>{formatGrowthDelta(onlineGrowth)}</strong>
                </article>
                <article>
                  <span>Recirculacao da base</span>
                  <strong>{formatPercent(recentCoverageRate)}</strong>
                </article>
                <article>
                  <span>Cobertura geografica</span>
                  <strong>{formatPercent(geolocationCoverage)}</strong>
                </article>
              </div>
              <HistoryBars items={analyticsHistory} />
            </>
          ) : (
            <div className="analytics-empty">Ainda nao ha historico diario suficiente.</div>
          )}
        </article>

        <article className="insight-card analytics-card">
          <div className="analytics-card__header">
            <div>
              <p className="eyebrow">Recent rounds</p>
              <h2>Historico de rodadas do scanner</h2>
            </div>
          </div>

          <RecentRunsList items={recentRuns} />
        </article>
      </section>
    </>
  );
}
