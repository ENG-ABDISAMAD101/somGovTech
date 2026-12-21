# Real CCTV test clips — sources & licenses

Closer fixed-camera street footage for `/traffic` pipeline testing.
Operator can replace with `apps/web/public/cctv/<camera_id>_raw.mp4`.

| Local staging | Pexels ID | Page | License | Role |
|---------------|-----------|------|---------|------|
| `staging/clip_l.mp4` | [5222550](https://www.pexels.com/video/5222550/) | London street traffic (plates readable) | [Pexels License](https://www.pexels.com/license/) | Fixed ~3–5 m, cars ~8–20 m (~24s) — **primary KM4 source** |
| `staging/clip_k.mp4` | [5927708](https://www.pexels.com/video/5927708/) | City traffic overhead | Pexels License | Closer urban (~17s) |
| `staging/clip_i.mp4` | [3967258](https://www.pexels.com/video/3967258/) | Daylight street / tilt road | Pexels License | Street-level (~24s) |
| `staging/clip_j.mp4` | [6571483](https://www.pexels.com/video/6571483/) | Highway overhead | Pexels License | Elevated approach (~15s) |
| `staging/clip_a.mp4` | [3894959](https://www.pexels.com/video/cars-passing-by-in-the-downtown-city-road-3894959/) | Cars passing downtown | Pexels License | Close street (~8s) |
| `staging/clip_b.mp4` | [6510688](https://www.pexels.com/video/wide-angle-shot-of-cars-passing-by-the-road-6510688/) | Street sidewalk traffic | Pexels License | Sidewalk elevation (~17s) |
| `staging/clip_d.mp4` | [854671](https://www.pexels.com/video/854671/) | Highway approach | Pexels License | Oncoming (~60s); plates too soft for OCR |

**Pexels License:** free commercial/non-commercial use; attribution not required.

Rejected / unused: clip_c, clip_e–h, clip_m/n (wrong angle or plates unreadable).

Built outputs:
- `public/cctv/cam-km4.mp4` — `clip_l` ×5, slowed 0.5× (`setpts=2*PTS`, 25 fps), light CCTV grade, **~210 s** @ 1920×1080. UI loops at playbackRate 1.0.
- Other cameras: use `public/cctv/<camera_id>_raw.mp4` when available.
