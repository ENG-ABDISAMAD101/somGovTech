#version 460 core
in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vUV;

uniform vec3 uAlbedo;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uCamPos;
uniform float uRoughness;
uniform float uMetallic;
uniform float uVignette;
uniform float uNoise;
uniform float uTime;
uniform vec2 uResolution;
uniform float uBarrelK1;

out vec4 FragColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  // Barrel distortion look in screen space (post-ish)
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec2 centered = uv * 2.0 - 1.0;
  float r2 = dot(centered, centered);
  vec2 distorted = centered * (1.0 + uBarrelK1 * r2);
  // Keep shading from world; distortion used for vignette radius
  float vig = smoothstep(1.2, 0.2, length(distorted));
  vig = mix(1.0, vig, uVignette);

  vec3 N = normalize(vNormal);
  vec3 L = normalize(-uLightDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(L + V);

  float ndotl = max(dot(N, L), 0.0);
  float spec = pow(max(dot(N, H), 0.0), mix(8.0, 128.0, 1.0 - uRoughness));
  vec3 diffuse = uAlbedo * (0.22 + 0.78 * ndotl);
  vec3 specular = uLightColor * spec * mix(0.04, 0.6, uMetallic);
  vec3 color = diffuse * uLightColor + specular;

  // Sandy Mogadishu ambient bounce
  color += uAlbedo * vec3(0.55, 0.48, 0.38) * 0.12;

  float n = (hash(gl_FragCoord.xy + uTime) - 0.5) * uNoise;
  color = (color + n) * vig;

  // Soft filmic tone map
  color = color / (color + vec3(1.0));
  FragColor = vec4(color, 1.0);
}
