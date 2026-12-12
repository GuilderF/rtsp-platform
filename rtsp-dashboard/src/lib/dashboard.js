export const DISPLAY_TIME_ZONE = "America/Sao_Paulo";

export function formatTimestamp(value) {
  if (!value) {
    return "Aguardando verificacao";
  }

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: DISPLAY_TIME_ZONE,
  }).format(new Date(value));
}

export function formatResponseTime(value) {
  return typeof value === "number" ? `${value} ms` : "Sem resposta recente";
}

export function getStatusLabel(status) {
  if (status === "online") {
    return "Online";
  }

  if (status === "offline") {
    return "Offline";
  }

  return "Verificando";
}

export function getExposureLabel(exposure) {
  if (exposure === "protected") {
    return "Protegida";
  }

  if (exposure === "mixed") {
    return "Mista";
  }

  return "Aberta";
}

export function hasCoordinates(camera) {
  return Number.isFinite(camera?.lat) && Number.isFinite(camera?.lon);
}

export function getFilteredDevices(devices, search, country, status, exposure = "all") {
  return devices
    .filter((device) => {
      if (country !== "all" && device.country !== country) {
        return false;
      }

      if (status !== "all" && device.status !== status) {
        return false;
      }

      if (exposure === "open" && device.hasOpenStreams !== true) {
        return false;
      }

      if (exposure === "protected" && device.hasProtectedStreams !== true) {
        return false;
      }

      const query = search.trim().toLowerCase();
      if (!query) {
        return true;
      }

      return [
        device.ip,
        device.city,
        device.country,
        device.asn,
        device.org,
        device.groupId,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query);
    })
    .sort((left, right) => {
      if ((left.favorite === true) !== (right.favorite === true)) {
        return left.favorite === true ? -1 : 1;
      }

      const statusWeight = {
        online: 0,
        checking: 1,
        offline: 2,
      };

      if (statusWeight[left.status] !== statusWeight[right.status]) {
        return statusWeight[left.status] - statusWeight[right.status];
      }

      return `${left.country}${left.city}${left.ip}`.localeCompare(
        `${right.country}${right.city}${right.ip}`
      );
    });
}

export function getCameraGroupSummary(cameras, camera) {
  if (!camera) {
    return {
      groupId: "",
      count: 0,
      isGroup: false,
    };
  }

  const groupId = camera.groupId || camera.ip;
  const count = cameras.filter(
    (item) => (item.groupId || item.ip) === groupId
  ).length;

  return {
    groupId,
    count,
    isGroup: count > 1,
  };
}

export function formatPercent(value) {
  return typeof value === "number" ? `${value.toFixed(1)}%` : "-";
}

export function formatCompactNumber(value) {
  return typeof value === "number"
    ? new Intl.NumberFormat("pt-BR").format(value)
    : "-";
}

export function createCameraEditState(camera) {
  return {
    channelLabel: camera?.channelLabel || "",
    city: camera?.city || "",
    country: camera?.country || "",
    asn: camera?.asn || "",
    org: camera?.org || "",
    groupId: camera?.groupId || "",
    notes: camera?.notes || "",
    favorite: camera?.favorite === true,
    isDvr: camera?.isDvr === true,
    ignored: camera?.ignored === true,
  };
}

export function createManualCameraForm() {
  return {
    url: "",
    city: "",
    country: "",
    asn: "",
    org: "",
    channelLabel: "",
    groupId: "",
    notes: "",
    isDvr: false,
  };
}
