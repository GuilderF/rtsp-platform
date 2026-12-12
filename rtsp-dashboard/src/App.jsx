import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { CameraPreview } from "./components/CameraPreview";
import { ScanConsole } from "./components/ScanConsole";
import { MemoizedWorldMap } from "./components/WorldMap";
import {
  DeviceInventoryPanel,
  DeviceStreamsPanel,
} from "./components/dashboard/DeviceInventoryPanel";
import { OperationsSidebar } from "./components/dashboard/OperationsSidebar";
import { CameraHistoryChart, StatusFilters } from "./components/dashboard/MonitoringPanels";
import { InventoryScopeEditor } from "./components/dashboard/InventoryScopeEditor";
import { OverviewPanels, RankingList } from "./components/dashboard/OverviewPanels";
import { useCameraFeed } from "./hooks/useCameraFeed";
import {
  clearCameraOverride,
  createManualCamera,
  deleteManualCamera,
  fetchManagedCameras,
  fetchCameraHistory,
  playCamera,
  playCameraGroup,
  probeCamera,
  probeManyCameras,
  updateCamera,
} from "./lib/api";
import {
  createCameraEditState,
  createManualCameraForm,
  formatTimestamp,
  getCameraGroupSummary,
  getFilteredDevices,
  hasCoordinates,
} from "./lib/dashboard";
import "./App.css";
import "./index.css";
import "./monitoring.css";

