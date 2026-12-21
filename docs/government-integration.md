# Government integration notes

- Keep registry writes behind authenticated roles with audit.
- Separate tax and licence systems of record; SOMGOV only mirrors verified state.
- Camera feeds: prefer recorded/authorized clips for demos; live RTSP needs network approval.
- WhatsApp: start with `whatsapp-web.js` for the jury; migrate the same conversation handler to Meta Cloud API with signature verification.
- Public site must remain aggregated. Never leak plates or owners to anonymous clients.
- Retention: message/notification TTL follows `RETENTION_DAYS`.
- Before production: replace demo verification codes, rotate JWT secrets, lock CORS origins, and run OCR accuracy + permission matrices.
