# hand-detector (PWA)

Contactless hand recognition in the browser. On-device only: MediaPipe HandLandmarker, no server, no video upload.

## Run
Camera needs HTTPS or localhost:

    cd hand-detector
    python3 -m http.server 8080      # or: npx serve .

Open http://localhost:8080 (phone: use an HTTPS tunnel, e.g. `npx localtunnel --port 8080`, or deploy to GitHub Pages / Netlify).
The first load downloads the WASM + model (~8 MB); after that the service worker serves them offline.

## Files
    index.html, style.css, manifest.json, sw.js
    js/camera.js     getUserMedia
    js/detector.js   MediaPipe HandLandmarker (21 landmarks, image + world coords)
    js/features.js   210 pairwise distances / (wrist->middle MCP), open-palm check, matching
    js/store.js      profiles + settings in localStorage
    js/actions.js    speak / music / webhook after a match
    js/app.js        UI, enroll/verify state machine, drawing

## How matching works
Enroll: 12 open-palm frames -> per-feature median -> template.
Verify: N frames (default 8) -> median -> mean absolute difference vs every template.
Accept if best score < threshold AND clearly better than the second-best profile.
Tune the threshold in Settings (watch the live `score` on the Verify tab).

## Limitations (important for the MSc write-up)
- This is hand-geometry from RGB landmarks, NOT palm-vein. Palm-vein (Alaqan, Fujitsu, Tencent) needs NIR sensors; a normal camera can't see veins.
- Geometry is a weak biometric: similar hands may collide, and it is trivially spoofable with a photo/video (no liveness check).
- Fine for a prototype / personalisation (music, bot, smart-home profile), not for payments or security.

## Next steps (MSc ideas)
- Replace geometry with a learned embedding (palmprint ROI crop -> CNN/MobileNet embedding, triplet loss; datasets: CASIA, Tongji, IITD palmprint).
- Add liveness (blink-like motion challenge, depth/IR if available).
- Measure FAR/FRR/EER with a proper test protocol; compare to fingerprint.
- Encrypt templates (WebCrypto AES-GCM) and add a GDPR/biometric-data analysis.