export default function App() {
  const {
    cameras,
    devices,
    countries,
    stats,
    scan,
    bulkProbe,
    analytics,
    error,
    source,
    lastUpdated,
    refresh,
  } = useCameraFeed();
  const [search, setSearch] = useState("");
  const [country, setCountry] = useState("all");
  const [status, setStatus] = useState("all");
  const [exposure, setExposure] = useState("all");
  const [activeCameraId, setActiveCameraId] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(Date.now());
  const [actionState, setActionState] = useState({
    type: "idle",
    message: "O painel vai manter as cameras verificadas em segundo plano.",
  });
  const [probeTargetId, setProbeTargetId] = useState("");
  const [bulkProbeRunning, setBulkProbeRunning] = useState(false);
  const [cameraHistory, setCameraHistory] = useState(null);
  const [historyError, setHistoryError] = useState("");
  const [cameraHistoryLoading, setCameraHistoryLoading] = useState(false);
  const [cameraEdit, setCameraEdit] = useState(createCameraEditState(null));
  const [cameraEditSaving, setCameraEditSaving] = useState(false);
  const [manualCameraForm, setManualCameraForm] = useState(createManualCameraForm);
  const [manualCameraSaving, setManualCameraSaving] = useState(false);
  const [managedCameras, setManagedCameras] = useState([]);
  const [activeTab, setActiveTab] = useState("operations");

  const deferredSearch = useDeferredValue(search);

  const filteredDevices = useMemo(
    () => getFilteredDevices(devices, deferredSearch, country, status, exposure),
    [devices, deferredSearch, country, status, exposure]
  );

  const selectedDevice =
    filteredDevices.find((device) =>
      device.streamIds.includes(activeCameraId) || device.primaryCameraId === activeCameraId
    ) || filteredDevices[0] || null;

  const selectedDeviceStreams = useMemo(() => {
    if (!selectedDevice) {
      return [];
    }

    const streamIds = new Set(selectedDevice.streamIds);
    return cameras
      .filter((camera) => streamIds.has(camera.id))
      .sort((left, right) => {
        if ((left.favorite === true) !== (right.favorite === true)) {
          return left.favorite === true ? -1 : 1;
        }

        return `${left.channelLabel || left.path || left.url}`.localeCompare(
          `${right.channelLabel || right.path || right.url}`
        );
      });
  }, [cameras, selectedDevice]);

  const selectedCameraId = selectedDeviceStreams.some(
    (camera) => camera.id === activeCameraId
  )
    ? activeCameraId
    : getPreferredCamera(selectedDevice)?.id || "";

  const activeCamera =
    cameras.find((camera) => camera.id === selectedCameraId) || null;

  function getPreferredCamera(device) {
    if (!device) {
      return null;
    }

    const streamIdSet = new Set(device.streamIds || []);
    const deviceStreams = cameras.filter((camera) => streamIdSet.has(camera.id));

    if (!deviceStreams.length) {
      if (!device?.primaryCameraId) {
        return null;
      }

      return cameras.find((camera) => camera.id === device.primaryCameraId) || null;
    }

    const statusPriority = {
      online: 0,
      checking: 1,
      offline: 2,
    };

    return [...deviceStreams].sort((left, right) => {
      const statusDelta =
        (statusPriority[left.status] ?? 9) - (statusPriority[right.status] ?? 9);
      if (statusDelta !== 0) {
        return statusDelta;
      }

      const responseDelta =
        (left.responseTimeMs ?? Number.POSITIVE_INFINITY) -
        (right.responseTimeMs ?? Number.POSITIVE_INFINITY);
      if (responseDelta !== 0) {
        return responseDelta;
      }

      if (left.id === device.primaryCameraId) {
        return -1;
      }

      if (right.id === device.primaryCameraId) {
        return 1;
      }

      return `${left.channelLabel || left.path || left.url}`.localeCompare(
        `${right.channelLabel || right.path || right.url}`
      );
    })[0];
  }

  async function handlePlay(camera) {
    if (!camera || source !== "backend") {
      setActionState({
        type: "error",
        message: "Abrir no player exige o backend disponivel.",
      });
      return;
    }

    setActionState({
      type: "loading",
      message: `Enviando ${camera.ip} para o player externo...`,
    });

    try {
      await playCamera(camera.url);
      setActionState({
        type: "success",
        message: `Player externo acionado para ${camera.ip}.`,
      });
    } catch (playError) {
      setActionState({
        type: "error",
        message: playError.message,
      });
    }
  }

  async function handlePlayGroup(camera) {
    if (!camera || source !== "backend") {
      setActionState({
        type: "error",
        message: "Abrir o DVR exige o backend disponivel.",
      });
      return;
    }

    const target = camera.groupId || camera.ip;
    setActionState({
      type: "loading",
      message: `Enviando o grupo ${target} para o player externo...`,
    });

    try {
      const response = await playCameraGroup(camera.groupId, camera.id);
      setActionState({
        type: "success",
        message: `${response.count || camera.groupSize || 1} janelas abertas para ${target}.`,
      });
    } catch (playError) {
      setActionState({
        type: "error",
        message: playError.message,
      });
    }
  }

  async function handleProbe(camera) {
    if (!camera || source !== "backend") {
      setActionState({
        type: "error",
        message: "A verificacao em tempo real depende do backend ativo.",
      });
      return;
    }

    setProbeTargetId(camera.id);
    setActionState({
      type: "loading",
      message: `Verificando acessibilidade do stream ${camera.ip}...`,
    });

    try {
      const response = await probeCamera(camera.id);
      const updatedCamera = response.item;

      setRefreshVersion(Date.now());
      setActionState({
        type: updatedCamera.status === "online" ? "success" : "error",
        message:
          updatedCamera.status === "online"
            ? `Camera ${updatedCamera.ip} respondeu em ${updatedCamera.responseTimeMs} ms.`
            : updatedCamera.lastError || "A camera nao respondeu ao health-check.",
      });
    } catch (probeError) {
      setActionState({
        type: "error",
        message: probeError.message,
      });
    } finally {
      setProbeTargetId("");
    }
  }

  async function handleProbeOfflineBatch() {
    if (source !== "backend") {
      setActionState({
        type: "error",
        message: "A verificacao em massa depende do backend ativo.",
      });
      return;
    }

    const offlineCount = cameras.filter((camera) => camera.status === "offline").length;
    if (!offlineCount) {
      setActionState({
        type: "success",
        message: "Nao ha cameras offline para revalidar agora.",
      });
      return;
    }

    setBulkProbeRunning(true);
    setActionState({
      type: "loading",
      message: `Revalidando ${offlineCount} cameras offline em massa...`,
    });

    try {
      const response = await probeManyCameras("offline");
      const recovered = (response.items || []).filter((camera) => camera.status === "online").length;
      const stillOffline = (response.items || []).filter((camera) => camera.status === "offline").length;

      setRefreshVersion(Date.now());
      setActionState({
        type: recovered > 0 ? "success" : "idle",
        message:
          recovered > 0
            ? `${recovered} cameras voltaram a responder. ${stillOffline} seguem offline.`
            : `${response.count || offlineCount} cameras revalidadas. Nenhuma voltou nesta rodada.`,
      });
    } catch (bulkError) {
      setActionState({
        type: "error",
        message: bulkError.message,
      });
    } finally {
      setBulkProbeRunning(false);
    }
  }

  function handleSelectCamera(camera) {
    if (!camera?.id) {
      return;
    }
    setActiveCameraId(camera.id);
    setRefreshVersion(Date.now());
  }

  function handleRefreshPreview() {
    setRefreshVersion(Date.now());
    if (activeCamera) {
      void handleProbe(activeCamera);
    }
  }

  const derivedStats = stats || {
    total: cameras.length,
    online: cameras.filter((camera) => camera.status === "online").length,
    offline: cameras.filter((camera) => camera.status === "offline").length,
    checking: cameras.filter((camera) => camera.status === "checking").length,
    geolocated: cameras.filter((camera) => hasCoordinates(camera)).length,
    countries: countries.length,
  };
  const bulkProbeActive = bulkProbe?.running || bulkProbeRunning;
  const bulkProbeProgressLabel =
    bulkProbe?.total > 0
      ? `${bulkProbe.completed || 0} / ${bulkProbe.total}`
      : null;
  const activeCameraGroup = useMemo(
    () => getCameraGroupSummary(cameras, activeCamera),
    [cameras, activeCamera]
  );
  const overview = analytics?.overview;
  const analyticsCountries = analytics?.countries || [];
  const analyticsHistory = analytics?.history || [];
  const analyticsGrowth = analytics?.growth || {
    summary: null,
    latestRun: null,
    recentRuns: [],
  };
  const rankings = analytics?.rankings || { stability: [], latency: [] };
  const historyCameraId = activeCamera?.id;
  const lastCheckedAt = activeCamera?.lastCheckedAt;

  useEffect(() => {
    if (!historyCameraId || source !== "backend") {
      return undefined;
    }

    let active = true;
    setCameraHistoryLoading(true);
    setHistoryError("");
    fetchCameraHistory(historyCameraId, 24)
      .then((payload) => {
        if (active) {
          setCameraHistory({
            cameraId: historyCameraId,
            items: payload.items || [],
            lastFailure: payload.lastFailure,
          });
        }
      })
      .catch((error) => {
        if (active && error.status !== 404) {
          setHistoryError(error.message);
        }
      })
      .finally(() => {
        if (active) {
          setCameraHistoryLoading(false);
        }
      });

    return () => { active = false; };
  }, [historyCameraId, lastCheckedAt, refreshVersion, source]);

  useEffect(() => {
    setCameraEdit(createCameraEditState(activeCamera));
  }, [activeCamera]);

  useEffect(() => {
    let active = true;
    if (source !== "backend") {
      setManagedCameras([]);
      return undefined;
    }

    fetchManagedCameras()
      .then((payload) => {
        if (!active) {
          return;
        }
        setManagedCameras(payload.items || []);
      })
      .catch(() => {
        if (active) {
          setManagedCameras([]);
        }
      });

    return () => {
      active = false;
    };
  }, [source, refreshVersion]);

  async function handleSaveCameraEdit() {
    if (!activeCamera || source !== "backend") {
      return;
    }

    setCameraEditSaving(true);
    setActionState({
      type: "loading",
      message: `Salvando override manual para ${activeCamera.ip}...`,
    });

    try {
      const response = await updateCamera(activeCamera.id, cameraEdit);
      setCameraEdit(createCameraEditState(response.item));
      setActionState({
        type: "success",
        message: `Override salvo para ${response.item.ip}. A base automatica segue intacta.`,
      });
      setRefreshVersion(Date.now());
    } catch (saveError) {
      setActionState({
        type: "error",
        message: saveError.message,
      });
    } finally {
      setCameraEditSaving(false);
    }
  }

  async function handleResetCameraEdit() {
    if (!activeCamera || source !== "backend") {
      return;
    }

    setCameraEditSaving(true);
    setActionState({
      type: "loading",
      message: `Limpando override manual de ${activeCamera.ip}...`,
    });

    try {
      await clearCameraOverride(activeCamera.id);
      setActionState({
        type: "success",
        message: `Override removido de ${activeCamera.ip}.`,
      });
      setRefreshVersion(Date.now());
    } catch (clearError) {
      setActionState({
        type: "error",
        message: clearError.message,
      });
    } finally {
      setCameraEditSaving(false);
    }
  }

  async function handleHideCamera() {
    if (!activeCamera || source !== "backend") {
      return;
    }

    setCameraEditSaving(true);
    setActionState({
      type: "loading",
      message: `Ocultando ${activeCamera.ip} do painel...`,
    });

    try {
      await updateCamera(activeCamera.id, { hidden: true });
      setActiveCameraId("");
      setActionState({
        type: "success",
        message: `${activeCamera.ip} foi ocultada do dashboard. O registro bruto continua no inventario automatico.`,
      });
      setRefreshVersion(Date.now());
    } catch (hideError) {
      setActionState({
        type: "error",
        message: hideError.message,
      });
    } finally {
      setCameraEditSaving(false);
    }
  }

  async function handleToggleFavorite(camera) {
    if (!camera || source !== "backend") {
      return;
    }

    const nextFavorite = camera.favorite !== true;
    setActionState({
      type: "loading",
      message: `${nextFavorite ? "Marcando" : "Removendo"} ${camera.ip} como favorita...`,
    });

    try {
      await updateCamera(camera.id, { favorite: nextFavorite });
      setActionState({
        type: "success",
        message: nextFavorite
          ? `${camera.ip} foi marcada como favorita.`
          : `${camera.ip} foi removida dos favoritos.`,
      });
      setRefreshVersion(Date.now());
    } catch (favoriteError) {
      setActionState({
        type: "error",
        message: favoriteError.message,
      });
    }
  }

  async function handleCreateManualCamera() {
    if (source !== "backend") {
      return;
    }

    setManualCameraSaving(true);
    setActionState({
      type: "loading",
      message: "Criando camera manual no inventario auxiliar...",
    });

    try {
      const response = await createManualCamera(manualCameraForm);
      setManualCameraForm(createManualCameraForm());
      setSearch("");
      setCountry("all");
      setStatus("all");
      setExposure("all");
      setActiveCameraId(response.item.id);
      await refresh();
      setActionState({
        type: "success",
        message: `Camera manual ${response.item.ip} criada com sucesso.`,
      });
      setRefreshVersion(Date.now());
    } catch (createError) {
      setActionState({
        type: "error",
        message: createError.message,
      });
    } finally {
      setManualCameraSaving(false);
    }
  }

  async function handleDeleteManagedCamera(camera) {
    if (!camera || source !== "backend") {
      return;
    }

    setManualCameraSaving(true);
    setActionState({
      type: "loading",
      message: `Removendo ${camera.ip} do store manual...`,
    });

    try {
      if (camera.isManual) {
        await deleteManualCamera(camera.id);
      } else {
        await clearCameraOverride(camera.id);
      }
      setActionState({
        type: "success",
        message: `${camera.ip} removida da lista gerenciada.`,
      });
      setRefreshVersion(Date.now());
    } catch (deleteError) {
      setActionState({
        type: "error",
        message: deleteError.message,
      });
    } finally {
      setManualCameraSaving(false);
    }
  }

  async function handleRestoreManagedCamera(camera) {
    if (!camera || source !== "backend") {
      return;
    }

    setManualCameraSaving(true);
    setActionState({
      type: "loading",
      message: `Reativando ${camera.ip} no painel...`,
    });

    try {
      await updateCamera(camera.id, { hidden: false, ignored: false });
      setActionState({
        type: "success",
        message: `${camera.ip} reativada no dashboard.`,
      });
      setActiveCameraId(camera.id);
      setRefreshVersion(Date.now());
    } catch (restoreError) {
      setActionState({
        type: "error",
        message: restoreError.message,
      });
    } finally {
      setManualCameraSaving(false);
    }
  }

  function handleSelectRankedCamera(cameraId) {
    if (!cameraId) {
      return;
    }

    setSearch("");
    setCountry("all");
    setStatus("all");
    setExposure("all");
    setActiveCameraId(cameraId);
    setRefreshVersion(Date.now());
    setActiveTab("operations");
  }

  return (
    <div className="app-shell">
      <div className="app-shell__backdrop app-shell__backdrop--north" />
      <div className="app-shell__backdrop app-shell__backdrop--south" />
      <div className="grid-overlay" />
      <div className="dashboard-frame">
        <header className="hero-panel">
          <div className="hero-panel__copy">
            <h1 className="hero-panel__brand">Spectre</h1>
            <p className="hero-panel__lede">Inventário e monitoramento de streams RTSP</p>
          </div>

          <div className="hero-panel__side">
            <div className="status-pill">
              <span
                className={`status-pill__dot status-pill__dot--${
                  source === "backend" ? "live" : "fallback"
                }`}
              />
              {source === "backend" ? "Backend conectado" : "Backend indisponível"}
            </div>
            <a className="secondary-action monitor-demo-link" href="?demo=1">Abrir demonstração</a>
            <div className="sync-card">
              <p>Última atualização</p>
              <strong>{formatTimestamp(lastUpdated)}</strong>
            </div>
          </div>
        </header>

        <section className="tab-strip" aria-label="Secoes do dashboard">
          <button
            type="button"
            className={`tab-strip__button ${activeTab === "operations" ? "is-active" : ""}`}
            onClick={() => setActiveTab("operations")}
          >
            Inventário
          </button>
          <button
            type="button"
            className={`tab-strip__button ${activeTab === "analytics" ? "is-active" : ""}`}
            onClick={() => setActiveTab("analytics")}
          >
            Histórico
          </button>
          <button
            type="button"
            className={`tab-strip__button ${activeTab === "admin" ? "is-active" : ""}`}
            onClick={() => setActiveTab("admin")}
          >
            Administração
          </button>
        </section>

        {activeTab === "operations" ? (
          <main className="operations-grid">
            <StatusFilters devices={devices} status={status} onSelect={setStatus} />
            <section className="operations-top-row operations-top-row--monitor">
              <div className="operations-column operations-column--inventory">
                <DeviceInventoryPanel
                  countries={countries}
                  country={country}
                  filteredDevices={filteredDevices}
                  getPrimaryCamera={getPreferredCamera}
                  handlePlayGroup={handlePlayGroup}
                  handleSelectCamera={handleSelectCamera}
                  handleToggleFavorite={handleToggleFavorite}
                  hideStreamsPanel
                  search={search}
                  selectedCameraId={selectedCameraId}
                  selectedDevice={selectedDevice}
                  selectedDeviceStreams={selectedDeviceStreams}
                  setCountry={setCountry}
                  setExposure={setExposure}
                  setSearch={setSearch}
                  setStatus={setStatus}
                  source={source}
                  exposure={exposure}
                  status={status}
                />
              </div>

              <div className="operations-column operations-column--preview">
                <CameraPreview
                  camera={activeCamera}
                  source={source}
                  stats={derivedStats}
                  scan={scan}
                  refreshVersion={refreshVersion}
                  onRefresh={handleRefreshPreview}
                  onOpenExternal={() => activeCamera && handlePlay(activeCamera)}
                  canOpenExternalGroup={activeCameraGroup.isGroup}
                  onOpenExternalGroup={() => activeCamera && handlePlayGroup(activeCamera)}
                  onToggleFavorite={handleToggleFavorite}
                />
                <CameraHistoryChart
                  key={historyCameraId || "no-camera"}
                  camera={activeCamera}
                  items={cameraHistory?.cameraId === historyCameraId ? cameraHistory?.items || [] : []}
                  lastFailure={cameraHistory?.cameraId === historyCameraId ? cameraHistory?.lastFailure : null}
                  loading={cameraHistoryLoading && source === "backend"}
                  historyError={historyError}
                />
              </div>
            </section>

            <section className="operations-bottom-row operations-bottom-row--monitor">
              <section className="operations-bottom-slot operations-bottom-slot--sidebar">
                <OperationsSidebar
                  actionState={actionState}
                  activeCamera={activeCamera}
                  activeCameraGroup={activeCameraGroup}
                  bulkProbe={bulkProbe}
                  bulkProbeActive={bulkProbeActive}
                  bulkProbeProgressLabel={bulkProbeProgressLabel}
                  cameraEdit={cameraEdit}
                  cameraEditSaving={cameraEditSaving}
                  error={error}
                  handleCreateManualCamera={handleCreateManualCamera}
                  handleDeleteManagedCamera={handleDeleteManagedCamera}
                  handleHideCamera={handleHideCamera}
                  handlePlayGroup={handlePlayGroup}
                  handleProbe={handleProbe}
                  handleProbeOfflineBatch={handleProbeOfflineBatch}
                  handleResetCameraEdit={handleResetCameraEdit}
                  handleRestoreManagedCamera={handleRestoreManagedCamera}
                  handleSaveCameraEdit={handleSaveCameraEdit}
                  handleToggleFavorite={handleToggleFavorite}
                  managedCameras={managedCameras}
                  manualCameraForm={manualCameraForm}
                  manualCameraSaving={manualCameraSaving}
                  probeTargetId={probeTargetId}
                  rankings={rankings}
                  setActiveCameraId={setActiveCameraId}
                  setCameraEdit={setCameraEdit}
                  setManualCameraForm={setManualCameraForm}
                  showManagedItems={false}
                  showManualIntake={false}
                  showManualOverride={false}
                  showRankings={false}
                  source={source}
                />
              </section>

              <section className="operations-bottom-slot operations-bottom-slot--streams">
                <DeviceStreamsPanel
                  selectedDevice={selectedDevice}
                  selectedDeviceStreams={selectedDeviceStreams}
                  selectedCameraId={selectedCameraId}
                  handleSelectCamera={handleSelectCamera}
                  handleToggleFavorite={handleToggleFavorite}
                  source={source}
                />
              </section>
            </section>
            {filteredDevices.some(hasCoordinates) ? (
              <details className="monitor-map">
                <summary>Mapa de dispositivos</summary>
                <MemoizedWorldMap
                  cameras={filteredDevices}
                  onSelectCamera={(group) =>
                    handleSelectCamera(getPreferredCamera(group) || activeCamera)
                  }
                  onPlayCamera={(group) => {
                    const targetCamera = getPreferredCamera(group);
                    if (targetCamera) {
                      void handlePlay(targetCamera);
                    }
                  }}
                  onPlayGroup={(group) => {
                    const targetCamera = getPreferredCamera(group);
                    if (targetCamera) {
                      void handlePlayGroup(targetCamera);
                    }
                  }}
                />
              </details>
            ) : null}
          </main>
        ) : null}

        {activeTab === "analytics" ? (
          <section className="tab-panel">
            <div className="tab-panel__header">
              <div>
                <p className="eyebrow">Analytics center</p>
                <h2>Histórico e disponibilidade do inventário</h2>
              </div>
              <span className="legend-chip">
                {source === "backend"
                  ? "Dados do inventário local"
                  : "Analytics indisponivel no modo fallback"}
              </span>
            </div>

            <OverviewPanels
              analyticsCountries={analyticsCountries}
              analyticsGrowth={analyticsGrowth}
              analyticsHistory={analyticsHistory}
              derivedStats={derivedStats}
              overview={overview}
              source={source}
            />

            <section className="analytics-rankings">
              <div className="insight-card">
                <RankingList
                  title="Most stable"
                  items={rankings.stability || []}
                  kind="stability"
                  onSelect={handleSelectRankedCamera}
                />
              </div>
              <div className="insight-card">
                <RankingList
                  title="Highest latency"
                  items={rankings.latency || []}
                  kind="latency"
                  onSelect={handleSelectRankedCamera}
                />
              </div>
            </section>
          </section>
        ) : null}

        {activeTab === "admin" ? (
          <section className="tab-panel">
            <div className="tab-panel__header">
              <div>
                <p className="eyebrow">Administration</p>
                <h2>Escopo e cadastro de câmeras</h2>
              </div>
            </div>

            <InventoryScopeEditor onApplied={refresh} />

            <div className="admin-panel">
                <OperationsSidebar
                actionState={actionState}
                activeCamera={activeCamera}
                activeCameraGroup={activeCameraGroup}
                bulkProbe={bulkProbe}
                bulkProbeActive={bulkProbeActive}
                bulkProbeProgressLabel={bulkProbeProgressLabel}
                cameraEdit={cameraEdit}
                cameraEditSaving={cameraEditSaving}
                error={error}
                handleCreateManualCamera={handleCreateManualCamera}
                handleDeleteManagedCamera={handleDeleteManagedCamera}
                handleHideCamera={handleHideCamera}
                handlePlayGroup={handlePlayGroup}
                  handleProbe={handleProbe}
                  handleProbeOfflineBatch={handleProbeOfflineBatch}
                  handleResetCameraEdit={handleResetCameraEdit}
                  handleRestoreManagedCamera={handleRestoreManagedCamera}
                  handleSaveCameraEdit={handleSaveCameraEdit}
                  handleToggleFavorite={handleToggleFavorite}
                managedCameras={managedCameras}
                manualCameraForm={manualCameraForm}
                manualCameraSaving={manualCameraSaving}
                probeTargetId={probeTargetId}
                rankings={rankings}
                setActiveCameraId={setActiveCameraId}
                setCameraEdit={setCameraEdit}
                setManualCameraForm={setManualCameraForm}
                showCameraDetails={false}
                showRankings={false}
                showSystemNotes={false}
                source={source}
              />
            </div>

            <details className="monitor-map">
              <summary>Registros de descoberta</summary>
              <ScanConsole scan={scan} source={source} />
            </details>
          </section>
        ) : null}
      </div>
    </div>
  );
}
