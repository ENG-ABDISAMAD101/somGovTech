# R2 bucket CORS for Camera Vision browser uploads

Allow the SOMGOV web origin to PUT multipart parts to presigned URLs.

Example CORS rule (Cloudflare R2 dashboard → bucket → Settings → CORS):

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000", "https://your-somgov-host"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "etag"],
    "MaxAgeSeconds": 3600
  }
]
```

Local object-store mode does not need CORS — parts upload through the authenticated API.
