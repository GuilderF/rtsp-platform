import { useEffect, useMemo, useRef, useState } from "react";
import { getCameraPreviewUrl } from "../lib/api";
import { getExposureLabel, getStatusLabel } from "../lib/dashboard";
import { FavoriteButton } from "./FavoriteButton";

const PREVIEW_REFRESH_INTERVAL_MS = 5000;

function getInitialMessage(camera, source) {
  if (!camera) {
    return {
      type: "idle",
      message: "Selecione uma camera para abrir o preview direto no dashboard.",
    };
  }

  if (source !== "backend") {
    return {
      type: "warning",
      message: "O preview ao vivo exige o backend ativo.",
    };
  }

  if (camera.inScope === false) {
    return { type: "warning", message: "Este stream está fora do escopo ativo do inventário." };
  }

  if (camera.status === "offline") {
    return {
      type: "warning",
      message: "A ultima verificacao marcou a camera como offline. Voce ainda pode tentar recarregar.",
    };
  }

  return {
    type: "loading",
    message: `Conectando ao stream de ${camera.ip}...`,
  };
}

function getPlaceholderMetrics(stats, scan) {
  return [
    {
      label: "Cameras totais",
      value: stats?.total ?? 0,
    },
    {
      label: "Streams online",
      value: stats?.online ?? 0,
    },
    {
      label: "Streams offline",
      value: stats?.offline ?? 0,
    },
    {
      label: "Fase do scan",
      value: scan?.currentPhaseLabel || "Aguardando",
    },
  ];
}

