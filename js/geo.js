/** Geolocation is opt-in. The page load path must not call this. */

export const HIGH_ACCURACY_OPTIONS = {
  enableHighAccuracy: true,
  timeout: 12000,
  maximumAge: 20000,
};

export const LOW_ACCURACY_OPTIONS = {
  enableHighAccuracy: false,
  timeout: 12000,
  maximumAge: 20000,
};

export function shouldRetryGeo(error) {
  const code = error?.code;
  return code === 2 || code === 3;
}

function once(getCurrentPosition, options) {
  return new Promise((resolve, reject) => {
    getCurrentPosition(resolve, reject, options);
  });
}

/**
 * Ask for a precise fix first. One coarser retry follows a timeout (code 3)
 * or an unavailable position (code 2). A permission denial (code 1) is final.
 */
export function requestLocationFix(geolocation) {
  const getCurrentPosition = geolocation.getCurrentPosition.bind(geolocation);
  return once(getCurrentPosition, HIGH_ACCURACY_OPTIONS).catch((error) => {
    if (!shouldRetryGeo(error)) throw error;
    return once(getCurrentPosition, LOW_ACCURACY_OPTIONS);
  });
}

export function placeFromFix(position) {
  return {
    lat: position.coords.latitude,
    lon: position.coords.longitude,
    source: "geo",
    accuracy: position.coords.accuracy,
  };
}
