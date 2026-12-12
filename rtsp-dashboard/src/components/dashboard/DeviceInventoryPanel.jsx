import { useEffect, useMemo, useRef, useState } from "react";
import {
  getStatusLabel,
  formatResponseTime,
  getExposureLabel,
} from "../../lib/dashboard";
import { FavoriteButton } from "../FavoriteButton";

const VIRTUAL_OVERSCAN_PX = 800;
const DEVICE_CARD_BASE_HEIGHT = 132;
const DEVICE_GROUP_GAP = 12;

function estimateGroupHeight() {
  return DEVICE_CARD_BASE_HEIGHT + DEVICE_GROUP_GAP;
}

function handleCardKeyDown(event, onActivate) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    onActivate?.();
  }
}

function DeviceGroupCard({
  group,
  isSelected,
  primaryCamera,
  source,
  onPlayGroup,
  onSelectCamera,
  onToggleFavorite,
}) {
  const handleSelect = () => primaryCamera && onSelectCamera(primaryCamera);

  return (
    <div className="camera-group">
      <div className={`camera-group__summary camera-group__summary--${group.status}`}>
        <div
          className={`camera-card camera-card--${group.status} ${isSelected ? "is-active" : ""}`}
          role="button"
          tabIndex={primaryCamera ? 0 : -1}
          aria-pressed={isSelected}
          onClick={handleSelect}
          onKeyDown={(event) => handleCardKeyDown(event, handleSelect)}
        >
          <span className={`camera-card__status camera-card__status--${group.status}`} />

          <div className="camera-card__body">
            <div className="camera-card__title">
              <div className="camera-card__title-main">
                <strong>{group.ip}</strong>
                <div className="camera-card__badges">
                  <span className={`inline-badge inline-badge--${group.status}`}>
                    {getStatusLabel(group.status)}
                  </span>
                  <span className={`inline-badge inline-badge--exposure-${group.authMode || "open"}`}>
                    {getExposureLabel(group.authMode)}
                  </span>
                </div>
              </div>
              <FavoriteButton
                active={group.favorite === true}
                compact
                disabled={source !== "backend" || !primaryCamera}
                onClick={() => primaryCamera && onToggleFavorite?.(primaryCamera)}
              />
            </div>
            <span>
              {group.city}, {group.country}
            </span>
            <small>
              {group.isDvr
                ? `Dispositivo DVR • ${group.streamCount} streams`
                : "Dispositivo com 1 stream"}
            </small>
            <small className="camera-card__meta">
              {group.statusCounts.online} online • {group.statusCounts.checking} verificando •{" "}
              {group.statusCounts.offline} offline
            </small>
          </div>
        </div>

        {group.isDvr ? (
          <div className="camera-group__meta">
            <button
              type="button"
              className="secondary-action"
              onClick={() => primaryCamera && onPlayGroup(primaryCamera)}
              disabled={source !== "backend" || !primaryCamera}
            >
              Abrir DVR
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function VirtualizedDeviceList({
  groups,
  selectedGroupId,
  getPrimaryCamera,
  source,
  onPlayGroup,
  onSelectCamera,
  onToggleFavorite,
}) {
  const containerRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(720);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) {
      return undefined;
    }

    function updateViewport() {
      setViewportHeight(node.clientHeight || 720);
    }

    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => {
      window.removeEventListener("resize", updateViewport);
    };
  }, []);

  const virtualRows = useMemo(() => {
    return groups.reduce((rows, group) => {
      const top = rows.length
        ? rows[rows.length - 1].top + rows[rows.length - 1].height
        : 0;
      const height = estimateGroupHeight(group, selectedGroupId === group.id);
      rows.push({
        id: group.id,
        group,
        top,
        height,
      });
      return rows;
    }, []);
  }, [groups, selectedGroupId]);

  const totalHeight = virtualRows.length
    ? virtualRows[virtualRows.length - 1].top + virtualRows[virtualRows.length - 1].height
    : 0;

  const visibleRows = useMemo(() => {
    const minTop = Math.max(0, scrollTop - VIRTUAL_OVERSCAN_PX);
    const maxBottom = scrollTop + viewportHeight + VIRTUAL_OVERSCAN_PX;
    return virtualRows.filter(
      (row) => row.top + row.height >= minTop && row.top <= maxBottom
    );
  }, [scrollTop, viewportHeight, virtualRows]);

  if (!groups.length) {
    return (
      <div className="empty-state">
        <strong>Nenhuma camera encontrada</strong>
        <span>Ajuste os filtros ou verifique se o backend esta entregando o dataset.</span>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="camera-list camera-list--virtualized"
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div className="camera-list__spacer" style={{ height: `${totalHeight}px` }}>
        {visibleRows.map((row) => (
          <div
            key={row.id}
            className="camera-list__row"
            style={{ top: `${row.top}px`, height: `${row.height - DEVICE_GROUP_GAP}px` }}
          >
            <DeviceGroupCard
              group={row.group}
              isSelected={selectedGroupId === row.group.id}
              primaryCamera={getPrimaryCamera(row.group)}
              source={source}
              onSelectCamera={onSelectCamera}
              onPlayGroup={onPlayGroup}
              onToggleFavorite={onToggleFavorite}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export function DeviceInventoryPanel({
  countries,
  filteredDevices,
  getPrimaryCamera,
  handlePlayGroup,
  handleSelectCamera,
  handleToggleFavorite,
  hideStreamsPanel = false,
  search,
  selectedDevice,
  selectedDeviceStreams,
  selectedCameraId,
  setCountry,
  setExposure,
  setSearch,
  setStatus,
  source,
  status,
  exposure,
  country,
}) {
  return (
    <>
      <section className="control-panel">
        <div className="control-panel__header">
          <div>
            <p className="eyebrow">Inventario operacional</p>
            <h2>Dispositivos</h2>
            <span className="control-panel__hint">
              Cada card representa um dispositivo. Ao selecionar um item, os streams dele
              aparecem logo abaixo.
            </span>
          </div>
          <span className="control-panel__count">
            {filteredDevices.length} dispositivos • {selectedDeviceStreams.length} streams no item
          </span>
        </div>

        <div className="filters">
          <label className="filter-field">
            <span>Buscar</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="IP, cidade, pais ou URL"
            />
          </label>

          <label className="filter-field">
            <span>Pais</span>
            <select value={country} onChange={(event) => setCountry(event.target.value)}>
              <option value="all">Todos</option>
              {countries.map((countryName) => (
                <option key={countryName} value={countryName}>
                  {countryName}
                </option>
              ))}
            </select>
          </label>

          <label className="filter-field">
            <span>Status</span>
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="all">Todos</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="checking">Verificando</option>
            </select>
          </label>

          <label className="filter-field">
            <span>Exposicao</span>
            <select value={exposure} onChange={(event) => setExposure(event.target.value)}>
              <option value="all">Todas</option>
              <option value="open">Abertas</option>
              <option value="protected">Protegidas</option>
            </select>
          </label>
        </div>

        <VirtualizedDeviceList
          groups={filteredDevices}
          selectedGroupId={selectedDevice?.id || ""}
          getPrimaryCamera={getPrimaryCamera}
          source={source}
          onSelectCamera={handleSelectCamera}
          onPlayGroup={handlePlayGroup}
          onToggleFavorite={handleToggleFavorite}
        />
      </section>

      {hideStreamsPanel ? null : (
        <DeviceStreamsPanel
          selectedDevice={selectedDevice}
          selectedDeviceStreams={selectedDeviceStreams}
          selectedCameraId={selectedCameraId}
          handleSelectCamera={handleSelectCamera}
          handleToggleFavorite={handleToggleFavorite}
          source={source}
        />
      )}
    </>
  );
}

export function DeviceStreamsPanel({
  selectedDevice,
  selectedDeviceStreams,
  selectedCameraId,
  handleSelectCamera,
  handleToggleFavorite,
  source,
}) {
  return (
    <div className="insight-card">
      <p className="eyebrow">Streams do dispositivo</p>
      <h2>{selectedDevice ? `${selectedDevice.ip}` : "Nenhum dispositivo selecionado"}</h2>
      <div className="device-streams-panel">
        {selectedDeviceStreams.length ? (
          selectedDeviceStreams.map((camera) => {
            const handleSelect = () => handleSelectCamera(camera);

            return (
              <div
                key={camera.id}
                className={`camera-card camera-card--compact camera-card--${camera.status} ${
                  camera.id === selectedCameraId ? "is-active" : ""
                }`}
                role="button"
                tabIndex={0}
                aria-pressed={camera.id === selectedCameraId}
                onClick={handleSelect}
                onKeyDown={(event) => handleCardKeyDown(event, handleSelect)}
              >
              <span className={`camera-card__status camera-card__status--${camera.status}`} />
              <div className="camera-card__body">
                <div className="camera-card__title">
                  <div className="camera-card__title-main">
                    <strong>{camera.channelLabel || camera.path || "stream"}</strong>
                    <div className="camera-card__badges">
                      <span className={`inline-badge inline-badge--${camera.status}`}>
                        {getStatusLabel(camera.status)}
                      </span>
                      <span
                        className={`inline-badge inline-badge--exposure-${
                          camera.authRequired ? "protected" : "open"
                        }`}
                      >
                        {getExposureLabel(camera.authRequired ? "protected" : "open")}
                      </span>
                    </div>
                  </div>
                  <FavoriteButton
                    active={camera.favorite === true}
                    compact
                    disabled={source !== "backend"}
                    onClick={() => handleToggleFavorite?.(camera)}
                  />
                </div>
                <span>{camera.url}</span>
                <small className="camera-card__meta">
                  {formatResponseTime(camera.responseTimeMs)}
                </small>
              </div>
              </div>
            );
          })
        ) : (
          <div className="analytics-empty">
            Selecione um dispositivo para ver os streams associados.
          </div>
        )}
      </div>
    </div>
  );
}
