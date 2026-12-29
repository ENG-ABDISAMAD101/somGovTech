# MetaDrive Demo Traffic (required)

Real **MetaDrive** RGB feed → SOMGOV plate / tax / track. Aesthetic matches MetaDrive: asphalt roads on open green plains — **no city buildings**.

## Setup (Windows)

```bat
py -3.10 -m venv D:\mdvenv
D:\mdvenv\Scripts\python.exe -m pip install -r requirements.txt
```

Set in `.env`:

```
METADRIVE_ENABLED=true
DEMO_TRAFFIC_PYTHON=D:\mdvenv\Scripts\python.exe
```

## Scenario

| Track | Plate | Tax |
| --- | --- | --- |
| md-1 | MGD-4821 | GREEN |
| md-2 | BN-2290 | RED |
| md-3 | HJ-4402 | GREEN |

Camera: KM4 North. Every ingest is `source: simulated`.

Console: `/demo-traffic` → **Start MetaDrive**.
