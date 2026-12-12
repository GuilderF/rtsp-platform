import { memo, useMemo } from "react";
import { MapContainer, Marker, Popup, TileLayer } from "react-leaflet";
import MarkerClusterGroup from "react-leaflet-cluster";
import L from "leaflet";
import { getExposureLabel } from "../lib/dashboard";

const MARKER_ICONS = {
  online: createMarkerIcon("online"),
  checking: createMarkerIcon("checking"),
  offline: createMarkerIcon("offline"),
};

function getMarkerTone(status) {
  if (status === "offline") {
    return "is-offline";
  }

  if (status === "checking") {
    return "is-checking";
  }

  return "is-online";
}

function createMarkerIcon(status) {
  return L.divIcon({
    className: "camera-marker-shell",
    html: `<div class="camera-marker ${getMarkerTone(status)}"><span></span></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

function createClusterIcon(cluster) {
  const count = cluster.getChildCount();

  return L.divIcon({
    className: "camera-cluster-shell",
    html: `<div class="camera-cluster"><strong>${count}</strong><span>nodes</span></div>`,
    iconSize: [70, 70],
  });
}

function WorldMap({ cameras, onSelectCamera, onPlayCamera, onPlayGroup }) {
  const geolocated = useMemo(
    () => cameras.filter((camera) => camera.lat !== null && camera.lon !== null),
    [cameras]
  );

  function hasGroup(group) {
    return group.isDvr === true;
  }

  return (
    <div className="map-panel">
      <div className="map-panel__header">
        <div>
          <p className="eyebrow">Planetary routing</p>
          <h2>Operational surface</h2>
        </div>
        <div className="map-panel__meta map-panel__meta--legend">
          <span>{geolocated.length} dispositivos geolocalizados</span>
          <span className="legend-chip">
            <i className="legend-dot legend-dot--online" />
            Online
          </span>
          <span className="legend-chip">
            <i className="legend-dot legend-dot--offline" />
            Offline
          </span>
        </div>
      </div>

      <div className="map-frame">
        <MapContainer
          center={[12, 8]}
          zoom={2}
          minZoom={2}
          className="leaflet-shell"
          zoomControl={false}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>'
            url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
          />

          <MarkerClusterGroup
            chunkedLoading
            spiderfyOnMaxZoom
            showCoverageOnHover={false}
            iconCreateFunction={createClusterIcon}
          >
            {geolocated.map((group) => (
              <Marker
                key={group.id}
                position={[group.lat, group.lon]}
                icon={MARKER_ICONS[group.status] || MARKER_ICONS.checking}
                eventHandlers={{
                  click: () => onSelectCamera(group),
                }}
              >
                <Popup>
                  <div className="map-popup">
                    <strong>{group.ip}</strong>
                    <span className={`map-popup__badge map-popup__badge--${group.status}`}>
                      {group.status === "online"
                        ? "Online"
                        : group.status === "offline"
                          ? "Offline"
                          : "Verificando"}
                    </span>
                    <span
                      className={`map-popup__badge map-popup__badge--exposure-${
                        group.authMode || "open"
                      }`}
                    >
                      {getExposureLabel(group.authMode)}
                    </span>
                    <span>
                      {group.city}, {group.country}
                    </span>
                    <span>
                      {group.isDvr
                        ? `${group.streamCount} canais • ${group.statusCounts.online} online`
                        : "1 stream"}
                    </span>
                    <button type="button" onClick={() => onPlayCamera(group)}>
                      Abrir no player
                    </button>
                    {hasGroup(group) ? (
                      <button type="button" onClick={() => onPlayGroup(group)}>
                        Abrir DVR
                      </button>
                    ) : null}
                  </div>
                </Popup>
              </Marker>
            ))}
          </MarkerClusterGroup>
        </MapContainer>
      </div>
    </div>
  );
}

export const MemoizedWorldMap = memo(
  WorldMap,
  (previousProps, nextProps) => previousProps.cameras === nextProps.cameras
);
