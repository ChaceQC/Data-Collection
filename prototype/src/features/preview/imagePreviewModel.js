export const IMAGE_MIN_SCALE = 0.25;
export const IMAGE_MAX_SCALE = 4;
export const IMAGE_SCALE_STEP = 0.25;

const SCALE_EPSILON = 1e-6;

export function roundImageScale(scale) {
  if (typeof scale !== "number" || !Number.isFinite(scale)) return NaN;
  return Math.round(scale * 100) / 100;
}

export function computeFitScale({ naturalWidth, naturalHeight, viewportWidth, viewportHeight } = {}) {
  const nw = Number(naturalWidth);
  const nh = Number(naturalHeight);
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (!Number.isFinite(nw) || !Number.isFinite(nh) || !Number.isFinite(vw) || !Number.isFinite(vh)
    || nw <= 0 || nh <= 0 || vw <= 0 || vh <= 0) {
    return null;
  }
  return Math.min(1, vw / nw, vh / nh);
}

export function getEffectiveImageScale({ mode, scale, fitScale } = {}) {
  if (mode === "actual") return 1;
  if (mode === "fit") {
    return typeof fitScale === "number" && Number.isFinite(fitScale) && fitScale > 0 ? fitScale : null;
  }
  if (mode === "scale") {
    return typeof scale === "number" && Number.isFinite(scale) && scale > 0 ? scale : null;
  }
  return null;
}

export function getNextImageZoomOutScale(currentScale) {
  if (typeof currentScale !== "number" || !Number.isFinite(currentScale) || currentScale <= IMAGE_MIN_SCALE + SCALE_EPSILON) {
    return null;
  }
  const next = Math.max(IMAGE_MIN_SCALE, roundImageScale(currentScale - IMAGE_SCALE_STEP));
  return next < currentScale - SCALE_EPSILON ? next : null;
}

export function getNextImageZoomInScale(currentScale) {
  if (typeof currentScale !== "number" || !Number.isFinite(currentScale) || currentScale <= 0 || currentScale >= IMAGE_MAX_SCALE - SCALE_EPSILON) {
    return null;
  }
  const next = Math.min(IMAGE_MAX_SCALE, roundImageScale(currentScale + IMAGE_SCALE_STEP));
  return next > currentScale + SCALE_EPSILON ? next : null;
}
