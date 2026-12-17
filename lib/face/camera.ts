/** Camera helpers for the browser. No DOM access at import time, so the error mapping is unit-testable. */

export type CameraProblem = "denied" | "no_camera" | "in_use" | "insecure" | "unsupported" | "overconstrained" | "unknown";

export const CAMERA_TEXT: Record<CameraProblem, { title: string; body: string }> = {
  denied: { title: "Camera access is blocked", body: "Allow camera access in your browser's address bar or settings, then try again. You can also choose a photo from your device." },
  no_camera: { title: "No camera found", body: "We couldn't find a camera on this device. Choose a photo from your device instead." },
  in_use: { title: "Camera is busy", body: "Another app is using your camera. Close it and try again, or choose a photo from your device." },
  insecure: { title: "Use your phone's camera", body: "This page can't show a live camera preview on a non-secure (http) address. Tap Take a selfie to use your phone's camera instead." },
  unsupported: { title: "Camera not supported", body: "This browser can't open the camera. Choose a photo from your device instead." },
  overconstrained: { title: "Camera not available", body: "Your camera doesn't support the settings we asked for. Choose a photo from your device instead." },
  unknown: { title: "Camera didn't start", body: "Something went wrong opening the camera. Try again, or choose a photo from your device." }
};

/** Maps a getUserMedia failure (DOMException name) to a visitor-facing problem. */
export function describeCameraError(err: unknown, ctx: { secure?: boolean; hasMediaDevices?: boolean } = {}): CameraProblem {
  if (ctx.secure === false) return "insecure";
  if (ctx.hasMediaDevices === false) return "unsupported";
  const name = (err as { name?: string } | null)?.name ?? "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "no_camera";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "in_use";
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "overconstrained";
    case "TypeError":
      return "unsupported";
    default:
      return "unknown";
  }
}

/** Where the face sits relative to the guide oval, as a visitor-facing hint (null = fine). */
export function positionHint(box: [number, number, number, number], frameW: number, frameH: number): "move_closer" | "move_back" | "center" | null {
  const [x, y, w, h] = box;
  const cx = (x + w / 2) / frameW, cy = (y + h / 2) / frameH;
  const size = Math.max(w / frameW, h / frameH);
  if (size < 0.22) return "move_closer";
  if (size > 0.75) return "move_back";
  if (Math.abs(cx - 0.5) > 0.14 || Math.abs(cy - 0.47) > 0.16) return "center";
  return null;
}
