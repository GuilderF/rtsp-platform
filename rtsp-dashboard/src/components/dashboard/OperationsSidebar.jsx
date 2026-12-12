import {
  formatResponseTime,
  formatTimestamp,
  getExposureLabel,
  getStatusLabel,
  hasCoordinates,
} from "../../lib/dashboard";
import { RankingList } from "./OverviewPanels";
import { FavoriteButton } from "../FavoriteButton";

export function OperationsSidebar({
  actionState,
  activeCamera,
  activeCameraGroup,
  bulkProbe,
  bulkProbeActive,
  bulkProbeProgressLabel,
  cameraEdit,
  cameraEditSaving,
  error,
  handleCreateManualCamera,
  handleDeleteManagedCamera,
  handleHideCamera,
  handlePlayGroup,
  handleProbe,
  handleProbeOfflineBatch,
  handleResetCameraEdit,
  handleRestoreManagedCamera,
  handleSaveCameraEdit,
  handleToggleFavorite,
  managedCameras,
  manualCameraForm,
  manualCameraSaving,
  probeTargetId,
  rankings,
  setActiveCameraId,
  setCameraEdit,
  setManualCameraForm,
  showCameraDetails = true,
  showFeedback = true,
  showManagedItems = true,
  showManualIntake = true,
  showManualOverride = true,
  showRankings = true,
  showSystemNotes = true,
  source,
}) {
  return (
    <aside className="insight-panel">
      {showCameraDetails ? (
        <div className="insight-card insight-card--camera">
        <p className="eyebrow">Item selecionado</p>
        <h2>{activeCamera ? activeCamera.ip : "Nenhuma câmera selecionada"}</h2>
        {activeCamera?.inScope === false ? <p>Fora do escopo ativo.</p> : null}

        <div className="insight-card__actions">
          <span className={`badge badge--${activeCamera?.status || "checking"}`}>
            {getStatusLabel(activeCamera?.status)}
          </span>
          <span
            className={`badge badge--exposure-${
              activeCamera?.authRequired ? "protected" : "open"
            }`}
          >
            {getExposureLabel(activeCamera?.authRequired ? "protected" : "open")}
          </span>
          <FavoriteButton
            active={activeCamera?.favorite === true}
            disabled={!activeCamera || source !== "backend"}
            onClick={() => activeCamera && handleToggleFavorite(activeCamera)}
          />
          <button
            type="button"
            className="secondary-action"
            onClick={() => activeCamera && handleProbe(activeCamera)}
            disabled={!activeCamera || activeCamera.inScope === false || source !== "backend" || probeTargetId === activeCamera.id}
          >
            {probeTargetId === activeCamera?.id ? "Verificando..." : "Verificar agora"}
          </button>
          {activeCameraGroup.isGroup && activeCamera?.inScope !== false && source === "backend" ? (
            <button
              type="button"
              className="secondary-action"
              onClick={() => activeCamera && handlePlayGroup(activeCamera)}
            >
              Abrir DVR
            </button>
          ) : null}
        </div>

        <dl className="camera-details">
          <div>
            <dt>Canal</dt>
            <dd>{activeCamera?.channelLabel || "-"}</dd>
          </div>
          <div>
            <dt>Cidade</dt>
            <dd>{activeCamera?.city || "-"}</dd>
          </div>
          <div>
            <dt>Pais</dt>
            <dd>{activeCamera?.country || "-"}</dd>
          </div>
          <div>
            <dt>Grupo</dt>
            <dd>
              {activeCameraGroup.isGroup
                ? `${activeCameraGroup.groupId} (${activeCameraGroup.count} streams)`
                : "Stream unica"}
            </dd>
          </div>
          <div>
            <dt>Coordenadas</dt>
            <dd>
              {hasCoordinates(activeCamera)
                ? `${activeCamera.lat.toFixed(4)}, ${activeCamera.lon.toFixed(4)}`
                : "Sem geolocalizacao"}
            </dd>
          </div>
          <div>
            <dt>Ultima verificacao</dt>
            <dd>{formatTimestamp(activeCamera?.lastCheckedAt)}</dd>
          </div>
          <div>
            <dt>Ultimo sucesso</dt>
            <dd>{formatTimestamp(activeCamera?.lastSeenAt)}</dd>
          </div>
          <div>
            <dt>Tempo de resposta</dt>
            <dd>{formatResponseTime(activeCamera?.responseTimeMs)}</dd>
          </div>
          <div>
            <dt>Override</dt>
            <dd>{activeCamera?.hasOverride ? "Ativo" : "Padrao"}</dd>
          </div>
          <div>
            <dt>Favorita</dt>
            <dd>{activeCamera?.favorite ? "Sim" : "Nao"}</dd>
          </div>
          <div>
            <dt>Ignorada</dt>
            <dd>{activeCamera?.ignored ? "Sim" : "Nao"}</dd>
          </div>
        </dl>

        {activeCamera?.lastError && (
          <div className="warning-box">
            <strong>Falha mais recente</strong>
            <span>{activeCamera.lastError}</span>
          </div>
        )}

      </div>
      ) : null}

      {showManualOverride ? (
        <div className="insight-card">
        <p className="eyebrow">Manual override</p>
        {activeCamera ? (
          <div className="manual-editor">
            <div className="manual-editor__grid">
              <label className="filter-field">
                <span>Canal</span>
                <input
                  type="text"
                  value={cameraEdit.channelLabel}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      channelLabel: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="filter-field">
                <span>Cidade</span>
                <input
                  type="text"
                  value={cameraEdit.city}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      city: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="filter-field">
                <span>Pais</span>
                <input
                  type="text"
                  value={cameraEdit.country}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      country: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="filter-field">
                <span>ASN</span>
                <input
                  type="text"
                  value={cameraEdit.asn}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      asn: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="filter-field">
                <span>Organizacao</span>
                <input
                  type="text"
                  value={cameraEdit.org}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      org: event.target.value,
                    }))
                  }
                />
              </label>
              <label className="filter-field">
                <span>Grupo</span>
                <input
                  type="text"
                  value={cameraEdit.groupId}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      groupId: event.target.value,
                    }))
                  }
                />
              </label>
            </div>

            <label className="filter-field">
              <span>Notas</span>
              <textarea
                className="manual-editor__textarea"
                value={cameraEdit.notes}
                onChange={(event) =>
                  setCameraEdit((current) => ({
                    ...current,
                    notes: event.target.value,
                  }))
                }
              />
            </label>

            <div className="manual-editor__toggles">
              <label className="toggle-chip">
                <input
                  type="checkbox"
                  checked={cameraEdit.favorite}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      favorite: event.target.checked,
                    }))
                  }
                />
                <span>Favorita</span>
              </label>
              <label className="toggle-chip">
                <input
                  type="checkbox"
                  checked={cameraEdit.isDvr}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      isDvr: event.target.checked,
                    }))
                  }
                />
                <span>Tratar como DVR</span>
              </label>
              <label className="toggle-chip">
                <input
                  type="checkbox"
                  checked={cameraEdit.ignored}
                  onChange={(event) =>
                    setCameraEdit((current) => ({
                      ...current,
                      ignored: event.target.checked,
                    }))
                  }
                />
                <span>Marcar como ignorada</span>
              </label>
            </div>

            <div className="insight-card__actions">
              <button
                type="button"
                className="primary-action"
                onClick={handleSaveCameraEdit}
                disabled={source !== "backend" || cameraEditSaving}
              >
                {cameraEditSaving ? "Salvando..." : "Salvar override"}
              </button>
              <button
                type="button"
                className="secondary-action"
                onClick={handleResetCameraEdit}
                disabled={source !== "backend" || cameraEditSaving || !activeCamera?.hasOverride}
              >
                Limpar override
              </button>
              <button
                type="button"
                className="secondary-action danger-action"
                onClick={handleHideCamera}
                disabled={source !== "backend" || cameraEditSaving}
              >
                Ocultar camera
              </button>
            </div>
          </div>
        ) : (
          <div className="analytics-empty">Selecione uma camera para editar metadados manuais.</div>
        )}
      </div>
      ) : null}

      {showManualIntake ? (
        <div className="insight-card">
        <p className="eyebrow">Manual intake</p>
        <div className="manual-editor">
          <label className="filter-field">
            <span>URL RTSP</span>
            <input
              type="text"
              placeholder="rtsp://usuario:senha@ip:554/caminho"
              value={manualCameraForm.url}
              onChange={(event) =>
                setManualCameraForm((current) => ({
                  ...current,
                  url: event.target.value,
                }))
              }
            />
          </label>

          <div className="manual-editor__grid">
            <label className="filter-field">
              <span>Cidade</span>
              <input
                type="text"
                value={manualCameraForm.city}
                onChange={(event) =>
                  setManualCameraForm((current) => ({
                    ...current,
                    city: event.target.value,
                  }))
                }
              />
            </label>
            <label className="filter-field">
              <span>Pais</span>
              <input
                type="text"
                value={manualCameraForm.country}
                onChange={(event) =>
                  setManualCameraForm((current) => ({
                    ...current,
                    country: event.target.value,
                  }))
                }
              />
            </label>
            <label className="filter-field">
              <span>Canal</span>
              <input
                type="text"
                value={manualCameraForm.channelLabel}
                onChange={(event) =>
                  setManualCameraForm((current) => ({
                    ...current,
                    channelLabel: event.target.value,
                  }))
                }
              />
            </label>
            <label className="filter-field">
              <span>Grupo</span>
              <input
                type="text"
                value={manualCameraForm.groupId}
                onChange={(event) =>
                  setManualCameraForm((current) => ({
                    ...current,
                    groupId: event.target.value,
                  }))
                }
              />
            </label>
          </div>

          <label className="toggle-chip">
            <input
              type="checkbox"
              checked={manualCameraForm.isDvr}
              onChange={(event) =>
                setManualCameraForm((current) => ({
                  ...current,
                  isDvr: event.target.checked,
                }))
              }
            />
            <span>Cadastrar como DVR</span>
          </label>

          <label className="filter-field">
            <span>Notas</span>
            <textarea
              className="manual-editor__textarea"
              value={manualCameraForm.notes}
              onChange={(event) =>
                setManualCameraForm((current) => ({
                  ...current,
                  notes: event.target.value,
                }))
              }
            />
          </label>

          <div className="insight-card__actions">
            <button
              type="button"
              className="primary-action"
              onClick={handleCreateManualCamera}
              disabled={source !== "backend" || manualCameraSaving}
            >
              {manualCameraSaving ? "Criando..." : "Adicionar camera manual"}
            </button>
          </div>
        </div>
      </div>
      ) : null}

      {showManagedItems ? (
        <div className="insight-card">
        <p className="eyebrow">Managed items</p>
        {managedCameras.length ? (
          <div className="managed-list">
            {managedCameras.map((camera) => (
              <article key={camera.id} className="managed-item">
                <div>
                  <strong>{camera.ip}</strong>
                  <span>
                    {camera.isManual
                      ? "Manual"
                      : camera.hidden
                        ? "Oculta"
                        : camera.ignored
                          ? "Ignorada"
                          : "Override"}
                    {" • "}
                    {camera.channelLabel || camera.path || "sem label"}
                  </span>
                </div>
                <div className="managed-item__actions">
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => handleRestoreManagedCamera(camera)}
                    disabled={source !== "backend" || manualCameraSaving}
                  >
                    Reativar
                  </button>
                  <button
                    type="button"
                    className="secondary-action danger-action"
                    onClick={() => handleDeleteManagedCamera(camera)}
                    disabled={source !== "backend" || manualCameraSaving}
                  >
                    {camera.isManual ? "Excluir" : "Limpar"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="analytics-empty">Nenhum item manual, oculto ou com override pendente.</div>
        )}
      </div>
      ) : null}

      {showSystemNotes ? (
        <div className="insight-card">
        <p className="eyebrow">System notes</p>
        <div className="insight-card__actions">
          <button
            type="button"
            className="secondary-action"
            onClick={handleProbeOfflineBatch}
            disabled={source !== "backend" || bulkProbeActive}
          >
            {bulkProbeActive
              ? `Revalidando ${bulkProbeProgressLabel || ""}`.trim()
              : "Revalidar offline"}
          </button>
        </div>
        <ul className="signal-list">
          <li>Verificacao de vida real feita com `ffprobe`; `ffplay` e usado so no player externo.</li>
          <li>Preview do stream servido pelo backend como MJPEG para o navegador.</li>
          <li>Mapa usa verde para online, vermelho para offline e amarelo para verificacao.</li>
          {bulkProbeActive && (
            <li>
              Recheck em massa: {bulkProbeProgressLabel || "0 / 0"} concluido,{" "}
              {bulkProbe.recovered || 0} recuperadas.
            </li>
          )}
        </ul>
      </div>
      ) : null}

      {showRankings ? (
        <div className="insight-card">
        <RankingList
          title="Most stable"
          items={rankings.stability || []}
          kind="stability"
          onSelect={setActiveCameraId}
        />
        <RankingList
          title="Highest latency"
          items={rankings.latency || []}
          kind="latency"
          onSelect={setActiveCameraId}
        />
      </div>
      ) : null}

      {showFeedback ? (
        <div className={`feedback-strip feedback-strip--${actionState.type || "idle"}`}>
        <strong>{error ? "Atencao operacional" : "Status do painel"}</strong>
        <span>
          {error ||
            (bulkProbeActive && bulkProbe?.total
              ? `Revalidando cameras offline: ${bulkProbe.completed || 0} / ${bulkProbe.total} concluido. ${bulkProbe.recovered || 0} recuperadas ate agora.`
              : actionState.message)}
        </span>
      </div>
      ) : null}
    </aside>
  );
}
