import { boundsToLeaflet } from "./utils.js";

const COLORS = {
  default: "#e8b923",
  hover: "#ffcf33",
  correct: "#2ecc71",
  wrong: "#e74c3c",
  reveal: "#e67e22",
  completed: "#2ecc71",
};

let map;
let streetsLayer;
let boundaryLayer;
let featureIndex = new Map();
let hoveredLayer = null;
let onStreetClick = null;
let showHoverNames = false;

function defaultStyle() {
  return {
    color: COLORS.default,
    weight: 3,
    opacity: 0.9,
  };
}

function hitStyle() {
  return {
    color: "transparent",
    weight: 16,
    opacity: 0,
  };
}

function styleForState(state) {
  switch (state) {
    case "hover":
      return { color: COLORS.hover, weight: 5, opacity: 1 };
    case "correct":
      return { color: COLORS.correct, weight: 6, opacity: 1 };
    case "wrong":
      return { color: COLORS.wrong, weight: 6, opacity: 1 };
    case "reveal":
      return { color: COLORS.reveal, weight: 7, opacity: 1 };
    case "completed":
      return { color: COLORS.completed, weight: 4, opacity: 0.85 };
    default:
      return defaultStyle();
  }
}

function getStreetId(layer) {
  return layer.feature?.properties?.street_id;
}

function resetLayerStyle(layer) {
  const state = layer.quizState || "default";
  layer.setStyle(styleForState(state));
}

function bindStreetLayer(layer) {
  const name = layer.feature.properties.name;

  layer.on("mouseover", () => {
    if (layer.quizState === "completed") {
      return;
    }
    if (hoveredLayer && hoveredLayer !== layer) {
      resetLayerStyle(hoveredLayer);
    }
    hoveredLayer = layer;
    if (layer.quizState === "default") {
      layer.setStyle(styleForState("hover"));
    }
    if (showHoverNames) {
      layer.bindTooltip(name, { sticky: true }).openTooltip();
    }
  });

  layer.on("mouseout", () => {
    if (hoveredLayer === layer) {
      hoveredLayer = null;
    }
    layer.closeTooltip();
    resetLayerStyle(layer);
  });

  layer.on("click", () => {
    if (typeof onStreetClick === "function") {
      onStreetClick(layer.feature.properties);
    }
  });
}

function createStreetLayers(geojson) {
  const layers = [];
  const hitLayers = [];

  L.geoJSON(geojson, {
    style: defaultStyle,
    onEachFeature(feature, layer) {
      const streetId = feature.properties.street_id;
      if (!featureIndex.has(streetId)) {
        featureIndex.set(streetId, []);
      }
      featureIndex.get(streetId).push(layer);
      layer.quizState = "default";
      bindStreetLayer(layer);
      layers.push(layer);
    },
  });

  L.geoJSON(geojson, {
    style: hitStyle,
    interactive: true,
    onEachFeature(feature, layer) {
      const streetId = feature.properties.street_id;
      const targets = featureIndex.get(streetId) || [];
      const visibleLayer = targets[0];

      layer.on("mouseover", () => {
        if (visibleLayer) {
          visibleLayer.fire("mouseover");
        }
      });
      layer.on("mouseout", () => {
        if (visibleLayer) {
          visibleLayer.fire("mouseout");
        }
      });
      layer.on("click", () => {
        if (visibleLayer) {
          visibleLayer.fire("click");
        }
      });
      hitLayers.push(layer);
    },
  });

  return L.layerGroup([...layers, ...hitLayers]);
}

async function initMap(containerId) {
  map = L.map(containerId, {
    zoomControl: true,
    preferCanvas: true,
  });

  L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: "abcd",
    maxZoom: 20,
  }).addTo(map);

  const [streetsResponse, boundaryResponse] = await Promise.all([
    fetch("data/streets-major.geojson"),
    fetch("data/zagreb-boundary.geojson"),
  ]);

  if (!streetsResponse.ok) {
    throw new Error("Failed to load streets data.");
  }

  const streetsGeojson = await streetsResponse.json();
  streetsLayer = createStreetLayers(streetsGeojson);
  streetsLayer.addTo(map);

  if (boundaryResponse.ok) {
    const boundaryGeojson = await boundaryResponse.json();
    boundaryLayer = L.geoJSON(boundaryGeojson, {
      style: {
        color: "#4f6f8f",
        weight: 2,
        fillOpacity: 0.03,
        fillColor: "#8ec5ff",
      },
      interactive: false,
    }).addTo(map);
    map.fitBounds(boundaryLayer.getBounds(), { padding: [24, 24] });
  } else {
    map.fitBounds(streetsLayer.getBounds(), { padding: [24, 24] });
  }

  return streetsGeojson.features.map((feature) => feature.properties);
}

function setStreetClickHandler(handler) {
  onStreetClick = handler;
}

function setHoverNamesEnabled(enabled) {
  showHoverNames = enabled;
}

function getLayersForStreet(streetId) {
  return featureIndex.get(streetId) || [];
}

function setStreetState(streetId, state) {
  const layers = getLayersForStreet(streetId);
  layers.forEach((layer) => {
    layer.quizState = state;
    layer.setStyle(styleForState(state));
    layer.bringToFront();
  });
}

function resetHighlights(exceptStreetId = null) {
  featureIndex.forEach((layers, streetId) => {
    if (exceptStreetId && streetId === exceptStreetId) {
      return;
    }
    layers.forEach((layer) => {
      if (layer.quizState !== "completed") {
        layer.quizState = "default";
        layer.setStyle(styleForState("default"));
      }
    });
  });
}

function flashStreet(streetId, state, durationMs = 700) {
  setStreetState(streetId, state);
  return sleep(durationMs).then(() => {
    const layers = getLayersForStreet(streetId);
    layers.forEach((layer) => {
      if (layer.quizState !== "completed") {
        layer.quizState = "default";
        layer.setStyle(styleForState("default"));
      }
    });
  });
}

function revealStreet(streetId) {
  setStreetState(streetId, "reveal");
  const layers = getLayersForStreet(streetId);
  if (!layers.length) {
    return;
  }

  const bounds = layers[0].feature.properties.bounds;
  const leafletBounds = boundsToLeaflet(bounds);
  if (leafletBounds) {
    map.fitBounds(leafletBounds, { padding: [60, 60], maxZoom: 17 });
  }
}

function fitCityView() {
  if (boundaryLayer) {
    map.fitBounds(boundaryLayer.getBounds(), { padding: [24, 24] });
    return;
  }
  if (streetsLayer) {
    map.fitBounds(streetsLayer.getBounds(), { padding: [24, 24] });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetAllStreetStates() {
  featureIndex.forEach((layers) => {
    layers.forEach((layer) => {
      layer.quizState = "default";
      layer.setStyle(styleForState("default"));
    });
  });
}

export {
  initMap,
  setStreetClickHandler,
  setHoverNamesEnabled,
  setStreetState,
  resetHighlights,
  resetAllStreetStates,
  flashStreet,
  revealStreet,
  fitCityView,
};