export function CameraPreview({
  camera,
  source,
  stats,
  scan,
  refreshVersion,
  onRefresh,
  onOpenExternal,
  canOpenExternalGroup,
  onOpenExternalGroup,
  onToggleFavorite,
}) {
  const [liveState, setLiveState] = useState(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [frameSrc, setFrameSrc] = useState("");
  const activeObjectUrlRef = useRef("");
  const cameraId = camera?.id || "";
  const canPreview = Boolean(cameraId) && source === "backend" && camera.inScope !== false;
  const requestKey = `${cameraId || "none"}:${canPreview}:${refreshVersion}:${frameVersion}`;

  useEffect(() => {
    if (!canPreview) {
      return undefined;
    }

    const intervalId = window.setInterval(() => {
      setFrameVersion((current) => current + 1);
    }, PREVIEW_REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [cameraId, canPreview, refreshVersion]);

  useEffect(() => {
    setFrameVersion(0);
    setLiveState(null);
  }, [cameraId, canPreview, refreshVersion]);

  const previewUrl = useMemo(() => {
    if (!canPreview) {
      return "";
    }

    return getCameraPreviewUrl(cameraId, `${refreshVersion}-${frameVersion}`);
  }, [cameraId, canPreview, frameVersion, refreshVersion]);

  useEffect(() => {
    if (!previewUrl) {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = "";
      }
      setFrameSrc("");
      return undefined;
    }

    const controller = new AbortController();

    async function loadFrame() {
      try {
        const response = await fetch(previewUrl, {
          signal: controller.signal,
          cache: "no-store",
        });

        if (!response.ok) {
          const contentType = response.headers.get("content-type") || "";
          let message = "Nao foi possivel carregar o preview desta camera.";

          if (contentType.includes("application/json")) {
            const payload = await response.json().catch(() => ({}));
            message = payload.error || message;
          } else {
            const payload = await response.text().catch(() => "");
            if (payload.trim()) {
              message = payload.trim();
            }
          }

          throw new Error(message);
        }

        const blob = await response.blob();
        if (!blob.type.startsWith("image/")) {
          throw new Error("O backend nao retornou um frame de imagem valido.");
        }

        const objectUrl = URL.createObjectURL(blob);
        if (activeObjectUrlRef.current) {
          URL.revokeObjectURL(activeObjectUrlRef.current);
        }
        activeObjectUrlRef.current = objectUrl;
        setFrameSrc(objectUrl);

        setLiveState({
          requestKey,
          type: "success",
          message: "Preview atualizado diretamente do stream.",
        });
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }

        setLiveState({
          requestKey,
          type: "error",
          message: error.message || "Nao foi possivel renderizar o preview desta camera no navegador.",
        });
      }
    }

    void loadFrame();

    return () => {
      controller.abort();
    };
  }, [previewUrl, requestKey]);

  useEffect(
    () => () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = "";
      }
    },
    []
  );

  const previewFailed =
    liveState?.requestKey === requestKey && liveState.type === "error";
  const state =
    liveState?.requestKey === requestKey
      ? liveState
      : getInitialMessage(camera, source);
  const showLivePreview = canPreview && Boolean(frameSrc) && !previewFailed;
  const metrics = getPlaceholderMetrics(stats, scan);

  return (
    <section className="preview-panel">
      <div className="preview-panel__header">
        <div>
          <h2>Prévia do stream</h2>
          {camera ? (
            <div className="camera-card__badges">
              <span className={`badge badge--${camera.status || "checking"}`}>
                {getStatusLabel(camera.status)}
              </span>
              <span
                className={`badge badge--exposure-${
                  camera.authRequired ? "protected" : "open"
                }`}
              >
                {getExposureLabel(camera.authRequired ? "protected" : "open")}
              </span>
            </div>
          ) : null}
        </div>

        <div className="preview-panel__actions">
          <FavoriteButton
            active={camera?.favorite === true}
            disabled={!camera || source !== "backend"}
            onClick={() => camera && onToggleFavorite?.(camera)}
          />
          <button
            type="button"
            className="secondary-action"
            onClick={onRefresh}
            disabled={!canPreview}
          >
            Recarregar
          </button>
          <button
            type="button"
            className="primary-action"
            onClick={onOpenExternal}
            disabled={!canPreview}
          >
            Abrir player
          </button>
          {canOpenExternalGroup && canPreview ? (
            <button
              type="button"
              className="secondary-action"
              onClick={onOpenExternalGroup}
            >
              Abrir DVR
            </button>
          ) : null}
        </div>
      </div>

      <div className={`preview-frame ${showLivePreview ? "" : "is-placeholder"}`}>
        {showLivePreview ? (
          <img
            className="preview-frame__image is-live"
            src={frameSrc}
            alt={camera ? `Preview da camera ${camera.ip}` : "Preview do dashboard"}
          />
        ) : (
          <div className="preview-placeholder">
            <div className="preview-placeholder__orb preview-placeholder__orb--north" />
            <div className="preview-placeholder__orb preview-placeholder__orb--south" />

            <div className="preview-placeholder__content">
              <div className="preview-placeholder__heading">
                <span>Snapshot operacional</span>
                <strong>{camera ? camera.ip : "Nenhuma camera selecionada"}</strong>
              </div>

              <div className="preview-placeholder__grid">
                {metrics.map((metric) => (
                  <article key={metric.label} className="preview-placeholder__metric">
                    <span>{metric.label}</span>
                    <strong>{metric.value}</strong>
                  </article>
                ))}
              </div>

              <div className="preview-placeholder__details">
                <span>
                  {camera
                    ? `${camera.city}, ${camera.country}`
                    : "Selecione uma camera para tentar abrir o stream."}
                </span>
                <span>
                  {scan?.progress?.validationLastIp
                    ? `Ultimo alvo do scan: ${scan.progress.validationLastIp}`
                    : "O placeholder agora usa dados reais do backend."}
                </span>
              </div>
            </div>
          </div>
        )}

        <div className={`preview-frame__overlay preview-frame__overlay--${state.type}`}>
          <strong>{camera ? camera.ip : "Nenhuma camera selecionada"}</strong>
          <span>{state.message}</span>
        </div>
      </div>

      <div className="preview-panel__footer">
        <span>
          {camera
            ? `${camera.city}, ${camera.country}`
            : "O painel atualiza frames JPEG gerados pelo backend a partir do RTSP."}
        </span>
        <span>
          {camera?.responseTimeMs
            ? `Ultimo tempo de resposta: ${camera.responseTimeMs} ms`
            : "Preview atualizado em ciclos curtos para funcionar melhor no navegador."}
        </span>
      </div>
    </section>
  );
}
