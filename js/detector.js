// MediaPipe HandLandmarker (Tasks Vision) — runs fully on-device in the browser (WASM).
import {
  FilesetResolver,
  HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

// preferred: "CPU" (default, most reliable) or "GPU" (faster, but silently finds nothing on some Android phones)
export async function createDetector(preferred = "CPU") {
  const fileset = await FilesetResolver.forVisionTasks(WASM);
  const make = (delegate) =>
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: "VIDEO",
      numHands: 1,
      minHandDetectionConfidence: 0.4,
      minHandPresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  const order = preferred === "GPU" ? ["GPU", "CPU"] : ["CPU", "GPU"];
  let lastErr;
  for (const d of order) {
    try {
      const lm = await make(d);
      lm.usedDelegate = d;
      return lm;
    } catch (e) {
      console.warn(`${d} delegate failed`, e);
      lastErr = e;
    }
  }
  throw lastErr;
}

// Returns { landmarks, world, handedness } or null
export function detect(landmarker, video, ts) {
  const r = landmarker.detectForVideo(video, ts);
  if (!r.landmarks || !r.landmarks.length) return null;
  return {
    landmarks: r.landmarks[0], // normalized image coords
    world: r.worldLandmarks[0], // metric coords (metres), hand-centred
    handedness: r.handedness?.[0]?.[0]?.categoryName ?? "Unknown",
    score: r.handedness?.[0]?.[0]?.score ?? 0,
  };
}

export const CONNECTIONS = HandLandmarker.HAND_CONNECTIONS;
